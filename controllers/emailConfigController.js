import {
  BREVO_HOST,
  EMAIL_PROVIDERS,
  EmailConfigDecryptionError,
  EmailConfigStorageUnavailableError,
  getAdminEmailConfig,
  safeEmailErrorLog,
  saveAdminEmailConfig,
} from '../utils/emailConfigService.js';
import { sendConfiguredTestEmail, verifyStoredEmailConfig } from '../utils/emailSender.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getActor(req) {
  return {
    userId: Number(req.user?.id),
    ip: req.ip || req.socket.remoteAddress || null,
  };
}

export function validateConfig(body) {
  const proveedor = EMAIL_PROVIDERS.includes(body?.proveedor) ? body.proveedor : 'smtp';
  const remitente = typeof body?.remitente === 'string' ? body.remitente.trim() : '';
  const password = typeof body?.password === 'string' ? body.password.replace(/\s/g, '') : '';

  if (!EMAIL_REGEX.test(remitente)) {
    return { error: 'Ingresa un correo remitente válido.' };
  }
  if (password.length > 512) {
    return { error: 'La contraseña o clave no es válida.' };
  }

  if (proveedor === 'brevo') {
    if (password && !/^xkeysib-/i.test(password)) {
      return { error: 'La clave API de Brevo empieza por "xkeysib-". Revisa que copiaste la clave API (no la clave SMTP).' };
    }
    return {
      config: { proveedor, remitente, host: BREVO_HOST, usuario: remitente, puerto: 443, secure: true, password },
    };
  }

  const host = typeof body?.host === 'string' ? body.host.trim() : '';
  const usuario = typeof body?.usuario === 'string' && body.usuario.trim() ? body.usuario.trim() : remitente;
  const puerto = Number(body?.puerto);
  const secure = body?.secure;

  if (!host || host.length > 253 || /[\s/\\]/.test(host)) {
    return { error: 'Ingresa un servidor SMTP válido.' };
  }
  if (!EMAIL_REGEX.test(usuario)) {
    return { error: 'Ingresa un usuario de correo válido.' };
  }
  if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65535) {
    return { error: 'El puerto SMTP debe estar entre 1 y 65535.' };
  }
  if (typeof secure !== 'boolean') {
    return { error: 'Indica si el servidor SMTP usa conexión segura.' };
  }
  return { config: { proveedor, remitente, host, usuario, puerto, secure, password } };
}

export async function getEmailConfig(req, res) {
  try {
    const config = await getAdminEmailConfig();
    return res.json({ success: true, data: config });
  } catch (error) {
    console.error(`[Correo] No se pudo consultar la configuración administrativa: ${safeEmailErrorLog(error)}`);
    return res.status(500).json({
      success: false,
      message: 'No se pudo consultar la configuración de correo.',
    });
  }
}

export async function putEmailConfig(req, res) {
  const validation = validateConfig(req.body);
  if (validation.error) {
    return res.status(400).json({ success: false, message: validation.error });
  }

  const actor = getActor(req);
  if (!Number.isInteger(actor.userId) || actor.userId <= 0) {
    return res.status(401).json({ success: false, message: 'Tu sesión no es válida. Vuelve a iniciar sesión.' });
  }

  try {
    await saveAdminEmailConfig(validation.config, actor);
  } catch (error) {
    if (error instanceof EmailConfigStorageUnavailableError) {
      return res.status(503).json({ success: false, message: error.message });
    }
    if (error instanceof EmailConfigDecryptionError) {
      return res.status(400).json({
        success: false,
        message: 'La contraseña guardada no se puede descifrar. Escríbela de nuevo y guarda.',
      });
    }
    if (/^Ingresa (una contraseña|la clave API)/.test(error.message)) {
      return res.status(400).json({ success: false, message: error.message });
    }
    // Se registra la causa real (sin credenciales) para poder diagnosticar en los logs del servidor.
    console.error(`[Correo] No se pudo guardar la configuración administrativa: ${safeEmailErrorLog(error, validation.config && { pass: validation.config.password })}`);
    return res.status(500).json({
      success: false,
      message: 'No se pudo guardar la configuración de correo. Revisa los registros del servidor.',
    });
  }

  // Se comprueban las credenciales enseguida; si sirven, la configuración queda activa.
  const verification = await verifyStoredEmailConfig();
  if (verification.success) {
    return res.json({
      success: true,
      message: 'Configuración guardada y verificada. Ya se pueden enviar los códigos de recuperación. Puedes enviar un correo de prueba para confirmarlo.',
      data: verification.config,
    });
  }
  return res.status(422).json({
    success: false,
    message: `La configuración se guardó, pero no se pudo verificar: ${verification.message}`,
    data: verification.config,
  });
}

export async function testEmailConfig(req, res) {
  const email = req.user?.email;
  if (typeof email !== 'string' || !EMAIL_REGEX.test(email)) {
    return res.status(400).json({
      success: false,
      message: 'La cuenta administradora no tiene un correo válido para la prueba.',
    });
  }

  const result = await sendConfiguredTestEmail({
    to: email,
    ...getActor(req),
  });
  return res.status(result.statusCode).json({
    success: result.success,
    message: result.message,
    data: result.success ? result.data : undefined,
  });
}
