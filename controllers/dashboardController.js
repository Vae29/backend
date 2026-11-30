import * as dashboardModel from '../models/dashboardModel.js';
import * as rentabilidadModel from '../models/rentabilidadModel.js';

// Valida finca, mes y año. Devuelve { error } o { fincaId, filters }.
function parseFincaPeriod(req) {
  const fincaId = Number(req.params.id);
  if (!Number.isInteger(fincaId) || fincaId <= 0) {
    return { error: 'ID de finca inválido' };
  }

  const month = req.query.month !== undefined ? Number(req.query.month) : null;
  const year = req.query.year !== undefined ? Number(req.query.year) : null;

  if (req.query.month !== undefined && (!Number.isInteger(month) || month < 1 || month > 12)) {
    return { error: 'Mes inválido para el filtro del dashboard' };
  }

  if (req.query.year !== undefined && (!Number.isInteger(year) || year < 1900)) {
    return { error: 'Año inválido para el filtro del dashboard' };
  }

  return { fincaId, filters: { month: month || null, year: year || null } };
}

export async function getDashboardByFinca(req, res) {
  try {
    const parsed = parseFincaPeriod(req);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const dashboardData = await dashboardModel.findDashboardByFinca(parsed.fincaId, parsed.filters);
    return res.json(dashboardData);
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Error obteniendo datos del dashboard' });
  }
}

export async function getRentabilidadByFinca(req, res) {
  try {
    const parsed = parseFincaPeriod(req);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const data = await rentabilidadModel.findRentabilidadByFinca(parsed.fincaId, parsed.filters);
    return res.json(data);
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Error obteniendo el análisis de rentabilidad' });
  }
}
