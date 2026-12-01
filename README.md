# Correo para recuperación de contraseña

La recuperación de contraseña envía un código de seis dígitos al correo del
usuario. El envío **se configura solo en el servidor**, con variables de entorno
(en Render: servicio del backend → **Environment**). No hay formulario en el panel
ni se guarda nada en la base de datos.

## Configuración recomendada: Brevo

**Render (plan gratuito) bloquea el correo SMTP** (puertos 25, 465 y 587), así que
Gmail por SMTP no puede enviar desde allí. Brevo envía por su API HTTPS
(puerto 443) y su plan gratuito permite 300 correos al día.

1. Crea un Gmail exclusivo del sistema (por ejemplo `agrogestion.finca@gmail.com`).
2. Crea una cuenta en <https://www.brevo.com> y, en **Remitentes**, agrega ese
   correo y confírmalo con el enlace que llega.
3. En **SMTP y API → Claves API**, genera una clave (empieza por `xkeysib-`).
4. En Render agrega `BREVO_API_KEY` (la clave) y `BREVO_SENDER` (el correo).
5. Si el envío falla con un aviso de IP bloqueada: en Brevo, **Seguridad → IPs
   autorizadas**, desactiva el bloqueo de IPs desconocidas.

## Variables de entorno

Si están definidas las de Brevo, tienen prioridad sobre las de SMTP.

| Variable | Valor |
| --- | --- |
| `BREVO_API_KEY` | Clave API de Brevo (`xkeysib-…`) |
| `BREVO_SENDER` | Remitente verificado en Brevo (si se omite, usa `SMTP_FROM`) |
| `SMTP_HOST` | `smtp.gmail.com` (solo plan pago de Render o en local) |
| `SMTP_PORT` | `465` |
| `SMTP_USER` | Dirección Gmail completa |
| `SMTP_PASS` | Contraseña de aplicación de Google (no la contraseña normal) |
| `SMTP_FROM` | Dirección remitente (si se omite, usa `SMTP_USER`) |

No compartas estas claves ni las subas al repositorio.

## Lo que ve la administradora

En **Configuración → Recuperación de contraseña** el panel muestra solo:

- **Funcionando** (y desde qué correo se envían los códigos) o
  **Sin configurar / No está funcionando → comunícate con soporte técnico**.
- Un botón **Enviarme un correo de prueba**, que llega al correo de la cuenta con
  sesión iniciada.

Endpoints (solo administradores):

- `GET /admin/config-correo`: estado (`ok` o `none`) y remitente en uso.
- `POST /admin/config-correo/probar`: envía el correo de prueba.

Si un envío falla, el motivo queda en los registros del servidor con el prefijo
`[Correo]` (sin credenciales).

## Migraciones relacionadas

- `migrations/001-password-reset-token-security.sql`: limita intentos y guarda los
  códigos de forma segura.
- `migrations/006-auditoria-restablecimiento-password.up.sql`: audita los
  restablecimientos solicitados por un administrador.
- `migrations/008-correo-recuperacion-usuario.up.sql`: columna opcional
  `usuario.correo_recuperacion`. Si está vacía, el código se envía al correo de
  inicio de sesión.
- `migrations/009-eliminar-configuracion-correo.up.sql`: elimina la tabla
  `configuracion_correo` (la configuración desde el panel ya no existe). La
  migración 004 que la creaba se conserva solo como historial.
