// routes/cursoVacacionalRoutes.js
import express from 'express';
import rateLimit from 'express-rate-limit';
import CursoVacacionalController from '../controllers/cursoVacacionalController.js';
import InscripcionVacacionalPDFController from '../controllers/inscripcionVacacionalPDFController.js';
import CertificadoVacacionalController from '../controllers/certificadoVacacionalController.js';
import { authenticate, authorize, logActivity } from '../Middlewares/auth.js';
import { upload, handleMulterError } from '../Middlewares/uploadMiddleware.js';

const router = express.Router();

const publicInscripcionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Demasiados intentos de inscripción desde esta IP. Intenta nuevamente en unos minutos.'
  }
});

const publicCotizarLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Demasiadas consultas de cotización desde esta IP. Intenta nuevamente en unos minutos.'
  }
});

// ==========================================
// RUTAS PÚBLICAS (sin autenticación)
// ==========================================

// Paquetes
router.get(
  '/publico/paquetes',
  CursoVacacionalController.listarPaquetes
);

router.get(
  '/publico/paquetes/:id',
  CursoVacacionalController.obtenerPaquete
);

// Periodos
router.get(
  '/publico/periodo-activo',
  CursoVacacionalController.obtenerPeriodoActivo
);

// Cursos
router.get(
  '/publico/cursos',
  CursoVacacionalController.listarCursos
);

router.get(
  '/publico/cursos/:id',
  CursoVacacionalController.obtenerCurso
);

// Cotización dinámica (pública)
router.post(
  '/publico/cotizar',
  publicCotizarLimiter,
  CursoVacacionalController.cotizar
);

// Configuración de modo de pago público (qr | qr_estatico)
router.get(
  '/publico/config-pago',
  CursoVacacionalController.obtenerConfigPago
);

// Inscripción (QR estático + comprobante o SIP QR)
router.post(
  '/publico/inscribir',
  publicInscripcionLimiter,
  upload.single('comprobante'),
  handleMulterError,
  CursoVacacionalController.inscribir
);

router.get(
  '/publico/inscripciones/grupo/:codigo_grupo/estado-qr',
  CursoVacacionalController.verificarEstadoQR
);

router.post(
  '/publico/inscripciones/grupo/:codigo_grupo/regenerar-qr',
  publicInscripcionLimiter,
  CursoVacacionalController.regenerarQR
);

// ✅ PDF PÚBLICO (sin autenticación)
router.get(
  '/publico/inscripciones/:id/pdf',
  InscripcionVacacionalPDFController.generarPDF
);

// ✅ VERIFICACIÓN PÚBLICA DE CERTIFICADO (QR)
router.get(
  '/publico/verificar-certificado/:codigo',
  CertificadoVacacionalController.verificarCertificado
);

// ==========================================
// PAQUETES VACACIONALES (protegidas)
// ==========================================

router.get(
  '/paquetes',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.listarPaquetes
);

router.get(
  '/paquetes/:id',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.obtenerPaquete
);

router.post(
  '/paquetes',
  authenticate,
  authorize('curso_vacacional.crear'),
  logActivity('crear_paquete_vacacional', 'paquete_vacacional'),
  CursoVacacionalController.crearPaquete
);

router.put(
  '/paquetes/:id',
  authenticate,
  authorize('curso_vacacional.actualizar'),
  logActivity('actualizar_paquete_vacacional', 'paquete_vacacional'),
  CursoVacacionalController.actualizarPaquete
);

router.delete(
  '/paquetes/:id',
  authenticate,
  authorize('curso_vacacional.eliminar'),
  logActivity('eliminar_paquete_vacacional', 'paquete_vacacional'),
  CursoVacacionalController.eliminarPaquete
);

// ==========================================
// PERIODOS VACACIONALES (protegidas)
// ==========================================

router.post(
  '/periodos',
  authenticate,
  authorize('curso_vacacional.crear'),
  logActivity('crear_periodo_vacacional', 'periodo_vacacional'),
  CursoVacacionalController.crearPeriodo
);

router.get(
  '/periodos',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.listarPeriodos
);

router.get(
  '/periodos/:id',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.obtenerPeriodo
);

router.put(
  '/periodos/:id',
  authenticate,
  authorize('curso_vacacional.actualizar'),
  logActivity('actualizar_periodo_vacacional', 'periodo_vacacional'),
  CursoVacacionalController.actualizarPeriodo
);

router.delete(
  '/periodos/:id',
  authenticate,
  authorize('curso_vacacional.eliminar'),
  logActivity('eliminar_periodo_vacacional', 'periodo_vacacional'),
  CursoVacacionalController.eliminarPeriodo
);

router.get(
  '/periodos/:periodo_id/estadisticas',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.obtenerEstadisticas
);

// ==========================================
// CURSOS VACACIONALES (protegidas)
// ==========================================

router.post(
  '/cursos',
  authenticate,
  authorize('curso_vacacional.crear'),
  upload.single('foto'),
  handleMulterError,
  logActivity('crear_curso_vacacional', 'curso_vacacional'),
  CursoVacacionalController.crearCurso
);

router.get(
  '/cursos',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.listarCursos
);

router.get(
  '/cursos/:id',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.obtenerCurso
);

router.put(
  '/cursos/:id',
  authenticate,
  authorize('curso_vacacional.actualizar'),
  upload.single('foto'),
  handleMulterError,
  logActivity('actualizar_curso_vacacional', 'curso_vacacional'),
  CursoVacacionalController.actualizarCurso
);

router.delete(
  '/cursos/:id',
  authenticate,
  authorize('curso_vacacional.eliminar'),
  logActivity('eliminar_curso_vacacional', 'curso_vacacional'),
  CursoVacacionalController.eliminarCurso
);

router.delete(
  '/cursos/:id/foto',
  authenticate,
  authorize('curso_vacacional.actualizar'),
  logActivity('eliminar_foto_curso_vacacional', 'curso_vacacional'),
  CursoVacacionalController.eliminarFotoCurso
);

router.get(
  '/cursos/:curso_id/estudiantes',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.listarEstudiantesCurso
);

router.get(
  '/cursos/:curso_id/reporte',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.generarReporte
);

// ==========================================
// INSCRIPCIONES (protegidas)
// ==========================================

router.post(
  '/cotizar',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.cotizar
);

router.post(
  '/inscripciones',
  authenticate,
  authorize('curso_vacacional.crear'),
  logActivity('crear_inscripcion_vacacional', 'inscripcion_vacacional'),
  CursoVacacionalController.inscribir
);

router.get(
  '/inscripciones',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.listarInscripciones
);

router.get(
  '/inscripciones/:id',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.obtenerInscripcion
);

router.get(
  '/inscripciones/grupo/:codigo_grupo',
  authenticate,
  authorize('curso_vacacional.ver'),
  CursoVacacionalController.obtenerInscripcionesPorGrupo
);

router.put(
  '/inscripciones/:id',
  authenticate,
  authorize('curso_vacacional.actualizar'),
  logActivity('actualizar_inscripcion_vacacional', 'inscripcion_vacacional'),
  CursoVacacionalController.actualizarInscripcion
);

router.post(
  '/inscripciones/grupo/:codigo_grupo/consultar-sip',
  authenticate,
  authorize('curso_vacacional.verificar_pago'),
  logActivity('consultar_sip_vacacional', 'pago_vacacional'),
  CursoVacacionalController.consultarEstadoSIP
);

router.post(
  '/inscripciones/:id/verificar-pago',
  authenticate,
  authorize('curso_vacacional.verificar_pago'),
  logActivity('verificar_pago_vacacional', 'inscripcion_vacacional'),
  CursoVacacionalController.verificarPago
);

router.put(
  '/inscripciones/:id/cambiar-estado',
  authenticate,
  authorize('curso_vacacional.actualizar'),
  logActivity('cambiar_estado_inscripcion_vacacional', 'inscripcion_vacacional'),
  CursoVacacionalController.cambiarEstado
);

router.delete(
  '/inscripciones/:id',
  authenticate,
  authorize('curso_vacacional.eliminar'),
  logActivity('eliminar_inscripcion_vacacional', 'inscripcion_vacacional'),
  CursoVacacionalController.eliminarInscripcion
);

// ==========================================
// ✅ RUTAS PDF (protegidas)
// ==========================================

// Descargar PDF del recibo
router.get(
  '/inscripciones/:id/pdf',
  authenticate,
  authorize('curso_vacacional.ver'),
  InscripcionVacacionalPDFController.generarPDF
);

// Ver PDF en el navegador (preview)
router.get(
  '/inscripciones/:id/pdf/preview',
  authenticate,
  authorize('curso_vacacional.ver'),
  InscripcionVacacionalPDFController.verPDFPreview
);

// Enviar recibo PDF por WhatsApp al tutor
router.post(
  '/inscripciones/:id/enviar-whatsapp',
  authenticate,
  authorize('curso_vacacional.ver'),
  logActivity('enviar_recibo_vacacional_whatsapp', 'inscripcion_vacacional'),
  InscripcionVacacionalPDFController.enviarReciboWhatsApp
);

// Listar inscripciones completadas (candidatas para certificado)
router.get(
  '/inscripciones-completadas',
  authenticate,
  authorize('curso_vacacional.ver'),
  CertificadoVacacionalController.listarCompletadas
);

// Generar y descargar certificado
router.get(
  '/inscripciones/:id/certificado',
  authenticate,
  authorize('curso_vacacional.ver'),
  logActivity('generar_certificado_vacacional', 'inscripcion_vacacional'),
  CertificadoVacacionalController.generarCertificado
);

// Ver certificado en el navegador (preview)
router.get(
  '/inscripciones/:id/certificado/preview',
  authenticate,
  authorize('curso_vacacional.ver'),
  CertificadoVacacionalController.verCertificadoPreview
);

// Enviar certificado PDF por WhatsApp al tutor
router.post(
  '/inscripciones/:id/certificado/enviar-whatsapp',
  authenticate,
  authorize('curso_vacacional.ver'),
  logActivity('enviar_certificado_vacacional_whatsapp', 'inscripcion_vacacional'),
  CertificadoVacacionalController.enviarCertificadoWhatsApp
);
export default router;