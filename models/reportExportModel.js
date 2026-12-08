import pool from '../config/db.js';

export const REPORT_FILTER_KEYS = [
  'fincaId',
  'cultivoId',
  'categoriaId',
  'subcategoriaId',
  'usuarioId',
  'estadoId',
  'tipoCultivoId',
  'etapaId',
  'fechaInicio',
  'fechaFin',
];

export async function getReportModelContext(fincaId, userId = null) {
  const result = await pool.query(
    `SELECT f.nombre AS finca,
            COALESCE(u.primer_nombre || ' ' || u.primer_apellido, '') AS usuario
     FROM finca f
     LEFT JOIN usuario u ON u.id_usuario = $2 AND u.estado_registro = 1
     WHERE f.idfinca = $1 AND f.estado_registro = 1`,
    [fincaId, userId]
  );
  return result.rows[0] || { finca: null, usuario: null };
}

export async function getReportExportContext(userId, fincaId) {
  const result = await pool.query(
    `SELECT f.nombre AS finca,
            u.primer_nombre || ' ' || u.primer_apellido AS usuario
     FROM finca f
     JOIN usuario u ON u.id_usuario = $1 AND u.estado_registro = 1
     WHERE f.idfinca = $2 AND f.estado_registro = 1`,
    [userId, fincaId]
  );
  if (!result.rowCount) {
    throw Object.assign(new Error('La finca seleccionada no existe o está archivada.'), {
      statusCode: 400,
    });
  }
  return result.rows[0];
}

const READABLE_FILTERS = [
  ['cultivoId', 'Cultivo', 'SELECT nombre FROM cultivo WHERE idcultivo = $1'],
  ['tipoCultivoId', 'Tipo de cultivo', 'SELECT nombre FROM tipos_cultivo WHERE idtipocultivo = $1'],
  ['etapaId', 'Etapa', 'SELECT nombre_etapa FROM etapas WHERE idetapa = $1'],
  ['estadoId', 'Estado del cultivo', 'SELECT nombre FROM estado_cultivo WHERE idestadocultivo = $1'],
  ['categoriaId', 'Categoría de gasto', 'SELECT nombre FROM categoria_costo WHERE idcategoria = $1'],
  ['subcategoriaId', 'Subcategoría de gasto', 'SELECT nombre FROM subcategoria_costo WHERE idsubcategoria = $1'],
  [
    'usuarioId',
    'Trabajador',
    "SELECT CONCAT_WS(' ', primer_nombre, primer_apellido) FROM usuario WHERE id_usuario = $1",
  ],
];

// Convierte los filtros (que llegan como IDs) en frases que la dueña entienda,
// por ejemplo "Cultivo: Café". Si una consulta falla se usa el número, para
// que la exportación nunca se caiga por esto.
export async function describeReportFilters(filters = {}) {
  const labels = [];
  for (const [key, label, query] of READABLE_FILTERS) {
    const value = filters[key];
    if (value == null || value === '') continue;
    let name = null;
    try {
      const result = await pool.query(`${query} LIMIT 1`, [value]);
      name = result.rows[0] ? Object.values(result.rows[0])[0] : null;
    } catch {
      name = null;
    }
    labels.push(`${label}: ${name || `n.º ${value}`}`);
  }
  return labels;
}

export async function recordReportExport({
  fincaId,
  reportType,
  format,
  filters,
  rowCount,
}) {
  const result = await pool.query(
    `SELECT public.fn_auditoria_registrar_evento(
       $1::text,
       'EXPORTACION'::text,
       'reportes'::text,
       NULL::bigint,
       $2::text,
       $3::jsonb
     ) AS id`,
    [
      'REPORTES',
      `Exportación ${reportType} (${format}) para finca ${fincaId}; filas: ${rowCount}.`,
      JSON.stringify({
        fincaId,
        tipoReporte: reportType,
        formato: format,
        filtros: filters,
        numeroFilas: rowCount,
      }),
    ]
  );
  return result.rows[0].id;
}

export async function recordReportQuery({ reportType, filters, rowCount }) {
  const safeFilters = Object.fromEntries(
    REPORT_FILTER_KEYS
      .filter((key) => filters && Object.prototype.hasOwnProperty.call(filters, key))
      .map((key) => [key, filters[key]])
      .filter(([, value]) => value == null || ['string', 'number', 'boolean'].includes(typeof value))
  );
  const result = await pool.query(
    `SELECT public.fn_auditoria_registrar_evento(
       'REPORTES'::text,
       'CONSULTA_REPORTE'::text,
       'reportes'::text,
       NULL::bigint,
       $1::text,
       $2::jsonb
     ) AS id`,
    [
      `Consulta del reporte ${reportType}; filas encontradas: ${rowCount}.`,
      JSON.stringify({
        tipoReporte: reportType,
        filtros: safeFilters,
        numeroFilas: rowCount,
      }),
    ]
  );
  return result.rows[0].id;
}
