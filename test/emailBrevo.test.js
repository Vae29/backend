import assert from 'node:assert/strict';
import test from 'node:test';
import { validateConfig } from '../controllers/emailConfigController.js';
import pool from '../config/db.js';
import {
  deriveKeyFromSecrets,
  getEnvironmentMailSettings,
  summarizeEmailStatus,
  translateEmailError,
} from '../utils/emailConfigService.js';
import { classifyBrevoError, deliver, sendConfiguredTestEmail, verifyEmailSettings } from '../utils/emailSender.js';

const brevoSettings = {
  provider: 'brevo',
  host: 'api.brevo.com',
  port: 443,
  secure: true,
  user: 'remitente@gmail.com',
  pass: 'xkeysib-clave-de-prueba',
  from: 'remitente@gmail.com',
};

function fakeFetch(responses) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      json: async () => next.body,
    };
  };
  return { impl, calls };
}

test('la clave de cifrado derivada es estable y depende de los secretos', () => {
  const a = deriveKeyFromSecrets('acceso', 'refresco');
  const b = deriveKeyFromSecrets('acceso', 'refresco');
  const c = deriveKeyFromSecrets('otro', 'refresco');
  assert.equal(a.length, 32);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('Brevo por variables de entorno tiene prioridad como respaldo', () => {
  const settings = getEnvironmentMailSettings({ BREVO_API_KEY: 'xkeysib-1', BREVO_SENDER: 'a@gmail.com' });
  assert.equal(settings.provider, 'brevo');
  assert.equal(settings.from, 'a@gmail.com');
  assert.equal(settings.pass, 'xkeysib-1');
  assert.equal(getEnvironmentMailSettings({ BREVO_API_KEY: 'xkeysib-1' }), null);
});

test('validación: Brevo completa host y puerto y exige una clave API con formato correcto', () => {
  const ok = validateConfig({ proveedor: 'brevo', remitente: 'a@gmail.com', password: 'xkeysib-abc' });
  assert.deepEqual(ok.config, {
    proveedor: 'brevo', remitente: 'a@gmail.com', host: 'api.brevo.com', usuario: 'a@gmail.com', puerto: 443, secure: true, password: 'xkeysib-abc',
  });
  assert.match(validateConfig({ proveedor: 'brevo', remitente: 'a@gmail.com', password: 'abcd efgh ijkl mnop' }).error, /xkeysib-/);
  // Sin clave nueva se permite (conserva la guardada).
  assert.equal(validateConfig({ proveedor: 'brevo', remitente: 'a@gmail.com', password: '' }).config.password, '');
  // SMTP sigue igual y usa el remitente como usuario.
  const smtp = validateConfig({ proveedor: 'smtp', remitente: 'a@gmail.com', host: 'smtp.gmail.com', puerto: 465, secure: true, password: 'x' });
  assert.equal(smtp.config.usuario, 'a@gmail.com');
  assert.equal(validateConfig({ remitente: 'no-es-correo' }).error, 'Ingresa un correo remitente válido.');
});

test('envío por Brevo usa la API HTTPS con la clave en la cabecera', async () => {
  const { impl, calls } = fakeFetch([{ status: 201, body: { messageId: '<1@brevo>' } }]);
  const info = await deliver(brevoSettings, { to: 'usuario@gmail.com', subject: 'Código', text: '123', html: '<b>123</b>' }, { fetchImpl: impl });

  assert.deepEqual(info.accepted, ['usuario@gmail.com']);
  assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['api-key'], 'xkeysib-clave-de-prueba');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.sender, { email: 'remitente@gmail.com', name: 'AgroGestión' });
  assert.deepEqual(body.to, [{ email: 'usuario@gmail.com' }]);
  assert.equal(body.htmlContent, '<b>123</b>');
});

test('verificación de Brevo exige que el remitente esté verificado y activo', async () => {
  const ok = fakeFetch([{ status: 200, body: { senders: [{ email: 'Remitente@gmail.com', active: true }] } }]);
  assert.equal(await verifyEmailSettings(brevoSettings, { fetchImpl: ok.impl }), true);
  assert.equal(ok.calls[0].url, 'https://api.brevo.com/v3/senders');

  const missing = fakeFetch([{ status: 200, body: { senders: [{ email: 'otro@gmail.com', active: true }] } }]);
  await assert.rejects(verifyEmailSettings(brevoSettings, { fetchImpl: missing.impl }), { code: 'BREVO_SENDER' });

  const inactive = fakeFetch([{ status: 200, body: { senders: [{ email: 'remitente@gmail.com', active: false }] } }]);
  await assert.rejects(verifyEmailSettings(brevoSettings, { fetchImpl: inactive.impl }), { code: 'BREVO_SENDER' });

  const badKey = fakeFetch([{ status: 401, body: { code: 'unauthorized', message: 'Key not found' } }]);
  await assert.rejects(verifyEmailSettings(brevoSettings, { fetchImpl: badKey.impl }), { code: 'BREVO_AUTH' });
});

test('estado simple para el panel: funcionando, con error o sin configurar', () => {
  assert.deepEqual(
    summarizeEmailStatus({ fuente: 'database', activo: true, remitente: 'a@gmail.com', respaldo: null }),
    { estado: 'ok', remitenteActivo: 'a@gmail.com', fuenteActiva: 'database' },
  );
  // Configuración guardada con error, pero el servidor tiene respaldo: sigue funcionando.
  assert.deepEqual(
    summarizeEmailStatus({ fuente: 'database', activo: false, ultimo_error: 'x', respaldo: { from: 'sis@gmail.com' } }),
    { estado: 'ok', remitenteActivo: 'sis@gmail.com', fuenteActiva: 'environment' },
  );
  assert.equal(summarizeEmailStatus({ fuente: 'database', activo: false, ultimo_error: 'x', respaldo: null }).estado, 'error');
  assert.equal(summarizeEmailStatus({ fuente: 'none', activo: false, respaldo: null }).estado, 'none');
});

test('el correo de prueba usa las variables del servidor cuando no hay configuración guardada', async (t) => {
  const previous = { key: process.env.BREVO_API_KEY, sender: process.env.BREVO_SENDER };
  process.env.BREVO_API_KEY = 'xkeysib-servidor';
  process.env.BREVO_SENDER = 'sistema@gmail.com';
  t.after(() => {
    if (previous.key === undefined) delete process.env.BREVO_API_KEY; else process.env.BREVO_API_KEY = previous.key;
    if (previous.sender === undefined) delete process.env.BREVO_SENDER; else process.env.BREVO_SENDER = previous.sender;
  });
  t.mock.method(pool, 'query', async () => ({ rows: [] }));
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 201, json: async () => ({ messageId: '1' }) };
  });

  const result = await sendConfiguredTestEmail({ to: 'duena@gmail.com', userId: 1, ip: null });
  assert.equal(result.success, true);
  assert.equal(result.statusCode, 200);
  assert.equal(sent[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(sent[0].body.sender.email, 'sistema@gmail.com');
  assert.deepEqual(sent[0].body.to, [{ email: 'duena@gmail.com' }]);
});

test('sin ninguna configuración, la prueba responde en lenguaje simple', async (t) => {
  const keys = ['BREVO_API_KEY', 'BREVO_SENDER', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
  const previous = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  keys.forEach((k) => delete process.env[k]);
  t.after(() => keys.forEach((k) => { if (previous[k] !== undefined) process.env[k] = previous[k]; }));
  t.mock.method(pool, 'query', async () => ({ rows: [] }));

  const result = await sendConfiguredTestEmail({ to: 'duena@gmail.com', userId: 1, ip: null });
  assert.equal(result.success, false);
  assert.equal(result.statusCode, 400);
  assert.match(result.message, /Todavía no hay un correo configurado/);
});

test('errores de Brevo se traducen a mensajes accionables', () => {
  assert.equal(classifyBrevoError(401, { message: 'Key not found' }).code, 'BREVO_AUTH');
  assert.equal(classifyBrevoError(401, { message: 'We have detected you are using an unrecognised IP address 1.2.3.4' }).code, 'BREVO_IP');
  assert.equal(classifyBrevoError(400, { message: 'Sender is not valid' }).code, 'BREVO_SENDER');
  assert.equal(classifyBrevoError(500, {}).code, 'BREVO_HTTP_500');

  assert.match(translateEmailError({ code: 'BREVO_IP' }), /IPs autorizadas/);
  assert.match(translateEmailError({ code: 'BREVO_AUTH' }), /clave API/);
  assert.match(translateEmailError({ code: 'BREVO_SENDER' }), /no está verificado/);
  assert.match(translateEmailError({ code: 'NO_CONFIG' }), /Configuración/);
});
