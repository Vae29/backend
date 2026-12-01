BEGIN;

DROP INDEX IF EXISTS public.ix_cosecha_creado_por;
DROP INDEX IF EXISTS public.ix_etapa_cultivo_creado_por;
ALTER TABLE public.cosecha DROP CONSTRAINT IF EXISTS fk_cosecha_creado_por;
ALTER TABLE public.etapa_cultivo DROP CONSTRAINT IF EXISTS fk_etapa_cultivo_creado_por;
ALTER TABLE public.cosecha DROP COLUMN IF EXISTS creado_por;
ALTER TABLE public.etapa_cultivo DROP COLUMN IF EXISTS creado_por;

COMMIT;
