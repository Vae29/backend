import pool from '../config/db.js';

export const AUDIT_MODULES = [
  'FINCAS',
  'CULTIVOS',
  'COSTOS',
  'COSECHAS',
  'COSTEO',
  'USUARIOS',
  'REPORTES',
];

export const AUDIT_ACTIONS = [
  'CREACION',
  'ACTUALIZACION',
  'ELIMINACION_FISICA',
  'DESACTIVACION',
  'REACTIVACION',
  'CAMBIO_ESTADO_REGISTRO',
  'CAMBIO_CREDENCIAL',
  'RESTABLECIMIENTO_SOLICITADO',
  'CONSULTA_REPORTE',
  'EXPORTACION',
];

// Tablas que maneja el proyecto de costos.
export const AUDIT_ENTITIES = [
  'finca',
  'usuario',
  'usuario_cultivo',
  'usuario_finca',
  'usuario_modulo',
  'usuario_modulos', // historial anterior a la unificación en usuario_modulo
  'cultivo',
  'etapa_cultivo',
  'etapas',
  'tipos_cultivo',
  'estado_cultivo',
  'costo',
  'categoria_costo',
  'subcategoria_costo',
  'estado_pago',
  'cosecha',
  'tipo_precio',
  'unidades_medidas',
  'etapas_tipo_cultivo',
  'prorrateo_costos_generales',
  'conversion_unidades_cultivo',
  'pago_mano_obra',
  'costo_insumo_detalle',
  'reportes',
];

const CROP_ID_FIELDS = ['idcultivo', 'cultivoId'];
// La finca está en Colombia: los días de los filtros se interpretan en esa hora.
// En la BD, auditoria.fecha se guarda en UTC (timestamp sin zona).
export const AUDIT_TIMEZONE = 'America/Bogota';
// Movimientos que el sistema hace solo al registrar otra cosa (consumos de
// inventario de un costo, acceso al módulo al crear un usuario).
export const AUTOMATIC_ENTITIES = ['costo_insumo_detalle', 'usuario_modulo'];
// Fecha en ISO con "Z" para que el navegador la convierta a la hora local.
const FECHA_ISO_UTC = `to_char(a.fecha, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const COST_MODULES = AUDIT_MODULES.filter((module) => module !== 'REPORTES');
const COST_ENTITIES = AUDIT_ENTITIES.filter((entity) => entity !== 'reportes');
// Solo eventos de las tablas del proyecto de costos, hechos por usuarios que
// pertenecen al módulo costos (public.usuario_modulo / public.modulo).
// En la base compartida, los eventos de inventario, turismo u otros usuarios
// quedan fuera aunque toquen tablas comunes.
const COSTOS_USER_SCOPE = `EXISTS (
  SELECT 1
    FROM public.usuario_modulo um_costos
    JOIN public.modulo m_costos ON m_costos.idmodulo = um_costos.idmodulo
   WHERE um_costos.id_usuario = a.usuario_id
     AND lower(btrim(m_costos.codigo)) = 'costos'
     AND m_costos.estado_registro = 1
)`;
const AUDIT_SCOPE = `(
  (
    (a.modulo = ANY($1::text[]) AND a.tabla_afectada = ANY($2::text[]))
    OR (a.modulo = 'REPORTES' AND a.tabla_afectada = 'reportes')
  )
  AND ${COSTOS_USER_SCOPE}
)`;

function buildWhere(filters) {
  const values = [COST_MODULES, COST_ENTITIES];
  const clauses = [AUDIT_SCOPE];
  const add = (sql, value) => {
    values.push(value);
    clauses.push(sql.replace('?', `$${values.length}`));
  };

  // Inicio y fin del día en hora de Colombia, convertidos a UTC (como se guarda).
  if (filters.fechaDesde) {
    add(`a.fecha >= ((?::date)::timestamp AT TIME ZONE '${AUDIT_TIMEZONE}' AT TIME ZONE 'UTC')`, filters.fechaDesde);
  }
  if (filters.fechaHasta) {
    add(`a.fecha < (((?::date) + 1)::timestamp AT TIME ZONE '${AUDIT_TIMEZONE}' AT TIME ZONE 'UTC')`, filters.fechaHasta);
  }
  if (filters.usuarioId) add('a.usuario_id = ?', filters.usuarioId);
  if (filters.modulo) add('a.modulo = ?', filters.modulo);
  if (filters.accion) add('a.accion = ?', filters.accion);
  if (filters.entidad) add('a.tabla_afectada = ?', filters.entidad);
  if (filters.registroId) add('a.registro_id = ?', filters.registroId);
  if (filters.ocultarAutomaticos) {
    add('NOT (a.tabla_afectada = ANY(?::text[]))', AUTOMATIC_ENTITIES);
    // El ajuste que hace el sistema justo después de crear un registro (misma transacción).
    clauses.push(`NOT (
      a.accion = 'ACTUALIZACION' AND EXISTS (
        SELECT 1 FROM public.auditoria creado
         WHERE creado.tabla_afectada = a.tabla_afectada
           AND creado.registro_id = a.registro_id
           AND creado.fecha = a.fecha
           AND creado.accion = 'CREACION'
      )
    )`);
    // Al guardar un usuario se quitan y se vuelven a poner sus fincas/cultivos en
    // la misma operación: si es la misma asignación, no hubo un cambio real.
    clauses.push(`NOT (
      a.tabla_afectada IN ('usuario_finca', 'usuario_cultivo')
      AND a.accion IN ('CREACION', 'ELIMINACION_FISICA')
      AND EXISTS (
        SELECT 1 FROM public.auditoria opuesto
         WHERE opuesto.tabla_afectada = a.tabla_afectada
           AND opuesto.fecha = a.fecha
           AND opuesto.accion IN ('CREACION', 'ELIMINACION_FISICA')
           AND opuesto.accion <> a.accion
           AND COALESCE(opuesto.valores_nuevos, opuesto.valores_anteriores) ->> 'id_usuario'
               = COALESCE(a.valores_nuevos, a.valores_anteriores) ->> 'id_usuario'
           AND (COALESCE(opuesto.valores_nuevos, opuesto.valores_anteriores) ->> 'idfinca')
               IS NOT DISTINCT FROM (COALESCE(a.valores_nuevos, a.valores_anteriores) ->> 'idfinca')
           AND (COALESCE(opuesto.valores_nuevos, opuesto.valores_anteriores) ->> 'idcultivo')
               IS NOT DISTINCT FROM (COALESCE(a.valores_nuevos, a.valores_anteriores) ->> 'idcultivo')
      )
    )`);
  }
  if (filters.busqueda) {
    values.push(`%${filters.busqueda}%`);
    const parameter = `$${values.length}`;
    clauses.push(`(
      a.descripcion ILIKE ${parameter}
      OR a.modulo ILIKE ${parameter}
      OR a.accion ILIKE ${parameter}
      OR a.tabla_afectada ILIKE ${parameter}
      OR a.registro_id::text ILIKE ${parameter}
      OR concat_ws(' ', u.primer_nombre, u.segundo_nombre, u.primer_apellido, u.segundo_apellido, u.nombre) ILIKE ${parameter}
      OR a.valores_anteriores::text ILIKE ${parameter}
      OR a.valores_nuevos::text ILIKE ${parameter}
      OR a.columnas_modificadas::text ILIKE ${parameter}
    )`);
  }

  return { values, where: clauses.join(' AND ') };
}

export async function listAuditEvents(filters) {
  const { values, where } = buildWhere(filters);
  const offset = (filters.page - 1) * filters.pageSize;
  const pageValues = [...values, filters.pageSize, offset];

  const [countResult, eventsResult, usersResult, summaryResult] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::integer AS total
       FROM public.auditoria a
       LEFT JOIN public.usuario u ON u.id_usuario = a.usuario_id
       WHERE ${where}`,
      values
    ),
    pool.query(
      `SELECT a.id_auditoria AS id,
              ${FECHA_ISO_UTC} AS fecha,
              a.usuario_id AS "usuarioId",
              COALESCE(
                NULLIF(btrim(concat_ws(' ', u.primer_nombre, u.segundo_nombre, u.primer_apellido, u.segundo_apellido)), ''),
                NULLIF(btrim(u.nombre), ''),
                CASE WHEN a.usuario_id IS NULL THEN 'Usuario no disponible'
                     ELSE 'Usuario #' || a.usuario_id::text END
              ) AS usuario,
              a.modulo, a.accion, a.tabla_afectada AS entidad,
              a.registro_id AS "registroId", a.descripcion,
              a.valores_anteriores AS "valoresAnteriores",
              a.valores_nuevos AS "valoresNuevos"
       FROM public.auditoria a
       LEFT JOIN public.usuario u ON u.id_usuario = a.usuario_id
       WHERE ${where}
       ORDER BY a.fecha DESC, a.id_auditoria DESC
       LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
      pageValues
    ),
    pool.query(
      `SELECT a.usuario_id AS id,
              COALESCE(
                NULLIF(btrim(concat_ws(' ', u.primer_nombre, u.segundo_nombre, u.primer_apellido, u.segundo_apellido)), ''),
                NULLIF(btrim(u.nombre), ''),
                'Usuario #' || a.usuario_id::text
              ) AS nombre
       FROM public.auditoria a
       LEFT JOIN public.usuario u ON u.id_usuario = a.usuario_id
       WHERE ${AUDIT_SCOPE} AND a.usuario_id IS NOT NULL
       GROUP BY a.usuario_id, u.primer_nombre, u.segundo_nombre,
                u.primer_apellido, u.segundo_apellido, u.nombre
       ORDER BY nombre`,
      [COST_MODULES, COST_ENTITIES]
    ),
    // Cuántos eventos de cada tipo hay con los filtros actuales.
    pool.query(
      `SELECT a.accion, COUNT(*)::integer AS total
       FROM public.auditoria a
       LEFT JOIN public.usuario u ON u.id_usuario = a.usuario_id
       WHERE ${where}
       GROUP BY a.accion`,
      values
    ),
  ]);

  const related = eventsResult.rows.length
    ? await getRelatedLabels(eventsResult.rows.flatMap((event) => [
      event.valoresAnteriores,
      event.valoresNuevos,
      ...(event.entidad === 'cultivo' ? [{ idcultivo: event.registroId }] : []),
    ]))
    : {};
  const eventos = eventsResult.rows.map((event) => {
    event.cultivo = getAuditCropName(event, new Map(), related);
    event.referencia = buildAuditReference(event, related);
    delete event.valoresAnteriores;
    delete event.valoresNuevos;
    return event;
  });
  const resumen = Object.fromEntries(
    (summaryResult?.rows || []).map((row) => [row.accion, Number(row.total) || 0])
  );
  const total = countResult.rows[0]?.total || 0;
  return {
    eventos,
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    totalPages: Math.ceil(total / filters.pageSize),
    resumen,
    filtros: {
      usuarios: usersResult.rows,
      modulos: AUDIT_MODULES,
      acciones: AUDIT_ACTIONS,
      entidades: AUDIT_ENTITIES,
    },
  };
}

function collectIds(snapshots, keys) {
  const ids = new Set();
  for (const snapshot of snapshots) {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) continue;
    for (const source of [snapshot, snapshot.filtros]) {
      if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
      for (const key of keys) {
        const value = Number(source[key]);
        if (Number.isInteger(value) && value > 0) ids.add(value);
      }
    }
  }
  return [...ids];
}

function getAuditCropId(event) {
  if (event.entidad === 'cultivo') {
    const cropId = Number(event.registroId);
    return Number.isInteger(cropId) && cropId > 0 ? cropId : null;
  }
  return collectIds([event.valoresNuevos, event.valoresAnteriores], CROP_ID_FIELDS)[0] || null;
}

function getAuditCropName(event, cropNames, related = null) {
  const snapshotName = event.entidad === 'cultivo'
    ? event.valoresNuevos?.nombre || event.valoresAnteriores?.nombre
    : null;
  const cropId = getAuditCropId(event);
  return snapshotName
    || related?.cultivos?.[String(cropId)]
    || cropNames.get(String(cropId))
    || null;
}

async function getRelatedLabels(snapshots) {
  const ids = {
    usuarios: collectIds(snapshots, ['id_usuario', 'usuario_id', 'idusuario', 'id_trabajador', 'usuarioId']),
    cultivos: collectIds(snapshots, ['idcultivo', 'cultivoId']),
    fincas: collectIds(snapshots, ['idfinca', 'fincaId']),
    tiposCultivo: collectIds(snapshots, ['idtipocultivo', 'tipoCultivoId']),
    etapas: collectIds(snapshots, ['idetapa', 'etapaId']),
    etapasCultivo: collectIds(snapshots, ['idetapacultivo', 'idetapa_cultivo']),
    categorias: collectIds(snapshots, ['idcategoria', 'categoriaId']),
    subcategorias: collectIds(snapshots, ['idsubcategoria', 'subcategoriaId']),
    estadosCultivo: collectIds(snapshots, ['idestadocultivo']),
    estadosPago: collectIds(snapshots, ['idestado_pago']),
    unidades: collectIds(snapshots, ['idunidadmedida']),
    tiposPrecio: collectIds(snapshots, ['idtipoprecio']),
    roles: collectIds(snapshots, ['id_roles']),
    modulos: collectIds(snapshots, ['idmodulo']),
  };

  const result = await pool.query(
    `SELECT
       COALESCE((SELECT jsonb_object_agg(id_usuario::text, COALESCE(
         NULLIF(btrim(concat_ws(' ', primer_nombre, segundo_nombre, primer_apellido, segundo_apellido)), ''),
         NULLIF(btrim(nombre), ''), 'Usuario'
       )) FROM public.usuario WHERE id_usuario = ANY($1::integer[])), '{}'::jsonb) AS usuarios,
       COALESCE((SELECT jsonb_object_agg(idcultivo::text, nombre)
         FROM public.cultivo WHERE idcultivo = ANY($2::integer[])), '{}'::jsonb) AS cultivos,
       COALESCE((SELECT jsonb_object_agg(idfinca::text, nombre)
         FROM public.finca WHERE idfinca = ANY($3::integer[])), '{}'::jsonb) AS fincas,
       COALESCE((SELECT jsonb_object_agg(idtipocultivo::text, nombre)
         FROM public.tipos_cultivo WHERE idtipocultivo = ANY($4::integer[])), '{}'::jsonb) AS "tiposCultivo",
       COALESCE((SELECT jsonb_object_agg(idetapa::text, nombre_etapa)
         FROM public.etapas WHERE idetapa = ANY($5::integer[])), '{}'::jsonb) AS etapas,
       COALESCE((SELECT jsonb_object_agg(ec.idetapacultivo::text,
         concat_ws(' / ', c.nombre, e.nombre_etapa))
         FROM public.etapa_cultivo ec
         LEFT JOIN public.cultivo c ON c.idcultivo = ec.idcultivo
         LEFT JOIN public.etapas e ON e.idetapa = ec.idetapa
         WHERE ec.idetapacultivo = ANY($6::integer[])), '{}'::jsonb) AS "etapasCultivo",
       COALESCE((SELECT jsonb_object_agg(idcategoria::text, nombre)
         FROM public.categoria_costo WHERE idcategoria = ANY($7::integer[])), '{}'::jsonb) AS categorias,
       COALESCE((SELECT jsonb_object_agg(s.idsubcategoria::text,
         concat_ws(' / ', c.nombre, s.nombre))
         FROM public.subcategoria_costo s
         LEFT JOIN public.categoria_costo c ON c.idcategoria = s.idcategoria
         WHERE s.idsubcategoria = ANY($8::integer[])), '{}'::jsonb) AS subcategorias,
       COALESCE((SELECT jsonb_object_agg(idestadocultivo::text, nombre)
         FROM public.estado_cultivo WHERE idestadocultivo = ANY($9::integer[])), '{}'::jsonb) AS "estadosCultivo",
       COALESCE((SELECT jsonb_object_agg(idestado_pago::text, nombre)
         FROM public.estado_pago WHERE idestado_pago = ANY($10::integer[])), '{}'::jsonb) AS "estadosPago",
       COALESCE((SELECT jsonb_object_agg(idunidadmedida::text, nombre)
         FROM public.unidades_medidas WHERE idunidadmedida = ANY($11::integer[])), '{}'::jsonb) AS unidades,
       COALESCE((SELECT jsonb_object_agg(idtipoprecio::text, nombre)
         FROM public.tipo_precio WHERE idtipoprecio = ANY($12::integer[])), '{}'::jsonb) AS "tiposPrecio",
       COALESCE((SELECT jsonb_object_agg(id_roles::text, nombre)
         FROM public.roles WHERE id_roles = ANY($13::integer[])), '{}'::jsonb) AS roles,
       COALESCE((SELECT jsonb_object_agg(idmodulo::text, nombre)
         FROM public.modulo WHERE idmodulo = ANY($14::integer[])), '{}'::jsonb) AS modulos`,
    [
      ids.usuarios,
      ids.cultivos,
      ids.fincas,
      ids.tiposCultivo,
      ids.etapas,
      ids.etapasCultivo,
      ids.categorias,
      ids.subcategorias,
      ids.estadosCultivo,
      ids.estadosPago,
      ids.unidades,
      ids.tiposPrecio,
      ids.roles,
      ids.modulos,
    ]
  );
  return result.rows[0];
}

export async function getAuditEvent(id) {
  const result = await pool.query(
    `SELECT a.id_auditoria AS id,
            ${FECHA_ISO_UTC} AS fecha,
            a.usuario_id AS "usuarioId",
            COALESCE(
              NULLIF(btrim(concat_ws(' ', u.primer_nombre, u.segundo_nombre, u.primer_apellido, u.segundo_apellido)), ''),
              NULLIF(btrim(u.nombre), ''),
              CASE WHEN a.usuario_id IS NULL THEN 'Usuario no disponible'
                   ELSE 'Usuario #' || a.usuario_id::text END
            ) AS usuario,
            a.modulo, a.accion, a.tabla_afectada AS entidad,
            a.registro_id AS "registroId", a.descripcion,
            a.valores_anteriores AS "valoresAnteriores",
            a.valores_nuevos AS "valoresNuevos",
            a.columnas_modificadas AS "columnasModificadas",
            a.ip_usuario AS "ipUsuario"
     FROM public.auditoria a
     LEFT JOIN public.usuario u ON u.id_usuario = a.usuario_id
     WHERE a.id_auditoria = $3 AND ${AUDIT_SCOPE}`,
    [COST_MODULES, COST_ENTITIES, id]
  );
  const event = result.rows[0];
  if (!event) return null;

  const relatedSnapshots = [
    event.valoresAnteriores,
    event.valoresNuevos,
    ...(event.entidad === 'cultivo' ? [{ idcultivo: event.registroId }] : []),
  ];
  event.relacionados = await getRelatedLabels([
    ...relatedSnapshots,
  ]);
  event.cultivo = getAuditCropName(event, new Map(), event.relacionados);
  event.referencia = buildAuditReference(event, event.relacionados);
  return event;
}

function label(map, id) {
  if (id == null || id === '') return null;
  return map?.[String(id)] || null;
}

function toNumber(value) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function personName(snapshot) {
  const name = [snapshot?.primer_nombre, snapshot?.primer_apellido].filter(Boolean).join(' ').trim();
  return name || (snapshot?.nombre ? String(snapshot.nombre) : null);
}

/**
 * Datos legibles del registro afectado para escribir el evento en lenguaje
 * sencillo (nombre, valor, persona, finca...). Solo usa la foto del registro
 * guardada en la auditoría y los nombres relacionados.
 */
export function buildAuditReference(event, related = {}) {
  const snap = event.valoresNuevos || event.valoresAnteriores || {};
  const ref = {};
  switch (event.entidad) {
    case 'costo': {
      const sub = label(related.subcategorias, snap.idsubcategoria);
      ref.nombre = sub ? sub.split(' / ').pop() : null;
      ref.categoria = sub && sub.includes(' / ') ? sub.split(' / ')[0] : null;
      ref.valor = toNumber(snap.valor);
      ref.descripcion = snap.descripcion || null;
      break;
    }
    case 'cosecha': {
      const cantidad = toNumber(snap.cantidad_cosechada);
      const precio = toNumber(snap.precio_unitario);
      ref.cantidad = cantidad;
      ref.unidad = label(related.unidades, snap.idunidadmedida);
      ref.valor = cantidad != null && precio != null ? cantidad * precio : null;
      break;
    }
    case 'etapa_cultivo':
      ref.nombre = label(related.etapas, snap.idetapa);
      break;
    case 'usuario':
      ref.persona = personName(snap);
      break;
    case 'usuario_finca':
      ref.persona = label(related.usuarios, snap.id_usuario);
      ref.finca = label(related.fincas, snap.idfinca);
      break;
    case 'usuario_cultivo':
      ref.persona = label(related.usuarios, snap.id_usuario);
      break;
    case 'usuario_modulo':
    case 'usuario_modulos':
      ref.persona = label(related.usuarios, snap.id_usuario);
      ref.nombre = label(related.modulos, snap.idmodulo);
      break;
    case 'pago_mano_obra':
      ref.persona = label(related.usuarios, snap.id_trabajador);
      break;
    case 'costo_insumo_detalle':
      ref.cantidad = toNumber(snap.cantidad_utilizada);
      ref.unidad = snap.unidad_medida || null;
      ref.valor = toNumber(snap.subtotal);
      break;
    case 'prorrateo_costos_generales':
      ref.porcentaje = toNumber(snap.porcentaje);
      ref.finca = label(related.fincas, snap.idfinca);
      break;
    case 'subcategoria_costo':
      ref.nombre = snap.nombre || null;
      ref.categoria = label(related.categorias, snap.idcategoria);
      break;
    case 'reportes':
      ref.nombre = snap.tipoReporte || null;
      ref.formato = snap.formato || null;
      break;
    default:
      ref.nombre = snap.nombre || snap.nombre_etapa || null;
      if (snap.idfinca != null) ref.finca = label(related.fincas, snap.idfinca);
  }
  return Object.fromEntries(Object.entries(ref).filter(([, value]) => value != null && value !== ''));
}
