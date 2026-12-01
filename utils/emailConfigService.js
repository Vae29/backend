/**
 * Configuración del correo saliente (códigos de recuperación de contraseña).
 *
 * Se configura SOLO con variables de entorno del servidor (Render → Environment):
 * - Brevo (recomendado; Render gratuito bloquea SMTP): BREVO_API_KEY + BREVO_SENDER.
 * - SMTP (planes pagos o local): SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM.
 * Si están ambas, se usa Brevo.
 */

const DEFAULT_SMTP_PORT = 465;
export const BREVO_HOST = 'api.brevo.com';

let missingMailConfigWarned = false;

export function getEnvironmentMailSettings(environment = process.env) {
  const brevoKey = environment.BREVO_API_KEY?.trim();
  const brevoSender = (environment.BREVO_SENDER || environment.SMTP_FROM || '').trim();
  if (brevoKey && brevoSender) {
    return {
      provider: 'brevo',
      host: BREVO_HOST,
      port: 443,
      secure: true,
      user: brevoSender,
      pass: brevoKey,
      from: brevoSender,
    };
  }

  const host = environment.SMTP_HOST?.trim();
  const user = environment.SMTP_USER?.trim();
  const from = (environment.SMTP_FROM || environment.SMTP_USER || '').trim();
  const pass = environment.SMTP_PASS;
  const rawPort = environment.SMTP_PORT;
  const port = rawPort ? Number(rawPort) : DEFAULT_SMTP_PORT;

  if (!host || !user || !from || !pass || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return { provider: 'smtp', host, port, secure: port === 465, user, pass, from };
}

function warnMissingConfig() {
  if (!missingMailConfigWarned) {
    console.warn('[Correo] No hay correo configurado para la recuperación de contraseña. Define BREVO_API_KEY y BREVO_SENDER en el servidor.');
    missingMailConfigWarned = true;
  }
}

// Estado en lenguaje simple para la tarjeta del panel (sin datos sensibles).
export function getAdminEmailConfig(environment = process.env) {
  const settings = getEnvironmentMailSettings(environment);
  if (!settings) {
    return { estado: 'none', remitenteActivo: null };
  }
  return { estado: 'ok', remitenteActivo: settings.from };
}

export function isPasswordResetEmailAvailable() {
  const available = Boolean(getEnvironmentMailSettings());
  if (!available) warnMissingConfig();
  return available;
}

export function getActiveEmailTransportSettings() {
  const settings = getEnvironmentMailSettings();
  if (settings) return settings;
  warnMissingConfig();
  throw Object.assign(new Error('No hay un correo configurado.'), { code: 'NO_CONFIG' });
}

/* =========================
   Mensajes de error
   ========================= */

const SMTP_NETWORK_CODES = ['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH'];

export function translateEmailError(error) {
  const code = String(error?.code || '').toUpperCase();
  const detail = String(error?.brevoMessage || error?.message || '');

  if (code === 'NO_CONFIG') {
    return 'Todavía no hay un correo configurado para enviar los códigos.';
  }
  if (code === 'BREVO_IP') {
    return 'Brevo bloqueó la IP del servidor. En Brevo entra a Seguridad → IPs autorizadas y desactiva el bloqueo de IPs desconocidas.';
  }
  if (code === 'BREVO_AUTH') {
    return 'Brevo rechazó la clave API (BREVO_API_KEY). Revisa que esté completa (empieza por "xkeysib-").';
  }
  if (code === 'BREVO_SENDER') {
    return 'El remitente (BREVO_SENDER) no está verificado en Brevo. Verifícalo en Brevo → Remitentes.';
  }
  if (code === 'BREVO_NETWORK') {
    return 'No se pudo conectar con Brevo. Inténtalo de nuevo en unos minutos.';
  }
  if (code.startsWith('BREVO_HTTP')) {
    return `Brevo no aceptó el envío${detail ? `: ${detail.slice(0, 160)}` : '.'}`;
  }

  const response = String(error?.response || '');
  const responseCode = Number(error?.responseCode || response.match(/\b\d{3}\b/)?.[0]);
  if (code === 'EAUTH' || responseCode === 535 || responseCode === 534) {
    return 'Gmail rechazó la contraseña; usa una contraseña de aplicación';
  }
  if (SMTP_NETWORK_CODES.includes(code)) {
    return 'No se pudo conectar con el servidor de correo. Si el backend está en el plan gratuito de Render, '
      + 'Render bloquea SMTP (puertos 25, 465 y 587): usa Brevo (BREVO_API_KEY y BREVO_SENDER).';
  }
  return 'No se pudo enviar el correo. Revisa la configuración e inténtalo de nuevo.';
}

export function safeEmailErrorLog(error, settings) {
  const code = String(error?.code || 'ERROR').replace(/[^A-Z0-9_-]/gi, '').slice(0, 40);
  let detail = [error?.message, error?.response].filter(Boolean).map(String).join(' ');
  const credentials = [
    settings?.pass,
    settings?.pass?.replace(/\s/g, ''),
    settings?.user,
  ];
  for (const secret of credentials) {
    if (secret) {
      detail = detail.replace(new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[redactado]');
    }
  }
  detail = detail.slice(0, 400);
  return `${code}: ${detail || translateEmailError(error)}`;
}
