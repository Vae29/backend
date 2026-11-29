BEGIN;

ALTER TABLE public.usuario
  DROP COLUMN IF EXISTS correo_recuperacion;

COMMIT;
