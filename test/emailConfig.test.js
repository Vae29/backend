import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import test from 'node:test';
import emailConfigRoutes from '../routes/emailConfig.js';
import { JWT_CONFIG } from '../config/jwt.js';
import {
  getAdminEmailConfig,
  getEnvironmentMailSettings,
  safeEmailErrorLog,
  translateEmailError,
} from '../utils/emailConfigService.js';
import { classifyBrevoError, deliver, sendTestEmail } from '../utils/emailSender.js';

const MAIL_VARS = ['BREVO_API_KEY', 'BREVO_SENDER', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];

// Deja solo las variables de correo indicadas y las restaura al terminar la prueba.
function useMailEnv(t, values) {
  const previous = Object.fromEntries(MAIL_VARS.map((name) => [name, process.env[name]]));
  MAIL_VARS.forEach((name) => delete process.env[name]);
  Object.assign(process.env, values);
  t.after(() => {
    for (const name of MAIL_VARS) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  });
}

const brevoSettings = {
  provider: 'brevo',
  host: 'api.brevo.com',
  port: 443,
  secure: true,
  user: 'remitente@gmail.com',
  pass: 'xkeysib-clave-de-prueba',
  from: 'remitente@gmail.com',
};

test('Brevo por variables de entorno tiene prioridad sobre SMTP', () => {
  const settings = getEnvironmentMailSettings({
    BREVO_API_KEY: 'xkeysib-1',
    BREVO_SENDER: 'a@gmail.com',
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_USER: 'b@gmail.com',
    SMTP_PASS: 'x',
  });
  assert.equal(settings.provider, 'brevo');
  assert.equal(settings.from, 'a@gmail.com');
  assert.equal(settings.pass, 'xkeysib-1');
  assert.equal(getEnvironmentMailSettings({ BREVO_API_KEY: 'xkeysib-1' }), null);
});

test('SMTP por variables de entorno sigue disponible', () => {
  assert.deepEqual(
    getEnvironmentMailSettings({
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '465',
      SMTP_USER: 'admin@example.com',
      SMTP_PASS: 'application-password',
    }),
    {
      provider: 'smtp',
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      user: 'admin@example.com',
      pass: 'application-password',
      from: 'admin@example.com',
    },
  );
  assert.equal(getEnvironmentMailSettings({ SMTP_USER: 'admin@example.com' }), null);
});

test('estado para el panel: funcionando o sin configurar, sin exponer la clave', () => {
  const ok = getAdminEmailConfig({ BREVO_API_KEY: 'xkeysib-1', BREVO_SENDER: 'sistema@gmail.com' });
  assert.deepEqual(ok, { estado: 'ok', remitenteActivo: 'sistema@gmail.com' });
  assert.equal(JSON.stringify(ok).includes('xkeysib'), false);
  assert.deepEqual(getAdminEmailConfig({}), { estado: 'none', remitenteActivo: null });
});

test('envío por Brevo usa la API HTTPS con la clave en la cabecera', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 201, json: async () => ({ messageId: '<1@brevo>' }) };
  };
  const info = await deliver(brevoSettings, { to: 'usuario@gmail.com', subject: 'Código', text: '123', html: '<b>123</b>' }, { fetchImpl });

  assert.deepEqual(info.accepted, ['usuario@gmail.com']);
  assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['api-key'], 'xkeysib-clave-de-prueba');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.sender, { email: 'remitente@gmail.com', name: 'AgroGestión' });
  assert.deepEqual(body.to, [{ email: 'usuario@gmail.com' }]);
});

test('correo de prueba con la configuración del servidor', async (t) => {
  useMailEnv(t, { BREVO_API_KEY: 'xkeysib-servidor', BREVO_SENDER: 'sistema@gmail.com' });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 201, json: async () => ({ messageId: '1' }) };
  });

  const result = await sendTestEmail('duena@gmail.com');
  assert.equal(result.success, true);
  assert.equal(result.statusCode, 200);
  assert.equal(sent[0].body.sender.email, 'sistema@gmail.com');
  assert.deepEqual(sent[0].body.to, [{ email: 'duena@gmail.com' }]);
});

test('correo de prueba: errores de Brevo y falta de configuración en lenguaje simple', async (t) => {
  useMailEnv(t, { BREVO_API_KEY: 'xkeysib-mala', BREVO_SENDER: 'sistema@gmail.com' });
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: false, status: 401, json: async () => ({ code: 'unauthorized', message: 'Key not found' }),
  }));
  const bad = await sendTestEmail('duena@gmail.com');
  assert.equal(bad.success, false);
  assert.match(bad.message, /Brevo rechazó la clave API/);

  MAIL_VARS.forEach((name) => delete process.env[name]);
  const none = await sendTestEmail('duena@gmail.com');
  assert.equal(none.statusCode, 400);
  assert.match(none.message, /Todavía no hay un correo configurado/);
});

test('errores de Brevo y SMTP se traducen y los registros ocultan credenciales', () => {
  assert.equal(classifyBrevoError(401, { message: 'Key not found' }).code, 'BREVO_AUTH');
  assert.equal(classifyBrevoError(401, { message: 'We have detected you are using an unrecognised IP address 1.2.3.4' }).code, 'BREVO_IP');
  assert.equal(classifyBrevoError(400, { message: 'Sender is not valid' }).code, 'BREVO_SENDER');
  assert.equal(classifyBrevoError(500, {}).code, 'BREVO_HTTP_500');

  assert.match(translateEmailError({ code: 'BREVO_IP' }), /IPs autorizadas/);
  assert.match(translateEmailError({ code: 'BREVO_SENDER' }), /no está verificado/);
  assert.equal(translateEmailError({ code: 'EAUTH' }), 'Gmail rechazó la contraseña; usa una contraseña de aplicación');
  assert.match(translateEmailError({ code: 'ETIMEDOUT' }), /Render bloquea SMTP/);

  assert.equal(
    safeEmailErrorLog(
      new Error('Rejected password app-secret for smtp-user@example.com'),
      { pass: 'app-secret', user: 'smtp-user@example.com' },
    ).includes('app-secret'),
    false,
  );
});

test('las rutas del correo rechazan a usuarios que no son administradores', async (t) => {
  const app = express();
  app.use(express.json());
  app.use('/admin', emailConfigRoutes);
  const server = app.listen(0);
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  await new Promise((resolve) => server.once('listening', resolve));

  const token = jwt.sign({ id: 9, email: 'worker@example.com', role: 'worker' }, JWT_CONFIG.ACCESS_TOKEN_SECRET);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const responses = await Promise.all([
    fetch(`${baseUrl}/admin/config-correo`, { headers: { Authorization: `Bearer ${token}` } }),
    fetch(`${baseUrl}/admin/config-correo/probar`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }),
    // El guardado desde el panel ya no existe.
    fetch(`${baseUrl}/admin/config-correo`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}',
    }),
  ]);
  assert.deepEqual(responses.map((r) => r.status), [403, 403, 404]);
});
