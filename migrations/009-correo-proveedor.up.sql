-- Proveedor del correo saliente: 'smtp' (Gmail u otro servidor SMTP) o 'brevo'
-- (API HTTPS, necesaria en hostings que bloquean SMTP como el plan gratuito de Render).
BEGIN;

ALTER TABLE public.configuracion_correo
  ADD COLUMN IF NOT EXISTS proveedor varchar(20) NOT NULL DEFAULT 'smtp';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'configuracion_correo_proveedor_check'
       AND conrelid = 'public.configuracion_correo'::regclass
  ) THEN
    ALTER TABLE public.configuracion_correo
      ADD CONSTRAINT configuracion_correo_proveedor_check CHECK (proveedor IN ('smtp', 'brevo'));
  END IF;
END
$$;

COMMIT;
