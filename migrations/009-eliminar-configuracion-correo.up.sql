-- El correo saliente se configura con variables de entorno (BREVO_API_KEY, BREVO_SENDER
-- o SMTP_*); la configuración guardada en la base ya no se usa.
BEGIN;

DROP TABLE IF EXISTS public.configuracion_correo;

COMMIT;
