-- La fecha de auditoría se guarda siempre en UTC (timestamp sin zona), sin
-- depender de la zona horaria de la conexión. La aplicación la muestra en hora
-- de Colombia. No modifica los eventos existentes (ya están en UTC).
ALTER TABLE public.auditoria
    ALTER COLUMN fecha SET DEFAULT (now() AT TIME ZONE 'UTC');
