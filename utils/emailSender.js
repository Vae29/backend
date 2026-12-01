import nodemailer from 'nodemailer';
import {
  getActiveEmailTransportSettings,
  safeEmailErrorLog,
  translateEmailError,
} from './emailConfigService.js';

const timeoutMs = 15000;
const BREVO_API = 'https://api.brevo.com/v3';

export function wasRecipientAcceptedBySmtp(acceptedRecipients, recipient) {
  const expectedRecipient = String(recipient || '').trim().replace(/^<|>$/g, '').toLowerCase();
  return Array.isArray(acceptedRecipients) && acceptedRecipients.some(
    (acceptedRecipient) =>
      String(acceptedRecipient).trim().replace(/^<|>$/g, '').toLowerCase() === expectedRecipient
  );
}

/* =========================
   Brevo (API HTTPS, puerto 443)
   ========================= */

/**
 * Convierte la respuesta de error de Brevo en un código propio
 * (BREVO_AUTH, BREVO_IP, BREVO_SENDER, BREVO_HTTP_xxx).
 */
export function classifyBrevoError(status, body = {}) {
  const message = String(body?.message || '');
  let code = `BREVO_HTTP_${status}`;
  if (/ip address|unrecognised ip|unrecognized ip|authorised ip|authorized ip/i.test(message)) code = 'BREVO_IP';
  else if (status === 401 || status === 403) code = 'BREVO_AUTH';
  else if (/sender/i.test(message)) code = 'BREVO_SENDER';
  return Object.assign(new Error(message || `Brevo respondió ${status}`), {
    code,
    responseCode: status,
    brevoMessage: message,
  });
}

async function deliverWithBrevo(settings, message, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(`${BREVO_API}/smtp/email`, {
      method: 'POST',
      headers: {
        'api-key': settings.pass,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sender: { email: settings.from, name: 'AgroGestión' },
        to: [{ email: message.to }],
        subject: message.subject,
        htmlContent: message.html,
        textContent: message.text,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw Object.assign(new Error(`No se pudo conectar con Brevo: ${error?.name || 'error de red'}`), { code: 'BREVO_NETWORK' });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw classifyBrevoError(response.status, data);
  }
  // Misma forma que nodemailer para reutilizar la validación de destinatario.
  return { accepted: [message.to] };
}

/* =========================
   SMTP (nodemailer)
   ========================= */

function createTransporter(settings) {
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    auth: {
      user: settings.user,
      pass: settings.pass,
    },
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
  });
}

export async function deliver(settings, message, { fetchImpl } = {}) {
  if (settings.provider === 'brevo') {
    return deliverWithBrevo(settings, message, fetchImpl);
  }
  return createTransporter(settings).sendMail({ from: settings.from, ...message });
}

/* =========================
   Correos del sistema
   ========================= */

const resetEmailHtml = (code) => `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#2d3b31">
    <h2 style="color:#2d5a3d;margin:0 0 12px">Recuperación de contraseña</h2>
    <p>Usa este código en AgroGestión para crear una contraseña nueva:</p>
    <p style="font-size:30px;font-weight:700;letter-spacing:6px;background:#f1f6ef;border-radius:10px;padding:14px;text-align:center;margin:16px 0">${code}</p>
    <p>En la pantalla de recuperación, ingresa el correo con el que solicitaste el código. El código expira en <strong>5 minutos</strong>.</p>
    <p style="color:#777;font-size:13px">Si no solicitaste este cambio, ignora este mensaje. No compartas este código con nadie.</p>
  </div>`;

export async function sendResetCodeEmail(to, code) {
  let settings;
  try {
    settings = getActiveEmailTransportSettings();
    await deliver(settings, {
      to,
      subject: 'Código de recuperación de AgroGestión',
      text: `Tu código de recuperación es: ${code}\n\nEn la pantalla de recuperación, ingresa el correo con el que solicitaste el código. No compartas este código con nadie. Expira en 5 minutos.`,
      html: resetEmailHtml(code),
    });
    return true;
  } catch (error) {
    console.error(`[Correo] Falló el envío del código de recuperación: ${safeEmailErrorLog(error, settings)}`);
    return false;
  }
}

const TEST_MESSAGE = {
  subject: 'Prueba de correo - AgroGestión',
  text: 'Este es un correo de prueba de AgroGestión. Si lo recibes, los códigos de recuperación de contraseña también llegarán.',
  html: '<p>Este es un correo de prueba de AgroGestión.</p><p>Si lo recibes, los códigos de recuperación de contraseña también llegarán.</p>',
};

export async function sendTestEmail(to) {
  let settings;
  try {
    settings = getActiveEmailTransportSettings();
  } catch (error) {
    return { success: false, statusCode: 400, message: translateEmailError(error) };
  }

  try {
    const info = await deliver(settings, { to, ...TEST_MESSAGE });
    if (!wasRecipientAcceptedBySmtp(info.accepted, to)) {
      return { success: false, statusCode: 502, message: 'El servidor de correo no confirmó la aceptación del destinatario.' };
    }
    return {
      success: true,
      statusCode: 200,
      message: `Correo de prueba enviado a ${to}. Si no aparece en unos minutos, revisa la carpeta de correo no deseado o spam.`,
    };
  } catch (error) {
    console.error(`[Correo] Falló la prueba de envío: ${safeEmailErrorLog(error, settings)}`);
    return { success: false, statusCode: 502, message: translateEmailError(error) };
  }
}
