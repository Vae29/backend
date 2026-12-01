BEGIN;

ALTER TABLE public.configuracion_correo
  DROP CONSTRAINT IF EXISTS configuracion_correo_proveedor_check;
ALTER TABLE public.configuracion_correo
  DROP COLUMN IF EXISTS proveedor;

COMMIT;
