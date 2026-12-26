// routes/padreRoutes.js
import express from 'express';
import PadreController from '../controllers/padreController.js';
import { authenticate, authorize, logActivity } from '../Middlewares/auth.js';

const router = express.Router();

router.use(authenticate);

/**
 * GET /api/padre/hijos
 * Lista los hijos del padre autenticado con su matrícula activa.
 * No requiere permiso especial — cualquier usuario con rol padre puede llamarlo.
 */
router.get(
  '/hijos',
  PadreController.getHijos
);

/**
 * GET /padre/hijos/:estudiante_id/materias-dia?fecha=YYYY-MM-DD
 * Materias programadas para un hijo en una fecha según su horario publicado.
 */
router.get(
  '/hijos/:estudiante_id/materias-dia',
  PadreController.getMateriasDiaHijo
);

/**
 * PATCH /api/padre/permisos/:id/cancelar
 * El padre cancela su propia solicitud pendiente.
 * Separado de solicitud_permiso.aprobar (que es para docentes/admins).
 */
router.patch(
  '/permisos/:id/cancelar',
  authorize('solicitud_permiso.crear'), // el mismo permiso que crear — si puede pedir, puede cancelar la suya
  logActivity('cancelar', 'solicitud_permiso'),
  PadreController.cancelarPermiso
);

/**
 * GET /padre/libreta/:matricula_id
 * Estructura JSON de la Libreta Escolar Electrónica para la vista del padre + materias de apoyo.
 */
router.get(
  '/libreta/:matricula_id',
  PadreController.obtenerLibretaJSON
);

/**
 * GET /padre/libreta/:matricula_id/pdf
 * Descarga la Libreta Escolar Electrónica oficial del hijo (Inicial, Primaria o Secundaria).
 * Valida estrictamente que la matrícula pertenezca a un hijo del padre autenticado.
 */
router.get(
  '/libreta/:matricula_id/pdf',
  PadreController.descargarLibretaPDF
);

export default router;