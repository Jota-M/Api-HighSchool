// routes/reservaCupoRoutes.js
import express from 'express';
import ReservaCupoController from '../controllers/reservaCupoController.js';
import { authenticate } from '../Middlewares/auth.js';

const router = express.Router();

// =============================================
// RUTAS PÚBLICAS (Sin autenticación)
// =============================================

/**
 * POST /api/reserva-cupo/validar-estudiante
 * Valida si el estudiante es regular por código y CI,
 * y devuelve el grado al que pasa y turnos disponibles.
 */
router.post('/validar-estudiante', ReservaCupoController.validarEstudiante);

/**
 * GET /api/reserva-cupo/disponibilidad-hermano
 * Consulta disponibilidad inmediata o puesto en lista de espera para hermano nuevo.
 */
router.get('/disponibilidad-hermano', ReservaCupoController.consultarDisponibilidadHermano);

/**
 * GET /api/reserva-cupo/verificar-hermano
 * Verifica si un hermano ya existe en el sistema por CI o nombres para evitar duplicaciones.
 */
router.get('/verificar-hermano', ReservaCupoController.verificarHermano);

/**
 * POST /api/reserva-cupo/confirmar
 * Registra la reserva de cupo con los datos de quien reserva (tutor/familiar).
 */
router.post('/confirmar', ReservaCupoController.confirmarReserva);

/**
 * GET /api/reserva-cupo/recibo/:codigo/pdf
 * Genera el recibo oficial en PDF (tamaño media hoja) para descarga o impresión.
 */
router.get('/recibo/:codigo/pdf', ReservaCupoController.generarReciboPDF);

/**
 * GET /api/reserva-cupo/consultar/:codigo
 * Consulta los datos completos de una reserva existente.
 */
router.get('/consultar/:codigo', ReservaCupoController.consultarPorCodigo);

/**
 * POST /api/reserva-cupo/solicitar-anulacion
 * Permite al tutor solicitar la anulación de una reserva confirmada.
 */
router.post('/solicitar-anulacion', ReservaCupoController.solicitarAnulacion);

// =============================================
// RUTAS ADMINISTRATIVAS (Requieren autenticación)
// =============================================

/**
 * GET /api/reserva-cupo/admin/listado
 * Listado paginado de reservas para Secretaría / Dirección.
 */
router.get('/admin/listado', authenticate, ReservaCupoController.listarAdmin);

/**
 * GET /api/reserva-cupo/admin/estadisticas
 * Resumen cuantitativo y reservas por grado para el dashboard.
 */
router.get('/admin/estadisticas', authenticate, ReservaCupoController.obtenerEstadisticas);

/**
 * GET /api/reserva-cupo/admin/cupos-asegurados
 * Balance de cupos de estudiantes regulares proyectados para el siguiente periodo lectivo.
 */
router.get('/admin/cupos-asegurados', authenticate, ReservaCupoController.obtenerBalanceCuposAsegurados);

/**
 * GET /api/reserva-cupo/admin/cupos-asegurados/estudiantes
 * Listado de estudiantes con cupo asegurado, filtrable por grado, turno y estado (confirmados/pendientes).
 */
router.get('/admin/cupos-asegurados/estudiantes', authenticate, ReservaCupoController.obtenerEstudiantesCuposAsegurados);

/**
 * GET /api/reserva-cupo/admin/exportar
 * Exportación oficial de reservas a Excel o PDF.
 */
router.get('/admin/exportar', authenticate, ReservaCupoController.exportarReservas);

/**
 * POST /api/reserva-cupo/admin/registrar
 * Registra una reserva desde el panel administrativo con datos de tutor opcionales.
 */
router.post('/admin/registrar', authenticate, ReservaCupoController.registrarReservaAdmin);

/**
 * PUT /api/reserva-cupo/admin/:id
 * Actualiza los datos de una reserva regular (estudiante, curso destino, turno, tutor, observaciones).
 */
router.put('/admin/:id', authenticate, ReservaCupoController.actualizarReservaAdmin);

/**
 * POST /api/reserva-cupo/admin/:id/anular
 * Anula una reserva definitivamente desde el panel administrativo.
 */
router.post('/admin/:id/anular', authenticate, ReservaCupoController.anularReservaAdmin);

/**
 * POST /api/reserva-cupo/admin/:id/reactivar
 * Restablece/reactiva una reserva desde el panel administrativo.
 */
router.post('/admin/:id/reactivar', authenticate, ReservaCupoController.reactivarReservaAdmin);

/**
 * GET /api/reserva-cupo/admin/hermanos
 * Listado paginado de hermanos registrados (confirmados y en lista de espera).
 */
router.get('/admin/hermanos', authenticate, ReservaCupoController.listarHermanosAdmin);

/**
 * GET /api/reserva-cupo/admin/hermanos/exportar
 * Exportación oficial del padrón de hermanos postulantes a Excel o PDF.
 */
router.get('/admin/hermanos/exportar', authenticate, ReservaCupoController.exportarHermanos);

/**
 * POST /api/reserva-cupo/admin/hermanos/:id/promover
 * Promueve a un hermano de lista de espera a cupo confirmado tras liberarse vacante.
 */
router.post('/admin/hermanos/:id/promover', authenticate, ReservaCupoController.promoverHermanoAdmin);

/**
 * POST /api/reserva-cupo/admin/hermanos/:id/anular
 * Anula la reserva de un hermano desde el panel administrativo (liberando cupo).
 */
router.post('/admin/hermanos/:id/anular', authenticate, ReservaCupoController.anularHermanoAdmin);

/**
 * POST /api/reserva-cupo/admin/hermanos/:id/reactivar
 * Restablece la reserva de un hermano desde el panel administrativo.
 */
router.post('/admin/hermanos/:id/reactivar', authenticate, ReservaCupoController.reactivarHermanoAdmin);

/**
 * PUT /api/reserva-cupo/admin/hermanos/:id
 * Actualiza los datos de un hermano postulante (nombres, curso, turno, tutor, observaciones).
 */
router.put('/admin/hermanos/:id', authenticate, ReservaCupoController.actualizarHermanoAdmin);

/**
 * DELETE /api/reserva-cupo/admin/hermanos/:id
 * Elimina definitivamente el registro de un hermano (ej. registros duplicados) liberando cupo.
 */
router.delete('/admin/hermanos/:id', authenticate, ReservaCupoController.eliminarHermanoAdmin);

/**
 * GET /api/reserva-cupo/admin/hermanos/:id/familia
 * Obtiene todos los hermanos postulantes registrados de la misma familia / tutor.
 */
router.get('/admin/hermanos/:id/familia', authenticate, ReservaCupoController.obtenerFamiliaHermano);

/**
 * PATCH /api/reserva-cupo/admin/hermanos/:id/agendar-entrevista
 * Agenda o reprograma la entrevista de un hermano postulante o familia y opcionalmente notifica por WhatsApp.
 */
router.patch('/admin/hermanos/:id/agendar-entrevista', authenticate, ReservaCupoController.agendarEntrevistaHermano);

/**
 * PATCH /api/reserva-cupo/admin/hermanos/:id/estado-entrevista
 * Actualiza el estado de la entrevista de un hermano (pendiente, programada, realizada, aprobada, no_asistio).
 */
router.patch('/admin/hermanos/:id/estado-entrevista', authenticate, ReservaCupoController.actualizarEstadoEntrevistaHermano);

/**
 * POST /api/reserva-cupo/admin/hermanos/:id/notificar-entrevista-whatsapp
 * Envía o reenvía la citación de entrevista al tutor vía WhatsApp.
 */
router.post('/admin/hermanos/:id/notificar-entrevista-whatsapp', authenticate, ReservaCupoController.notificarEntrevistaHermanoWhatsApp);

/**
 * POST /api/reserva-cupo/notificar-whatsapp/:codigo
 * Envía / reenvía mensaje oficial de confirmación vía WhatsApp al tutor
 */
router.post('/notificar-whatsapp/:codigo', ReservaCupoController.enviarConfirmacionWhatsApp);

/**
 * POST /api/reserva-cupo/notificar-whatsapp/:codigo/documento
 * Envía el comprobante oficial como documento PDF adjunto vía WhatsApp
 */
router.post('/notificar-whatsapp/:codigo/documento', ReservaCupoController.enviarDocumentoPDFWhatsApp);

/**
 * POST /api/reserva-cupo/admin/:id/enviar-whatsapp
 * Envía confirmación oficial por WhatsApp desde el panel administrativo
 */
router.post('/admin/:id/enviar-whatsapp', authenticate, ReservaCupoController.enviarWhatsAppAdmin);

/**
 * POST /api/reserva-cupo/admin/recordatorio-continuidad/whatsapp
 * Envía recordatorio oficial directo por WhatsApp vía Evolution API a un tutor
 */
router.post('/admin/recordatorio-continuidad/whatsapp', authenticate, ReservaCupoController.enviarRecordatorioContinuidadWhatsApp);

/**
 * POST /api/reserva-cupo/admin/recordatorio-continuidad/whatsapp-masivo
 * Encola recordatorios masivos directos por WhatsApp vía Evolution API
 */
router.post('/admin/recordatorio-continuidad/whatsapp-masivo', authenticate, ReservaCupoController.enviarRecordatorioContinuidadMasivoWhatsApp);

/**
 * POST /api/reserva-cupo/admin/recordatorio-continuidad/campana-iniciar
 * Inicia campaña masiva con arquitectura Anti-Baneo (colegio completo o grado)
 */
router.post('/admin/recordatorio-continuidad/campana-iniciar', authenticate, ReservaCupoController.iniciarCampanaRecordatoriosMasivos);

/**
 * GET /api/reserva-cupo/admin/recordatorio-continuidad/campana-estado
 * Consulta en tiempo real el progreso de la campaña de envíos
 */
router.get('/admin/recordatorio-continuidad/campana-estado', authenticate, ReservaCupoController.obtenerEstadoCampanaWhatsApp);

/**
 * POST /api/reserva-cupo/admin/recordatorio-continuidad/campana-detener
 * Detiene o aborta la campaña masiva en curso
 */
router.post('/admin/recordatorio-continuidad/campana-detener', authenticate, ReservaCupoController.detenerCampanaWhatsApp);

export default router;
