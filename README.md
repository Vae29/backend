# Configuración de correo para recuperación de contraseña

La recuperación de contraseña envía un código de seis dígitos por Gmail SMTP. Un
administrador puede guardar el remitente y la contraseña de aplicación desde
**Panel de administración → Configuración → Configuración de correo**. La
configuración queda inactiva hasta que el correo de prueba sea exitoso.

## Preparar Gmail

1. Activa la verificación en dos pasos en la cuenta Gmail que enviará los
   códigos.
2. Genera una contraseña de aplicación de 16 caracteres desde
   <https://myaccount.google.com/apppasswords>.
3. En el panel, usa esa contraseña de aplicación; no uses la contraseña normal
   de Gmail. El usuario SMTP se establece igual al correo remitente.
4. Guarda la configuración y envía el correo de prueba. La prueba se envía al
   correo de la cuenta administradora que inició sesión.

El host y puerto predeterminados son `smtp.gmail.com` y `465`; se pueden cambiar
en **Configuración avanzada**.

## Migración requerida

El flujo de recuperación requiere `migrations/001-password-reset-token-security.sql` para limitar intentos y guardar los códigos de forma segura. Para auditar las solicitudes de restablecimiento hechas por un administrador, aplica también `migrations/006-auditoria-restablecimiento-password.up.sql` después del esquema base de auditoría.

Para separar el correo usado para iniciar sesión del destino de recuperación,
aplica `migrations/008-correo-recuperacion-usuario.up.sql`. Después, configura
el campo **Correo de recuperación** en cada usuario desde el panel de
administración. El formulario de recuperación se identifica por el correo de
inicio de sesión; el código se entrega en el correo de recuperación. El backend
también acepta ese destino como identificador solo si corresponde a una única
cuenta activa. Si todavía no hay uno configurado, se usa el correo de inicio de
sesión como destino.

La pantalla necesita la tabla `public.configuracion_correo`. La migración
propuesta es `migrations/004-configuracion-correo.up.sql`; su archivo de reversa
es `migrations/004-configuracion-correo.down.sql`. Ninguna de las dos se ejecuta
automáticamente. Aplica la migración `up` en la base antes de guardar una
configuración. Mientras la tabla no exista, la aplicación continúa usando las
variables SMTP de respaldo.

## Proveedor de envío: Brevo o SMTP

**Render (plan gratuito) bloquea el correo SMTP** (puertos 25, 465 y 587), así que
Gmail por SMTP no puede enviar los códigos desde allí. Por eso el panel ofrece dos
proveedores (columna `proveedor`, migración `migrations/009-correo-proveedor.up.sql`
o `../migracion_correo_proveedor.sql` para Supabase):

- **Brevo (recomendado en Render):** API HTTPS (puerto 443). Cuenta gratuita de
  300 correos al día. Hay que verificar el correo remitente en Brevo y crear una
  clave API (`xkeysib-…`). Si Brevo bloquea la IP del servidor, desactiva el
  bloqueo en *Seguridad → IPs autorizadas*.
- **SMTP (Gmail):** solo en un plan pago de Render o en local. Usa una contraseña
  de aplicación de Google.

Al guardar, el backend verifica las credenciales (en Brevo también que el
remitente esté verificado) y, si son correctas, deja la configuración activa.

### Configuración recomendada (la dueña de la finca no toca nada técnico)

El panel muestra a la administradora solo una tarjeta simple: "Funcionando" o
"Comunícate con soporte técnico", el correo desde el que se envían los códigos y
un botón para enviarse un correo de prueba. El formulario técnico queda plegado
en "Configuración técnica (solo soporte)".

Lo recomendado es que soporte técnico configure el envío una sola vez en Render
(Environment) con `BREVO_API_KEY` y `BREVO_SENDER`, usando un Gmail exclusivo del
sistema. Así no se puede borrar por error desde el panel.

## Respaldo por variables de entorno

Si no hay una configuración activa en la base, el backend usa estas variables
(Brevo tiene prioridad si están ambas):

| Variable | Valor |
| --- | --- |
| `BREVO_API_KEY` | Clave API de Brevo (`xkeysib-…`) |
| `BREVO_SENDER` | Remitente verificado en Brevo (si se omite, usa `SMTP_FROM`) |
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `465` |
| `SMTP_USER` | Dirección Gmail completa |
| `SMTP_PASS` | Contraseña de aplicación |
| `SMTP_FROM` | Dirección remitente (si se omite, usa `SMTP_USER`) |

No uses la contraseña normal de Gmail ni compartas estas claves.

## Clave de cifrado

La contraseña o clave API guardada en la base se cifra con AES-256-GCM. La clave
de cifrado se obtiene así, en orden:

1. `EMAIL_ENCRYPTION_KEY`: 32 bytes en hexadecimal (64 caracteres) o base64.
2. `EMAIL_ENCRYPTION_KEY_FILE`: ruta a un archivo con la clave.
3. Si no hay ninguna, se **deriva de `ACCESS_TOKEN_SECRET` y `REFRESH_TOKEN_SECRET`**.
   No usa el disco, así que sobrevive a los redespliegues de Render. Define esos
   secretos en Render (si faltan, se usan los valores por defecto del código).

Si la clave cambia, la contraseña guardada no se podrá descifrar: el panel lo
indicará y bastará con escribirla de nuevo y guardar. Las versiones anteriores
guardaban la clave en `~/.agrogestion/email-encryption.key`; esa clave se sigue
aceptando para descifrar y, al guardar, se vuelve a cifrar con la actual.

La interfaz usa el correo remitente como usuario SMTP, adecuado para Gmail. Si tu servidor requiere un usuario SMTP distinto, habría que añadir ese campo.