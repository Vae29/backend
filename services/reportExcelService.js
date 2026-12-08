import ExcelJS from 'exceljs';

// Genera los libros de Excel de los reportes pensando en dos usos:
// 1) que la dueña entienda de un vistazo cómo va la finca (hoja "Resumen"), y
// 2) que se pueda analizar de verdad: una fila por registro, fechas y montos
//    como números reales, filtros, totales que se recalculan al filtrar y
//    hojas ya agrupadas por cultivo, etapa, categoría y mes.

const BRAND = 'FF275D42';
const BRAND_LIGHT = 'FFE8F1EC';
const GRAY = 'FF5F6B65';
const WHITE = 'FFFFFFFF';
// exceljs usa el tema clásico de Office: el acento verde es el 3 (Medium4).
const TABLE_STYLE = 'TableStyleMedium4';
const HEADER_ROW = 4;

const FORMATS = {
  money: '"$" #,##0;[Red]-"$" #,##0;"$" 0',
  percent: '0.0%;[Red]-0.0%;0.0%',
  number: '#,##0.00',
  integer: '#,##0',
  date: 'dd/mm/yyyy',
  month: 'mmmm yyyy',
};

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const STAGE_SEQUENCE = [
  'planificación', 'planificacion', 'preparación', 'preparacion', 'siembra', 'desarrollo',
  'crecimiento', 'floración', 'floracion', 'maduración', 'maduracion', 'cosecha', 'postcosecha',
];

const NO_CROP = 'Gasto general de la finca';
const NO_STAGE = 'Sin etapa';

const moneyText = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  maximumFractionDigits: 0,
});
const percentText = new Intl.NumberFormat('es-CO', { style: 'percent', maximumFractionDigits: 1 });
const quantityText = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 });

// ---------------------------------------------------------------------------
// Utilidades de valores
// ---------------------------------------------------------------------------

function toNumber(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function money(value) {
  const number = toNumber(value);
  return number == null ? 0 : Math.round(number * 100) / 100;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function isoDay(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  return match ? match[0] : null;
}

function dateCell(value) {
  const iso = isoDay(value);
  if (!iso) return null;
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function monthKey(value) {
  const iso = isoDay(value);
  return iso ? iso.slice(0, 7) : null;
}

function monthCell(value) {
  const key = monthKey(value);
  if (!key) return null;
  const [year, month] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, 1));
}

function readableDate(value) {
  const iso = isoDay(value);
  if (!iso) return '';
  const [year, month, day] = iso.split('-').map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

function readableMonth(key) {
  if (!key) return '';
  const [year, month] = key.split('-').map(Number);
  return `${MONTHS[month - 1]} ${year}`;
}

function formatMoney(value) {
  return moneyText.format(Math.round(Number(value) || 0));
}

function marginOf(income, profit) {
  return income > 0 ? profit / income : null;
}

function resultLabel(income, costs) {
  if (income <= 0 && costs <= 0) return 'Sin movimientos';
  if (income <= 0) return 'Sin ventas todavía';
  return income - costs >= 0 ? 'Ganancia' : 'Pérdida';
}

function stageRank(stage) {
  if (!stage || stage === NO_STAGE) return 1000;
  const index = STAGE_SEQUENCE.indexOf(String(stage).trim().toLowerCase());
  return index === -1 ? 500 : index;
}

function compareText(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'es');
}

function sumBy(items, pick) {
  return round2(items.reduce((total, item) => total + (Number(pick(item)) || 0), 0));
}

// ---------------------------------------------------------------------------
// Encabezado común: periodo, filtros y fecha de generación
// ---------------------------------------------------------------------------

function periodText(filters = {}) {
  const from = filters.fechaInicio;
  const to = filters.fechaFin;
  if (from && to) return `Del ${readableDate(from)} al ${readableDate(to)}`;
  if (from) return `Desde el ${readableDate(from)}`;
  if (to) return `Hasta el ${readableDate(to)}`;
  return 'Todo el historial';
}

const FILTER_FALLBACK_LABELS = {
  cultivoId: 'Cultivo',
  tipoCultivoId: 'Tipo de cultivo',
  etapaId: 'Etapa',
  estadoId: 'Estado del cultivo',
  categoriaId: 'Categoría de gasto',
  subcategoriaId: 'Subcategoría de gasto',
  usuarioId: 'Trabajador',
};

function filtersText(filters = {}, context = {}) {
  if (Array.isArray(context.filtrosTexto)) {
    return context.filtrosTexto.length ? context.filtrosTexto.join(' · ') : 'Ninguno (se incluye todo)';
  }
  const labels = Object.entries(FILTER_FALLBACK_LABELS)
    .filter(([key]) => filters[key] != null && filters[key] !== '')
    .map(([key, label]) => `${label} n.º ${filters[key]}`);
  return labels.length ? labels.join(' · ') : 'Ninguno (se incluye todo)';
}

function generatedText(date) {
  const formatted = new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'America/Bogota',
  }).format(date);
  return `${formatted} (hora de Colombia)`;
}

// ---------------------------------------------------------------------------
// Hojas
// ---------------------------------------------------------------------------

function createWorkbook(generatedAt) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'AgroGestión';
  workbook.created = generatedAt;
  workbook.modified = generatedAt;
  workbook.calcProperties = { fullCalcOnLoad: true };
  return workbook;
}

function sectionHeader(sheet, rowNumber, text, lastColumn = 3) {
  const row = sheet.getRow(rowNumber);
  row.getCell(1).value = text;
  for (let column = 1; column <= lastColumn; column += 1) {
    const cell = row.getCell(column);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
    cell.font = { bold: true, color: { argb: WHITE } };
  }
  row.height = 20;
}

/**
 * Hoja "Resumen": lo primero que ve la persona al abrir el archivo.
 * kpis: [{ label, value, type: 'money'|'percent'|'integer'|'text', help }]
 */
function addSummarySheet(workbook, {
  title,
  filters,
  context,
  generatedAt,
  kpis,
  insights = [],
  notes = [],
  sheetsGuide = [],
}) {
  const sheet = workbook.addWorksheet('Resumen', {
    properties: { tabColor: { argb: BRAND } },
    views: [{ showGridLines: false }],
  });
  sheet.columns = [{ width: 36 }, { width: 22 }, { width: 80 }];

  sheet.getCell('A1').value = `AgroGestión · ${title}`;
  sheet.getCell('A1').font = { bold: true, size: 16, color: { argb: BRAND } };
  sheet.getCell('A2').value = `Finca ${context?.finca || 'sin nombre'}`;
  sheet.getCell('A2').font = { size: 12, color: { argb: GRAY } };

  let row = 4;
  sectionHeader(sheet, row, 'Datos del reporte');
  row += 1;
  const info = [
    ['Periodo', periodText(filters)],
    ['Filtros aplicados', filtersText(filters, context)],
    ['Generado el', generatedText(generatedAt)],
    ['Generado por', context?.usuario || 'No especificado'],
  ];
  for (const [label, value] of info) {
    sheet.getCell(row, 1).value = label;
    sheet.getCell(row, 1).font = { bold: true };
    sheet.getCell(row, 2).value = value;
    row += 1;
  }

  row += 1;
  sectionHeader(sheet, row, 'Cifras principales');
  row += 1;
  for (const kpi of kpis) {
    sheet.getCell(row, 1).value = kpi.label;
    sheet.getCell(row, 1).font = { bold: true };
    const valueCell = sheet.getCell(row, 2);
    valueCell.value = kpi.value ?? (kpi.type === 'text' ? '—' : null);
    if (FORMATS[kpi.type]) valueCell.numFmt = FORMATS[kpi.type];
    valueCell.font = { bold: true, size: 12 };
    valueCell.alignment = { horizontal: 'right' };
    if (kpi.help) {
      sheet.getCell(row, 3).value = kpi.help;
      sheet.getCell(row, 3).font = { italic: true, color: { argb: GRAY } };
      sheet.getCell(row, 3).alignment = { indent: 2 };
    }
    row += 1;
  }

  if (insights.length) {
    row += 1;
    sectionHeader(sheet, row, 'Lo más importante');
    row += 1;
    for (const text of insights) {
      sheet.getCell(row, 1).value = `•  ${text}`;
      row += 1;
    }
  }

  if (notes.length) {
    row += 1;
    sectionHeader(sheet, row, 'Para tener en cuenta');
    row += 1;
    for (const text of notes) {
      sheet.getCell(row, 1).value = `•  ${text}`;
      sheet.getCell(row, 1).font = { color: { argb: GRAY } };
      row += 1;
    }
  }

  if (sheetsGuide.length) {
    row += 1;
    sectionHeader(sheet, row, 'Qué hay en cada hoja (haz clic en el nombre para ir)');
    row += 1;
    for (const [name, description] of sheetsGuide) {
      const cell = sheet.getCell(row, 1);
      cell.value = { text: name, hyperlink: `#'${name}'!A1` };
      cell.font = { bold: true, underline: true, color: { argb: BRAND } };
      sheet.getCell(row, 2).value = description;
      row += 1;
    }
    row += 1;
    sheet.getCell(row, 1).value =
      'Consejo: en las hojas de detalle usa las flechas de los encabezados para filtrar u ordenar; '
      + 'la fila TOTAL se recalcula sola con lo que dejes visible.';
    sheet.getCell(row, 1).font = { italic: true, color: { argb: GRAY } };
  }

  sheet.pageSetup = { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  return sheet;
}

function cellValue(column, row) {
  const raw = column.value(row);
  switch (column.type) {
    case 'date':
      return dateCell(raw);
    case 'month':
      return monthCell(raw);
    case 'money':
      return raw == null ? null : money(raw);
    case 'percent':
    case 'number':
    case 'integer':
      return toNumber(raw);
    default:
      return raw == null || raw === '' ? null : String(raw);
  }
}

function columnWidth(column, values) {
  if (column.width) return column.width;
  if (column.type === 'money') return 17;
  if (column.type === 'date') return 13;
  if (column.type === 'month') return 16;
  if (['percent', 'number', 'integer'].includes(column.type)) return 13;
  const longest = values.reduce((max, value) => Math.max(max, value ? String(value).length : 0), 0);
  return Math.min(Math.max(longest + 2, column.header.length + 4, 10), 48);
}

/**
 * Hoja con una tabla de Excel (filtros, colores alternos, encabezado fijo)
 * y una fila TOTAL con SUBTOTAL(109, ...) que respeta los filtros.
 * columns: [{ key, header, type, value(row), total: 'sum' | (ctx) => ({ formula, result }) }]
 */
function addTableSheet(workbook, { name, tableName, title, description, columns, rows, emptyMessage, freezeColumns = 0 }) {
  const sheet = workbook.addWorksheet(name, { properties: { tabColor: { argb: BRAND } } });
  sheet.getCell('A1').value = title;
  sheet.getCell('A1').font = { bold: true, size: 13, color: { argb: BRAND } };
  if (description) {
    sheet.getCell('A2').value = description;
    sheet.getCell('A2').font = { italic: true, color: { argb: GRAY } };
  }

  const values = rows.map((row) => columns.map((column) => cellValue(column, row)));
  columns.forEach((column, index) => {
    sheet.getColumn(index + 1).width = columnWidth(column, values.map((row) => row[index]));
  });

  if (values.length) {
    sheet.addTable({
      name: tableName,
      ref: `A${HEADER_ROW}`,
      headerRow: true,
      totalsRow: false,
      style: { theme: TABLE_STYLE, showRowStripes: true },
      columns: columns.map((column) => ({ name: column.header, filterButton: true })),
      rows: values,
    });
  } else {
    const header = sheet.getRow(HEADER_ROW);
    columns.forEach((column, index) => {
      const cell = header.getCell(index + 1);
      cell.value = column.header;
      cell.font = { bold: true, color: { argb: WHITE } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
    });
    sheet.getCell(HEADER_ROW + 1, 1).value = emptyMessage || 'No hay registros para el periodo y los filtros elegidos.';
    sheet.getCell(HEADER_ROW + 1, 1).font = { italic: true, color: { argb: GRAY } };
  }
  const headerRow = sheet.getRow(HEADER_ROW);
  columns.forEach((column, index) => {
    const cell = headerRow.getCell(index + 1);
    cell.font = { bold: true, color: { argb: WHITE } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
  });
  headerRow.alignment = { vertical: 'middle', wrapText: true };
  headerRow.height = 30;

  const firstDataRow = HEADER_ROW + 1;
  const lastDataRow = HEADER_ROW + values.length;
  columns.forEach((column, index) => {
    const format = FORMATS[column.type];
    if (!format) return;
    for (let rowNumber = firstDataRow; rowNumber <= lastDataRow; rowNumber += 1) {
      const cell = sheet.getCell(rowNumber, index + 1);
      // Cantidades enteras sin ",00" para que se lean más fácil.
      cell.numFmt = column.type === 'number' && Number.isInteger(cell.value) ? FORMATS.integer : format;
    }
  });

  const hasTotals = columns.some((column) => column.total);
  if (values.length && hasTotals) {
    const totalRowNumber = lastDataRow + 1;
    const letters = Object.fromEntries(columns.map((column, index) => [
      column.key,
      sheet.getColumn(index + 1).letter,
    ]));
    const sums = Object.fromEntries(columns.map((column, index) => [
      column.key,
      round2(values.reduce((total, row) => total + (Number(row[index]) || 0), 0)),
    ]));
    const context = { letter: (key) => letters[key], row: totalRowNumber, sum: (key) => sums[key] };
    const totalRow = sheet.getRow(totalRowNumber);
    totalRow.getCell(1).value = 'TOTAL';
    columns.forEach((column, index) => {
      const cell = totalRow.getCell(index + 1);
      if (column.total === 'sum') {
        const letter = letters[column.key];
        cell.value = {
          formula: `SUBTOTAL(109,${letter}${firstDataRow}:${letter}${lastDataRow})`,
          result: sums[column.key],
        };
      } else if (typeof column.total === 'function') {
        cell.value = column.total(context);
      }
      if (FORMATS[column.type]) cell.numFmt = FORMATS[column.type];
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_LIGHT } };
      cell.border = { top: { style: 'medium', color: { argb: BRAND } } };
    });
  }

  sheet.views = [{ state: 'frozen', ySplit: HEADER_ROW, xSplit: freezeColumns }];
  sheet.pageSetup = {
    orientation: columns.length > 6 ? 'landscape' : 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: `${HEADER_ROW}:${HEADER_ROW}`,
  };
  return sheet;
}

// Columnas que se repiten entre reportes
const marginTotal = (incomeKey, profitKey) => ({ letter, row, sum }) => {
  const income = sum(incomeKey);
  return {
    formula: `IF(${letter(incomeKey)}${row}=0,"",${letter(profitKey)}${row}/${letter(incomeKey)}${row})`,
    result: income > 0 ? sum(profitKey) / income : '',
  };
};

const profitTotal = (incomeKey, costKey) => ({ letter, row, sum }) => ({
  formula: `${letter(incomeKey)}${row}-${letter(costKey)}${row}`,
  result: round2(sum(incomeKey) - sum(costKey)),
});

const shareTotal = (key) => ({ letter, row, sum }) => ({
  formula: `SUBTOTAL(109,${letter(key)}${HEADER_ROW + 1}:${letter(key)}${row - 1})`,
  result: sum(key),
});

function moneyColumns({ income = 'ingresos', cost = 'costos' } = {}) {
  return [
    { key: income, header: 'Ingresos (ventas)', type: 'money', value: (row) => row[income], total: 'sum' },
    { key: cost, header: 'Gastos', type: 'money', value: (row) => row[cost], total: 'sum' },
    {
      key: 'ganancia',
      header: 'Ganancia o pérdida',
      type: 'money',
      value: (row) => round2((row[income] || 0) - (row[cost] || 0)),
      total: profitTotal(income, cost),
    },
    {
      key: 'margen',
      header: 'Margen (de cada $100 vendidos)',
      type: 'percent',
      value: (row) => marginOf(row[income] || 0, (row[income] || 0) - (row[cost] || 0)),
      total: marginTotal(income, 'ganancia'),
    },
    {
      key: 'resultado',
      header: 'Resultado',
      type: 'text',
      value: (row) => resultLabel(row[income] || 0, row[cost] || 0),
    },
  ];
}

function profitInsights(groups, { label = 'cultivo' } = {}) {
  const insights = [];
  const sold = groups.filter((group) => group.ingresos > 0 || group.costos > 0);
  if (!sold.length) return insights;
  const sorted = [...sold].sort((a, b) => (b.ingresos - b.costos) - (a.ingresos - a.costos));
  const best = sorted[0];
  const bestProfit = best.ingresos - best.costos;
  if (bestProfit > 0) {
    insights.push(`El ${label} con mejor resultado fue «${best.nombre}»: ganó ${formatMoney(bestProfit)}.`);
  }
  const worst = sorted[sorted.length - 1];
  const worstProfit = worst.ingresos - worst.costos;
  if (worstProfit < 0) {
    const reason = worst.ingresos > 0 ? 'sus gastos superaron sus ventas' : 'todavía no tiene ventas registradas';
    insights.push(`El ${label} con más pérdida fue «${worst.nombre}»: ${formatMoney(worstProfit)} (${reason}).`);
  }
  const withSales = sold.filter((group) => group.ingresos > 0);
  const losing = withSales.filter((group) => group.ingresos - group.costos < 0).length;
  if (losing > 0 && withSales.length > 1) {
    insights.push(`De los ${withSales.length} ${label}s que ya vendieron, ${losing} gastaron más de lo que vendieron.`);
  }
  return insights;
}

function totalSentence(income, costs) {
  const profit = income - costs;
  if (income <= 0 && costs <= 0) return 'No hay ventas ni gastos registrados en este periodo.';
  const verb = profit >= 0 ? 'ganó' : 'perdió';
  return `En este periodo la finca ${verb} ${formatMoney(Math.abs(profit))}: vendió ${formatMoney(income)} y gastó ${formatMoney(costs)}.`;
}

function monthlyGroups(items, { date, income = () => 0, cost = () => 0, count = false }) {
  const map = new Map();
  for (const item of items) {
    const key = monthKey(date(item));
    if (!key) continue;
    const current = map.get(key) || { mes: `${key}-01`, key, ingresos: 0, costos: 0, registros: 0 };
    current.ingresos = round2(current.ingresos + (Number(income(item)) || 0));
    current.costos = round2(current.costos + (Number(cost(item)) || 0));
    if (count) current.registros += 1;
    map.set(key, current);
  }
  let accumulated = 0;
  return [...map.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((group) => {
      accumulated = round2(accumulated + group.ingresos - group.costos);
      return { ...group, acumulado: accumulated };
    });
}

// ---------------------------------------------------------------------------
// Reporte "Gastos e ingresos" (costos)
// ---------------------------------------------------------------------------

function percentLabel(value) {
  const number = toNumber(value);
  return number == null ? '' : `${quantityText.format(number)} %`;
}

function movementOrigin(row) {
  if (row.kind === 'income') return 'Venta de cosecha';
  if (row.origen === 'PRORRATEADO') {
    const share = percentLabel(row.porcentaje_prorrateo);
    return share ? `Gasto general repartido (${share} a este cultivo)` : 'Gasto general repartido';
  }
  if (row.origen === 'GENERAL_SIN_PRORRATEAR') return 'Gasto general sin repartir';
  return 'Gasto directo del cultivo';
}

function cropName(name) {
  return !name || name === 'Sin cultivo asignado' ? NO_CROP : name;
}

function movementStage(row) {
  if (row.origen === 'PRORRATEADO' || row.origen === 'GENERAL_SIN_PRORRATEAR') return 'General (todas las etapas)';
  return row.etapa || NO_STAGE;
}

function buildCostsWorkbook(model, { filters, context, generatedAt }) {
  const workbook = createWorkbook(generatedAt);
  const rows = model.rows.map((row) => ({
    ...row,
    cultivoNombre: cropName(row.cultivo),
    gasto: row.kind === 'cost' ? money(row.costo) : 0,
    ingresoValor: row.kind === 'income' ? money(row.ingreso) : 0,
  }));
  const costRows = rows.filter((row) => row.kind === 'cost');
  const incomeRows = rows.filter((row) => row.kind === 'income');
  const totalIncome = money(model.totals.ingresos);
  const totalCosts = money(model.totals.costos);

  const crops = model.groups.byCrop.map((group) => ({
    nombre: cropName(group.cultivo),
    ingresos: money(group.ingresos),
    costos: money(group.costos),
  })).sort((a, b) => (b.ingresos - b.costos) - (a.ingresos - a.costos) || compareText(a.nombre, b.nombre));

  const stages = model.groups.byCropStage.map((group) => ({
    cultivo: cropName(group.cultivo),
    etapa: group.cultivo === 'Sin cultivo asignado'
      ? 'General (todas las etapas)'
      : group.etapa === NO_STAGE ? 'Sin etapa / gastos generales repartidos' : group.etapa,
    ingresos: money(group.ingresos),
    costos: money(group.costos),
  })).sort((a, b) => compareText(a.cultivo, b.cultivo) || stageRank(a.etapa) - stageRank(b.etapa)
    || compareText(a.etapa, b.etapa));

  const categoryMap = new Map();
  for (const row of costRows) {
    const categoria = row.categoria || 'Sin categoría';
    const subcategoria = row.subcategoria || 'Sin subcategoría';
    const key = `${categoria}|${subcategoria}`;
    const current = categoryMap.get(key) || { categoria, subcategoria, total: 0, registros: 0 };
    current.total = round2(current.total + row.gasto);
    current.registros += 1;
    categoryMap.set(key, current);
  }
  const categories = [...categoryMap.values()]
    .map((item) => ({ ...item, participacion: totalCosts > 0 ? item.total / totalCosts : null }))
    .sort((a, b) => b.total - a.total || compareText(a.categoria, b.categoria));

  const byCategoryOnly = model.groups.byCategory
    .map((group) => ({ categoria: group.categoria, total: money(group.costos) }))
    .sort((a, b) => b.total - a.total);
  const months = monthlyGroups(rows, {
    date: (row) => row.fecha,
    income: (row) => row.ingresoValor,
    cost: (row) => row.gasto,
  });

  const insights = [totalSentence(totalIncome, totalCosts)];
  if (byCategoryOnly[0] && totalCosts > 0) {
    const top = byCategoryOnly[0];
    insights.push(`En lo que más se gastó fue «${top.categoria}»: ${formatMoney(top.total)} `
      + `(${percentText.format(top.total / totalCosts)} de todos los gastos).`);
  }
  insights.push(...profitInsights(crops.filter((crop) => crop.nombre !== NO_CROP)));
  const costliestMonth = [...months].sort((a, b) => b.costos - a.costos)[0];
  if (costliestMonth && costliestMonth.costos > 0 && months.length > 1) {
    insights.push(`El mes con más gastos fue ${readableMonth(costliestMonth.key)} (${formatMoney(costliestMonth.costos)}).`);
  }

  const notes = [];
  if (costRows.some((row) => row.origen === 'PRORRATEADO')) {
    notes.push('Los gastos generales de la finca (servicios, impuestos, etc.) aparecen repartidos entre los cultivos '
      + 'según el porcentaje configurado; por eso un mismo gasto puede verse en varias filas, una por cultivo.');
  }
  const unallocated = money(model.groups.unallocatedCosts);
  if (unallocated > 0) {
    notes.push(`Hay ${formatMoney(unallocated)} en gastos generales que no están repartidos entre cultivos; `
      + `aparecen como «${NO_CROP}».`);
  }
  notes.push('Los ingresos son las cosechas vendidas (cantidad × precio) registradas en el periodo.');

  addSummarySheet(workbook, {
    title: 'Gastos e ingresos',
    filters,
    context,
    generatedAt,
    kpis: [
      { label: 'Ingresos (ventas de cosechas)', value: totalIncome, type: 'money', help: 'Todo lo que se vendió en el periodo.' },
      { label: 'Gastos', value: totalCosts, type: 'money', help: 'Todo lo que se gastó: insumos, mano de obra, servicios, etc.' },
      { label: 'Ganancia o pérdida', value: round2(totalIncome - totalCosts), type: 'money', help: 'Ingresos menos gastos. En rojo si es pérdida.' },
      {
        label: 'Margen',
        value: marginOf(totalIncome, totalIncome - totalCosts),
        type: 'percent',
        help: 'De cada $100 vendidos, cuánto quedó de ganancia.',
      },
      { label: 'Gastos registrados', value: costRows.length, type: 'integer', help: 'Número de filas de gasto en la hoja Movimientos.' },
      { label: 'Ventas registradas', value: incomeRows.length, type: 'integer', help: 'Número de cosechas vendidas en el periodo.' },
    ],
    insights,
    notes,
    sheetsGuide: [
      ['Movimientos', 'Cada gasto y cada venta, uno por fila, con fecha, cultivo, etapa y categoría.'],
      ['Por cultivo', 'Cuánto vendió, gastó y ganó cada cultivo.'],
      ['Por etapa', 'Lo mismo, separado por etapa de cada cultivo.'],
      ['Por categoría', 'En qué se fue la plata: total por categoría y subcategoría de gasto.'],
      ['Por mes', 'Cómo se movieron las ventas y los gastos mes a mes.'],
    ],
  });

  addTableSheet(workbook, {
    name: 'Movimientos',
    tableName: 'Movimientos',
    title: 'Movimientos: cada gasto y cada venta',
    description: 'Una fila por registro. La columna «Neto» resta los gastos y suma las ventas, útil para tablas dinámicas.',
    rows,
    freezeColumns: 1,
    columns: [
      { key: 'fecha', header: 'Fecha', type: 'date', value: (row) => row.fecha },
      { key: 'mes', header: 'Mes', type: 'month', value: (row) => row.fecha },
      { key: 'tipo', header: 'Tipo', type: 'text', value: (row) => (row.kind === 'income' ? 'Venta' : 'Gasto') },
      { key: 'cultivo', header: 'Cultivo', type: 'text', value: (row) => row.cultivoNombre },
      { key: 'etapa', header: 'Etapa', type: 'text', value: movementStage },
      { key: 'categoria', header: 'Categoría', type: 'text', value: (row) => (row.kind === 'income' ? 'Ventas' : row.categoria || 'Sin categoría') },
      { key: 'subcategoria', header: 'Subcategoría', type: 'text', value: (row) => (row.kind === 'income' ? 'Venta de cosecha' : row.subcategoria || '') },
      { key: 'concepto', header: 'Descripción', type: 'text', value: (row) => row.concepto, width: 40 },
      { key: 'cantidad', header: 'Cantidad vendida', type: 'number', value: (row) => row.cantidad },
      { key: 'unidad', header: 'Unidad', type: 'text', value: (row) => row.unidad },
      { key: 'precio', header: 'Precio por unidad', type: 'money', value: (row) => row.valor_unitario },
      { key: 'gasto', header: 'Gasto', type: 'money', value: (row) => row.gasto, total: 'sum' },
      { key: 'ingreso', header: 'Ingreso (venta)', type: 'money', value: (row) => row.ingresoValor, total: 'sum' },
      { key: 'neto', header: 'Neto (venta − gasto)', type: 'money', value: (row) => round2(row.ingresoValor - row.gasto), total: 'sum' },
      { key: 'origen', header: 'De dónde sale', type: 'text', value: movementOrigin },
      { key: 'codigo', header: 'Código contable', type: 'text', value: (row) => row.codigo_contable },
    ],
  });

  addTableSheet(workbook, {
    name: 'Por cultivo',
    tableName: 'PorCultivo',
    title: 'Resultado de cada cultivo',
    description: 'Ordenado de mayor a menor ganancia. «Parte de los gastos» indica qué porción del gasto total se llevó cada cultivo.',
    rows: crops,
    columns: [
      { key: 'cultivo', header: 'Cultivo', type: 'text', value: (row) => row.nombre },
      ...moneyColumns(),
      {
        key: 'parte',
        header: 'Parte de los gastos',
        type: 'percent',
        value: (row) => (totalCosts > 0 ? row.costos / totalCosts : null),
        total: shareTotal('parte'),
      },
    ],
  });

  addTableSheet(workbook, {
    name: 'Por etapa',
    tableName: 'PorEtapa',
    title: 'Resultado por etapa de cada cultivo',
    description: 'Las ventas se registran normalmente en la etapa de cosecha; las demás etapas suelen mostrar solo gastos.',
    rows: stages,
    columns: [
      { key: 'cultivo', header: 'Cultivo', type: 'text', value: (row) => row.cultivo },
      { key: 'etapa', header: 'Etapa', type: 'text', value: (row) => row.etapa },
      ...moneyColumns().filter((column) => column.key !== 'resultado'),
    ],
  });

  addTableSheet(workbook, {
    name: 'Por categoría',
    tableName: 'PorCategoria',
    title: 'En qué se gastó',
    description: 'Total de gastos por categoría y subcategoría, de mayor a menor.',
    rows: categories,
    emptyMessage: 'No hay gastos para el periodo y los filtros elegidos.',
    columns: [
      { key: 'categoria', header: 'Categoría', type: 'text', value: (row) => row.categoria },
      { key: 'subcategoria', header: 'Subcategoría', type: 'text', value: (row) => row.subcategoria },
      { key: 'total', header: 'Total gastado', type: 'money', value: (row) => row.total, total: 'sum' },
      { key: 'participacion', header: 'Parte del gasto total', type: 'percent', value: (row) => row.participacion, total: shareTotal('participacion') },
      { key: 'registros', header: 'Número de registros', type: 'integer', value: (row) => row.registros, total: 'sum' },
    ],
  });

  addTableSheet(workbook, {
    name: 'Por mes',
    tableName: 'PorMes',
    title: 'Ventas y gastos mes a mes',
    description: '«Acumulado» muestra cómo va la ganancia sumando todos los meses anteriores.',
    rows: months,
    columns: [
      { key: 'mes', header: 'Mes', type: 'month', value: (row) => row.mes },
      ...moneyColumns().filter((column) => column.key !== 'resultado'),
      { key: 'acumulado', header: 'Ganancia acumulada', type: 'money', value: (row) => row.acumulado },
    ],
  });

  return workbook;
}

// ---------------------------------------------------------------------------
// Reportes "Ganancias por cultivo" (rentabilidad) y "Resumen de cada cultivo"
// ---------------------------------------------------------------------------

function groupCrops(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = row.id ?? row.cultivo;
    const current = map.get(key) || {
      nombre: row.cultivo || 'Sin nombre',
      tipo: row.tipo_cultivo || '',
      estado: row.estado || '',
      ingresos: 0,
      costos: 0,
      produccion: 0,
      unidades: new Set(),
      sinProduccion: true,
      costoUnitario: null,
    };
    current.ingresos = round2(current.ingresos + money(row.total_ingresos));
    current.costos = round2(current.costos + money(row.total_costos));
    const production = toNumber(row.total_produccion);
    if (production != null) {
      current.produccion += production;
      current.sinProduccion = false;
    }
    if (row.unidad_base) current.unidades.add(row.unidad_base);
    if (current.costoUnitario == null && toNumber(row.costo_unitario) != null) {
      current.costoUnitario = toNumber(row.costo_unitario);
    }
    map.set(key, current);
  }
  return [...map.values()].map((crop) => {
    const singleUnit = crop.unidades.size === 1 ? [...crop.unidades][0] : null;
    const production = !crop.sinProduccion && singleUnit ? crop.produccion : null;
    return {
      ...crop,
      unidad: singleUnit || (crop.unidades.size > 1 ? 'varias' : ''),
      produccion: production,
      precioPromedio: production > 0 ? crop.ingresos / production : null,
    };
  });
}

function buildProfitWorkbook(reportType, rows, { filters, context, generatedAt }) {
  const workbook = createWorkbook(generatedAt);
  const title = reportType === 'por-cultivo' ? 'Resumen de cada cultivo' : 'Ganancias por cultivo';
  const crops = groupCrops(rows)
    .sort((a, b) => (b.ingresos - b.costos) - (a.ingresos - a.costos) || compareText(a.nombre, b.nombre));
  const stages = rows.map((row) => ({
    cultivo: row.cultivo || 'Sin nombre',
    tipo: row.tipo_cultivo || '',
    estado: row.estado || '',
    etapa: row.etapa || NO_STAGE,
    ingresos: money(row.total_ingresos),
    costos: money(row.total_costos),
    produccion: toNumber(row.total_produccion),
    unidad: row.unidad_base || '',
  })).sort((a, b) => compareText(a.cultivo, b.cultivo) || stageRank(a.etapa) - stageRank(b.etapa)
    || compareText(a.etapa, b.etapa));

  const totalIncome = sumBy(crops, (crop) => crop.ingresos);
  const totalCosts = sumBy(crops, (crop) => crop.costos);
  const winners = crops.filter((crop) => crop.ingresos > 0 && crop.ingresos >= crop.costos).length;
  const losers = crops.filter((crop) => crop.ingresos > 0 && crop.ingresos < crop.costos).length;
  const noSales = crops.filter((crop) => crop.ingresos <= 0).length;

  const notes = [
    'Los gastos de cada cultivo incluyen su parte de los gastos generales de la finca cuando hay reparto configurado.',
    '«Costo por unidad» = lo que costó producir cada unidad cosechada (kg, bulto, etc.).',
  ];
  const pending = rows.find((row) => row.production_summary)?.production_summary?.pendingConversions || [];
  if (pending.length) {
    const list = pending.map((item) => `${item.cultivo} (${item.unidad})`).join(', ');
    notes.push(`Algunas cosechas están en unidades sin conversión configurada y no se sumaron a la producción: ${list}.`);
  }
  if (crops.some((crop) => crop.unidad === 'varias')) {
    notes.push('Hay cultivos con cosechas en unidades base distintas; su producción total se deja en blanco para no sumar cosas diferentes.');
  }

  addSummarySheet(workbook, {
    title,
    filters,
    context,
    generatedAt,
    kpis: [
      { label: 'Ingresos (ventas de cosechas)', value: totalIncome, type: 'money', help: 'Lo vendido por todos los cultivos del reporte.' },
      { label: 'Gastos', value: totalCosts, type: 'money', help: 'Lo gastado en esos cultivos.' },
      { label: 'Ganancia o pérdida', value: round2(totalIncome - totalCosts), type: 'money', help: 'Ingresos menos gastos. En rojo si es pérdida.' },
      { label: 'Margen', value: marginOf(totalIncome, totalIncome - totalCosts), type: 'percent', help: 'De cada $100 vendidos, cuánto quedó de ganancia.' },
      { label: 'Cultivos en el reporte', value: crops.length, type: 'integer' },
      { label: 'Cultivos con ganancia', value: winners, type: 'integer' },
      { label: 'Cultivos con pérdida', value: losers, type: 'integer' },
      { label: 'Cultivos sin ventas todavía', value: noSales, type: 'integer', help: 'Normalmente cultivos que aún no llegan a cosecha.' },
    ],
    insights: [totalSentence(totalIncome, totalCosts), ...profitInsights(crops)],
    notes,
    sheetsGuide: [
      ['Por cultivo', 'Una fila por cultivo: ventas, gastos, ganancia, producción y costo por unidad.'],
      ['Por etapa', 'El mismo resultado separado por etapa de cada cultivo.'],
    ],
  });

  addTableSheet(workbook, {
    name: 'Por cultivo',
    tableName: 'PorCultivo',
    title: 'Resultado de cada cultivo',
    description: 'Ordenado de mayor a menor ganancia.',
    rows: crops,
    freezeColumns: 1,
    columns: [
      { key: 'cultivo', header: 'Cultivo', type: 'text', value: (row) => row.nombre },
      { key: 'tipo', header: 'Tipo de cultivo', type: 'text', value: (row) => row.tipo },
      { key: 'estado', header: 'Estado', type: 'text', value: (row) => row.estado },
      ...moneyColumns(),
      { key: 'produccion', header: 'Producción total', type: 'number', value: (row) => row.produccion },
      { key: 'unidad', header: 'Unidad', type: 'text', value: (row) => row.unidad },
      { key: 'costoUnitario', header: 'Costo por unidad', type: 'money', value: (row) => row.costoUnitario },
      { key: 'precioPromedio', header: 'Precio promedio de venta por unidad', type: 'money', value: (row) => row.precioPromedio },
    ],
  });

  addTableSheet(workbook, {
    name: 'Por etapa',
    tableName: 'PorEtapa',
    title: 'Resultado por etapa de cada cultivo',
    description: 'Las ventas se registran normalmente en la etapa de cosecha; las demás etapas suelen mostrar solo gastos.',
    rows: stages,
    freezeColumns: 1,
    columns: [
      { key: 'cultivo', header: 'Cultivo', type: 'text', value: (row) => row.cultivo },
      { key: 'tipo', header: 'Tipo de cultivo', type: 'text', value: (row) => row.tipo },
      { key: 'estado', header: 'Estado', type: 'text', value: (row) => row.estado },
      { key: 'etapa', header: 'Etapa', type: 'text', value: (row) => row.etapa },
      ...moneyColumns().filter((column) => column.key !== 'resultado'),
      { key: 'produccion', header: 'Producción', type: 'number', value: (row) => row.produccion },
      { key: 'unidad', header: 'Unidad', type: 'text', value: (row) => row.unidad },
    ],
  });

  return workbook;
}

// ---------------------------------------------------------------------------
// Reporte "Cosechas" (produccion)
// ---------------------------------------------------------------------------

function buildHarvestWorkbook(rows, { filters, context, generatedAt }) {
  const workbook = createWorkbook(generatedAt);
  const harvests = rows.map((row) => ({
    fecha: isoDay(row.fecha),
    cultivo: row.cultivo || 'Sin nombre',
    cultivoId: row.id_cultivo ?? row.cultivo,
    tipo: row.tipo_cultivo || '',
    etapa: row.etapa || NO_STAGE,
    cantidad: toNumber(row.cantidad),
    unidad: row.unidad || '',
    cantidadBase: toNumber(row.cantidad_unidad_base),
    unidadBase: row.unidad_base || '',
    precio: toNumber(row.precio_unitario),
    ingreso: row.ingreso != null ? money(row.ingreso) : round2((toNumber(row.cantidad) || 0) * (toNumber(row.precio_unitario) || 0)),
  })).sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || compareText(a.cultivo, b.cultivo));

  const cropMap = new Map();
  for (const harvest of harvests) {
    const current = cropMap.get(harvest.cultivoId) || {
      nombre: harvest.cultivo,
      tipo: harvest.tipo,
      cosechas: 0,
      produccion: 0,
      ingresoConvertido: 0,
      sinConversion: 0,
      unidades: new Set(),
      ingresos: 0,
      primera: null,
      ultima: null,
    };
    current.cosechas += 1;
    current.ingresos = round2(current.ingresos + harvest.ingreso);
    if (harvest.cantidadBase != null && harvest.unidadBase) {
      current.produccion += harvest.cantidadBase;
      current.ingresoConvertido += harvest.ingreso;
      current.unidades.add(harvest.unidadBase);
    } else {
      current.sinConversion += 1;
    }
    if (harvest.fecha && (!current.primera || harvest.fecha < current.primera)) current.primera = harvest.fecha;
    if (harvest.fecha && (!current.ultima || harvest.fecha > current.ultima)) current.ultima = harvest.fecha;
    cropMap.set(harvest.cultivoId, current);
  }
  const crops = [...cropMap.values()].map((crop) => {
    const unit = crop.unidades.size === 1 ? [...crop.unidades][0] : '';
    const production = unit && crop.produccion > 0 ? crop.produccion : null;
    return {
      ...crop,
      unidad: unit || (crop.unidades.size > 1 ? 'varias' : ''),
      produccion: production,
      precioPromedio: production ? crop.ingresoConvertido / production : null,
    };
  }).sort((a, b) => b.ingresos - a.ingresos || compareText(a.nombre, b.nombre));
  const months = monthlyGroups(harvests, { date: (row) => row.fecha, income: (row) => row.ingreso, count: true });

  const totalIncome = sumBy(harvests, (row) => row.ingreso);
  const baseUnits = new Set(harvests.filter((row) => row.cantidadBase != null).map((row) => row.unidadBase));
  const singleBaseUnit = baseUnits.size === 1 ? [...baseUnits][0] : null;
  const totalBase = singleBaseUnit ? sumBy(harvests, (row) => row.cantidadBase) : null;
  const withoutConversion = harvests.filter((row) => row.cantidadBase == null).length;

  const insights = [];
  if (harvests.length) {
    insights.push(`Se registraron ${harvests.length} cosechas que suman ${formatMoney(totalIncome)} en ventas.`);
    if (crops[0]?.ingresos > 0) {
      insights.push(`El cultivo que más vendió fue «${crops[0].nombre}»: ${formatMoney(crops[0].ingresos)} `
        + `(${percentText.format(totalIncome > 0 ? crops[0].ingresos / totalIncome : 0)} del total).`);
    }
    const bestMonth = [...months].sort((a, b) => b.ingresos - a.ingresos)[0];
    if (bestMonth && months.length > 1) {
      insights.push(`El mejor mes en ventas fue ${readableMonth(bestMonth.key)} (${formatMoney(bestMonth.ingresos)}).`);
    }
  } else {
    insights.push('No hay cosechas registradas para el periodo y los filtros elegidos.');
  }
  const notes = ['«Unidad base» es la unidad común del tipo de cultivo (por ejemplo kg), para poder sumar cosechas registradas en bultos, cajas, etc.'];
  if (withoutConversion) {
    notes.push(`${withoutConversion} cosechas están en una unidad sin conversión configurada; no se suman en «Producción total» pero sí en las ventas.`);
  }

  addSummarySheet(workbook, {
    title: 'Cosechas',
    filters,
    context,
    generatedAt,
    kpis: [
      { label: 'Ventas de cosechas', value: totalIncome, type: 'money', help: 'Cantidad cosechada × precio de venta.' },
      { label: 'Cosechas registradas', value: harvests.length, type: 'integer' },
      { label: 'Cultivos cosechados', value: crops.length, type: 'integer' },
      {
        label: 'Producción total',
        value: totalBase != null ? `${quantityText.format(totalBase)} ${singleBaseUnit}` : 'Ver hoja «Por cultivo»',
        type: 'text',
        help: totalBase != null ? 'Sumada en la unidad base.' : 'Los cultivos usan unidades distintas; se muestra por cultivo.',
      },
    ],
    insights,
    notes,
    sheetsGuide: [
      ['Cosechas', 'Cada cosecha, una por fila, con cantidad, unidad, precio y venta.'],
      ['Por cultivo', 'Total cosechado y vendido por cultivo, con precio promedio.'],
      ['Por mes', 'Cosechas y ventas mes a mes.'],
    ],
  });

  addTableSheet(workbook, {
    name: 'Cosechas',
    tableName: 'Cosechas',
    title: 'Cada cosecha registrada',
    description: 'Una fila por cosecha. Ordenadas de la más reciente a la más antigua.',
    rows: harvests,
    freezeColumns: 1,
    columns: [
      { key: 'fecha', header: 'Fecha', type: 'date', value: (row) => row.fecha },
      { key: 'mes', header: 'Mes', type: 'month', value: (row) => row.fecha },
      { key: 'cultivo', header: 'Cultivo', type: 'text', value: (row) => row.cultivo },
      { key: 'tipo', header: 'Tipo de cultivo', type: 'text', value: (row) => row.tipo },
      { key: 'etapa', header: 'Etapa', type: 'text', value: (row) => row.etapa },
      { key: 'cantidad', header: 'Cantidad', type: 'number', value: (row) => row.cantidad },
      { key: 'unidad', header: 'Unidad', type: 'text', value: (row) => row.unidad },
      {
        key: 'cantidadBase',
        header: 'Cantidad en unidad base',
        type: 'number',
        value: (row) => row.cantidadBase,
        total: singleBaseUnit ? 'sum' : undefined,
      },
      { key: 'unidadBase', header: 'Unidad base', type: 'text', value: (row) => row.unidadBase },
      { key: 'precio', header: 'Precio por unidad', type: 'money', value: (row) => row.precio },
      { key: 'ingreso', header: 'Venta', type: 'money', value: (row) => row.ingreso, total: 'sum' },
    ],
  });

  addTableSheet(workbook, {
    name: 'Por cultivo',
    tableName: 'PorCultivo',
    title: 'Cosechas por cultivo',
    description: 'Ordenado de mayor a menor venta. El precio promedio se calcula sobre la unidad base.',
    rows: crops,
    columns: [
      { key: 'cultivo', header: 'Cultivo', type: 'text', value: (row) => row.nombre },
      { key: 'tipo', header: 'Tipo de cultivo', type: 'text', value: (row) => row.tipo },
      { key: 'cosechas', header: 'Número de cosechas', type: 'integer', value: (row) => row.cosechas, total: 'sum' },
      { key: 'produccion', header: 'Producción total', type: 'number', value: (row) => row.produccion },
      { key: 'unidad', header: 'Unidad base', type: 'text', value: (row) => row.unidad },
      { key: 'ingresos', header: 'Ventas', type: 'money', value: (row) => row.ingresos, total: 'sum' },
      { key: 'precioPromedio', header: 'Precio promedio por unidad', type: 'money', value: (row) => row.precioPromedio },
      { key: 'primera', header: 'Primera cosecha', type: 'date', value: (row) => row.primera },
      { key: 'ultima', header: 'Última cosecha', type: 'date', value: (row) => row.ultima },
      ...(withoutConversion
        ? [{ key: 'sinConversion', header: 'Cosechas sin conversión', type: 'integer', value: (row) => row.sinConversion, total: 'sum' }]
        : []),
    ],
  });

  addTableSheet(workbook, {
    name: 'Por mes',
    tableName: 'PorMes',
    title: 'Cosechas mes a mes',
    description: 'Número de cosechas y ventas de cada mes.',
    rows: months,
    columns: [
      { key: 'mes', header: 'Mes', type: 'month', value: (row) => row.mes },
      { key: 'registros', header: 'Número de cosechas', type: 'integer', value: (row) => row.registros, total: 'sum' },
      { key: 'ingresos', header: 'Ventas', type: 'money', value: (row) => row.ingresos, total: 'sum' },
    ],
  });

  return workbook;
}

// ---------------------------------------------------------------------------
// Reporte "Trabajadores"
// ---------------------------------------------------------------------------

function buildWorkerPaymentsWorkbook(rows, { filters, context, generatedAt }) {
  const workbook = createWorkbook(generatedAt);
  const workerMap = new Map();
  for (const row of rows) {
    const key = row.id ?? row.nombre;
    const current = workerMap.get(key) || {
      nombre: row.nombre || 'Sin nombre',
      total: 0,
      tipos: new Map(),
    };
    current.total = round2(current.total + money(row.total_costos));
    if (row.tipo_cultivo) {
      const assigned = toNumber(row.cultivos_asignados) || 0;
      current.tipos.set(row.tipo_cultivo, Math.max(current.tipos.get(row.tipo_cultivo) || 0, assigned));
    }
    workerMap.set(key, current);
  }
  const totalPaid = sumBy([...workerMap.values()], (worker) => worker.total);
  const workers = [...workerMap.values()].map((worker) => ({
    nombre: worker.nombre,
    total: worker.total,
    parte: totalPaid > 0 ? worker.total / totalPaid : null,
    cultivos: [...worker.tipos.values()].reduce((total, count) => total + count, 0),
    tipos: [...worker.tipos.keys()].sort(compareText).join(', '),
  })).sort((a, b) => b.total - a.total || compareText(a.nombre, b.nombre));
  const detail = rows
    .filter((row) => money(row.total_costos) > 0)
    .map((row) => ({
      nombre: row.nombre || 'Sin nombre',
      tipo: row.tipo_cultivo || '',
      etapa: row.etapa || NO_STAGE,
      total: money(row.total_costos),
    }))
    .sort((a, b) => compareText(a.nombre, b.nombre) || compareText(a.tipo, b.tipo)
      || stageRank(a.etapa) - stageRank(b.etapa));

  const insights = [];
  if (totalPaid > 0) {
    insights.push(`En el periodo se pagaron ${formatMoney(totalPaid)} en mano de obra a ${workers.filter((w) => w.total > 0).length} trabajadores.`);
    insights.push(`Quien más recibió fue ${workers[0].nombre}: ${formatMoney(workers[0].total)} `
      + `(${percentText.format(workers[0].parte || 0)} del total).`);
  } else {
    insights.push('No hay pagos de mano de obra registrados para el periodo y los filtros elegidos.');
  }
  const withoutPayments = workers.filter((worker) => worker.total <= 0).length;
  if (withoutPayments) {
    insights.push(`${withoutPayments} trabajadores tienen cultivos asignados pero no recibieron pagos en el periodo.`);
  }

  addSummarySheet(workbook, {
    title: 'Trabajadores',
    filters,
    context,
    generatedAt,
    kpis: [
      { label: 'Total pagado en mano de obra', value: totalPaid, type: 'money' },
      { label: 'Trabajadores en el reporte', value: workers.length, type: 'integer' },
      {
        label: 'Pago promedio por trabajador',
        value: workers.length ? round2(totalPaid / workers.length) : 0,
        type: 'money',
      },
    ],
    insights,
    notes: ['Solo se cuentan los pagos de mano de obra registrados a nombre de cada trabajador.'],
    sheetsGuide: [
      ['Por trabajador', 'Total pagado a cada trabajador y qué parte del total representa.'],
      ['Detalle', 'Pagos de cada trabajador separados por tipo de cultivo y etapa.'],
    ],
  });

  addTableSheet(workbook, {
    name: 'Por trabajador',
    tableName: 'PorTrabajador',
    title: 'Pagos por trabajador',
    description: 'Ordenado de mayor a menor pago.',
    rows: workers,
    columns: [
      { key: 'nombre', header: 'Trabajador', type: 'text', value: (row) => row.nombre },
      { key: 'total', header: 'Total pagado', type: 'money', value: (row) => row.total, total: 'sum' },
      { key: 'parte', header: 'Parte del total', type: 'percent', value: (row) => row.parte, total: shareTotal('parte') },
      { key: 'cultivos', header: 'Cultivos asignados', type: 'integer', value: (row) => row.cultivos },
      { key: 'tipos', header: 'Tipos de cultivo', type: 'text', value: (row) => row.tipos, width: 60 },
    ],
  });

  addTableSheet(workbook, {
    name: 'Detalle',
    tableName: 'DetallePagos',
    title: 'Pagos por tipo de cultivo y etapa',
    description: 'Una fila por trabajador, tipo de cultivo y etapa en la que se le pagó.',
    rows: detail,
    emptyMessage: 'No hay pagos de mano de obra para el periodo y los filtros elegidos.',
    columns: [
      { key: 'nombre', header: 'Trabajador', type: 'text', value: (row) => row.nombre },
      { key: 'tipo', header: 'Tipo de cultivo', type: 'text', value: (row) => row.tipo },
      { key: 'etapa', header: 'Etapa', type: 'text', value: (row) => row.etapa },
      { key: 'total', header: 'Pagado', type: 'money', value: (row) => row.total, total: 'sum' },
    ],
  });

  return workbook;
}

function workerProductionText(summary) {
  if (!summary || Number(summary.harvestCount) <= 0) return '';
  const base = Array.isArray(summary.totalsByBaseUnit) ? summary.totalsByBaseUnit : [];
  let text = base.map((item) => `${quantityText.format(Number(item.cantidad) || 0)} ${item.unidad}`).join(' · ');
  if (!text) text = 'Sin conversión de unidades';
  const excluded = Number(summary.excludedHarvestCount) || 0;
  if (excluded > 0) text += ` (sin contar ${excluded} cosechas sin conversión)`;
  return text;
}

function buildWorkerAssignmentsWorkbook(rows, { filters, context, generatedAt }) {
  const workbook = createWorkbook(generatedAt);
  const people = rows.map((row) => ({
    nombre: row.nombre || 'Sin usuario',
    rol: row.rol || '',
    estado: row.estado || '',
    fincas: Array.isArray(row.fincas) ? row.fincas.join(', ') : row.fincas || '',
    cultivosConteo: toNumber(row.cultivos_asignados) || 0,
    cultivos: Array.isArray(row.cultivos) ? row.cultivos.join(', ') : row.cultivos || '',
    produccion: workerProductionText(row.production_summary),
    costos: money(row.costos_registrados),
  }));
  const totalCosts = sumBy(people, (person) => person.costos);

  addSummarySheet(workbook, {
    title: 'Trabajadores y asignaciones',
    filters,
    context,
    generatedAt,
    kpis: [
      { label: 'Personas en el reporte', value: people.length, type: 'integer' },
      { label: 'Total de gastos registrados', value: totalCosts, type: 'money', help: 'Gastos que cada persona registró en el sistema.' },
    ],
    notes: ['La producción mostrada es la de los cultivos asignados a cada persona (compartida con el equipo, no individual).'],
    sheetsGuide: [['Trabajadores', 'Cada persona con sus fincas, cultivos asignados y gastos registrados.']],
  });

  addTableSheet(workbook, {
    name: 'Trabajadores',
    tableName: 'Trabajadores',
    title: 'Trabajadores y sus asignaciones',
    rows: people,
    columns: [
      { key: 'nombre', header: 'Persona', type: 'text', value: (row) => row.nombre },
      { key: 'rol', header: 'Rol', type: 'text', value: (row) => row.rol },
      { key: 'estado', header: 'Estado', type: 'text', value: (row) => row.estado },
      { key: 'fincas', header: 'Fincas', type: 'text', value: (row) => row.fincas },
      { key: 'cultivosConteo', header: 'Número de cultivos asignados', type: 'integer', value: (row) => row.cultivosConteo },
      { key: 'cultivos', header: 'Cultivos asignados', type: 'text', value: (row) => row.cultivos, width: 40 },
      { key: 'produccion', header: 'Producción de sus cultivos (compartida, no individual)', type: 'text', value: (row) => row.produccion, width: 30 },
      { key: 'costos', header: 'Gastos registrados', type: 'money', value: (row) => row.costos, total: 'sum' },
    ],
  });

  return workbook;
}

// ---------------------------------------------------------------------------
// Punto de entrada
// ---------------------------------------------------------------------------

export async function buildReportWorkbook({
  reportType,
  rows = [],
  model = null,
  filters = {},
  context = {},
  fuente = null,
  generatedAt = new Date(),
}) {
  const options = { filters, context, generatedAt };
  let workbook;
  if (reportType === 'costos') {
    if (!model) throw new Error('El Excel de gastos e ingresos necesita el modelo del reporte.');
    workbook = buildCostsWorkbook(model, options);
  } else if (reportType === 'rentabilidad' || reportType === 'por-cultivo') {
    workbook = buildProfitWorkbook(reportType, rows, options);
  } else if (reportType === 'produccion') {
    workbook = buildHarvestWorkbook(rows, options);
  } else if (reportType === 'trabajador') {
    workbook = (fuente || rows[0]?.fuente) === 'asignaciones'
      ? buildWorkerAssignmentsWorkbook(rows, options)
      : buildWorkerPaymentsWorkbook(rows, options);
  } else {
    throw Object.assign(new Error('Tipo de reporte desconocido.'), { statusCode: 400 });
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
