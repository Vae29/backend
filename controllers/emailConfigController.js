import { getAdminEmailConfig } from '../utils/emailConfigService.js';
import { sendTestEmail } from '../utils/emailSender.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Estado del correo de recuperación (configurado en el servidor) para el panel.
export function getEmailConfig(req, res) {
  return res.json({ success: true, data: getAdminEmailConfig() });
}

// Envía un correo de prueba a la cuenta administradora con sesión iniciada.
export async function testEmailConfig(req, res) {
  const email = req.user?.email;
  if (typeof email !== 'string' || !EMAIL_REGEX.test(email)) {
    return res.status(400).json({
      success: false,
      message: 'Tu cuenta no tiene un correo válido para recibir la prueba.',
    });
  }

  const result = await sendTestEmail(email);
  return res.status(result.statusCode).json({ success: result.success, message: result.message });
}
