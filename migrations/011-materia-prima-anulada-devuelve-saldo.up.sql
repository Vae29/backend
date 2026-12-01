-- Costos de Materia Prima anulados devuelven su saldo a las salidas de inventario.
--  * Los saldos de las salidas de Kardex solo cuentan consumos de costos ACTIVOS:
--    al anular un costo, sus cantidades vuelven a estar disponibles.
--  * Al reanudar un costo anulado se vuelven a descontar; si otra persona ya usó
--    ese saldo, la reanudación se rechaza con un mensaje claro.
-- No modifica datos ni tablas de inventario. Idempotente.
BEGIN;

CREATE OR REPLACE FUNCTION public.fn_validar_costo_insumo_detalle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_idfinca integer;
    v_idcultivo integer;
    v_categoria text;
    v_finca_salida integer;
    v_tipo_salida text;
    v_cantidad_salida numeric;
    v_costo_envase numeric;
    v_contenido numeric;
    v_unidad text;
    v_cantidad_asociada numeric;
    v_disponible numeric;
BEGIN
    IF current_setting('app.materia_prima_detallada', true) IS DISTINCT FROM '1' THEN
        RAISE EXCEPTION
            'Los detalles de Materia Prima deben registrarse desde la operación transaccional de Costos.'
            USING ERRCODE = '23514';
    END IF;

    SELECT co.idfinca, co.idcultivo, lower(btrim(cc.nombre))
      INTO v_idfinca, v_idcultivo, v_categoria
      FROM public.costo co
      JOIN public.subcategoria_costo sc ON sc.idsubcategoria = co.idsubcategoria
      JOIN public.categoria_costo cc ON cc.idcategoria = sc.idcategoria
     WHERE co.idcosto = NEW.idcosto
     FOR KEY SHARE OF co;

    IF NOT FOUND OR v_categoria <> 'materia prima' OR v_idcultivo IS NULL THEN
        RAISE EXCEPTION
            'El detalle debe pertenecer a un costo de Materia Prima asociado a un cultivo.'
            USING ERRCODE = '23514';
    END IF;

    -- Sin presentación configurada, cada unidad del Kardex es una unidad del
    -- producto (contenido 1, en la unidad de medida del producto).
    SELECT k.id_finca, k.tipo, k.cantidad, k.costo_unitario,
           COALESCE(pp.contenido_por_envase, 1),
           left(COALESCE(NULLIF(btrim(pp.unidad_contenido), ''),
                         NULLIF(btrim(p.unidadmedida), ''), 'unidad'), 20)
      INTO v_finca_salida, v_tipo_salida, v_cantidad_salida, v_costo_envase,
           v_contenido, v_unidad
      FROM inventario.kardex k
      JOIN inventario.producto p ON p.id_producto = k.id_producto
      LEFT JOIN inventario.presentacion_producto pp ON pp.id_producto = k.id_producto
     WHERE k.id_kardex = NEW.id_kardex
     FOR UPDATE OF k;

    IF NOT FOUND OR v_tipo_salida <> 'SALIDA' OR v_finca_salida <> v_idfinca THEN
        RAISE EXCEPTION
            'El detalle debe referenciar una salida de Kardex de la misma finca.'
            USING ERRCODE = '23514';
    END IF;

    IF NEW.cantidad_utilizada IS NULL OR NEW.cantidad_utilizada <= 0 THEN
        RAISE EXCEPTION 'La cantidad utilizada debe ser mayor que cero.'
            USING ERRCODE = '22023';
    END IF;

    -- Solo descuentan los consumos de costos activos: anular un costo devuelve
    -- su cantidad al saldo de la salida.
    SELECT COALESCE(sum(d.cantidad_utilizada), 0)
      INTO v_cantidad_asociada
      FROM public.costo_insumo_detalle d
      JOIN public.costo co ON co.idcosto = d.idcosto AND co.estado_registro = 1
     WHERE d.id_kardex = NEW.id_kardex
       AND d.idcosto_insumo_detalle IS DISTINCT FROM NEW.idcosto_insumo_detalle;

    v_disponible := (v_cantidad_salida * v_contenido) - v_cantidad_asociada;
    IF v_disponible < 0 OR NEW.cantidad_utilizada > v_disponible THEN
        RAISE EXCEPTION
            'La cantidad supera el saldo pendiente de la salida %. Disponible: % %.',
            NEW.id_kardex, GREATEST(v_disponible, 0), v_unidad
            USING ERRCODE = '23514';
    END IF;

    NEW.unidad_medida := v_unidad;
    NEW.costo_unitario_aplicado := v_costo_envase / v_contenido;
    NEW.subtotal := round(NEW.cantidad_utilizada * NEW.costo_unitario_aplicado, 2);
    RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public.fn_registrar_costo_materia_prima_detallado(
    p_id_usuario integer,
    p_idfinca integer,
    p_idcultivo integer,
    p_idestado_pago integer,
    p_idsubcategoria integer,
    p_descripcion text,
    p_fecha date,
    p_detalles jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_idcosto integer;
    v_idetapa_cultivo integer;
    v_idtipocultivo integer;
    v_id_kardex integer;
    v_cantidad numeric(18,6);
    v_cantidad_original numeric(18,6);
    v_cantidad_asociada numeric(18,6);
    v_costo_unitario numeric(18,6);
    v_subtotal numeric(14,2);
    v_total numeric(20,2) := 0;
    v_unidad text;
    v_tipo text;
    v_finca integer;
    v_cantidad_envases numeric(12,2);
    v_costo_envase numeric(12,2);
    v_contenido numeric(12,3);
    v_item jsonb;
    v_count integer;
    v_unique_count integer;
    v_lock_id integer;
    v_contexto text := NULLIF(btrim(current_setting('app.usuario_id', true)), '');
    v_marcador_anterior text := COALESCE(
        current_setting('app.materia_prima_detallada', true), '');
BEGIN
    IF p_id_usuario IS NULL OR p_idfinca IS NULL OR p_idcultivo IS NULL
       OR p_idestado_pago IS NULL OR p_idsubcategoria IS NULL
       OR p_detalles IS NULL
       OR jsonb_typeof(p_detalles) <> 'array'
       OR jsonb_array_length(p_detalles) = 0 THEN
        RAISE EXCEPTION
            'Faltan datos o detalles de Materia Prima para registrar el costo.'
            USING ERRCODE = '22023';
    END IF;
    IF v_contexto IS NOT NULL AND v_contexto <> p_id_usuario::text THEN
        RAISE EXCEPTION
            'El usuario del contexto de auditoría no coincide con p_id_usuario.'
            USING ERRCODE = '28000';
    END IF;
    PERFORM set_config('app.usuario_id', p_id_usuario::text, true);

    IF NOT EXISTS (
        SELECT 1 FROM public.usuario
         WHERE id_usuario = p_id_usuario AND estado_registro = 1
    ) THEN
        RAISE EXCEPTION 'No existe un usuario activo con ID %.', p_id_usuario
            USING ERRCODE = '28000';
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM public.subcategoria_costo sc
          JOIN public.categoria_costo cc ON cc.idcategoria = sc.idcategoria
         WHERE sc.idsubcategoria = p_idsubcategoria
           AND lower(btrim(cc.nombre)) = 'materia prima'
    ) THEN
        RAISE EXCEPTION
            'La subcategoría seleccionada no pertenece a Materia Prima.'
            USING ERRCODE = '23514';
    END IF;

    SELECT ec.idetapacultivo, c.idtipocultivo
      INTO v_idetapa_cultivo, v_idtipocultivo
      FROM public.cultivo c
      JOIN public.etapa_cultivo ec ON ec.idcultivo = c.idcultivo
      JOIN public.estado_cultivo estado_cultivo
        ON estado_cultivo.idestadocultivo = c.idestadocultivo
      JOIN public.estado_cultivo estado_etapa
        ON estado_etapa.idestadocultivo = ec.idestadocultivo
     WHERE c.idcultivo = p_idcultivo
       AND c.idfinca = p_idfinca
       AND lower(btrim(estado_cultivo.nombre)) = 'en proceso'
       AND c.estado_registro = 1
       AND lower(btrim(estado_etapa.nombre)) = 'en proceso'
       AND ec.estado_registro = 1
     ORDER BY ec.fecha_inicio DESC, ec.idetapacultivo DESC
     LIMIT 1
     FOR SHARE OF c, ec;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'El cultivo no pertenece a la finca o no tiene una etapa activa En proceso.'
            USING ERRCODE = '23514';
    END IF;

    IF pg_catalog.to_regclass('public.etapas_tipo_cultivo') IS NOT NULL
       AND EXISTS (
           SELECT 1
             FROM public.etapas_tipo_cultivo e
            WHERE e.idtipocultivo = v_idtipocultivo
              AND e.estado_registro = 1
       )
       AND NOT EXISTS (
           SELECT 1
             FROM public.etapas_tipo_cultivo e
            WHERE e.idtipocultivo = v_idtipocultivo
              AND e.idetapa = (
                  SELECT ec.idetapa
                    FROM public.etapa_cultivo ec
                   WHERE ec.idetapacultivo = v_idetapa_cultivo
              )
              AND e.estado_registro = 1
       ) THEN
        RAISE EXCEPTION
            'La etapa activa no está permitida para el tipo de cultivo.'
            USING ERRCODE = '23514';
    END IF;

    SELECT count(*),
           count(DISTINCT (item.value ->> 'idKardex')::integer)
      INTO v_count, v_unique_count
      FROM jsonb_array_elements(p_detalles) AS item(value);
    IF v_count <> v_unique_count THEN
        RAISE EXCEPTION
            'Una salida no puede aparecer más de una vez en el mismo costo.'
            USING ERRCODE = '22023';
    END IF;

    FOR v_lock_id IN
        SELECT DISTINCT (item.value ->> 'idKardex')::integer
          FROM jsonb_array_elements(p_detalles) AS item(value)
         ORDER BY 1
    LOOP
        PERFORM 1
          FROM inventario.kardex k
         WHERE k.id_kardex = v_lock_id
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'No existe la salida de Kardex %.', v_lock_id
                USING ERRCODE = '23503';
        END IF;
    END LOOP;

    FOR v_item IN SELECT item.value FROM jsonb_array_elements(p_detalles) AS item(value)
    LOOP
        v_id_kardex := (v_item ->> 'idKardex')::integer;
        v_cantidad := (v_item ->> 'cantidad')::numeric;
        IF v_id_kardex IS NULL OR v_cantidad IS NULL OR v_cantidad <= 0 THEN
            RAISE EXCEPTION
                'Cada detalle requiere idKardex y una cantidad mayor que cero.'
                USING ERRCODE = '22023';
        END IF;

        -- Sin presentación configurada, cada unidad del Kardex es una unidad del
        -- producto (contenido 1, en la unidad de medida del producto).
        SELECT k.id_finca, k.tipo, k.cantidad, k.costo_unitario,
               COALESCE(pp.contenido_por_envase, 1),
               left(COALESCE(NULLIF(btrim(pp.unidad_contenido), ''),
                             NULLIF(btrim(p.unidadmedida), ''), 'unidad'), 20)
          INTO v_finca, v_tipo, v_cantidad_envases, v_costo_envase,
               v_contenido, v_unidad
          FROM inventario.kardex k
          JOIN inventario.producto p ON p.id_producto = k.id_producto
          LEFT JOIN inventario.presentacion_producto pp ON pp.id_producto = k.id_producto
         WHERE k.id_kardex = v_id_kardex;

        IF NOT FOUND OR v_tipo <> 'SALIDA' OR v_finca <> p_idfinca THEN
            RAISE EXCEPTION
                'La salida % no pertenece a la finca seleccionada.',
                v_id_kardex
                USING ERRCODE = '23514';
        END IF;
        IF v_costo_envase < 0 THEN
            RAISE EXCEPTION
                'La salida % no tiene un costo unitario válido.',
                v_id_kardex
                USING ERRCODE = '23514';
        END IF;

        v_cantidad_original := v_cantidad_envases * v_contenido;
        SELECT COALESCE(sum(d.cantidad_utilizada), 0)
          INTO v_cantidad_asociada
          FROM public.costo_insumo_detalle d
          JOIN public.costo co ON co.idcosto = d.idcosto AND co.estado_registro = 1
         WHERE d.id_kardex = v_id_kardex;

        IF v_cantidad > v_cantidad_original - v_cantidad_asociada THEN
            RAISE EXCEPTION
                'La salida % tiene disponible % %, pero se solicitaron % %.',
                v_id_kardex,
                GREATEST(v_cantidad_original - v_cantidad_asociada, 0),
                v_unidad, v_cantidad, v_unidad
                USING ERRCODE = '23514';
        END IF;

        v_costo_unitario := v_costo_envase / v_contenido;
        v_subtotal := round(v_cantidad * v_costo_unitario, 2);
        v_total := v_total + v_subtotal;
    END LOOP;

    IF v_total > 999999999999.99 THEN
        RAISE EXCEPTION 'El valor total del costo excede el rango permitido.'
            USING ERRCODE = '22003';
    END IF;

    PERFORM set_config('app.materia_prima_detallada', '1', true);
    INSERT INTO public.costo (
        descripcion, valor, fecha, idcultivo, idetapa_cultivo, id_usuario,
        idsubcategoria, idfinca, idestado_pago
    )
    VALUES (
        NULLIF(btrim(p_descripcion), ''), 0, COALESCE(p_fecha, CURRENT_DATE),
        p_idcultivo, v_idetapa_cultivo, p_id_usuario, p_idsubcategoria,
        p_idfinca, p_idestado_pago
    )
    RETURNING idcosto INTO v_idcosto;

    FOR v_item IN SELECT item.value FROM jsonb_array_elements(p_detalles) AS item(value)
    LOOP
        INSERT INTO public.costo_insumo_detalle (
            idcosto, id_kardex, cantidad_utilizada, unidad_medida,
            costo_unitario_aplicado, subtotal
        )
        VALUES (
            v_idcosto,
            (v_item ->> 'idKardex')::integer,
            (v_item ->> 'cantidad')::numeric,
            '-',
            0,
            0
        );
    END LOOP;

    UPDATE public.costo
       SET valor = v_total
     WHERE idcosto = v_idcosto;

    PERFORM set_config('app.materia_prima_detallada', v_marcador_anterior, true);
    RETURN v_idcosto;
END
$$;

CREATE OR REPLACE FUNCTION public.fn_validar_reactivacion_costo_materia_prima()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_detalle record;
    v_original numeric;
    v_asociada numeric;
    v_disponible numeric;
    v_producto text;
BEGIN
    FOR v_detalle IN
        SELECT d.id_kardex, d.cantidad_utilizada, d.unidad_medida
          FROM public.costo_insumo_detalle d
         WHERE d.idcosto = NEW.idcosto
         ORDER BY d.id_kardex
    LOOP
        -- Bloquea la salida para que otro costo no use el mismo saldo a la vez.
        SELECT k.cantidad * COALESCE(pp.contenido_por_envase, 1), p.nombre
          INTO v_original, v_producto
          FROM inventario.kardex k
          JOIN inventario.producto p ON p.id_producto = k.id_producto
          LEFT JOIN inventario.presentacion_producto pp ON pp.id_producto = k.id_producto
         WHERE k.id_kardex = v_detalle.id_kardex
         FOR UPDATE OF k;

        SELECT COALESCE(sum(d.cantidad_utilizada), 0)
          INTO v_asociada
          FROM public.costo_insumo_detalle d
          JOIN public.costo co ON co.idcosto = d.idcosto AND co.estado_registro = 1
         WHERE d.id_kardex = v_detalle.id_kardex
           AND d.idcosto <> NEW.idcosto;

        v_disponible := COALESCE(v_original, 0) - v_asociada;
        IF v_detalle.cantidad_utilizada > v_disponible THEN
            RAISE EXCEPTION
                'No se puede reanudar el costo: de la salida de inventario de "%" (#%) solo quedan % % disponibles y este costo necesita % %. Esa cantidad ya se usó en otro costo.',
                v_producto, v_detalle.id_kardex,
                trim_scale(GREATEST(v_disponible, 0)), v_detalle.unidad_medida,
                trim_scale(v_detalle.cantidad_utilizada), v_detalle.unidad_medida
                USING ERRCODE = '23514';
        END IF;
    END LOOP;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_validar_reactivacion_costo_materia_prima ON public.costo;
CREATE TRIGGER trg_validar_reactivacion_costo_materia_prima
    BEFORE UPDATE OF estado_registro ON public.costo
    FOR EACH ROW
    WHEN (OLD.estado_registro IS DISTINCT FROM 1 AND NEW.estado_registro = 1)
    EXECUTE FUNCTION public.fn_validar_reactivacion_costo_materia_prima();

COMMIT;
