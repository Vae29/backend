import nodemailer from 'nodemailer';
import {
  getActiveEmailTransportSettings,
  getConfiguredEmailTransportSettings,
  emailStatusError,
  recordEmailConfigTest,
  recordEmailConfigVerification,
  recordEmailDeliveryFailure,
  recordEmailDeliverySuccess,
  resolveTestEmailTarget,
  safeEmailErrorLog,
  translateEmailError,
} from './emailConfigService.js';

const smtpTimeoutMs = 15000;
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

async function brevoRequest(path, apiKey, { method = 'GET', body, fetchImpl = fetch } = {}) {
  let response;
  try {
    response = await fetchImpl(`${BREVO_API}${path}`, {
      method,
      headers: {
        'api-key': apiKey,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(smtpTimeoutMs),
    });
  } catch (error) {
    throw Object.assign(new Error(`No se pudo conectar con Brevo: ${error?.name || 'error de red'}`), { code: 'BREVO_NETWORK' });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw classifyBrevoError(response.status, data);
  }
  return data;
}

async function deliverWithBrevo(settings, message, fetchImpl) {
  await brevoRequest('/smtp/email', settings.pass, {
    method: 'POST',
    fetchImpl,
    body: {
      sender: { email: settings.from, name: 'AgroGestión' },
      to: [{ email: message.to }],
      subject: message.subject,
      htmlContent: message.html,
      textContent: message.text,
    },
  });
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
    connectionTimeout: smtpTimeoutMs,
    greetingTimeout: smtpTimeoutMs,
    socketTimeout: smtpTimeoutMs,
  });
}

export async function deliver(settings, message, { fetchImpl } = {}) {
  if (settings.provider === 'brevo') {
    return deliverWithBrevo(settings, message, fetchImpl);
  }
  const transporter = createTransporter(settings);
  return transporter.sendMail({ from: settings.from, ...message });
}

/**
 * Comprueba credenciales sin enviar un correo:
 * - SMTP: conecta y se autentica.
 * - Brevo: valida la clave y que el remitente esté verificado y activo.
 */
export async function verifyEmailSettings(settings, { fetchImpl } = {}) {
  if (settings.provider === 'brevo') {
    const data = await brevoRequest('/senders', settings.pass, { fetchImpl });
    const sender = (data?.senders || []).find(
      (item) => String(item.email || '').toLowerCase() === String(settings.from).toLowerCase(),
    );
    if (!sender || sender.active === false) {
      throw Object.assign(new Error('Remitente no verificado en Brevo'), { code: 'BREVO_SENDER' });
    }
    return true;
  }
  await createTransporter(settings).verify();
  return true;
}

// Verifica la configuración recién guardada y la activa si las credenciales sirven.
export async function verifyStoredEmailConfig() {
  let settings;
  try {
    settings = await getConfiguredEmailTransportSettings();
    await verifyEmailSettings(settings);
    const config = await recordEmailConfigVerification({ success: true });
    return { success: true, config };
  } catch (error) {
    console.error(`[Correo] La verificación de la configuración falló: ${safeEmailErrorLog(error, settings)}`);
    const config = await recordEmailConfigVerification({ success: false, errorMessage: emailStatusError(error) });
    return { success: false, message: translateEmailError(error), config };
  }
}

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
    settings = await getActiveEmailTransportSettings();
    await deliver(settings, {
      to,
      subject: 'Código de recuperación de AgroGestión',
      text: `Tu código de recuperación es: ${code}\n\nEn la pantalla de recuperación, ingresa el correo con el que solicitaste el código. No compartas este código con nadie. Expira en 5 minutos.`,
      html: resetEmailHtml(code),
    });
    await recordEmailDeliverySuccess(settings.source);
    return true;
  } catch (error) {
    const safeMessage = emailStatusError(error);
    console.error(`[Correo] Falló el envío del código de recuperación: ${safeEmailErrorLog(error, settings)}`);
    if (settings?.source === 'database') {
      await recordEmailDeliveryFailure(safeMessage);
    }
    return false;
  }
}

const TEST_MESSAGE = {
  subject: 'Prueba de configuración de correo - AgroGestión',
  text: 'Este es un correo de prueba de AgroGestión. Si lo recibes, los códigos de recuperación de contraseña también llegarán.',
  html: '<p>Este es un correo de prueba de AgroGestión.</p><p>Si lo recibes, los códigos de recuperación de contraseña también llegarán.</p>',
};

const testSuccessMessage = (to) =>
  `Correo de prueba enviado a ${to}. Si no aparece en unos minutos, revisa la carpeta de correo no deseado o spam.`;

// Prueba con las variables del servidor (Render): no hay fila que actualizar.
async function sendEnvironmentTestEmail(settings, to) {
  try {
    const info = await deliver(settings, { to, ...TEST_MESSAGE });
    if (wasRecipientAcceptedBySmtp(info.accepted, to)) {
      return { success: true, statusCode: 200, message: testSuccessMessage(to) };
    }
    return { success: false, statusCode: 502, message: 'El servidor de correo no confirmó la aceptación del destinatario.' };
  } catch (error) {
    console.error(`[Correo] Falló la prueba de envío (variables del servidor): ${safeEmailErrorLog(error, settings)}`);
    return { success: false, statusCode: 502, message: translateEmailError(error) };
  }
}

export async function sendConfiguredTestEmail({ to, userId, ip }) {
  let settings;
  let success = false;
  let errorMessage = null;
  let storedErrorMessage = null;
  let statusCode = 502;

  let target;
  try {
    target = await resolveTestEmailTarget();
  } catch (error) {
    if (error.code === 'NO_CONFIG') {
      return { success: false, statusCode: 400, message: 'Todavía no hay un correo configurado para enviar los códigos.' };
    }
    return { success: false, statusCode: 503, message: error.message };
  }
  if (target.kind === 'environment') {
    return sendEnvironmentTestEmail(target.settings, to);
  }

  try {
    settings = await getConfiguredEmailTransportSettings();
  } catch (error) {
    if (error.name === 'EmailConfigStorageUnavailableError') {
      return { success: false, statusCode: 503, message: error.message };
    }
    if (error.message === 'Guarda una configuración de correo antes de probarla.') {
      return { success: false, statusCode: 400, message: error.message };
    }
    errorMessage = error.name === 'EmailConfigDecryptionError'
      ? error.message
      : translateEmailError(error);
    storedErrorMessage = errorMessage;
    console.error(`[Correo] Falló la prueba de envío: ${safeEmailErrorLog(error, settings)}`);
  }

  if (settings) {
    try {
      const deliveryInfo = await deliver(settings, { to, ...TEST_MESSAGE });
      if (wasRecipientAcceptedBySmtp(deliveryInfo.accepted, to)) {
        success = true;
        statusCode = 200;
      } else {
        errorMessage = 'El servidor de correo no confirmó la aceptación del destinatario.';
        storedErrorMessage = errorMessage;
      }
    } catch (error) {
      errorMessage = translateEmailError(error);
      storedErrorMessage = emailStatusError(error);
      console.error(`[Correo] Falló la prueba de envío: ${safeEmailErrorLog(error, settings)}`);
    }
  }

  try {
    await recordEmailConfigTest({
      success,
      errorMessage: storedErrorMessage || errorMessage,
      userId,
      ip,
    });
  } catch (error) {
    console.error(`[Correo] No se pudo guardar el resultado de la prueba: ${safeEmailErrorLog(error)}`);
    return {
      success: false,
      statusCode: error.name === 'EmailConfigStorageUnavailableError' ? 503 : 500,
      message: 'No se pudo guardar el resultado de la prueba de correo.',
    };
  }

  return {
    success,
    statusCode,
    message: success ? testSuccessMessage(to) : errorMessage,
  };
}
