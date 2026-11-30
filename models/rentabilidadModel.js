import pool from '../config/db.js';
import { buildSummaryQuery, periodCondition, resolveDashboardPeriod } from './dashboardModel.js';

const toNumber = (value) => {
  if (value == null) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const pct = (num, den) => (den > 0 ? (num / den) * 100 : null);

const PENDIENTE = `LOWER(BTRIM(COALESCE(ep.nombre, ''))) <> 'pagado'`;

export function buildRentabilidadCultivosQuery() {
  return `
    SELECT c.idcultivo AS id,
           c.nombre,
           tc.nombre AS tipo,
           COALESCE(LOWER(BTRIM(e.nombre)), '') AS estado,
           TO_CHAR(c.fecha_inicio, 'DD/MM/YYYY') AS fecha_inicio,
           COALESCE(TO_CHAR(c.fecha_final, 'DD/MM/YYYY'), '--') AS fecha_final,
           (LEAST(COALESCE(c.fecha_final, CURRENT_DATE), CURRENT_DATE) - c.fecha_inicio) AS dias
    FROM cultivo c
    LEFT JOIN estado_cultivo e ON e.idestadocultivo = c.idestadocultivo
    LEFT JOIN tipos_cultivo tc ON tc.idtipocultivo = c.idtipocultivo
    WHERE c.idfinca = $1
      AND c.estado_registro = 1
    ORDER BY c.nombre;
  `;
}

// Costos del periodo por cultivo (NULL = costo general de la finca), categoría y etapa.
export function buildRentabilidadCostosQuery() {
  return `
    SELECT co.idcultivo,
           cc.idcategoria,
           cc.nombre AS categoria,
           et.nombre_etapa AS etapa,
           SUM(co.valor) AS total,
           COALESCE(SUM(co.valor) FILTER (WHERE ${PENDIENTE}), 0) AS pendiente
    FROM costo co
    JOIN subcategoria_costo sc ON sc.idsubcategoria = co.idsubcategoria
    JOIN categoria_costo cc ON cc.idcategoria = sc.idcategoria
    LEFT JOIN estado_pago ep ON ep.idestado_pago = co.idestado_pago
    LEFT JOIN etapa_cultivo ec ON ec.idetapacultivo = co.idetapa_cultivo
    LEFT JOIN etapas et ON et.idetapa = ec.idetapa
    LEFT JOIN cultivo c ON c.idcultivo = co.idcultivo
    WHERE co.idfinca = $1
      AND co.estado_registro = 1
      AND (co.idcultivo IS NULL OR c.estado_registro = 1)
      AND ${periodCondition('co.fecha')}
    GROUP BY co.idcultivo, cc.idcategoria, cc.nombre, et.nombre_etapa;
  `;
}

export function buildRentabilidadCosechasQuery() {
  return `
    SELECT ce.idcultivo,
           COALESCE(um.nombre, 'Sin unidad') AS unidad,
           SUM(ce.cantidad_cosechada)::numeric AS cantidad,
           SUM(ce.cantidad_cosechada::numeric * ce.precio_unitario) AS ingresos
    FROM cosecha ce
    JOIN cultivo c ON c.idcultivo = ce.idcultivo
    LEFT JOIN unidades_medidas um ON um.idunidadmedida = ce.idunidadmedida
    WHERE c.idfinca = $1
      AND c.estado_registro = 1
      AND ce.estado_registro = 1
      AND ${periodCondition('ce.fecha_cosecha')}
    GROUP BY ce.idcultivo, 2;
  `;
}

export const CATEGORIAS_QUERY = 'SELECT idcategoria, nombre FROM categoria_costo ORDER BY idcategoria;';

const addTo = (map, key, value) => map.set(key, (map.get(key) || 0) + value);

/**
 * Arma el análisis de rentabilidad a partir de las filas crudas.
 * Separado de la consulta para poder probarlo sin base de datos.
 */
export function assembleRentabilidad({ cultivoRows, costoRows, cosechaRows, categoriaRows }) {
  const categorias = categoriaRows.map((row) => row.nombre);

  const cultivos = new Map(cultivoRows.map((row) => [String(row.id), {
    id: row.id,
    nombre: row.nombre,
    tipo: row.tipo || null,
    estado: row.estado || '',
    fechaInicio: row.fecha_inicio || '--',
    fechaFinal: row.fecha_final || '--',
    dias: row.dias == null ? null : toNumber(row.dias),
    costo: 0,
    pendiente: 0,
    ingresos: 0,
    porCategoria: new Map(),
    porEtapa: new Map(),
    produccion: [],
  }]));

  const generalesPorCategoria = new Map();
  const etapasFinca = new Map();
  let costosGenerales = 0;
  let pendienteGeneral = 0;

  costoRows.forEach((row) => {
    const total = toNumber(row.total);
    const pendiente = toNumber(row.pendiente);
    if (row.idcultivo == null) {
      costosGenerales += total;
      pendienteGeneral += pendiente;
      addTo(generalesPorCategoria, row.categoria, total);
      return;
    }
    const cultivo = cultivos.get(String(row.idcultivo));
    if (!cultivo) return;
    cultivo.costo += total;
    cultivo.pendiente += pendiente;
    addTo(cultivo.porCategoria, row.categoria, total);
    const etapa = row.etapa || 'Sin etapa asociada';
    addTo(cultivo.porEtapa, etapa, total);
    addTo(etapasFinca, etapa, total);
  });

  cosechaRows.forEach((row) => {
    const cultivo = cultivos.get(String(row.idcultivo));
    if (!cultivo) return;
    const ingresos = toNumber(row.ingresos);
    cultivo.ingresos += ingresos;
    cultivo.produccion.push({ unidad: row.unidad, cantidad: toNumber(row.cantidad), ingresos });
  });

  const lista = [...cultivos.values()].map((c) => {
    const ganancia = c.ingresos - c.costo;
    const unicaUnidad = c.produccion.length === 1 && c.produccion[0].cantidad > 0 ? c.produccion[0] : null;
    return {
      id: c.id,
      nombre: c.nombre,
      tipo: c.tipo,
      estado: c.estado,
      fechaInicio: c.fechaInicio,
      fechaFinal: c.fechaFinal,
      dias: c.dias,
      ingresos: c.ingresos,
      costo: c.costo,
      pendiente: c.pendiente,
      ganancia,
      margen: pct(ganancia, c.ingresos),
      roi: pct(ganancia, c.costo),
      costosPorCategoria: categorias.map((categoria) => ({ categoria, total: c.porCategoria.get(categoria) || 0 })),
      costosPorEtapa: [...c.porEtapa.entries()]
        .map(([etapa, total]) => ({ etapa, total }))
        .sort((a, b) => b.total - a.total),
      produccion: c.produccion.sort((a, b) => b.cantidad - a.cantidad),
      unidad: unicaUnidad ? unicaUnidad.unidad : null,
      costoUnitario: unicaUnidad ? c.costo / unicaUnidad.cantidad : null,
      precioPromedio: unicaUnidad ? unicaUnidad.ingresos / unicaUnidad.cantidad : null,
    };
  });

  const ingresos = lista.reduce((acc, c) => acc + c.ingresos, 0);
  const costosCultivos = lista.reduce((acc, c) => acc + c.costo, 0);
  const costosTotales = costosCultivos + costosGenerales;
  const gananciaNeta = ingresos - costosTotales;

  return {
    categorias,
    summary: {
      ingresos,
      costosCultivos,
      costosGenerales,
      costosTotales,
      gananciaBruta: ingresos - costosCultivos,
      gananciaNeta,
      margenBruto: pct(ingresos - costosCultivos, ingresos),
      margenNeto: pct(gananciaNeta, ingresos),
      roi: pct(gananciaNeta, costosTotales),
      pendiente: lista.reduce((acc, c) => acc + c.pendiente, 0) + pendienteGeneral,
      cultivosConGanancia: lista.filter((c) => c.ingresos > 0 && c.ganancia > 0).length,
      cultivosConPerdida: lista.filter((c) => c.ingresos > 0 && c.ganancia < 0).length,
      cultivosSinIngresos: lista.filter((c) => c.ingresos === 0).length,
      totalCultivos: lista.length,
    },
    costosGeneralesPorCategoria: categorias
      .map((categoria) => ({ categoria, total: generalesPorCategoria.get(categoria) || 0 }))
      .filter((item) => item.total > 0),
    costosPorEtapa: [...etapasFinca.entries()]
      .map(([etapa, total]) => ({ etapa, total }))
      .sort((a, b) => b.total - a.total),
    cultivos: lista,
  };
}

export async function findRentabilidadByFinca(fincaId, filters = {}, today = new Date()) {
  const period = resolveDashboardPeriod(filters, today);
  const params = [fincaId, period.start, period.end];

  const [cultivosResult, costosResult, cosechasResult, categoriasResult, previousResult] = await Promise.all([
    pool.query(buildRentabilidadCultivosQuery(), [fincaId]),
    pool.query(buildRentabilidadCostosQuery(), params),
    pool.query(buildRentabilidadCosechasQuery(), params),
    pool.query(CATEGORIAS_QUERY),
    period.previous
      ? pool.query(buildSummaryQuery(), [fincaId, period.previous.start, period.previous.end])
      : Promise.resolve(null),
  ]);

  const data = assembleRentabilidad({
    cultivoRows: cultivosResult.rows,
    costoRows: costosResult.rows,
    cosechaRows: cosechasResult.rows,
    categoriaRows: categoriasResult.rows,
  });

  let previous = null;
  if (previousResult) {
    const row = previousResult.rows[0] || {};
    const costos = toNumber(row.costos);
    const ingresos = toNumber(row.ingresos);
    previous = {
      label: period.previous.label,
      ingresos,
      costos,
      gananciaNeta: ingresos - costos,
      margenNeto: pct(ingresos - costos, ingresos),
    };
  }

  return {
    period: { label: period.label, start: period.start, end: period.end, previousLabel: period.previous?.label || null },
    previous,
    ...data,
  };
}
