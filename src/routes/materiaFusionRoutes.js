// server/src/routes/materiaFusionRoutes.js
import express from 'express';
import MateriaFusionController from '../controllers/materiaFusionController.js';
import { authenticate, requireRole } from '../Middlewares/auth.js';

const router = express.Router();

router.use(authenticate);
router.use(requireRole('super_admin', 'secretaria'));

router.get('/', MateriaFusionController.listarPorGrado);
router.put('/regla', MateriaFusionController.guardarRegla);
router.delete('/regla', MateriaFusionController.eliminarRegla);

export default router;
