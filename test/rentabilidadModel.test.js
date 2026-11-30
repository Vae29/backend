import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assembleRentabilidad,
  buildRentabilidadCostosQuery,
  buildRentabilidadCosechasQuery,
} from '../models/rentabilidadModel.js';

const categoriaRows = [{ idcategoria: 1, nombre: 'Materia Prima' }, { idcategoria: 2, nombre: 'Mano de Obra Directa' }];
const cultivoRows = [
  { id: 1, nombre: 'Café', tipo: 'Permanente', estado: 'en proceso', fecha_inicio: '01/01/2026', fecha_final: '--', dias: 100 },
  { id: 2, nombre: 'Maíz', tipo: 'Transitorio', estado: 'finalizado', fecha_inicio: '01/01/2025', fecha_final: '01/06/2025', dias: 151 },
  { id: 3, nombre: 'Aguacate', tipo: null, estado: 'en proceso', fecha_inicio: '01/06/2026', fecha_final: '--', dias: 20 },
];

test('separa costos directos, generales, por categoría y por etapa', () => {
  const data = assembleRentabilidad({
    categoriaRows,
    cultivoRows,
    costoRows: [
      { idcultivo: 1, categoria: 'Materia Prima', etapa: 'Siembra', total: '300', pendiente: '100' },
      { idcultivo: 1, categoria: 'Mano de Obra Directa', etapa: null, total: '200', pendiente: '0' },
      { idcultivo: 2, categoria: 'Materia Prima', etapa: 'Cosecha', total: '900', pendiente: '0' },
      { idcultivo: null, categoria: 'Mano de Obra Directa', etapa: null, total: '100', pendiente: '50' },
      { idcultivo: 99, categoria: 'Materia Prima', etapa: null, total: '777', pendiente: '0' }, // cultivo archivado: se ignora
    ],
    cosechaRows: [
      { idcultivo: 1, unidad: 'Kilogramos', cantidad: '100', ingresos: '2000' },
      { idcultivo: 2, unidad: 'Kilogramos', cantidad: '50', ingresos: '400' },
      { idcultivo: 2, unidad: 'Bultos', cantidad: '2', ingresos: '200' },
    ],
  });

  const cafe = data.cultivos.find((c) => c.id === 1);
  assert.equal(cafe.costo, 500);
  assert.equal(cafe.pendiente, 100);
  assert.equal(cafe.ganancia, 1500);
  assert.equal(cafe.margen, 75);
  assert.equal(cafe.roi, 300);
  assert.equal(cafe.unidad, 'Kilogramos');
  assert.equal(cafe.costoUnitario, 5);
  assert.equal(cafe.precioPromedio, 20);
  assert.deepEqual(cafe.costosPorCategoria, [
    { categoria: 'Materia Prima', total: 300 },
    { categoria: 'Mano de Obra Directa', total: 200 },
  ]);
  assert.deepEqual(cafe.costosPorEtapa, [
    { etapa: 'Siembra', total: 300 },
    { etapa: 'Sin etapa asociada', total: 200 },
  ]);

  const maiz = data.cultivos.find((c) => c.id === 2);
  assert.equal(maiz.unidad, null, 'con varias unidades no se calcula costo unitario');
  assert.equal(maiz.costoUnitario, null);
  assert.equal(maiz.ganancia, -300);

  const aguacate = data.cultivos.find((c) => c.id === 3);
  assert.equal(aguacate.margen, null);
  assert.equal(aguacate.roi, null);

  assert.equal(data.summary.ingresos, 2600);
  assert.equal(data.summary.costosCultivos, 1400);
  assert.equal(data.summary.costosGenerales, 100);
  assert.equal(data.summary.costosTotales, 1500);
  assert.equal(data.summary.gananciaBruta, 1200);
  assert.equal(data.summary.gananciaNeta, 1100);
  assert.equal(data.summary.pendiente, 150);
  assert.equal(data.summary.cultivosConGanancia, 1);
  assert.equal(data.summary.cultivosConPerdida, 1);
  assert.equal(data.summary.cultivosSinIngresos, 1);
  assert.deepEqual(data.costosGeneralesPorCategoria, [{ categoria: 'Mano de Obra Directa', total: 100 }]);
  assert.equal(data.costosPorEtapa[0].etapa, 'Cosecha');
});

test('las consultas filtran finca, registros activos y periodo', () => {
  const costos = buildRentabilidadCostosQuery();
  assert.match(costos, /co\.idfinca = \$1/);
  assert.match(costos, /co\.estado_registro = 1/);
  assert.match(costos, /\$2::date IS NULL OR co\.fecha >= \$2::date/);
  assert.match(costos, /<> 'pagado'/);

  const cosechas = buildRentabilidadCosechasQuery();
  assert.match(cosechas, /c\.idfinca = \$1/);
  assert.match(cosechas, /ce\.estado_registro = 1/);
  assert.match(cosechas, /cantidad_cosechada::numeric \* ce\.precio_unitario/);
});
