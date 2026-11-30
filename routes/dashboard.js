import { Router } from 'express';
import { getDashboardByFinca, getRentabilidadByFinca } from '../controllers/dashboardController.js';

console.log('routes/dashboard.js loaded');

const router = Router();

router.get('/finca/:id', getDashboardByFinca);
router.get('/finca/:id/rentabilidad', getRentabilidadByFinca);

export default router;
