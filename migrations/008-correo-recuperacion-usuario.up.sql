BEGIN;

ALTER TABLE public.usuario
  ADD COLUMN IF NOT EXISTS correo_recuperacion varchar(320);

COMMIT;
