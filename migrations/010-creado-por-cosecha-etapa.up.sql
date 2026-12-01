-- =====================================================================
-- Autor de cosechas y etapas de cultivo (columna creado_por).
--
-- Permite aplicar la regla: un trabajador solo puede editar o anular los
-- registros que él mismo creó (los costos ya guardan su autor en id_usuario).
--
-- - Agrega public.cosecha.creado_por y public.etapa_cultivo.creado_por.
-- - Por defecto toman el usuario de la sesión (fn_auditoria_usuario_actual),
--   así que todo registro nuevo guarda su autor automáticamente.
-- - Completa el autor de los registros existentes con la auditoría
--   (acción CREACION). Los que no tengan rastro quedan en NULL y solo el
--   administrador podrá modificarlos.
--
-- Solo toca tablas del módulo de costos. Se puede ejecutar más de una vez.
-- Ejecutar en Supabase: SQL Editor → "Run without RLS".
-- =====================================================================
BEGIN;

ALTER TABLE public.cosecha
    ADD COLUMN IF NOT EXISTS creado_por integer DEFAULT public.fn_auditoria_usuario_actual();
ALTER TABLE public.etapa_cultivo
    ADD COLUMN IF NOT EXISTS creado_por integer DEFAULT public.fn_auditoria_usuario_actual();

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_cosecha_creado_por') THEN
        ALTER TABLE public.cosecha
            ADD CONSTRAINT fk_cosecha_creado_por FOREIGN KEY (creado_por)
            REFERENCES public.usuario(id_usuario) ON UPDATE CASCADE ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_etapa_cultivo_creado_por') THEN
        ALTER TABLE public.etapa_cultivo
            ADD CONSTRAINT fk_etapa_cultivo_creado_por FOREIGN KEY (creado_por)
            REFERENCES public.usuario(id_usuario) ON UPDATE CASCADE ON DELETE SET NULL;
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS ix_cosecha_creado_por ON public.cosecha (creado_por);
CREATE INDEX IF NOT EXISTS ix_etapa_cultivo_creado_por ON public.etapa_cultivo (creado_por);

-- Autor de los registros existentes, tomado de la auditoría.
-- El trigger de auditoría se pausa solo dentro de esta transacción para que
-- el relleno no exija un usuario de sesión ni genere registros de auditoría.
DO $$
DECLARE
    v_trigger record;
BEGIN
    FOR v_trigger IN
        SELECT t.tgrelid::regclass AS tabla, t.tgname
          FROM pg_trigger t
         WHERE NOT t.tgisinternal
           AND t.tgrelid IN ('public.cosecha'::regclass, 'public.etapa_cultivo'::regclass)
           AND t.tgfoid = 'public.fn_auditoria_registrar()'::regprocedure
    LOOP
        EXECUTE format('ALTER TABLE %s DISABLE TRIGGER %I', v_trigger.tabla, v_trigger.tgname);
    END LOOP;

    UPDATE public.cosecha c
       SET creado_por = a.usuario_id
      FROM (
            SELECT DISTINCT ON (registro_id) registro_id, usuario_id
              FROM public.auditoria
             WHERE tabla_afectada = 'cosecha' AND accion = 'CREACION'
             ORDER BY registro_id, fecha
           ) a
     WHERE c.creado_por IS NULL
       AND a.registro_id = c.idcosecha
       AND EXISTS (SELECT 1 FROM public.usuario u WHERE u.id_usuario = a.usuario_id);

    UPDATE public.etapa_cultivo ec
       SET creado_por = a.usuario_id
      FROM (
            SELECT DISTINCT ON (registro_id) registro_id, usuario_id
              FROM public.auditoria
             WHERE tabla_afectada = 'etapa_cultivo' AND accion = 'CREACION'
             ORDER BY registro_id, fecha
           ) a
     WHERE ec.creado_por IS NULL
       AND a.registro_id = ec.idetapacultivo
       AND EXISTS (SELECT 1 FROM public.usuario u WHERE u.id_usuario = a.usuario_id);

    FOR v_trigger IN
        SELECT t.tgrelid::regclass AS tabla, t.tgname
          FROM pg_trigger t
         WHERE NOT t.tgisinternal
           AND t.tgrelid IN ('public.cosecha'::regclass, 'public.etapa_cultivo'::regclass)
           AND t.tgfoid = 'public.fn_auditoria_registrar()'::regprocedure
    LOOP
        EXECUTE format('ALTER TABLE %s ENABLE TRIGGER %I', v_trigger.tabla, v_trigger.tgname);
    END LOOP;
END
$$;

COMMIT;

-- Verificación: cuántos registros quedaron con autor y cuántos sin autor.
SELECT 'cosecha' AS tabla, count(*) FILTER (WHERE creado_por IS NOT NULL) AS con_autor,
       count(*) FILTER (WHERE creado_por IS NULL) AS sin_autor
  FROM public.cosecha
UNION ALL
SELECT 'etapa_cultivo', count(*) FILTER (WHERE creado_por IS NOT NULL),
       count(*) FILTER (WHERE creado_por IS NULL)
  FROM public.etapa_cultivo;
