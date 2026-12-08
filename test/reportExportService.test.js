import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { assembleCostsReportModel } from '../models/reportModel.js';
import { generateReportExport } from '../services/reportExportService.js';

const context = { finca: 'Finca Norte', usuario: 'Ana Administradora' };

test('CSV export uses UTF-8 BOM, semicolon delimiter and raw values', async () => {
  const report = await generateReportExport({
    reportType: 'costos',
    format: 'csv',
    rows: [{
      codigo_contable: '7105',
      categoria: 'Materia; prima',
      subcategoria: 'Insumos',
      cultivo: 'Café',
      tipo_cultivo: 'CAFÉ',
      etapa: 'Siembra',
      fecha: '2026-03-05',
      valor: '1250000.50',
      descripcion: 'Compra "A"',
      origen: 'CULTIVO',
    }],
    filters: { fincaId: 1 },
    context,
  });

  const csv = report.buffer.toString('utf8');
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /Código contable;Categoría/);
  assert.match(csv, /7105;"Materia; prima"/);
  assert.match(csv, /2026-03-05;1250000\.50/);
  assert.match(csv, /"Compra ""A"""/);
  assert.equal(report.rowCount, 1);
});

test('PDF export is generated from report data as a selectable-text PDF', async () => {
  const report = await generateReportExport({
    reportType: 'rentabilidad',
    format: 'pdf',
    rows: [{
      cultivo: 'Café',
      tipo_cultivo: 'CAFÉ',
      etapa: 'Producción',
      total_costos: 300000,
      total_ingresos: 500000,
      ganancia: 200000,
      costo_unitario: 1500,
      unidad_base: 'kg',
    }],
    filters: { fincaId: 1 },
    context,
  });

  assert.equal(report.buffer.subarray(0, 4).toString('ascii'), '%PDF');
  assert.equal(report.rowCount, 1);
});

const assignmentWorkerRows = [{
  id: 7,
  nombre: 'Ana Pérez',
  rol: 'Administradora',
  estado: 'Activo',
  fincas_asignadas: 1,
  fincas: ['Finca Norte'],
  cultivos_asignados: 1,
  cultivos: ['Tomate'],
  production_summary: {
    totalsByBaseUnit: [{ unidad: 'kg', cantidad: 120 }],
    totalsByOriginalUnit: [{ unidad: 'kg', cantidad: 120 }, { unidad: 'caja', cantidad: 3 }],
    excludedHarvestCount: 1,
    harvestCount: 4,
  },
  costos_registrados: 50000,
  fuente: 'asignaciones',
}, {
  id: null,
  nombre: 'Sin usuario',
  fincas_asignadas: 0,
  fincas: [],
  cultivos_asignados: 0,
  cultivos: [],
  production_summary: null,
  costos_registrados: 2500,
  fuente: 'asignaciones',
}];

test('assignment worker CSV uses its title, explicit headers and registered cost values without notices', async () => {
  const report = await generateReportExport({
    reportType: 'trabajador',
    format: 'csv',
    rows: assignmentWorkerRows,
    filters: { fincaId: 1 },
    context,
    fuente: 'asignaciones',
  });
  const csv = report.buffer.toString('utf8');

  assert.match(csv, /Trabajadores y asignaciones/);
  assert.doesNotMatch(csv, /Pagos por trabajador no disponibles|Las asignaciones no tienen fechas/);
  assert.match(csv, /Producción de sus cultivos \(compartida con el equipo, no individual\)/);
  assert.match(csv, /Costos registrados/);
  assert.match(csv, /120 kg \(excluye 1 cosechas sin conversión\)/);
  assert.match(csv, /Sin usuario/);
  assert.equal(report.rowCount, 2);
});

test('assignment worker PDF uses alternate report title and headings', async () => {
  const report = await generateReportExport({
    reportType: 'trabajador',
    format: 'pdf',
    rows: assignmentWorkerRows,
    filters: { fincaId: 1 },
    context,
    fuente: 'asignaciones',
  });
  const pdfText = report.buffer.toString('latin1');

  assert.equal(report.buffer.subarray(0, 4).toString('ascii'), '%PDF');
  assert.match(pdfText, /Trabajadores y asignaciones/);
  assert.match(pdfText, /Costos registrados/);
  assert.match(pdfText, /producción de sus cultivos/i);
  assert.doesNotMatch(pdfText, /Pagos por trabajador no disponibles|Las asignaciones no tienen fechas/);
});

test('empty assignment worker export still uses the explicit source metadata', async () => {
  const report = await generateReportExport({
    reportType: 'trabajador',
    format: 'csv',
    rows: [],
    filters: { fincaId: 1 },
    context,
    fuente: 'asignaciones',
  });
  const csv = report.buffer.toString('utf8');

  assert.match(csv, /Trabajadores y asignaciones/);
  assert.match(csv, /Fincas asignadas \(conteo\)/);
  assert.equal(report.rowCount, 0);
});

function costsModel(costRows, harvestRows = []) {
  return assembleCostsReportModel({
    costRows,
    harvestRows,
    filters: { fincaId: 1, fechaInicio: '2026-10-01', fechaFin: '2026-10-31' },
    context,
    generatedAt: new Date('2026-11-01T04:00:00.000Z'),
  });
}

test('costs PDF is native, paginates large detail, and includes the trace ID', async () => {
  const costRows = Array.from({ length: 9999 }, (_, index) => ({
    id_cultivo: 7,
    id_etapa_cultivo: 3,
    cultivo: 'Café',
    etapa: 'Cosecha',
    categoria: 'Insumos',
    descripcion: `Registro de prueba ${index}`,
    valor: '1.00',
    fecha: '2026-10-31',
    codigo_contable: '7105',
    origen: 'CULTIVO',
    unidad_base: 'kg',
  }));
  const model = costsModel(costRows, [{
    id_cultivo: 7,
    id_etapa_cultivo: 3,
    cultivo: 'Café',
    etapa: 'Cosecha',
    ingreso: '500.00',
    cantidad: '1',
    precio_unitario: '500.00',
    fecha: '2026-10-31',
    unidad: 'kg',
    unidad_base: 'kg',
  }]);
  model.meta.traceId = 'export-10000';

  const report = await generateReportExport({ reportType: 'costos', format: 'pdf', model });
  const pdfText = report.buffer.toString('latin1');
  const pageCount = Number(pdfText.match(/\/Count\s+(\d+)/)?.[1] || 0);

  assert.equal(report.rowCount, 10000);
  assert.equal(model.totals.costos, '9999.00');
  assert.equal(model.totals.ingresos, '500.00');
  assert.equal(model.totals.ganancia, '-9499.00');
  assert.equal(report.buffer.subarray(0, 4).toString('ascii'), '%PDF');
  assert.ok(pageCount > 1);
  assert.ok(pdfText.includes('export-10000'));
  assert.ok(pdfText.includes('9.999,00'));
  assert.ok(pdfText.includes('500,00'));
  assert.ok(pdfText.includes('9.499,00'));
});

// ---------------------------------------------------------------------------
// Excel pensado para análisis
// ---------------------------------------------------------------------------

async function loadWorkbook(report) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(report.buffer);
  return workbook;
}

function summaryValue(sheet, label) {
  let found;
  sheet.eachRow((row) => {
    if (row.getCell(1).value === label) found = row.getCell(2).value;
  });
  return found;
}

function headers(sheet) {
  return sheet.getRow(4).values.filter(Boolean);
}

function sheetText(sheet) {
  const texts = [];
  sheet.eachRow((row) => row.eachCell((cell) => texts.push(String(cell.text ?? cell.value))));
  return texts.join(' | ');
}

const profitRows = [
  {
    id: 8, cultivo: 'Café', tipo_cultivo: 'Cultivo permanente', estado: 'En Proceso', etapa: 'Cosecha',
    total_costos: '300000.25', total_ingresos: '500000.50', ganancia: '200000.25',
    total_produccion: '100', unidad_base: 'kg', costo_unitario: '1500.25',
  },
  {
    id: 8, cultivo: 'Café', tipo_cultivo: 'Cultivo permanente', estado: 'En Proceso', etapa: 'Siembra',
    total_costos: '100000', total_ingresos: '0', ganancia: '-100000',
    total_produccion: null, unidad_base: null, costo_unitario: '1500.25',
  },
  {
    id: 9, cultivo: 'Aguacate', tipo_cultivo: 'Frutal', estado: 'En Proceso', etapa: 'Desarrollo',
    total_costos: '80000', total_ingresos: '0', ganancia: '-80000',
    total_produccion: null, unidad_base: null, costo_unitario: null,
  },
];

test('profit Excel groups stages per crop, keeps losses without sales and explains the result', async () => {
  const report = await generateReportExport({
    reportType: 'rentabilidad',
    format: 'xlsx',
    rows: profitRows,
    filters: { fincaId: 1, fechaInicio: '2026-01-01', fechaFin: '2026-03-31' },
    context: { ...context, filtrosTexto: ['Cultivo: Café'] },
  });
  const workbook = await loadWorkbook(report);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['Resumen', 'Por cultivo', 'Por etapa']);

  const summary = workbook.getWorksheet('Resumen');
  assert.equal(summary.getCell('A2').value, 'Finca Finca Norte');
  assert.equal(summaryValue(summary, 'Periodo'), 'Del 1 ene 2026 al 31 mar 2026');
  assert.equal(summaryValue(summary, 'Filtros aplicados'), 'Cultivo: Café');
  assert.equal(summaryValue(summary, 'Ingresos (ventas de cosechas)'), 500000.5);
  assert.equal(summaryValue(summary, 'Gastos'), 480000.25);
  assert.equal(summaryValue(summary, 'Ganancia o pérdida'), 20000.25);
  assert.equal(summaryValue(summary, 'Cultivos sin ventas todavía'), 1);
  assert.match(sheetText(summary), /«Aguacate»: -\$\s?80\.000/);

  const crops = workbook.getWorksheet('Por cultivo');
  assert.ok(crops.getTable('PorCultivo'));
  assert.deepEqual(headers(crops).slice(0, 8), [
    'Cultivo', 'Tipo de cultivo', 'Estado', 'Ingresos (ventas)', 'Gastos',
    'Ganancia o pérdida', 'Margen (de cada $100 vendidos)', 'Resultado',
  ]);
  assert.equal(crops.getCell('A5').value, 'Café');
  assert.equal(crops.getCell('D5').value, 500000.5);
  assert.equal(crops.getCell('E5').value, 400000.25);
  assert.equal(crops.getCell('F5').value, 100000.25);
  assert.equal(crops.getCell('H5').value, 'Ganancia');
  assert.equal(crops.getCell('I5').value, 100);
  assert.equal(crops.getCell('K5').value, 1500.25);
  assert.equal(crops.getCell('L5').value, 5000.01);
  // Un cultivo sin ventas debe mostrar su pérdida, no cero.
  assert.equal(crops.getCell('A6').value, 'Aguacate');
  assert.equal(crops.getCell('F6').value, -80000);
  assert.equal(crops.getCell('G6').value, null);
  assert.equal(crops.getCell('H6').value, 'Sin ventas todavía');
  assert.equal(crops.getCell('A7').value, 'TOTAL');
  assert.equal(crops.getCell('D7').value.formula, 'SUBTOTAL(109,D5:D6)');
  assert.equal(crops.getCell('F7').value.result, 20000.25);
  assert.match(crops.getCell('D5').numFmt, /\$/);
  assert.deepEqual(crops.views[0], { ...crops.views[0], state: 'frozen', ySplit: 4 });

  const stages = workbook.getWorksheet('Por etapa');
  assert.deepEqual([stages.getCell('A5').value, stages.getCell('D5').value], ['Aguacate', 'Desarrollo']);
  assert.deepEqual([stages.getCell('D6').value, stages.getCell('D7').value], ['Siembra', 'Cosecha']);
});

test('costs Excel has readable movements, real dates and grouped analysis sheets', async () => {
  const model = costsModel(
    [{
      id_cultivo: 7, id_etapa_cultivo: 3, cultivo: 'Café', etapa: 'Cosecha', categoria: 'Insumos',
      descripcion: 'Fertilizante ñandú', valor: '1250000.50', fecha: '2026-10-31', codigo_contable: '7105',
      origen: 'CULTIVO', porcentaje_prorrateo: null, unidad_base: 'kg', subcategoria: 'Fertilizantes',
    }, {
      id_cultivo: 7, id_etapa_cultivo: null, cultivo: 'Café', etapa: null, categoria: 'Costos Indirectos',
      descripcion: 'Energía', valor: '50000', fecha: '2026-09-15', codigo_contable: '7305',
      origen: 'PRORRATEADO', porcentaje_prorrateo: '25.0000', unidad_base: 'kg', subcategoria: 'Energía',
    }],
    [{
      id_cultivo: 7, id_etapa_cultivo: 3, cultivo: 'Café', etapa: 'Cosecha', ingreso: '2000000.75',
      cantidad: '10', precio_unitario: '200000.075', fecha: '2026-10-31', unidad: 'kg', unidad_base: 'kg',
    }]
  );
  const report = await generateReportExport({
    reportType: 'costos',
    format: 'xlsx',
    model,
    filters: { fincaId: 1, fechaInicio: '2026-10-01', fechaFin: '2026-10-31' },
    context,
  });
  const workbook = await loadWorkbook(report);
  assert.deepEqual(
    workbook.worksheets.map((sheet) => sheet.name),
    ['Resumen', 'Movimientos', 'Por cultivo', 'Por etapa', 'Por categoría', 'Por mes'],
  );
  assert.equal(report.rowCount, 3);

  const summary = workbook.getWorksheet('Resumen');
  assert.equal(summaryValue(summary, 'Ingresos (ventas de cosechas)'), 2000000.75);
  assert.equal(summaryValue(summary, 'Gastos'), 1300000.5);
  assert.equal(summaryValue(summary, 'Ganancia o pérdida'), 700000.25);
  assert.match(sheetText(summary), /repartidos entre los cultivos/);

  const movements = workbook.getWorksheet('Movimientos');
  assert.ok(movements.getTable('Movimientos'));
  const header = headers(movements);
  for (const name of ['Fecha', 'Mes', 'Tipo', 'Cultivo', 'Etapa', 'Categoría', 'Subcategoría', 'Gasto', 'Ingreso (venta)']) {
    assert.ok(header.includes(name), `falta la columna ${name}`);
  }
  assert.ok(!header.includes('ID fila'));
  assert.ok(!header.includes('Margen %'));
  assert.ok(movements.getCell('A5').value instanceof Date);
  assert.equal(movements.getCell('A5').value.getUTCDate(), 31);
  assert.equal(movements.getCell('A5').numFmt, 'dd/mm/yyyy');
  assert.equal(movements.getCell('B5').value.getUTCDate(), 1);
  assert.equal(movements.getCell('B5').numFmt, 'mmmm yyyy');
  assert.equal(movements.getCell('C5').value, 'Gasto');
  assert.equal(movements.getCell('H5').value, 'Fertilizante ñandú');
  assert.equal(movements.getCell('L5').value, 1250000.5);
  assert.equal(movements.getCell('N5').value, -1250000.5);
  assert.equal(movements.getCell('O5').value, 'Gasto directo del cultivo');
  assert.equal(movements.getCell('C6').value, 'Venta');
  assert.equal(movements.getCell('M6').value, 2000000.75);
  assert.equal(movements.getCell('E7').value, 'General (todas las etapas)');
  assert.equal(movements.getCell('O7').value, 'Gasto general repartido (25 % a este cultivo)');
  assert.equal(movements.getCell('A8').value, 'TOTAL');
  assert.equal(movements.getCell('N8').value.formula, 'SUBTOTAL(109,N5:N7)');
  assert.equal(movements.getCell('N8').value.result, 700000.25);

  const categories = workbook.getWorksheet('Por categoría');
  assert.deepEqual([categories.getCell('A5').value, categories.getCell('C5').value], ['Insumos', 1250000.5]);
  assert.equal(categories.getCell('E7').value.result, 2);

  const months = workbook.getWorksheet('Por mes');
  assert.equal(months.getCell('A5').value.getUTCMonth(), 8);
  assert.equal(months.getCell('F5').value, -50000);
  assert.equal(months.getCell('F6').value, 700000.25);
});

test('empty costs export still opens with zero totals and a clear message', async () => {
  const model = costsModel([]);
  const [excelReport, pdfReport] = await Promise.all([
    generateReportExport({ reportType: 'costos', format: 'xlsx', model, filters: {}, context }),
    generateReportExport({ reportType: 'costos', format: 'pdf', model }),
  ]);
  const workbook = await loadWorkbook(excelReport);
  const movements = workbook.getWorksheet('Movimientos');

  assert.equal(summaryValue(workbook.getWorksheet('Resumen'), 'Gastos'), 0);
  assert.equal(summaryValue(workbook.getWorksheet('Resumen'), 'Periodo'), 'Todo el historial');
  assert.equal(movements.getCell('A4').value, 'Fecha');
  assert.match(movements.getCell('A5').value, /No hay registros/);
  assert.equal(pdfReport.buffer.subarray(0, 4).toString('ascii'), '%PDF');
  assert.equal(excelReport.rowCount, 0);
});

test('harvest Excel lists each harvest and totals per crop in the base unit', async () => {
  const report = await generateReportExport({
    reportType: 'produccion',
    format: 'xlsx',
    rows: [
      {
        cultivo: 'Maíz', tipo_cultivo: 'Cereal', id_cultivo: 3, cantidad: '2', unidad: 'Bulto',
        cantidad_unidad_base: '100', unidad_base: 'kg', fecha: '2026-05-10', precio_unitario: '90000',
        ingreso: '180000', etapa: 'Cosecha',
      },
      {
        cultivo: 'Maíz', tipo_cultivo: 'Cereal', id_cultivo: 3, cantidad: '50', unidad: 'kg',
        cantidad_unidad_base: '50', unidad_base: 'kg', fecha: '2026-06-02', precio_unitario: '2000',
        ingreso: '100000', etapa: 'Cosecha',
      },
    ],
    filters: { fincaId: 1 },
    context,
  });
  const workbook = await loadWorkbook(report);
  const harvests = workbook.getWorksheet('Cosechas');
  const crops = workbook.getWorksheet('Por cultivo');

  assert.equal(harvests.getCell('A5').value.getUTCMonth(), 5);
  assert.equal(harvests.getCell('H7').value.result, 150);
  assert.equal(harvests.getCell('K7').value.result, 280000);
  assert.equal(crops.getCell('C5').value, 2);
  assert.equal(crops.getCell('D5').value, 150);
  assert.equal(crops.getCell('D5').numFmt, '#,##0');
  assert.equal(crops.getCell('G5').value, 1866.67);
  assert.equal(summaryValue(workbook.getWorksheet('Resumen'), 'Producción total'), '150 kg');
});

test('worker payments Excel totals each worker once', async () => {
  const report = await generateReportExport({
    reportType: 'trabajador',
    format: 'xlsx',
    rows: [
      { id: 4, nombre: 'Luisa', tipo_cultivo: 'Frutal', etapa: 'Siembra', total_costos: '300000', cultivos_asignados: 2, fuente: 'pagos' },
      { id: 4, nombre: 'Luisa', tipo_cultivo: 'Frutal', etapa: 'Cosecha', total_costos: '100000', cultivos_asignados: 2, fuente: 'pagos' },
      { id: 5, nombre: 'Andrés', tipo_cultivo: 'Cereal', etapa: null, total_costos: '0', cultivos_asignados: 1, fuente: 'pagos' },
    ],
    filters: { fincaId: 1 },
    context,
    fuente: 'pagos',
  });
  const workbook = await loadWorkbook(report);
  const workers = workbook.getWorksheet('Por trabajador');

  assert.equal(summaryValue(workbook.getWorksheet('Resumen'), 'Total pagado en mano de obra'), 400000);
  assert.deepEqual([workers.getCell('A5').value, workers.getCell('B5').value, workers.getCell('D5').value], ['Luisa', 400000, 2]);
  assert.equal(workers.getCell('C5').value, 1);
  assert.equal(workers.getCell('A6').value, 'Andrés');
  assert.equal(workbook.getWorksheet('Detalle').getCell('D7').value.result, 400000);
});

test('assignment worker Excel keeps registered costs and shared production', async () => {
  const report = await generateReportExport({
    reportType: 'trabajador',
    format: 'xlsx',
    rows: assignmentWorkerRows,
    filters: { fincaId: 1 },
    context,
    fuente: 'asignaciones',
  });
  const workbook = await loadWorkbook(report);
  const sheet = workbook.getWorksheet('Trabajadores');

  assert.equal(workbook.getWorksheet('Resumen').getCell('A1').value, 'AgroGestión · Trabajadores y asignaciones');
  assert.ok(headers(sheet).includes('Gastos registrados'));
  assert.equal(sheet.getCell('G5').value, '120 kg (sin contar 1 cosechas sin conversión)');
  assert.equal(sheet.getCell('H5').value, 50000);
  assert.equal(sheet.getCell('H7').value.formula, 'SUBTOTAL(109,H5:H6)');
});
