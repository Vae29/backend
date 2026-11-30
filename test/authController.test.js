import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import nodemailer from 'nodemailer';
import pool from '../config/db.js';
import {
  createUserController,
  getAllUsers,
  requestPasswordReset,
  requestUserPasswordReset,
  updateUserController,
  verifyResetCode,
} from '../controllers/authController.js';

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test('password reset invalidates its code when email delivery fails', async (t) => {
  const smtpNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
  const previousSmtp = Object.fromEntries(smtpNames.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '465',
    SMTP_USER: 'admin@example.com',
    SMTP_PASS: 'application-password',
    SMTP_FROM: 'admin@example.com',
  });
  t.after(() => {
    for (const name of smtpNames) {
      if (previousSmtp[name] === undefined) delete process.env[name];
      else process.env[name] = previousSmtp[name];
    }
  });

  let tokenInvalidated = false;
  let sentRecipient;
  t.mock.method(pool, 'query', async (sql) => {
    if (/FROM public\.usuario u/.test(sql) && /correo_recuperacion/.test(sql)) {
      return {
        rows: [{
          id: 8,
          email: 'user@example.com',
          correoRecuperacion: 'personal@example.com',
        }],
      };
    }
    if (/FROM public\.configuracion_correo/.test(sql)) {
      const error = new Error('config table missing');
      error.code = '42P01';
      throw error;
    }
    if (/UPDATE public\.configuracion_correo/.test(sql)) {
      const error = new Error('config table missing');
      error.code = '42P01';
      throw error;
    }
    return { rows: [] };
  });
  t.mock.method(pool, 'connect', async () => ({
    async query(sql) {
      if (/INSERT INTO password_reset_tokens/.test(sql)) {
        return { rows: [{ id: 42 }] };
      }
      if (/UPDATE password_reset_tokens SET used = true WHERE id =/.test(sql)) {
        tokenInvalidated = true;
      }
      return { rows: [] };
    },
    release() {},
  }));
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(message) {
      sentRecipient = message.to;
      throw new Error('simulated SMTP outage');
    },
  }));
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await requestPasswordReset({ body: { email: 'user@example.com' } }, response);

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.success, false);
  assert.equal(tokenInvalidated, true);
  assert.equal(sentRecipient, 'personal@example.com');
});

test('recovery-email verification returns the account login identifier', async (t) => {
  const code = '123456';
  const codeHash = crypto.createHash('sha256').update(code).digest('hex');
  let tokenLookup;
  t.mock.method(pool, 'connect', async () => ({
    async query(sql, values) {
      if (/SELECT t\.id, t\.id_usuario/.test(sql)) {
        tokenLookup = { sql, values };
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

  const response = createResponse();
  await verifyResetCode({ body: { email: 'personal@example.com', code } }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.data, { loginEmail: 'admin@prueba.com' });
  assert.deepEqual(tokenLookup.values, ['personal@example.com']);
  assert.match(tokenLookup.sql, /correo_recuperacion/);
});

test('admin-triggered reset sends the code to the recovery email', async (t) => {
  const smtpNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
  const previousSmtp = Object.fromEntries(smtpNames.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '465',
    SMTP_USER: 'admin@example.com',
    SMTP_PASS: 'application-password',
    SMTP_FROM: 'admin@example.com',
  });
  t.after(() => {
    for (const name of smtpNames) {
      if (previousSmtp[name] === undefined) delete process.env[name];
      else process.env[name] = previousSmtp[name];
    }
  });

  let sentRecipient;
  t.mock.method(pool, 'query', async (sql) => {
    if (/FROM public\.usuario u/.test(sql)) {
      return {
        rows: [{
          id: 8,
          email: 'admin@prueba.com',
          correoRecuperacion: 'personal@example.com',
          nombre: 'Admin Usuario',
        }],
      };
    }
    if (/fn_auditoria_registrar_evento/.test(sql)) return { rows: [{ id: 12 }] };
    if (/FROM public\.configuracion_correo/.test(sql) || /UPDATE public\.configuracion_correo/.test(sql)) {
      const error = new Error('config table missing');
      error.code = '42P01';
      throw error;
    }
    return { rows: [] };
  });
  t.mock.method(pool, 'connect', async () => ({
    async query(sql) {
      if (/INSERT INTO password_reset_tokens/.test(sql)) return { rows: [{ id: 42 }] };
      return { rows: [] };
    },
    release() {},
  }));
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(message) {
      sentRecipient = message.to;
      return {};
    },
  }));
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await requestUserPasswordReset({ params: { id: '8' }, body: {} }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(sentRecipient, 'personal@example.com');
});

test('new user password is hashed and never returned to the admin client', async (t) => {
  let insertValues;
  let moduleValues;
  t.mock.method(pool, 'query', async (sql, values) => {
    if (/INSERT INTO usuario_modulo \(/.test(sql)) {
      moduleValues = values;
      return { rows: [{ idmodulo: 3 }] };
    }
    if (/INSERT INTO usuario/.test(sql)) {
      insertValues = values;
      return {
        rows: [{
          id: 8,
          email: 'nueva@example.com',
          primer_nombre: 'Nueva',
          primer_apellido: 'Cuenta',
          rol: 2,
          estado_registro: 'ACTIVO',
        }],
      };
    }
    return { rows: [] };
  });
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await createUserController({
    body: {
      nombre: 'Nueva',
      apellidos: 'Cuenta',
      correo: 'NUEVA@example.com',
      contraseña: 'clave-inicial-segura',
      rol: 'trabajador',
      fincas: [],
      cultivos: [],
    },
  }, response);

  assert.equal(response.statusCode, 201);
  assert.equal(insertValues[3], 'nueva@example.com');
  assert.match(insertValues[4], /^\$2[aby]\$12\$/);
  assert.equal(await bcrypt.compare('clave-inicial-segura', insertValues[4]), true);
  assert.equal(Object.hasOwn(response.body.data, 'password'), false);
  assert.equal(Object.hasOwn(response.body.data, 'contraseña'), false);
  assert.deepEqual(moduleValues[1], ['costos']);
  assert.deepEqual(response.body.data.modulos, ['costos']);
});

test('user creation returns a clear conflict when the email is already registered', async (t) => {
  t.mock.method(pool, 'query', async () => {
    const error = new Error('duplicate key');
    error.code = '23505';
    error.constraint = 'uq_usuario_correo';
    throw error;
  });
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await createUserController({
    body: {
      nombre: 'Nueva',
      apellidos: 'Cuenta',
      correo: 'repetido@example.com',
      contraseña: 'clave-inicial-segura',
      rol: 'trabajador',
      modulos: ['costos'],
    },
  }, response);

  assert.equal(response.statusCode, 409);
  assert.match(response.body.message, /correo diferente/);
});

test('user creation rejects an empty module selection', async (t) => {
  t.mock.method(pool, 'query', async () => {
    throw new Error('No debe intentar crear el usuario');
  });

  const response = createResponse();
  await createUserController({
    body: {
      nombre: 'Nueva',
      apellidos: 'Cuenta',
      correo: 'nueva@example.com',
      contraseña: 'clave-inicial-segura',
      rol: 'trabajador',
      modulos: [],
    },
  }, response);

  assert.equal(response.statusCode, 400);
  assert.match(response.body.message, /Selecciona al menos un módulo/);
});

test('user create and update reject invalid recovery addresses before saving', async (t) => {
  t.mock.method(pool, 'query', async () => {
    throw new Error('Invalid recovery email must not be persisted');
  });

  const createResult = createResponse();
  await createUserController({
    body: {
      nombre: 'Nueva',
      apellidos: 'Cuenta',
      correo: 'nueva@example.com',
      correoRecuperacion: 'no-es-correo',
      contraseña: 'clave-inicial-segura',
      rol: 'trabajador',
    },
  }, createResult);

  const updateResult = createResponse();
  await updateUserController({
    params: { id: '8' },
    body: {
      nombre: 'Usuario',
      apellidos: 'Editado',
      correo: 'usuario@example.com',
      correoRecuperacion: '',
      rol: 'trabajador',
    },
  }, updateResult);

  assert.equal(createResult.statusCode, 400);
  assert.equal(updateResult.statusCode, 400);
  assert.match(createResult.body.message, /correo de recuperación válido/);
  assert.match(updateResult.body.message, /correo de recuperación válido/);
});

test('user creation accepts an inventory-only module assignment', async (t) => {
  let assignedModules;
  t.mock.method(pool, 'query', async (sql, values) => {
    if (/INSERT INTO usuario_modulo \(/.test(sql)) {
      assignedModules = values[1];
      return { rows: [{ idmodulo: 2 }] };
    }
    if (/INSERT INTO usuario \(/.test(sql)) {
      return {
        rows: [{
          id: 9,
          email: 'bodega@example.com',
          primer_nombre: 'Bodega',
          primer_apellido: 'Usuario',
          rol: 2,
          estado_registro: 'ACTIVO',
        }],
      };
    }
    return { rows: [] };
  });
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await createUserController({
    body: {
      nombre: 'Bodega',
      apellidos: 'Usuario',
      correo: 'bodega@example.com',
      contraseña: 'clave-inicial-segura',
      rol: 'trabajador',
      modulos: ['inventario'],
    },
  }, response);

  assert.equal(response.statusCode, 201);
  assert.deepEqual(assignedModules, ['inventario']);
  assert.deepEqual(response.body.data.modulos, ['inventario']);
});

test('user creation explains when the selected module is missing from the catalog', async (t) => {
  t.mock.method(pool, 'query', async (sql) => {
    if (/INSERT INTO usuario_modulo \(/.test(sql)) return { rows: [] };
    if (/INSERT INTO usuario \(/.test(sql)) {
      return {
        rows: [{
          id: 9,
          email: 'bodega@example.com',
          primer_nombre: 'Bodega',
          primer_apellido: 'Usuario',
          rol: 2,
          estado_registro: 'ACTIVO',
        }],
      };
    }
    return { rows: [] };
  });
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await createUserController({
    body: {
      nombre: 'Bodega',
      apellidos: 'Usuario',
      correo: 'bodega@example.com',
      contraseña: 'clave-inicial-segura',
      rol: 'trabajador',
      modulos: ['inventario'],
    },
  }, response);

  assert.equal(response.statusCode, 503);
  assert.match(response.body.message, /007-seed-user-access-modules\.up\.sql/);
});

test('admin user listing omits password hashes even if a model row contains one', async (t) => {
  t.mock.method(pool, 'query', async () => ({
    rows: [{
      id: 8,
      email: 'nueva@example.com',
      primer_nombre: 'Nueva',
      primer_apellido: 'Cuenta',
      correoRecuperacion: 'personal@example.com',
      rol: 2,
      password: '$2b$12$hash',
      fincas: [],
      cultivos: [],
      modulos: ['inventario'],
      estado_registro: 'ACTIVO',
    }],
  }));
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await getAllUsers({ query: { estado: 'ACTIVO' } }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(Object.hasOwn(response.body.data[0], 'password'), false);
  assert.equal(Object.hasOwn(response.body.data[0], 'contraseña'), false);
  assert.deepEqual(response.body.data[0].modulos, ['inventario']);
  assert.equal(response.body.data[0].correoRecuperacion, 'personal@example.com');
});

test('admin can update a user module assignment', async (t) => {
  const moduleInsert = [];
  t.mock.method(pool, 'query', async (sql, values) => {
    if (/INSERT INTO usuario_modulo \(/.test(sql)) {
      moduleInsert.push(values);
      return { rows: [{ idmodulo: 2 }] };
    }
    if (/UPDATE usuario/.test(sql)) {
      return {
        rows: [{
          id: 8,
          email: 'usuario@example.com',
          primer_nombre: 'Usuario',
          primer_apellido: 'Editado',
          rol: 2,
          estado_registro: 'ACTIVO',
        }],
      };
    }
    if (/SELECT COALESCE\(array_agg\(DISTINCT lower\(btrim\(m\.codigo/.test(sql)) {
      return { rows: [{ modulos: ['inventario'] }] };
    }
    return { rows: [] };
  });
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await updateUserController({
    params: { id: '8' },
    body: {
      nombre: 'Usuario',
      apellidos: 'Editado',
      correo: 'usuario@example.com',
      rol: 'trabajador',
      modulos: ['inventario'],
    },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(moduleInsert[0], ['8', ['inventario']]);
  assert.deepEqual(response.body.data.modulos, ['inventario']);
});

test('admin can set a new password while editing a user', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (sql, values) => {
    queries.push({ sql, values });
    if (/UPDATE usuario/.test(sql)) {
      return {
        rows: [{
          id: 8,
          email: 'valery@example.com',
          primer_nombre: 'Valery',
          primer_apellido: 'Usuario',
          rol: 2,
          estado_registro: 'ACTIVO',
        }],
      };
    }
    if (/SELECT COALESCE\(array_agg/.test(sql)) return { rows: [{ modulos: ['costos'] }] };
    return { rows: [] };
  });

  const response = createResponse();
  await updateUserController({
    params: { id: '8' },
    body: {
      nombre: 'Valery',
      apellidos: 'Usuario',
      correo: 'valery@example.com',
      rol: 'trabajador',
      nuevaContraseña: 'valery999',
    },
  }, response);

  assert.equal(response.statusCode, 200);
  const update = queries.find(({ sql }) => /UPDATE usuario/.test(sql));
  const savedHash = update.values[6];
  assert.match(savedHash, /^\$2[aby]\$/);
  assert.equal(await bcrypt.compare('valery999', savedHash), true);
  assert.equal(JSON.stringify(response.body).includes('valery999'), false);
  assert.equal(JSON.stringify(response.body).includes(savedHash), false);
  const closeSessions = queries.find(({ sql }) => /UPDATE public\.sesiones/.test(sql));
  assert.deepEqual(closeSessions.values, ['8']);
});

test('user edit without a new password keeps the current one and open sessions', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (sql, values) => {
    queries.push({ sql, values });
    if (/UPDATE usuario/.test(sql)) {
      return { rows: [{ id: 8, email: 'valery@example.com', primer_nombre: 'Valery', primer_apellido: 'Usuario', rol: 2 }] };
    }
    if (/SELECT COALESCE\(array_agg/.test(sql)) return { rows: [{ modulos: ['costos'] }] };
    return { rows: [] };
  });

  const response = createResponse();
  await updateUserController({
    params: { id: '8' },
    body: {
      nombre: 'Valery',
      apellidos: 'Usuario',
      correo: 'valery@example.com',
      rol: 'trabajador',
      nuevaContraseña: '',
    },
  }, response);

  assert.equal(response.statusCode, 200);
  const update = queries.find(({ sql }) => /UPDATE usuario/.test(sql));
  assert.equal(update.values[6], null);
  assert.equal(queries.some(({ sql }) => /UPDATE public\.sesiones/.test(sql)), false);
});

test('user edit rejects a new password shorter than 8 characters', async (t) => {
  const queryMock = t.mock.method(pool, 'query', async () => ({ rows: [] }));

  const response = createResponse();
  await updateUserController({
    params: { id: '8' },
    body: {
      nombre: 'Valery',
      apellidos: 'Usuario',
      correo: 'valery@example.com',
      rol: 'trabajador',
      nuevaContraseña: 'corta',
    },
  }, response);

  assert.equal(response.statusCode, 400);
  assert.match(response.body.message, /al menos 8 caracteres/);
  assert.equal(queryMock.mock.callCount(), 0);
});

test('user update returns a clear conflict when the email belongs to another user', async (t) => {
  t.mock.method(pool, 'query', async () => {
    const error = new Error('duplicate key');
    error.code = '23505';
    error.constraint = 'uq_usuario_correo';
    throw error;
  });
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await updateUserController({
    params: { id: '8' },
    body: {
      nombre: 'Usuario',
      apellidos: 'Editado',
      correo: 'repetido@example.com',
      rol: 'trabajador',
      modulos: ['costos', 'inventario'],
    },
  }, response);

  assert.equal(response.statusCode, 409);
  assert.match(response.body.message, /correo ya está asignado/);
});

test('user update explains when a selected module is missing from the catalog', async (t) => {
  t.mock.method(pool, 'query', async (sql) => {
    if (/INSERT INTO usuario_modulo \(/.test(sql)) return { rows: [] };
    if (/UPDATE usuario/.test(sql)) {
      return {
        rows: [{
          id: 8,
          email: 'usuario@example.com',
          primer_nombre: 'Usuario',
          primer_apellido: 'Editado',
          rol: 2,
          estado_registro: 'ACTIVO',
        }],
      };
    }
    return { rows: [] };
  });
  t.mock.method(console, 'error', () => {});

  const response = createResponse();
  await updateUserController({
    params: { id: '8' },
    body: {
      nombre: 'Usuario',
      apellidos: 'Editado',
      correo: 'usuario@example.com',
      rol: 'trabajador',
      modulos: ['inventario'],
    },
  }, response);

  assert.equal(response.statusCode, 503);
  assert.match(response.body.message, /007-seed-user-access-modules\.up\.sql/);
});
