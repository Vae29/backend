import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import pool from '../config/db.js';
import {
  createUser,
  fetchAllUsers,
  findUserByCredentials,
  findUserByEmail,
  updateUser,
  verifyPasswordResetCode,
} from '../models/authModel.js';

test('login lookup only returns users assigned to the costos module', async () => {
  const originalQuery = pool.query;
  const queries = [];
  const passwordHash = await bcrypt.hash('password', 4);
  pool.query = async (query, params) => {
    queries.push({ query, params });
    return {
      rows: [{
        id: 4,
        email: 'admin@prueba.com',
        nombre: 'Admin',
        apellidos: 'Maestro',
        rol: 1,
        password: passwordHash,
      }],
    };
  };

  try {
    const user = await findUserByCredentials(' ADMIN@PRUEBA.COM ', 'password');

    assert.equal(user.id, 4);
    assert.equal(user.password, undefined);
    assert.deepEqual(queries[0].params, ['admin@prueba.com']);
    assert.match(queries[0].query, /usuario_modulo um/);
    assert.match(queries[0].query, /JOIN modulo m ON m\.idmodulo = um\.idmodulo/);
    assert.match(queries[0].query, /um\.id_usuario = u\.id_usuario/);
    assert.match(queries[0].query, /lower\(btrim\(m\.codigo\)\) = 'costos'/);
  } finally {
    pool.query = originalQuery;
  }
});

test('a valid legacy plaintext password is migrated to bcrypt with an audit context', async () => {
  const originalQuery = pool.query;
  const originalConnect = pool.connect;
  const statements = [];
  pool.query = async () => ({
    rows: [{
      id: 4,
      email: 'admin@prueba.com',
      nombre: 'Admin',
      apellidos: 'Maestro',
      rol: 1,
      password: 'legacy-password',
    }],
  });
  pool.connect = async () => ({
    query: async (query, values) => {
      statements.push({ query, values });
      return { rows: [], rowCount: 1 };
    },
    release() {},
  });

  try {
    const user = await findUserByCredentials('admin@prueba.com', 'legacy-password', '127.0.0.1');
    assert.equal(user.password, undefined);
    assert.match(statements[1].query, /fn_auditoria_contexto/);
    assert.match(statements[2].query, /UPDATE public\.usuario/);
    assert.equal(await bcrypt.compare('legacy-password', statements[2].values[0]), true);
    assert.equal(statements[2].values[1], 4);
  } finally {
    pool.query = originalQuery;
    pool.connect = originalConnect;
  }
});

test('user listing includes users assigned to either supported module', async () => {
  const originalQuery = pool.query;
  const queries = [];
  pool.query = async (query, params) => {
    queries.push({ query, params });
    return { rows: [] };
  };

  try {
    assert.deepEqual(await fetchAllUsers('ACTIVO'), []);
    assert.deepEqual(queries[0].params, [1]);
    assert.match(queries[0].query, /usuario_modulo um/);
    assert.match(queries[0].query, /JOIN modulo m ON m\.idmodulo = um\.idmodulo/);
    assert.match(queries[0].query, /um\.id_usuario = u\.id_usuario/);
    assert.match(queries[0].query, /lower\(btrim\(m\.codigo\)\) IN \('costos', 'inventario'\)/);
    assert.match(queries[0].query, /array_agg\(DISTINCT lower\(btrim\(m\.codigo\)\) ORDER BY lower\(btrim\(m\.codigo\)\)\)/);
    assert.match(queries[0].query, /correo_recuperacion/);
    assert.doesNotMatch(queries[0].query, /contraseña|password/i);
  } finally {
    pool.query = originalQuery;
  }
});

test('password reset lookup keeps the login email and returns the recovery destination', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (sql, params) => {
    queries.push({ sql, params });
    return { rows: [{ id: 8, email: 'admin@prueba.com', correoRecuperacion: 'personal@example.com' }] };
  });

  const byLogin = await findUserByEmail(' ADMIN@PRUEBA.COM ');
  const byRecovery = await findUserByEmail(' PERSONAL@example.com ');

  assert.deepEqual(queries.map(({ params }) => params), [['admin@prueba.com'], ['personal@example.com']]);
  assert.match(queries[0].sql, /COALESCE\(NULLIF\(u\.correo_recuperacion/);
  assert.match(queries[0].sql, /SELECT COUNT\(\*\)/);
  assert.equal(byLogin.email, 'admin@prueba.com');
  assert.equal(byLogin.correoRecuperacion, 'personal@example.com');
  assert.equal(byRecovery.email, 'admin@prueba.com');
});

test('ambiguous recovery address is not assigned to an arbitrary account', async (t) => {
  let query;
  t.mock.method(pool, 'query', async (sql) => {
    query = sql;
    return { rows: [] };
  });

  assert.equal(await findUserByEmail('shared@example.com'), null);
  assert.match(query, /SELECT COUNT\(\*\)/);
});

test('a recovery address can verify its unique account and returns the login identifier', async (t) => {
  const code = '123456';
  const codeHash = crypto.createHash('sha256').update(code).digest('hex');
  const statements = [];
  t.mock.method(pool, 'connect', async () => ({
    async query(sql, values) {
      statements.push({ sql, values });
      if (/SELECT t\.id, t\.id_usuario/.test(sql)) {
        return {
          rows: [{
            id: 42,
            id_usuario: 8,
            code: codeHash,
            failed_attempts: 0,
            login_email: 'admin@prueba.com',
          }],
        };
      }
      return { rows: [] };
    },
    release() {},
  }));

  const verification = await verifyPasswordResetCode('personal@example.com', code);
  const tokenLookup = statements.find(({ sql }) => /SELECT t\.id, t\.id_usuario/.test(sql));

  assert.equal(verification.loginEmail, 'admin@prueba.com');
  assert.deepEqual(tokenLookup.values, ['personal@example.com']);
  assert.match(tokenLookup.sql, /correo_recuperacion/);
  assert.match(tokenLookup.sql, /SELECT COUNT\(\*\)/);
});

test('createUser persists the selected module memberships', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (query, params) => {
    queries.push({ query, params });
    if (/INSERT INTO usuario \(/.test(query)) {
      return { rows: [{ id: 8, email: 'nueva@example.com' }] };
    }
    if (/INSERT INTO usuario_modulo \(/.test(query)) {
      return { rows: [{ idmodulo: 1 }, { idmodulo: 2 }] };
    }
    return { rows: [] };
  });

  const user = await createUser({
    nombre: 'Nueva',
    apellidos: 'Cuenta',
    correo: 'nueva@example.com',
    correoRecuperacion: 'personal@example.com',
    contraseña: 'hashed',
    rol: 'trabajador',
    modulos: ['costos', 'inventario'],
  });

  const moduleInsert = queries.find(({ query }) => /INSERT INTO usuario_modulo \(/.test(query));
  const userInsert = queries.find(({ query }) => /INSERT INTO usuario \(/.test(query));
  assert.match(userInsert.query, /correo_recuperacion/);
  assert.equal(userInsert.params[3], 'personal@example.com');
  assert.deepEqual(moduleInsert.params, [8, ['costos', 'inventario']]);
  assert.deepEqual(user.modulos, ['costos', 'inventario']);
});

test('updateUser replaces module memberships and returns the saved modules', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (query, params) => {
    queries.push({ query, params });
    if (/UPDATE usuario/.test(query)) {
      return { rows: [{ id: 8, email: 'editado@example.com', rol: 2 }] };
    }
    if (/INSERT INTO usuario_modulo \(/.test(query)) {
      return { rows: [{ idmodulo: 1 }] };
    }
    if (/SELECT COALESCE\(array_agg\(DISTINCT lower\(btrim\(m\.codigo/.test(query)) {
      return { rows: [{ modulos: ['costos'] }] };
    }
    return { rows: [] };
  });

  const user = await updateUser(8, {
    nombre: 'Editado',
    apellidos: 'Usuario',
    correo: 'editado@example.com',
    correoRecuperacion: 'personal@example.com',
    rol: 'trabajador',
    fincas: [],
    cultivos: [],
    modulos: ['costos'],
  });

  assert.deepEqual(user.modulos, ['costos']);
  const deleteModules = queries.find(({ query }) => /DELETE FROM usuario_modulo /.test(query));
  const insertModules = queries.find(({ query }) => /INSERT INTO usuario_modulo \(/.test(query));
  const updateQuery = queries.find(({ query }) => /UPDATE usuario/.test(query));
  assert.match(updateQuery.query, /correo_recuperacion = COALESCE/);
  assert.equal(updateQuery.params[4], 'personal@example.com');
  assert.match(deleteModules.query, /lower\(btrim\(m\.codigo\)\) IN \('costos', 'inventario'\)/);
  assert.deepEqual(deleteModules.params, [8]);
  assert.deepEqual(insertModules.params, [8, ['costos']]);
});
