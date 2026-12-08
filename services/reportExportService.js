import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { buildReportWorkbook } from './reportExcelService.js';

const reportLabels = {
  'por-cultivo': 'Por cultivo',
  costos: 'Costos',
  produccion: 'Producción',
  rentabilidad: 'Rentabilidad',
  trabajador: 'Trabajador',
};

const commonColumns = [
  { key: 'codigo_contable', header: 'Código contable', type: 'text' },
  { key: 'categoria', header: 'Categoría', type: 'text' },
  { key: 'subcategoria', header: 'Subcategoría', type: 'text' },
  { key: 'cultivo', header: 'Cultivo', type: 'text' },
  { key: 'tipo_cultivo', header: 'Tipo de cultivo', type: 'text' },
  { key: 'etapa', header: 'Etapa', type: 'text' },
  { key: 'fecha', header: 'Fecha', type: 'date' },
  { key: 'valor', header: 'Valor COP', type: 'currency' },
];

const extraColumns = {
  'por-cultivo': [
    { key: 'estado', header: 'Estado', type: 'text' },
    { key: 'cantidad_producida', header: 'Producción', type: 'number' },
    { key: 'unidad_base', header: 'Unidad base', type: 'text' },
    { key: 'ingresos', header: 'Ingresos COP', type: 'currency' },
    { key: 'costos', header: 'Costos COP', type: 'currency' },
    { key: 'ganancia', header: 'Ganancia COP', type: 'currency' },
    { key: 'costo_unitario', header: 'Costo unitario COP', type: 'currency' },
  ],
  costos: [
    { key: 'descripcion', header: 'Descripción', type: 'text' },
    { key: 'origen', header: 'Origen', type: 'text' },
    { key: 'porcentaje_prorrateo', header: 'Prorrateo %', type: 'percentagePoints' },
  ],
  produccion: [
    { key: 'cantidad', header: 'Cantidad', type: 'number' },
    { key: 'unidad', header: 'Unidad', type: 'text' },
    { key: 'cantidad_unidad_base', header: 'Cantidad unidad base', type: 'number' },
    { key: 'unidad_base', header: 'Unidad base', type: 'text' },
    { key: 'precio_unitario', header: 'Precio unitario COP', type: 'currency' },
    { key: 'ingresos', header: 'Ingresos COP', type: 'currency' },
  ],
  rentabilidad: [
    { key: 'ingresos', header: 'Ingresos COP', type: 'currency' },
    { key: 'costos', header: 'Costos COP', type: 'currency' },
    { key: 'ganancia', header: 'Ganancia COP', type: 'currency' },
    { key: 'margen', header: 'Margen', type: 'percentage' },
    { key: 'costo_unitario', header: 'Costo unitario COP', type: 'currency' },
    { key: 'unidad_base', header: 'Unidad base', type: 'text' },
  ],
  trabajador: [
    { key: 'trabajador', header: 'Trabajador', type: 'text' },
    { key: 'cultivos_asignados', header: 'Cultivos asignados', type: 'number' },
  ],
};

const assignmentWorkerColumns = [
  { key: 'trabajador', header: 'Usuario', type: 'text' },
  { key: 'rol', header: 'Rol', type: 'text' },
  { key: 'estado', header: 'Estado', type: 'text' },
  { key: 'fincas_asignadas', header: 'Fincas asignadas (conteo)', type: 'number' },
  { key: 'fincas', header: 'Fincas asignadas (nombres)', type: 'text' },
  { key: 'cultivos_asignados', header: 'Cultivos asignados (conteo)', type: 'number' },
  { key: 'cultivos', header: 'Cultivos asignados (nombres)', type: 'text' },
  {
    key: 'produccion_sus_cultivos',
    header: 'Producción de sus cultivos (compartida con el equipo, no individual)',
    type: 'text',
  },
  { key: 'costos_registrados', header: 'Costos registrados', type: 'currency' },
];

const copFormatter = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
});

function isAssignmentWorkerReport(reportType, rows = [], fuente = null) {
  return reportType === 'trabajador' && (fuente || rows[0]?.fuente) === 'asignaciones';
}

function reportTitle(reportType, rows = [], fuente = null) {
  return isAssignmentWorkerReport(reportType, rows, fuente)
    ? 'Trabajadores y asignaciones'
    : reportLabels[reportType];
}

function formatWorkerProduction(summary) {
  if (!summary || Number(summary.harvestCount) <= 0) return '—';
  const baseTotals = Array.isArray(summary.totalsByBaseUnit) ? summary.totalsByBaseUnit : [];
  const originalTotals = Array.isArray(summary.totalsByOriginalUnit) ? summary.totalsByOriginalUnit : [];
  const originalByUnit = [...originalTotals.reduce((totals, item) => {
    totals.set(item.unidad, (totals.get(item.unidad) || 0) + Number(item.cantidad || 0));
    return totals;
  }, new Map())];
  let value = baseTotals.length === 1
    ? `${Number(baseTotals[0].cantidad).toLocaleString('es-CO')} ${baseTotals[0].unidad}`
    : originalByUnit.length
      ? originalByUnit.map(([unit, quantity]) => `${quantity.toLocaleString('es-CO')} ${unit}`).join(' · ')
      : 'No comparable: no se pudo identificar la unidad de las cosechas';
  const excludedCount = Number(summary.excludedHarvestCount) || 0;
  if (excludedCount > 0) value += ` (excluye ${excludedCount} cosechas sin conversión)`;
  return value;
}

function columnsFor(reportType, rows = [], fuente = null) {
  if (isAssignmentWorkerReport(reportType, rows, fuente)) return assignmentWorkerColumns;
  const columns = [...commonColumns, ...(extraColumns[reportType] || [])];
  if (reportType === 'rentabilidad') {
    return columns.map((column) =>
      column.key === 'ganancia'
        ? { ...column, formula: true }
        : column.key === 'margen'
          ? { ...column, formula: true }
          : column
    );
  }
  return columns;
}

function reportDate(row) {
  return row.fecha || row.fecha_cosecha || null;
}

function reportValue(reportType, row) {
  if (reportType === 'costos') return Number(row.valor) || 0;
  if (reportType === 'produccion') {
    return (Number(row.cantidad) || 0) * (Number(row.precio_unitario) || 0);
  }
  return Number(row.total_costos) || 0;
}

function valueFor(reportType, row, key) {
  switch (key) {
    case 'codigo_contable':
      return row.codigo_contable ?? null;
    case 'categoria':
      return row.categoria ?? null;
    case 'subcategoria':
      return row.subcategoria ?? null;
    case 'cultivo':
      return row.cultivo ?? null;
    case 'tipo_cultivo':
      return row.tipo_cultivo ?? null;
    case 'etapa':
      return row.etapa ?? null;
    case 'fecha':
      return reportDate(row);
    case 'valor':
      return reportValue(reportType, row);
    case 'estado':
      return row.estado ?? null;
    case 'cantidad_producida':
      return row.total_produccion == null ? null : Number(row.total_produccion);
    case 'unidad_base':
      return row.unidad_base ?? null;
    case 'ingresos':
      return row.total_ingresos == null
        ? reportType === 'produccion' ? reportValue(reportType, row) : 0
        : Number(row.total_ingresos);
    case 'costos':
      return Number(row.total_costos) || 0;
    case 'ganancia':
      return Number(row.ganancia) || 0;
    case 'costo_unitario':
      return row.costo_unitario == null ? null : Number(row.costo_unitario);
    case 'descripcion':
    case 'origen':
      return row[key] ?? null;
    case 'porcentaje_prorrateo':
      return row.porcentaje_prorrateo == null ? null : Number(row.porcentaje_prorrateo);
    case 'cantidad':
    case 'cantidad_unidad_base':
    case 'fincas_asignadas':
    case 'cultivos_asignados':
      return row[key] == null ? null : Number(row[key]);
    case 'unidad':
      return row.unidad ?? null;
    case 'precio_unitario':
      return row.precio_unitario == null ? null : Number(row.precio_unitario);
    case 'margen': {
      const ingresos = Number(row.total_ingresos) || 0;
      return ingresos > 0 ? (Number(row.ganancia) || 0) / ingresos : 0;
    }
    case 'trabajador':
      return row.nombre ?? null;
    case 'rol':
      return row.rol ?? null;
    case 'fincas':
    case 'cultivos':
      return Array.isArray(row[key]) ? row[key].join(', ') : row[key] ?? null;
    case 'produccion_sus_cultivos':
      return formatWorkerProduction(row.production_summary);
    case 'costos_registrados':
      return row.costos_registrados == null ? 0 : Number(row.costos_registrados);
    default:
      return row[key] ?? null;
  }
}

function exportRows(reportType, rows, fuente = null) {
  const columns = columnsFor(reportType, rows, fuente);
  return rows.map((row) =>
    Object.fromEntries(columns.map((column) => [column.key, valueFor(reportType, row, column.key)]))
  );
}

function isoDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(`${String(value).slice(0, 10)}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

function csvCell(value) {
  if (value == null) return '';
  const text = value instanceof Date ? isoDate(value) : String(value);
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function buildCsv(reportType, rows, fuente = null) {
  const columns = columnsFor(reportType, rows, fuente);
  const isAssignmentMode = isAssignmentWorkerReport(reportType, rows, fuente);
  const output = [
    ...(isAssignmentMode
      ? [
          [reportTitle(reportType, rows, fuente), ...Array(columns.length - 1).fill('')]
            .map(csvCell)
            .join(';'),
        ]
      : []),
    columns.map((column) => csvCell(column.header)).join(';'),
    ...rows.map((row) =>
      columns.map((column) => {
        const value = valueFor(reportType, row, column.key);
        const outputValue = column.type === 'date'
          ? isoDate(value)
          : column.type === 'currency' && value != null
            ? Number(value).toFixed(2)
            : value;
        return csvCell(outputValue);
      }).join(';')
    ),
  ].join('\r\n');
  return Buffer.from(`\uFEFF${output}`, 'utf8');
}

function reportTotals(reportType, rows, fuente = null) {
  const exported = exportRows(reportType, rows, fuente);
  const totals = { value: 0, income: 0, costs: 0, profit: 0 };
  for (const row of exported) {
    totals.value += Number(row.valor) || 0;
    totals.income += Number(row.ingresos) || 0;
    totals.costs += Number(row.costos ?? row.costos_registrados) || 0;
    totals.profit += Number(row.ganancia) || 0;
  }
  totals.margin = totals.income > 0 ? totals.profit / totals.income : 0;
  return totals;
}

function filterSummary(filters) {
  const entries = Object.entries(filters).filter(([, value]) => value != null && value !== '');
  return entries.length ? JSON.stringify(Object.fromEntries(entries)) : 'Sin filtros adicionales';
}

function formattedValue(reportType, row, column) {
  const value = valueFor(reportType, row, column.key);
  if (value == null) return '';
  if (column.type === 'currency') return copFormatter.format(Number(value) || 0);
  if (column.type === 'percentage') return `${(Number(value) * 100).toFixed(2)}%`;
  if (column.type === 'percentagePoints') return `${Number(value).toFixed(4)}%`;
  if (column.type === 'date') return isoDate(value);
  if (typeof value === 'number') return new Intl.NumberFormat('es-CO', { maximumFractionDigits: 3 }).format(value);
  return String(value);
}

function buildPdf(reportType, rows, filters, context, generatedAt, fuente = null) {
  const isAssignmentMode = isAssignmentWorkerReport(reportType, rows, fuente);
  const landscape = ['costos', 'produccion', 'rentabilidad'].includes(reportType) || isAssignmentMode;
  const doc = new jsPDF({
    orientation: landscape ? 'landscape' : 'portrait',
    unit: 'pt',
    format: 'a4',
  });
  const columns = columnsFor(reportType, rows, fuente);
  const totals = reportTotals(reportType, rows, fuente);
  const margin = 30;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const period = `${filters.fechaInicio || 'Inicio'} a ${filters.fechaFin || 'Hoy'}`;
  const filterLines = doc.splitTextToSize(
    `Periodo: ${period} · Filtros: ${filterSummary(filters)}`,
    pageWidth - margin * 2
  );
  const tableTop = 55 + filterLines.length * 10;
  const body = rows.map((row) => columns.map((column) => formattedValue(reportType, row, column)));
  const subtotalRowIndexes = new Set();
  if (reportType === 'costos') {
    const subtotals = new Map();
    for (const row of rows) {
      const code = row.codigo_contable || 'Sin código';
      subtotals.set(code, (subtotals.get(code) || 0) + (Number(row.valor) || 0));
    }
    for (const [code, value] of [...subtotals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const subtotalRow = Array(columns.length).fill('');
      subtotalRow[0] = `Subtotal ${code}`;
      const valueIndex = columns.findIndex((column) => column.key === 'valor');
      if (valueIndex >= 0) subtotalRow[valueIndex] = copFormatter.format(value);
      subtotalRowIndexes.add(body.length);
      body.push(subtotalRow);
    }
  }

  const totalRow = Array(columns.length).fill('');
  totalRow[0] = 'TOTAL';
  for (const [index, column] of columns.entries()) {
    if (column.key === 'valor') totalRow[index] = copFormatter.format(totals.value);
    if (column.key === 'ingresos') totalRow[index] = copFormatter.format(totals.income);
    if (column.key === 'costos' || column.key === 'costos_registrados') {
      totalRow[index] = copFormatter.format(totals.costs);
    }
    if (column.key === 'ganancia') totalRow[index] = copFormatter.format(totals.profit);
    if (column.key === 'margen') totalRow[index] = `${(totals.margin * 100).toFixed(2)}%`;
  }
  subtotalRowIndexes.add(body.length);
  body.push(totalRow);

  const columnStyles = Object.fromEntries(columns.flatMap((column, index) =>
    column.type === 'currency' ? [[index, { halign: 'right' }]] : []
  ));
  autoTable(doc, {
    head: [columns.map((column) => column.header)],
    body,
    startY: tableTop,
    margin: { top: tableTop, right: margin, bottom: 42, left: margin },
    styles: { font: 'helvetica', fontSize: landscape ? 7 : 8, cellPadding: 3, overflow: 'linebreak' },
    headStyles: { fillColor: [39, 93, 66], textColor: 255, fontStyle: 'bold' },
    columnStyles,
    didParseCell: (hook) => {
      if (hook.section === 'body' && subtotalRowIndexes.has(hook.row.index)) {
        hook.cell.styles.fontStyle = 'bold';
        hook.cell.styles.fillColor = [235, 239, 236];
      }
    },
  });

  const generatedLabel = generatedAt.toLocaleString('es-CO', { timeZone: 'America/Bogota' });
  const title = `${reportTitle(reportType, rows, fuente)} · ${context.finca}`;
  const summary = isAssignmentMode
    ? `Usuarios: ${rows.filter((row) => row.id != null).length} · Costos registrados COP: ${copFormatter.format(totals.costs)}`
    : `Filas: ${rows.length} · Total COP: ${copFormatter.format(totals.value)} · Ganancia COP: ${copFormatter.format(totals.profit)}`;
  for (let page = 1; page <= doc.internal.getNumberOfPages(); page += 1) {
    doc.setPage(page);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(title, margin, 20);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text(filterLines, margin, 34);
    doc.text(summary, margin, 44 + filterLines.length * 10);
    doc.text(
      `Generado: ${generatedLabel} · Usuario: ${context.usuario} · Página ${page} de ${doc.internal.getNumberOfPages()}`,
      pageWidth / 2,
      pageHeight - 18,
      { align: 'center' }
    );
  }
  return Buffer.from(doc.output('arraybuffer'));
}

function centsValue(decimalValue) {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(decimalValue || '0'));
  if (!match) throw new TypeError(`Invalid monetary value in costs report: ${decimalValue}`);
  const [, sign, whole, fraction = ''] = match;
  const cents = BigInt(whole) * 100n +
    BigInt((fraction + '00').slice(0, 2)) +
    (Number(fraction[2] || 0) >= 5 ? 1n : 0n);
  return Number(sign === '-' ? -cents : cents) / 100;
}

function dateForPDF(value) {
  if (!value) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : String(value);
}

function reportNumberFormat(value) {
  const number = Number(value) || 0;
  const formatted = new Intl.NumberFormat('es-CO', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(number));
  return number < 0 ? `(${formatted})` : formatted;
}

function reportFiltersText(meta) {
  return meta.filters.length ? meta.filters.join(' · ') : 'Sin filtros adicionales';
}

function modelTotals(model) {
  return {
    ingresos: centsValue(model.totals.ingresos),
    costos: centsValue(model.totals.costos),
    ganancia: centsValue(model.totals.ganancia),
    margen: model.totals.margen,
  };
}

function pdfRowForModel(row) {
  return [
    dateForPDF(row.fecha),
    row.cultivo,
    row.categoria,
    row.concepto,
    row.cantidad == null ? '' : new Intl.NumberFormat('es-CO', { maximumFractionDigits: 3 }).format(Number(row.cantidad)),
    row.unidad || '',
    row.valor_unitario == null ? '' : reportNumberFormat(row.valor_unitario),
    reportNumberFormat(row.costo),
    reportNumberFormat(row.ingreso),
    reportNumberFormat(row.ganancia),
    `${(row.margen * 100).toFixed(2)}%`,
  ];
}

function buildCostsPdf(model) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' });
  const margin = 30;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const totals = modelTotals(model);
  const header = () => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(model.meta.finca || 'Finca no especificada', margin, 22);
    doc.text(model.meta.reportName, pageWidth / 2, 22, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const period = `${model.meta.period.from || 'Sin inicio'} a ${model.meta.period.to || 'Sin fin'}`;
    doc.text('Razón social/NIT: pendientes de configurar', margin, 36);
    doc.text(`Periodo: ${period} · Moneda: COP`, margin, 49);
  };
  const drawPageHeader = () => header();
  const filterText = reportFiltersText(model.meta);

  header();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('Resumen ejecutivo', margin, 76);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Ingresos: COP ${reportNumberFormat(model.totals.ingresos)}`, margin, 96);
  doc.text(`Costos: COP ${reportNumberFormat(model.totals.costos)}`, margin + 210, 96);
  doc.text(`Ganancia: COP ${reportNumberFormat(model.totals.ganancia)}`, margin + 420, 96);
  doc.text(`Margen: ${(model.totals.margen * 100).toFixed(2)}%`, margin + 640, 96);
  doc.text(`Registros: ${model.totals.registroCount}`, margin, 114);

  autoTable(doc, {
    head: [['Costos por categoría', 'Total COP']],
    body: model.groups.byCategory.map((group) => [group.categoria, reportNumberFormat(group.costos)]),
    startY: 132,
    margin: { top: 65, right: margin, bottom: 38, left: margin },
    styles: { font: 'helvetica', fontSize: 8, cellPadding: 4, lineColor: [190, 190, 190], lineWidth: 0.3 },
    headStyles: { fillColor: [90, 90, 90], textColor: 255 },
    columnStyles: { 1: { halign: 'right' } },
    didDrawPage: drawPageHeader,
  });
  const cropSummary = model.groups.byCrop.map((group) => [
    group.cultivo,
    reportNumberFormat(group.ingresos),
    reportNumberFormat(group.costos),
    reportNumberFormat(group.ganancia),
  ]);
  autoTable(doc, {
    head: [['Cultivo/Lote', 'Ingresos COP', 'Costos COP', 'Ganancia COP']],
    body: cropSummary,
    startY: (doc.lastAutoTable?.finalY || 132) + 18,
    margin: { top: 65, right: margin, bottom: 38, left: margin },
    styles: { font: 'helvetica', fontSize: 8, cellPadding: 4, lineColor: [190, 190, 190], lineWidth: 0.3 },
    headStyles: { fillColor: [90, 90, 90], textColor: 255 },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
    didDrawPage: drawPageHeader,
  });
  doc.addPage('letter', 'landscape');

  const body = [];
  const subtotalRows = new Set();
  const rowsByGroup = new Map();
  for (const row of model.rows) {
    const key = row.cultivo;
    if (!rowsByGroup.has(key)) rowsByGroup.set(key, []);
    rowsByGroup.get(key).push(row);
  }
  for (const group of model.groups.byCrop) {
    const key = group.groupId;
    const groupRows = rowsByGroup.get(key) || [];
    body.push([group.cultivo, '', '', '', '', '', '', '', '', '', '']);
    for (const row of groupRows) body.push(pdfRowForModel(row));
    const subtotal = [
      `Subtotal ${group.cultivo}`,
      '', '', '', '', '', '',
      reportNumberFormat(group.costos),
      reportNumberFormat(group.ingresos),
      reportNumberFormat(group.ganancia),
      `${(group.margen * 100).toFixed(2)}%`,
    ];
    subtotalRows.add(body.length);
    body.push(subtotal);
  }
  const totalRow = [
    'TOTAL GENERAL', '', '', '', '', '', '',
    reportNumberFormat(model.totals.costos),
    reportNumberFormat(model.totals.ingresos),
    reportNumberFormat(model.totals.ganancia),
    `${(model.totals.margen * 100).toFixed(2)}%`,
  ];
  subtotalRows.add(body.length);
  body.push(totalRow);
  autoTable(doc, {
    head: [model.columns.filter((column) => column.key !== 'rowId').map((column) => column.header)],
    body,
    startY: 68,
    margin: { top: 62, right: margin, bottom: 40, left: margin },
    styles: {
      font: 'helvetica',
      fontSize: 7,
      cellPadding: 3,
      overflow: 'linebreak',
      lineColor: [195, 195, 195],
      lineWidth: 0.25,
    },
    headStyles: { fillColor: [90, 90, 90], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { halign: 'center' },
      4: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right' },
      9: { halign: 'right' },
      10: { halign: 'center' },
    },
    rowPageBreak: 'avoid',
    showHead: 'everyPage',
    didDrawPage: drawPageHeader,
    didParseCell: (hook) => {
      if (hook.section === 'body' && subtotalRows.has(hook.row.index)) {
        hook.cell.styles.fontStyle = 'bold';
        hook.cell.styles.fillColor = hook.row.index === body.length - 1 ? [215, 215, 215] : [240, 240, 240];
      }
    },
    didDrawCell: (hook) => {
      if (hook.section === 'body' && hook.row.index === body.length - 1 && hook.column.index === 0) {
        const y = hook.cell.y;
        doc.setDrawColor(45, 45, 45);
        doc.setLineWidth(0.7);
        doc.line(margin, y - 3, pageWidth - margin, y - 3);
        doc.line(margin, y - 5, pageWidth - margin, y - 5);
      }
    },
  });

  doc.addPage('letter', 'landscape');
  header();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Notas y filtros aplicados', margin, 78);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const notes = doc.splitTextToSize(
    `Filtros: ${filterText}\nPeriodo de costos: ${model.meta.period.from || 'Sin inicio'} a ${model.meta.period.to || 'Sin fin'}\nLos ingresos corresponden a cosechas del mismo cultivo, etapa y periodo. Los costos generales sin prorratear se conservan como grupo separado y se incluyen en el total general.\nRazón social y NIT no están configurados en el sistema.`,
    pageWidth - margin * 2
  );
  doc.text(notes, margin, 98);

  const generatedLabel = new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Bogota',
  }).format(new Date(model.meta.generatedAt));
  const pageCount = doc.internal.getNumberOfPages();
  for (let page = 1; page <= pageCount; page += 1) {
    doc.setPage(page);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text(
      `Generado: ${generatedLabel} · Usuario: ${model.meta.usuario || 'No especificado'} · ID: ${model.meta.traceId || 'No disponible'} · Página ${page} de ${pageCount}`,
      pageWidth / 2,
      pageHeight - 18,
      { align: 'center' }
    );
  }
  return Buffer.from(doc.output('arraybuffer'));
}

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function generateReportExport({ reportType, format, rows, filters, context, model, fuente = null }) {
  if (format === 'xlsx') {
    const buffer = await buildReportWorkbook({
      reportType,
      rows: rows || [],
      model,
      filters: filters || {},
      context: context || {},
      fuente,
      generatedAt: model?.meta?.generatedAt ? new Date(model.meta.generatedAt) : new Date(),
    });
    return {
      buffer,
      contentType: XLSX_CONTENT_TYPE,
      extension: 'xlsx',
      rowCount: model ? model.rows.length : (rows || []).length,
    };
  }
  if (reportType === 'costos' && model && format === 'pdf') {
    return {
      buffer: buildCostsPdf(model),
      contentType: 'application/pdf',
      extension: 'pdf',
      rowCount: model.rows.length,
    };
  }
  const generatedAt = new Date();
  if (format === 'csv') {
    return {
      buffer: buildCsv(reportType, rows, fuente),
      contentType: 'text/csv; charset=utf-8',
      extension: 'csv',
      rowCount: rows.length,
    };
  }
  if (format === 'pdf') {
    return {
      buffer: buildPdf(reportType, rows, filters, context, generatedAt, fuente),
      contentType: 'application/pdf',
      extension: 'pdf',
      rowCount: rows.length,
    };
  }
  throw Object.assign(new Error('Formato de exportación desconocido.'), { statusCode: 400 });
}
