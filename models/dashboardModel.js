import pool from '../config/db.js';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const toNumber = (value) => {
  if (value == null) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const toIsoDate = (date) => date.toISOString().slice(0, 10);
const monthStart = (year, monthIndex) => new Date(Date.UTC(year, monthIndex, 1));
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

const margenPct = (ingresos, costos) => (ingresos > 0 ? ((ingresos - costos) / ingresos) * 100 : null);

/**
 * Traduce el filtro mes/año a rangos de fechas [inicio, fin):
 * - el periodo consultado,
 * - el periodo anterior (para comparar), si existe,
 * - la ventana de meses que se dibuja en la tendencia.
 * Un mes sin año se interpreta como ese mes del año en curso.
 */
export function resolveDashboardPeriod({ month = null, year = null } = {}, today = new Date()) {
  const currentYear = today.getUTCFullYear();
  const effectiveYear = year || (month ? currentYear : null);

  if (effectiveYear && month) {
    const start = monthStart(effectiveYear, month - 1);
    const end = monthStart(effectiveYear, month);
    const prevStart = monthStart(effectiveYear, month - 2);
    return {
      label: `${capitalize(MESES[month - 1])} ${effectiveYear}`,
      start: toIsoDate(start),
      end: toIsoDate(end),
      previous: {
        label: `${MESES[prevStart.getUTCMonth()]} ${prevStart.getUTCFullYear()}`,
        start: toIsoDate(prevStart),
        end: toIsoDate(start),
      },
      seriesStart: toIsoDate(monthStart(effectiveYear, month - 12)),
      seriesEnd: toIsoDate(start),
    };
  }

  if (effectiveYear) {
    return {
      label: `Año ${effectiveYear}`,
      start: toIsoDate(monthStart(effectiveYear, 0)),
      end: toIsoDate(monthStart(effectiveYear + 1, 0)),
      previous: {
        label: `${effectiveYear - 1}`,
        start: toIsoDate(monthStart(effectiveYear - 1, 0)),
        end: toIsoDate(monthStart(effectiveYear, 0)),
      },
      seriesStart: toIsoDate(monthStart(effectiveYear, 0)),
      seriesEnd: toIsoDate(monthStart(effectiveYear, 11)),
    };
  }

  const currentMonth = today.getUTCMonth();
  return {
    label: 'Todo el historial',
    start: null,
    end: null,
    previous: null,
    seriesStart: toIsoDate(monthStart(currentYear, currentMonth - 11)),
    seriesEnd: toIsoDate(monthStart(currentYear, currentMonth)),
  };
}

// Filtro de periodo sobre una columna de fecha: $2 = inicio (incluido), $3 = fin (excluido). NULL = sin límite.
export const periodCondition = (column) => `($2::date IS NULL OR ${column} >= $2::date) AND ($3::date IS NULL OR ${column} < $3::date)`;

// Estado de pago: todo lo que no esté "Pagado" cuenta como pendiente.
const PENDIENTE = `LOWER(BTRIM(COALESCE(ep.nombre, ''))) <> 'pagado'`;

export function buildSummaryQuery() {
  return `
    WITH co AS (
      SELECT COALESCE(SUM(co.valor), 0) AS costos,
             COALESCE(SUM(co.valor) FILTER (WHERE co.idcultivo IS NULL), 0) AS costos_generales,
             COUNT(*) AS num_costos
      FROM costo co
      WHERE co.idfinca = $1
        AND co.estado_registro = 1
        AND ${periodCondition('co.fecha')}
    ),
    ce AS (
      SELECT COALESCE(SUM(ce.cantidad_cosechada::numeric * ce.precio_unitario), 0) AS ingresos,
             COUNT(*) AS num_cosechas
      FROM cosecha ce
      JOIN cultivo c ON c.idcultivo = ce.idcultivo
      WHERE c.idfinca = $1
        AND c.estado_registro = 1
        AND ce.estado_registro = 1
        AND ${periodCondition('ce.fecha_cosecha')}
    )
    SELECT co.costos, co.costos_generales, co.num_costos, ce.ingresos, ce.num_cosechas
    FROM co, ce;
  `;
}

export function buildMonthlyTrendQuery() {
  // $2 = primer mes de la serie, $3 = último mes de la serie (ambos día 1).
  return `
    WITH meses AS (
      SELECT generate_series($2::date, $3::date, INTERVAL '1 month')::date AS mes
    ),
    co AS (
      SELECT date_trunc('month', co.fecha)::date AS mes, SUM(co.valor) AS costos
      FROM costo co
      WHERE co.idfinca = $1
        AND co.estado_registro = 1
        AND co.fecha >= $2::date
        AND co.fecha < ($3::date + INTERVAL '1 month')
      GROUP BY 1
    ),
    ce AS (
      SELECT date_trunc('month', ce.fecha_cosecha)::date AS mes,
             SUM(ce.cantidad_cosechada::numeric * ce.precio_unitario) AS ingresos
      FROM cosecha ce
      JOIN cultivo c ON c.idcultivo = ce.idcultivo
      WHERE c.idfinca = $1
        AND c.estado_registro = 1
        AND ce.estado_registro = 1
        AND ce.fecha_cosecha >= $2::date
        AND ce.fecha_cosecha < ($3::date + INTERVAL '1 month')
      GROUP BY 1
    )
    SELECT TO_CHAR(meses.mes, 'YYYY-MM') AS periodo,
           COALESCE(co.costos, 0) AS costos,
           COALESCE(ce.ingresos, 0) AS ingresos
    FROM meses
    LEFT JOIN co ON co.mes = meses.mes
    LEFT JOIN ce ON ce.mes = meses.mes
    ORDER BY meses.mes;
  `;
}

export function buildCultivosQuery() {
  return `
    WITH costos_periodo AS (
      SELECT co.idcultivo, SUM(co.valor) AS costo
      FROM costo co
      WHERE co.idcultivo IS NOT NULL
        AND co.estado_registro = 1
        AND ${periodCondition('co.fecha')}
      GROUP BY co.idcultivo
    ),
    ingresos_periodo AS (
      SELECT ce.idcultivo,
             SUM(ce.cantidad_cosechada::numeric * ce.precio_unitario) AS ingresos
      FROM cosecha ce
      WHERE ce.estado_registro = 1
        AND ${periodCondition('ce.fecha_cosecha')}
      GROUP BY ce.idcultivo
    ),
    costos_total AS (
      SELECT co.idcultivo, SUM(co.valor) AS costo
      FROM costo co
      WHERE co.idcultivo IS NOT NULL AND co.estado_registro = 1
      GROUP BY co.idcultivo
    ),
    ingresos_total AS (
      SELECT ce.idcultivo, SUM(ce.cantidad_cosechada::numeric * ce.precio_unitario) AS ingresos
      FROM cosecha ce
      WHERE ce.estado_registro = 1
      GROUP BY ce.idcultivo
    ),
    etapa_actual AS (
      SELECT DISTINCT ON (ec.idcultivo) ec.idcultivo, et.nombre_etapa
      FROM etapa_cultivo ec
      JOIN etapas et ON et.idetapa = ec.idetapa
      JOIN estado_cultivo ee ON ee.idestadocultivo = ec.idestadocultivo
      WHERE ec.estado_registro = 1
        AND LOWER(BTRIM(ee.nombre)) = 'en proceso'
      ORDER BY ec.idcultivo, ec.fecha_inicio DESC, ec.idetapacultivo DESC
    )
    SELECT c.idcultivo AS id,
           c.nombre,
           COALESCE(LOWER(BTRIM(e.nombre)), '') AS estado,
           TO_CHAR(c.fecha_inicio, 'DD/MM/YYYY') AS fecha_inicio,
           COALESCE(TO_CHAR(c.fecha_final, 'DD/MM/YYYY'), '--') AS fecha_final,
           (CURRENT_DATE - c.fecha_inicio) AS dias_transcurridos,
           (c.fecha_final - CURRENT_DATE) AS dias_para_fin,
           ea.nombre_etapa AS etapa_actual,
           COALESCE(cp.costo, 0) AS costo,
           COALESCE(ip.ingresos, 0) AS ingresos,
           COALESCE(ct.costo, 0) AS costo_total,
           COALESCE(it.ingresos, 0) AS ingresos_total
    FROM cultivo c
    LEFT JOIN estado_cultivo e ON e.idestadocultivo = c.idestadocultivo
    LEFT JOIN costos_periodo cp ON cp.idcultivo = c.idcultivo
    LEFT JOIN ingresos_periodo ip ON ip.idcultivo = c.idcultivo
    LEFT JOIN costos_total ct ON ct.idcultivo = c.idcultivo
    LEFT JOIN ingresos_total it ON it.idcultivo = c.idcultivo
    LEFT JOIN etapa_actual ea ON ea.idcultivo = c.idcultivo
    WHERE c.idfinca = $1
      AND c.estado_registro = 1
    ORDER BY c.nombre;
  `;
}

export function buildCostByCategoryQuery() {
  return `
    SELECT cc.nombre AS categoria,
           SUM(co.valor) AS total,
           COUNT(*) AS registros
    FROM costo co
    JOIN subcategoria_costo sc ON sc.idsubcategoria = co.idsubcategoria
    JOIN categoria_costo cc ON cc.idcategoria = sc.idcategoria
    WHERE co.idfinca = $1
      AND co.estado_registro = 1
      AND ${periodCondition('co.fecha')}
    GROUP BY cc.idcategoria, cc.nombre
    ORDER BY total DESC, cc.nombre;
  `;
}

export function buildTopSubcategoriesQuery() {
  return `
    SELECT sc.nombre AS subcategoria,
           cc.nombre AS categoria,
           SUM(co.valor) AS total,
           COUNT(*) AS registros
    FROM costo co
    JOIN subcategoria_costo sc ON sc.idsubcategoria = co.idsubcategoria
    JOIN categoria_costo cc ON cc.idcategoria = sc.idcategoria
    WHERE co.idfinca = $1
      AND co.estado_registro = 1
      AND ${periodCondition('co.fecha')}
    GROUP BY sc.idsubcategoria, sc.nombre, cc.nombre
    ORDER BY total DESC, sc.nombre
    LIMIT 6;
  `;
}

export function buildProductionByUnitQuery() {
  return `
    SELECT COALESCE(um.nombre, 'Sin unidad') AS unidad,
           SUM(ce.cantidad_cosechada)::numeric AS total
    FROM cosecha ce
    JOIN cultivo c ON c.idcultivo = ce.idcultivo
    LEFT JOIN unidades_medidas um ON um.idunidadmedida = ce.idunidadmedida
    WHERE c.idfinca = $1
      AND c.estado_registro = 1
      AND ce.estado_registro = 1
      AND ${periodCondition('ce.fecha_cosecha')}
    GROUP BY 1
    ORDER BY total DESC;
  `;
}

// Cuentas por pagar: es un saldo vigente, así que no depende del filtro de periodo.
export function buildPendingPaymentsQuery() {
  return `
    SELECT co.idcosto AS id,
           COALESCE(NULLIF(BTRIM(co.descripcion), ''), sc.nombre, 'Costo') AS descripcion,
           sc.nombre AS subcategoria,
           c.nombre AS cultivo,
           co.valor,
           TO_CHAR(co.fecha, 'DD/MM/YYYY') AS fecha,
           (CURRENT_DATE - co.fecha) AS dias,
           COUNT(*) OVER () AS total_registros,
           SUM(co.valor) OVER () AS total_valor
    FROM costo co
    LEFT JOIN estado_pago ep ON ep.idestado_pago = co.idestado_pago
    LEFT JOIN subcategoria_costo sc ON sc.idsubcategoria = co.idsubcategoria
    LEFT JOIN cultivo c ON c.idcultivo = co.idcultivo
    WHERE co.idfinca = $1
      AND co.estado_registro = 1
      AND ${PENDIENTE}
    ORDER BY co.fecha ASC, co.valor DESC
    LIMIT 6;
  `;
}

export function buildRecentActivitiesQuery() {
  return `
    SELECT * FROM (
      SELECT 'cosecha' AS type,
             ce.fecha_cosecha AS occurred_at,
             ce.idcosecha AS ref_id,
             'Cosecha registrada' AS title,
             c.nombre AS cultivo,
             CONCAT(trim_scale(ce.cantidad_cosechada::numeric), ' ', COALESCE(um.nombre, '')) AS detalle,
             (ce.cantidad_cosechada::numeric * ce.precio_unitario) AS monto
      FROM cosecha ce
      JOIN cultivo c ON c.idcultivo = ce.idcultivo
      LEFT JOIN unidades_medidas um ON um.idunidadmedida = ce.idunidadmedida
      WHERE c.idfinca = $1
        AND c.estado_registro = 1
        AND ce.estado_registro = 1
        AND ${periodCondition('ce.fecha_cosecha')}

      UNION ALL

      SELECT 'costo',
             co.fecha,
             co.idcosto,
             CONCAT('Costo: ', COALESCE(sc.nombre, 'sin subcategoría')),
             c.nombre,
             COALESCE(NULLIF(BTRIM(co.descripcion), ''), cc.nombre),
             co.valor
      FROM costo co
      LEFT JOIN cultivo c ON c.idcultivo = co.idcultivo
      LEFT JOIN subcategoria_costo sc ON sc.idsubcategoria = co.idsubcategoria
      LEFT JOIN categoria_costo cc ON cc.idcategoria = sc.idcategoria
      WHERE co.idfinca = $1
        AND co.estado_registro = 1
        AND ${periodCondition('co.fecha')}

      UNION ALL

      SELECT 'etapa',
             ec.fecha_inicio,
             ec.idetapacultivo,
             CONCAT('Etapa iniciada: ', COALESCE(et.nombre_etapa, 'Etapa')),
             c.nombre,
             NULLIF(BTRIM(ec.descripcion), ''),
             NULL::numeric
      FROM etapa_cultivo ec
      JOIN cultivo c ON c.idcultivo = ec.idcultivo
      LEFT JOIN etapas et ON et.idetapa = ec.idetapa
      WHERE c.idfinca = $1
        AND c.estado_registro = 1
        AND ec.estado_registro = 1
        AND ${periodCondition('ec.fecha_inicio')}

      UNION ALL

      SELECT 'cultivo',
             c.fecha_inicio,
             c.idcultivo,
             'Cultivo iniciado',
             c.nombre,
             NULL,
             NULL::numeric
      FROM cultivo c
      WHERE c.idfinca = $1
        AND c.estado_registro = 1
        AND ${periodCondition('c.fecha_inicio')}
    ) actividades
    ORDER BY occurred_at DESC, ref_id DESC
    LIMIT 8;
  `;
}

const formatMoney = (value) => `$${Math.round(toNumber(value)).toLocaleString('es-CO')}`;

const monthLabel = (periodo) => {
  const [year, month] = String(periodo).split('-').map(Number);
  return `${MESES_CORTOS[month - 1] || periodo} ${String(year).slice(-2)}`;
};

const ALERT_ORDER = { danger: 0, warning: 1, info: 2, success: 3 };

export function buildDashboardAlerts({ cultivos = [], pending = { count: 0, items: [] }, summary, previousSummary, period }) {
  const alerts = [];
  const enProceso = cultivos.filter((c) => c.estado === 'en proceso');

  const sinEtapa = enProceso.filter((c) => !c.etapaActual);
  if (sinEtapa.length > 0) {
    alerts.push({
      type: 'warning',
      title: sinEtapa.length === 1 ? 'Cultivo sin etapa en proceso' : `${sinEtapa.length} cultivos sin etapa en proceso`,
      message: `${sinEtapa.map((c) => c.nombre).join(', ')}: no admite nuevos costos ni cosechas hasta iniciar una etapa.`,
      cultivoId: sinEtapa.length === 1 ? sinEtapa[0].id : null,
    });
  }

  const conPerdida = cultivos.filter((c) => c.estado === 'finalizado' && c.costoTotal > c.ingresosTotal);
  conPerdida.slice(0, 2).forEach((c) => {
    alerts.push({
      type: 'danger',
      title: 'Cultivo cerrado con pérdida',
      message: `${c.nombre} terminó con costos de ${formatMoney(c.costoTotal)} frente a ingresos de ${formatMoney(c.ingresosTotal)}.`,
      cultivoId: c.id,
    });
  });

  enProceso
    .filter((c) => c.diasParaFin != null && c.diasParaFin < 0)
    .slice(0, 2)
    .forEach((c) => {
      alerts.push({
        type: 'warning',
        title: 'Fecha de finalización vencida',
        message: `${c.nombre} debía terminar el ${c.fechaFinal} y sigue en proceso. Actualiza la fecha o finalízalo.`,
        cultivoId: c.id,
      });
    });

  enProceso
    .filter((c) => c.diasParaFin != null && c.diasParaFin >= 0 && c.diasParaFin <= 7)
    .slice(0, 2)
    .forEach((c) => {
      alerts.push({
        type: 'info',
        title: 'Cultivo próximo a finalizar',
        message: `${c.nombre} finaliza el ${c.fechaFinal} (${c.diasParaFin === 0 ? 'hoy' : `en ${c.diasParaFin} días`}).`,
        cultivoId: c.id,
      });
    });

  const vencidos = (pending.items || []).filter((item) => item.dias > 30);
  if (vencidos.length > 0) {
    alerts.push({
      type: 'warning',
      title: 'Pagos pendientes con más de 30 días',
      message: `El más antiguo es "${vencidos[0].descripcion}" por ${formatMoney(vencidos[0].valor)} (${vencidos[0].dias} días).`,
    });
  }

  if (previousSummary && previousSummary.costos > 0 && summary.costos > previousSummary.costos * 1.25) {
    const pct = Math.round(((summary.costos - previousSummary.costos) / previousSummary.costos) * 100);
    alerts.push({
      type: 'warning',
      title: 'Aumento de costos',
      message: `Los costos subieron ${pct}% frente a ${period.previous.label} (${formatMoney(previousSummary.costos)} → ${formatMoney(summary.costos)}).`,
    });
  }

  const rentables = cultivos
    .filter((c) => c.ingresosTotal > 0)
    .map((c) => ({ ...c, margenTotal: margenPct(c.ingresosTotal, c.costoTotal) }))
    .sort((a, b) => b.margenTotal - a.margenTotal);
  if (rentables[0] && rentables[0].margenTotal >= 30) {
    alerts.push({
      type: 'success',
      title: 'Cultivo más rentable',
      message: `${rentables[0].nombre} acumula un margen del ${Math.round(rentables[0].margenTotal)}% (${formatMoney(rentables[0].ingresosTotal - rentables[0].costoTotal)} de ganancia).`,
      cultivoId: rentables[0].id,
    });
  }

  return alerts.sort((a, b) => ALERT_ORDER[a.type] - ALERT_ORDER[b.type]).slice(0, 6);
}

export async function findDashboardByFinca(fincaId, filters = {}, today = new Date()) {
  const period = resolveDashboardPeriod(filters, today);
  const params = [fincaId, period.start, period.end];

  const [
    summaryResult,
    previousResult,
    trendResult,
    cultivosResult,
    categoryResult,
    subcategoryResult,
    productionResult,
    pendingResult,
    activitiesResult,
  ] = await Promise.all([
    pool.query(buildSummaryQuery(), params),
    period.previous
      ? pool.query(buildSummaryQuery(), [fincaId, period.previous.start, period.previous.end])
      : Promise.resolve(null),
    pool.query(buildMonthlyTrendQuery(), [fincaId, period.seriesStart, period.seriesEnd]),
    pool.query(buildCultivosQuery(), params),
    pool.query(buildCostByCategoryQuery(), params),
    pool.query(buildTopSubcategoriesQuery(), params),
    pool.query(buildProductionByUnitQuery(), params),
    pool.query(buildPendingPaymentsQuery(), [fincaId]),
    pool.query(buildRecentActivitiesQuery(), params),
  ]);

  const cultivos = cultivosResult.rows.map((row) => {
    const costo = toNumber(row.costo);
    const ingresos = toNumber(row.ingresos);
    return {
      id: row.id,
      nombre: row.nombre,
      estado: row.estado || '',
      etapaActual: row.etapa_actual || null,
      fechaInicio: row.fecha_inicio || '--',
      fechaFinal: row.fecha_final || '--',
      diasTranscurridos: row.dias_transcurridos == null ? null : toNumber(row.dias_transcurridos),
      diasParaFin: row.dias_para_fin == null ? null : toNumber(row.dias_para_fin),
      costo,
      ingresos,
      ganancia: ingresos - costo,
      margen: margenPct(ingresos, costo),
      costoTotal: toNumber(row.costo_total),
      ingresosTotal: toNumber(row.ingresos_total),
    };
  });

  const summaryRow = summaryResult.rows[0] || {};
  const production = productionResult.rows.map((row) => ({ unidad: row.unidad, total: toNumber(row.total) }));
  const costos = toNumber(summaryRow.costos);
  const ingresos = toNumber(summaryRow.ingresos);
  const countEstado = (estado) => cultivos.filter((c) => c.estado === estado).length;

  const summary = {
    costos,
    ingresos,
    ganancia: ingresos - costos,
    margen: margenPct(ingresos, costos),
    costosGenerales: toNumber(summaryRow.costos_generales),
    numCostos: toNumber(summaryRow.num_costos),
    numCosechas: toNumber(summaryRow.num_cosechas),
    produccion: production,
    produccionKg: production.reduce((acc, item) => acc + item.total, 0),
    totalCultivos: cultivos.length,
    cultivosActivos: cultivos.filter((c) => c.estado !== 'finalizado' && c.estado !== 'perdido').length,
    cultivosFinalizados: countEstado('finalizado'),
  };

  let previousSummary = null;
  if (previousResult) {
    const prevRow = previousResult.rows[0] || {};
    const prevCostos = toNumber(prevRow.costos);
    const prevIngresos = toNumber(prevRow.ingresos);
    previousSummary = {
      label: period.previous.label,
      costos: prevCostos,
      ingresos: prevIngresos,
      ganancia: prevIngresos - prevCostos,
      margen: margenPct(prevIngresos, prevCostos),
    };
  }

  const estadoCounts = new Map();
  cultivos.forEach((c) => {
    const key = c.estado || 'sin estado';
    estadoCounts.set(key, (estadoCounts.get(key) || 0) + 1);
  });
  const cultivosPorEstado = [...estadoCounts.entries()].map(([estado, total]) => ({ estado, total }));

  const monthlyTrend = trendResult.rows.map((row) => {
    const c = toNumber(row.costos);
    const i = toNumber(row.ingresos);
    return { periodo: row.periodo, label: monthLabel(row.periodo), costos: c, ingresos: i, ganancia: i - c };
  });

  const pendingRows = pendingResult.rows;
  const pendingPayments = {
    total: toNumber(pendingRows[0]?.total_valor),
    count: toNumber(pendingRows[0]?.total_registros),
    items: pendingRows.map((row) => ({
      id: row.id,
      descripcion: row.descripcion,
      subcategoria: row.subcategoria,
      cultivo: row.cultivo || null,
      valor: toNumber(row.valor),
      fecha: row.fecha,
      dias: toNumber(row.dias),
    })),
  };

  const costByCategory = categoryResult.rows.map((row) => ({
    categoria: row.categoria,
    total: toNumber(row.total),
    registros: toNumber(row.registros),
  }));

  const topSubcategories = subcategoryResult.rows.map((row) => ({
    subcategoria: row.subcategoria,
    categoria: row.categoria,
    total: toNumber(row.total),
    registros: toNumber(row.registros),
  }));

  const recentActivities = activitiesResult.rows.map((row) => ({
    type: row.type,
    title: row.title,
    cultivo: row.cultivo || null,
    detalle: row.detalle || null,
    monto: row.monto == null ? null : toNumber(row.monto),
    occurredAt: row.occurred_at instanceof Date ? toIsoDate(row.occurred_at) : row.occurred_at,
  }));

  // Misma forma que antes: la usa la sección de Rentabilidad.
  const rentability = cultivos.map((c) => ({
    id: c.id,
    nombre: c.nombre,
    estado: c.estado || 'Sin estado',
    estado_registro: 'ACTIVO',
    fechaInicio: c.fechaInicio,
    fechaFinal: c.fechaFinal,
    ingresos: c.ingresos,
    costo: c.costo,
    ganancia: c.ganancia,
    margen: c.margen ?? 0,
  }));

  const alerts = buildDashboardAlerts({ cultivos, pending: pendingPayments, summary, previousSummary, period });

  return {
    period: {
      label: period.label,
      start: period.start,
      end: period.end,
      previousLabel: period.previous?.label || null,
    },
    summary,
    previousSummary,
    monthlyTrend,
    costByCategory,
    topSubcategories,
    pendingPayments,
    cultivos,
    cultivosPorEstado,
    rentability,
    recentActivities,
    alerts,
  };
}
