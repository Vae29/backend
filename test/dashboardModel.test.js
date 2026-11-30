import assert from 'node:assert/strict';
import test from 'node:test';
import pool from '../config/db.js';
import {
  buildCultivosQuery,
  buildDashboardAlerts,
  buildMonthlyTrendQuery,
  buildPendingPaymentsQuery,
  buildRecentActivitiesQuery,
  buildSummaryQuery,
  findDashboardByFinca,
  resolveDashboardPeriod,
} from '../models/dashboardModel.js';

const TODAY = new Date(Date.UTC(2026, 10, 30)); // 30/11/2026

test('periodo mes+año: rango del mes, mes anterior y 12 meses de tendencia', () => {
  const p = resolveDashboardPeriod({ month: 3, year: 2026 }, TODAY);
  assert.equal(p.start, '2026-03-01');
  assert.equal(p.end, '2026-04-01');
  assert.deepEqual(p.previous, { label: 'febrero 2026', start: '2026-02-01', end: '2026-03-01' });
  assert.equal(p.seriesStart, '2025-04-01');
  assert.equal(p.seriesEnd, '2026-03-01');
  assert.equal(p.label, 'Marzo 2026');
});

test('periodo enero compara contra diciembre del año anterior', () => {
  const p = resolveDashboardPeriod({ month: 1, year: 2026 }, TODAY);
  assert.equal(p.previous.start, '2025-12-01');
  assert.equal(p.previous.label, 'diciembre 2025');
});

test('periodo solo año y solo mes (usa el año en curso)', () => {
  const y = resolveDashboardPeriod({ year: 2025 }, TODAY);
  assert.equal(y.start, '2025-01-01');
  assert.equal(y.end, '2026-01-01');
  assert.equal(y.previous.start, '2024-01-01');
  assert.equal(y.seriesEnd, '2025-12-01');

  const m = resolveDashboardPeriod({ month: 5 }, TODAY);
  assert.equal(m.start, '2026-05-01');
});

test('sin filtros: todo el historial, sin comparación, tendencia de los últimos 12 meses', () => {
  const p = resolveDashboardPeriod({}, TODAY);
  assert.equal(p.start, null);
  assert.equal(p.end, null);
  assert.equal(p.previous, null);
  assert.equal(p.seriesStart, '2025-12-01');
  assert.equal(p.seriesEnd, '2026-11-01');
});

test('las consultas filtran por finca, registros activos y rango de fechas', () => {
  const summary = buildSummaryQuery();
  assert.match(summary, /co\.idfinca = \$1/);
  assert.match(summary, /co\.estado_registro = 1/);
  assert.match(summary, /\$2::date IS NULL OR co\.fecha >= \$2::date/);
  assert.match(summary, /\$3::date IS NULL OR co\.fecha < \$3::date/);
  assert.match(summary, /cantidad_cosechada::numeric \* ce\.precio_unitario/);

  const trend = buildMonthlyTrendQuery();
  assert.match(trend, /generate_series\(\$2::date, \$3::date, INTERVAL '1 month'\)/);
  assert.match(trend, /LEFT JOIN co ON co\.mes = meses\.mes/);

  const cultivos = buildCultivosQuery();
  assert.match(cultivos, /LOWER\(BTRIM\(ee\.nombre\)\) = 'en proceso'/);
  assert.match(cultivos, /c\.idfinca = \$1/);
});

test('cuentas por pagar no dependen del periodo y excluyen lo pagado', () => {
  const q = buildPendingPaymentsQuery();
  assert.match(q, /<> 'pagado'/);
  assert.doesNotMatch(q, /\$2/);
});

test('actividades recientes no incluyen costos de otras fincas', () => {
  const q = buildRecentActivitiesQuery();
  assert.match(q, /FROM costo co[\s\S]*WHERE co\.idfinca = \$1/);
});

test('findDashboardByFinca arma el resumen, la comparación y la forma de rentabilidad', async (t) => {
  const calls = [];
  t.mock.method(pool, 'query', async (query, params) => {
    calls.push({ query, params });
    if (query.includes('costos_generales')) {
      const isPrevious = params[1] === '2026-02-01';
      return { rows: [{ costos: isPrevious ? '100' : '200', costos_generales: '50', num_costos: '3', ingresos: isPrevious ? '300' : '500', num_cosechas: '2' }] };
    }
    if (query.includes('etapa_actual AS')) {
      return {
        rows: [{
          id: 7, nombre: 'Café', estado: 'en proceso', fecha_inicio: '01/01/2026', fecha_final: '--',
          dias_transcurridos: 30, dias_para_fin: null, etapa_actual: null,
          costo: '150', ingresos: '500', costo_total: '150', ingresos_total: '500',
        }],
      };
    }
    if (query.includes('generate_series')) {
      return { rows: [{ periodo: '2026-03', costos: '200', ingresos: '500' }] };
    }
    return { rows: [] };
  });

  const data = await findDashboardByFinca(1, { month: 3, year: 2026 }, TODAY);

  assert.equal(calls.length, 9);
  assert.equal(data.summary.costos, 200);
  assert.equal(data.summary.ganancia, 300);
  assert.equal(data.summary.margen, 60);
  assert.equal(data.previousSummary.costos, 100);
  assert.equal(data.previousSummary.label, 'febrero 2026');
  assert.equal(data.monthlyTrend[0].label, 'mar 26');
  assert.equal(data.monthlyTrend[0].ganancia, 300);
  assert.deepEqual(data.rentability[0], {
    id: 7, nombre: 'Café', estado: 'en proceso', estado_registro: 'ACTIVO',
    fechaInicio: '01/01/2026', fechaFinal: '--', ingresos: 500, costo: 150, ganancia: 350, margen: 70,
  });
  assert.ok(data.alerts.some((a) => a.title === 'Cultivo sin etapa en proceso'));
  assert.ok(data.alerts.some((a) => a.title === 'Aumento de costos'));
});

test('alertas: pérdida, fecha vencida y pagos antiguos, ordenadas por gravedad', () => {
  const alerts = buildDashboardAlerts({
    cultivos: [
      { id: 1, nombre: 'Maíz', estado: 'finalizado', costoTotal: 900, ingresosTotal: 400 },
      { id: 2, nombre: 'Papa', estado: 'en proceso', etapaActual: 'Siembra', diasParaFin: -3, fechaFinal: '27/11/2026', costoTotal: 0, ingresosTotal: 0 },
    ],
    pending: { count: 1, items: [{ descripcion: 'Abono', valor: 1000, dias: 45 }] },
    summary: { costos: 0 },
    previousSummary: null,
    period: { previous: null },
  });

  assert.deepEqual(alerts.map((a) => a.type), ['danger', 'warning', 'warning']);
  assert.equal(alerts[0].title, 'Cultivo cerrado con pérdida');
  assert.ok(alerts.some((a) => a.title === 'Fecha de finalización vencida'));
  assert.ok(alerts.some((a) => a.title === 'Pagos pendientes con más de 30 días'));
});
