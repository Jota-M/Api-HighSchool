// routes/pdcRoutes.js
import express from 'express';
import rateLimit from 'express-rate-limit';
import PdcController from '../controllers/pdcController.js';
import { authenticate } from '../Middlewares/auth.js';

const router = express.Router();

const iaRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  keyGenerator: (req) => `pdc-ia:${req.user?.id || req.ip}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Demasiadas solicitudes de generación en poco tiempo. Espera un minuto.',
  },
});

router.use(authenticate);

router.get('/cuota', PdcController.obtenerCuota);
router.get('/opciones', PdcController.obtenerOpciones);
router.get('/siguiente-numero', PdcController.siguienteNumero);

router.get('/', PdcController.listar);
router.post('/', iaRateLimiter, PdcController.crear);

router.get('/:id', PdcController.obtenerPorId);
router.patch('/:id', PdcController.actualizarContenido);
router.patch('/:id/meta', PdcController.actualizarMeta);
router.post('/:id/regenerar', iaRateLimiter, PdcController.regenerar);
router.post('/:id/deshacer', PdcController.deshacer);
router.post('/:id/duplicar', PdcController.duplicar);
router.post('/:id/estado', PdcController.cambiarEstado);
router.delete('/:id', PdcController.eliminar);
router.get('/:id/exportar', PdcController.exportar);

export default router;
