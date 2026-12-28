// controllers/reservaCupoController.js
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import ReservaCupo from '../models/ReservaCupo.js';
import ReservaCupoHermano from '../models/ReservaCupoHermano.js';
import { CupoPreinscripcion } from '../models/CupoPreinscripcion.js';
import ActividadLog from '../models/actividadLog.js';
import RequestInfo from '../utils/requestInfo.js';
import PDFGenerator from '../services/reportes/pdfGenerator.js';
import ExcelGenerator from '../services/reportes/excelGenerator.js';
import { formatearFecha } from '../services/reportes/reportStyles.js';
import whatsappService from '../utils/whatsappService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class ReservaCupoController {
  /**
   * 🔍 VALIDAR ESTUDIANTE REGULAR SOLO POR CI
   * POST /api/reserva-cupo/validar-estudiante
   * Público
   */
  static async validarEstudiante(req, res) {
    try {
      const { ci } = req.body;

      if (!ci || !ci.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Debe ingresar el Carnet de Identidad (CI) del estudiante'
        });
      }

      const resultado = await ReservaCupo.validarEstudiantePorCI(ci);

      if (!resultado.valido) {
        return res.status(400).json({
          success: false,
          error_tipo: resultado.error_tipo,
          message: resultado.mensaje
        });
      }

      res.json({
        success: true,
        data: resultado
      });

    } catch (error) {
      console.error('Error al validar estudiante para reserva:', error);
      res.status(500).json({
        success: false,
        message: 'Error al validar estudiante: ' + error.message
      });
    }
  }

  /**
   * 🔍 CONSULTAR DISPONIBILIDAD DE CUPO PARA HERMANO (Público)
   * GET /api/reserva-cupo/disponibilidad-hermano
   */
  static async consultarDisponibilidadHermano(req, res) {
    try {
      const { grado_id, turno_id, periodo_id } = req.query;

      if (!grado_id || !turno_id) {
        return res.status(400).json({
          success: false,
          message: 'Debe especificar grado_id y turno_id'
        });
      }

      const resultado = await ReservaCupoHermano.consultarDisponibilidad({
        gradoId: parseInt(grado_id, 10),
        turnoId: parseInt(turno_id, 10),
        periodoId: periodo_id ? parseInt(periodo_id, 10) : null
      });

      res.json({
        success: true,
        data: resultado
      });

    } catch (error) {
      console.error('Error al consultar disponibilidad para hermano:', error);
      res.status(500).json({
        success: false,
        message: 'Error al consultar disponibilidad: ' + error.message
      });
    }
  }

  /**
   * 🔍 VERIFICAR SI UN HERMANO YA EXISTE EN EL SISTEMA (Público)
   * GET /api/reserva-cupo/verificar-hermano
   * Query params: ci, periodo_academico_id
   * Verifica duplicados únicamente por CI (al igual que la verificación de tutores)
   */
  static async verificarHermano(req, res) {
    try {
      const { ci, periodo_academico_id } = req.query;

      const ciLimpio = ci ? String(ci).trim() : '';
      if (!ciLimpio || ciLimpio.length < 4) {
        return res.json({
          success: true,
          data: { existe: false }
        });
      }

      let periodoId = periodo_academico_id ? parseInt(periodo_academico_id, 10) : null;
      if (!periodoId) {
        const p2027 = await ReservaCupo.obtenerPeriodoSiguiente();
        periodoId = p2027?.id || null;
      }

      const resultado = await ReservaCupoHermano.verificarExistenciaHermano({
        ci: ciLimpio,
        periodo_academico_id: periodoId
      });

      res.json({
        success: true,
        data: resultado
      });
    } catch (error) {
      console.error('Error al verificar existencia de hermano:', error);
      res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * ✅ CONFIRMAR RESERVA DE CUPO (REGULARES Y HERMANOS NUEVOS)
   * POST /api/reserva-cupo/confirmar
   * Público
   */
  static async confirmarReserva(req, res) {
    try {
      const {
        estudiantes, // Array de { estudiante_id, grado_actual_id, grado_destino_id, turno_destino_id, continua, confirma_continuidad, motivo_no_continua }
        hermanos,    // Array de { hermano_regular_id, grado_solicitado_id, turno_solicitado_id, nombres, apellido_paterno, apellido_materno, ci, fecha_nacimiento, genero, observaciones }
        estudiante_id, // Si vino individual
        periodo_academico_id,
        grado_actual_id,
        grado_destino_id,
        turno_destino_id,
        tutor_nombre,
        tutor_ci,
        tutor_parentesco,
        tutor_telefono,
        observaciones
      } = req.body;

      if (!tutor_nombre || !tutor_ci || !tutor_parentesco || !tutor_telefono) {
        return res.status(400).json({
          success: false,
          message: 'Debe completar los datos de la persona que realiza la reserva (Nombre, CI, Parentesco y Celular)'
        });
      }

      // Normalizar lista de estudiantes regulares
      let listaEstudiantes = [];
      if (Array.isArray(estudiantes) && estudiantes.length > 0) {
        listaEstudiantes = estudiantes;
      } else if (estudiante_id && grado_destino_id && turno_destino_id) {
        listaEstudiantes = [{
          estudiante_id,
          grado_actual_id: grado_actual_id || null,
          grado_destino_id,
          turno_destino_id
        }];
      }

      const listaHermanos = Array.isArray(hermanos) ? hermanos : [];

      if (listaEstudiantes.length === 0 && listaHermanos.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Debe especificar al menos un estudiante regular o un hermano nuevo para registrar'
        });
      }

      // Si no viene periodo_academico_id, obtener el de 2027
      let periodoId = periodo_academico_id;
      if (!periodoId) {
        const periodo2027 = await ReservaCupo.obtenerPeriodoSiguiente();
        periodoId = periodo2027?.id;
      }

      const resultado = await ReservaCupo.crearReservaMultiple({
        estudiantes: listaEstudiantes,
        hermanos: listaHermanos,
        periodo_academico_id: periodoId,
        tutor_nombre,
        tutor_ci,
        tutor_parentesco,
        tutor_telefono,
        observaciones
      });

      // Registro de actividad
      const reqInfo = RequestInfo.extract(req);
      const totalRegistrados = (resultado.reservas?.length || 0) + (resultado.hermanos?.length || 0);
      const codigosCreados = [
        ...(resultado.reservas || []).map(r => r.codigo_reserva),
        ...(resultado.hermanos || []).map(h => h.codigo_reserva)
      ];

      ActividadLog.create({
        usuario_id: null,
        accion: 'reserva_cupo_multiple_confirmada',
        modulo: 'reserva_cupo',
        tabla_afectada: 'reserva_cupo',
        registro_id: resultado.reservas[0]?.id || resultado.hermanos[0]?.id || null,
        datos_nuevos: {
          cantidad_regulares: resultado.cantidad_regulares,
          cantidad_hermanos: resultado.cantidad_hermanos,
          codigos: codigosCreados,
          tutor_nombre,
          tutor_telefono
        },
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Reserva para ${totalRegistrados} hijo(s) (${resultado.cantidad_regulares} regulares, ${resultado.cantidad_hermanos} hermanos) por ${tutor_nombre} (${tutor_parentesco})`
      }).catch(err => console.error('Error log reserva:', err));

      // Notificar creación vía WhatsApp (asíncrono, no bloquea la respuesta HTTP)
      setImmediate(async () => {
        try {
          await whatsappService.notificarReservaCupoCreada({
            reservas: resultado.reservas || [],
            hermanos: resultado.hermanos || [],
            tutor_nombre,
            tutor_telefono
          });
        } catch (wsErr) {
          console.error('❌ Error notificaciones WhatsApp reserva cupo:', wsErr.message);
        }
      });

      res.status(201).json({
        success: true,
        message: resultado.mensaje,
        data: {
          reservas: resultado.reservas,
          hermanos: resultado.hermanos,
          reserva_principal: resultado.reservas[0] || resultado.hermanos[0]
        }
      });

    } catch (error) {
      console.error('Error al confirmar reserva:', error);
      res.status(500).json({
        success: false,
        message: 'Error al confirmar la reserva: ' + error.message
      });
    }
  }

  /**
   * ✅ REGISTRAR RESERVA DESDE PANEL ADMINISTRATIVO (Tutor opcional)
   * POST /api/reserva-cupo/admin/registrar
   * Autenticado
   */
  static async registrarReservaAdmin(req, res) {
    try {
      const {
        estudiantes,
        hermanos,
        estudiante_id,
        periodo_academico_id,
        grado_actual_id,
        grado_destino_id,
        turno_destino_id,
        tutor_nombre,
        tutor_ci,
        tutor_parentesco,
        tutor_telefono,
        observaciones,
        notificar_whatsapp = true
      } = req.body || {};

      let listaEstudiantes = [];
      if (Array.isArray(estudiantes) && estudiantes.length > 0) {
        listaEstudiantes = estudiantes;
      } else if (estudiante_id && grado_destino_id && turno_destino_id) {
        listaEstudiantes = [{
          estudiante_id,
          grado_actual_id: grado_actual_id || null,
          grado_destino_id,
          turno_destino_id
        }];
      }

      const listaHermanos = Array.isArray(hermanos) ? hermanos : [];

      if (listaEstudiantes.length === 0 && listaHermanos.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Debe especificar al menos un estudiante regular o un hermano nuevo para registrar'
        });
      }

      let periodoId = periodo_academico_id;
      if (!periodoId) {
        const periodo2027 = await ReservaCupo.obtenerPeriodoSiguiente();
        periodoId = periodo2027?.id;
      }

      const faltaAlgunDatoTutor =
        !tutor_nombre?.trim() ||
        !tutor_ci?.trim() ||
        !tutor_parentesco?.trim() ||
        !tutor_telefono?.trim();

      let tutorDb = null;
      if (faltaAlgunDatoTutor) {
        const estudianteReferenciaId =
          listaEstudiantes[0]?.estudiante_id ||
          listaHermanos[0]?.hermano_regular_id ||
          null;
        tutorDb = await ReservaCupo.obtenerTutorPrincipalEstudiante(estudianteReferenciaId);
      }

      const tutorNombreFinal =
        (tutor_nombre && tutor_nombre.trim()) ||
        (tutorDb?.tutor_nombre && tutorDb.tutor_nombre.trim()) ||
        'Registro Administrativo';
      const tutorCiFinal =
        (tutor_ci && tutor_ci.trim()) ||
        tutorDb?.tutor_ci ||
        'S/N';
      const tutorParentescoFinal =
        (tutor_parentesco && tutor_parentesco.trim()) ||
        tutorDb?.tutor_parentesco ||
        'Administración';
      const tutorTelefonoFinal =
        (tutor_telefono && tutor_telefono.trim()) ||
        tutorDb?.tutor_telefono ||
        'S/N';

      const observacionesFinal =
        (observaciones && observaciones.trim()) ||
        'Reserva registrada desde el Panel de Administración';

      const resultado = await ReservaCupo.crearReservaMultiple({
        estudiantes: listaEstudiantes,
        hermanos: listaHermanos,
        periodo_academico_id: periodoId,
        tutor_nombre: tutorNombreFinal,
        tutor_ci: tutorCiFinal,
        tutor_parentesco: tutorParentescoFinal,
        tutor_telefono: tutorTelefonoFinal,
        observaciones: observacionesFinal
      });

      const reqInfo = RequestInfo.extract(req);
      const totalRegistrados = (resultado.reservas?.length || 0) + (resultado.hermanos?.length || 0);
      const codigosCreados = [
        ...(resultado.reservas || []).map(r => r.codigo_reserva),
        ...(resultado.hermanos || []).map(h => h.codigo_reserva)
      ];

      ActividadLog.create({
        usuario_id: req.user?.id || null,
        accion: 'reserva_cupo_admin_registrada',
        modulo: 'reserva_cupo',
        tabla_afectada: 'reserva_cupo',
        registro_id: resultado.reservas[0]?.id || resultado.hermanos[0]?.id || null,
        datos_nuevos: {
          cantidad_regulares: resultado.cantidad_regulares,
          cantidad_hermanos: resultado.cantidad_hermanos,
          codigos: codigosCreados,
          tutor_nombre: tutorNombreFinal,
          tutor_telefono: tutorTelefonoFinal
        },
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Reserva administrativa para ${totalRegistrados} hijo(s) (${resultado.cantidad_regulares} regulares, ${resultado.cantidad_hermanos} hermanos)`
      }).catch(err => console.error('Error log reserva admin:', err));

      CupoPreinscripcion.sincronizarTodos(periodoId).catch(err =>
        console.warn('Advertencia al sincronizar cupos tras registro admin:', err.message)
      );

      const telefonoSoloDigitos = tutorTelefonoFinal.replace(/\D/g, '');
      if (notificar_whatsapp !== false && telefonoSoloDigitos.length >= 7) {
        setImmediate(async () => {
          try {
            await whatsappService.notificarReservaCupoCreada({
              reservas: resultado.reservas || [],
              hermanos: resultado.hermanos || [],
              tutor_nombre: tutorNombreFinal,
              tutor_telefono: tutorTelefonoFinal
            });
          } catch (wsErr) {
            console.error('❌ Error notificaciones WhatsApp reserva admin:', wsErr.message);
          }
        });
      }

      res.status(201).json({
        success: true,
        message: resultado.mensaje,
        data: {
          reservas: resultado.reservas,
          hermanos: resultado.hermanos,
          reserva_principal: resultado.reservas[0] || resultado.hermanos[0]
        }
      });

    } catch (error) {
      console.error('Error al registrar reserva admin:', error);
      res.status(500).json({
        success: false,
        message: 'Error al registrar la reserva: ' + error.message
      });
    }
  }

  /**
   * 📄 CONSULTAR RESERVA POR CÓDIGO (REGULAR O HERMANO)
   * GET /api/reserva-cupo/consultar/:codigo
   */
  static async consultarPorCodigo(req, res) {
    try {
      const { codigo } = req.params;
      let reserva = await ReservaCupo.obtenerPorCodigo(codigo);

      if (!reserva) {
        reserva = await ReservaCupoHermano.obtenerPorCodigo(codigo);
      }

      if (!reserva) {
        return res.status(404).json({
          success: false,
          message: 'No se encontró ninguna reserva con el código especificado'
        });
      }

      res.json({
        success: true,
        data: reserva
      });

    } catch (error) {
      console.error('Error al consultar reserva:', error);
      res.status(500).json({
        success: false,
        message: 'Error al consultar reserva: ' + error.message
      });
    }
  }

  /**
   * 🖨️ GENERAR RECIBO EN PDF (REGULAR O HERMANO)
   * GET /api/reserva-cupo/recibo/:codigo/pdf
   */
  static async generarReciboPDF(req, res) {
    try {
      const { codigo } = req.params;
      const { preview = 'false' } = req.query;

      let reserva = await ReservaCupo.obtenerPorCodigo(codigo);
      if (!reserva) {
        reserva = await ReservaCupoHermano.obtenerPorCodigo(codigo);
      }

      if (!reserva) {
        return res.status(404).json({
          success: false,
          message: 'Reserva no encontrada'
        });
      }

      const doc = new PDFDocument({
        size: 'LETTER',
        margins: { top: 25, bottom: 25, left: 35, right: 35 }
      });

      const disposition = preview === 'true' ? 'inline' : 'attachment';
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `${disposition}; filename=Recibo_Reserva_${reserva.codigo_reserva}.pdf`
      );

      doc.pipe(res);

      await ReservaCupoController.dibujarContenidoRecibo(doc, reserva);

      doc.end();

    } catch (error) {
      console.error('Error al generar PDF de reserva:', error);
      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          message: 'Error al generar el recibo en PDF: ' + error.message
        });
      }
    }
  }

  /**
   * 🛑 SOLICITAR ANULACIÓN DE RESERVA (Público - por el padre/tutor)
   * POST /api/reserva-cupo/solicitar-anulacion
   */
  static async solicitarAnulacion(req, res) {
    try {
      const { codigo, motivo, tutor_ci, estudiante_ci, ci } = req.body;

      if (!codigo || !codigo.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Debe ingresar el código de reserva o recibo'
        });
      }

      if (!motivo || !motivo.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Debe ingresar el motivo de la anulación'
        });
      }

      const resultado = await ReservaCupo.solicitarAnulacion({
        codigo: codigo.trim(),
        motivo: motivo.trim(),
        estudiante_ci: estudiante_ci ? estudiante_ci.trim() : undefined,
        ci: ci ? ci.trim() : undefined,
        tutor_ci: tutor_ci ? tutor_ci.trim() : undefined
      });

      // Registro de actividad
      const reqInfo = RequestInfo.extract(req);
      ActividadLog.create({
        usuario_id: null,
        accion: 'solicitud_anulacion_reserva',
        modulo: 'reserva_cupo',
        tabla_afectada: 'reserva_cupo',
        registro_id: resultado.id,
        datos_nuevos: { codigo, motivo },
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Solicitud de anulación para reserva ${resultado.codigo_reserva} (${resultado.estudiante_nombre_completo})`
      }).catch(err => console.error('Error log anulación:', err));

      res.json({
        success: true,
        message: 'Su solicitud de anulación ha sido registrada exitosamente. Será procesada por Dirección / Secretaría.',
        data: resultado
      });

    } catch (error) {
      console.error('Error al solicitar anulación:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * ❌ ANULAR RESERVA DEFINITIVAMENTE (Panel Admin)
   * POST /api/reserva-cupo/admin/:id/anular
   */
  static async anularReservaAdmin(req, res) {
    try {
      const { id } = req.params;
      const { motivo } = req.body;
      const usuarioId = req.user?.id || null;

      const resultado = await ReservaCupo.anularReserva(parseInt(id, 10), {
        motivo,
        usuario_id: usuarioId
      });

      // Registro de actividad
      const reqInfo = RequestInfo.extract(req);
      ActividadLog.create({
        usuario_id: usuarioId,
        accion: 'anulacion_reserva_admin',
        modulo: 'reserva_cupo',
        tabla_afectada: 'reserva_cupo',
        registro_id: resultado.id,
        datos_nuevos: { motivo },
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Reserva ${resultado.codigo_reserva} anulada por administración`
      }).catch(err => console.error('Error log anulación admin:', err));

      // Sincronizar cupos y vacantes tras anulación
      CupoPreinscripcion.sincronizarTodos(resultado.periodo_academico_id).catch(err =>
        console.warn('Advertencia al sincronizar cupos tras anulación:', err.message)
      );

      res.json({
        success: true,
        message: 'Reserva anulada exitosamente.',
        data: resultado
      });

    } catch (error) {
      console.error('Error al anular reserva admin:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * 🔄 REACTIVAR / RESTITUIR RESERVA (Panel Admin)
   * POST /api/reserva-cupo/admin/:id/reactivar
   */
  static async reactivarReservaAdmin(req, res) {
    try {
      const { id } = req.params;
      const { motivo } = req.body;
      const usuarioId = req.user?.id || null;

      const resultado = await ReservaCupo.reactivarReserva(parseInt(id, 10), {
        motivo,
        usuario_id: usuarioId
      });

      // Registro de actividad
      const reqInfo = RequestInfo.extract(req);
      ActividadLog.create({
        usuario_id: usuarioId,
        accion: 'reactivacion_reserva_admin',
        modulo: 'reserva_cupo',
        tabla_afectada: 'reserva_cupo',
        registro_id: resultado.id,
        datos_nuevos: { motivo },
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Reserva ${resultado.codigo_reserva} reactivada por administración`
      }).catch(err => console.error('Error log reactivación admin:', err));

      // Sincronizar cupos y vacantes tras reactivación
      CupoPreinscripcion.sincronizarTodos(resultado.periodo_academico_id).catch(err =>
        console.warn('Advertencia al sincronizar cupos tras reactivación:', err.message)
      );

      res.json({
        success: true,
        message: 'Reserva reactivada y confirmada exitosamente.',
        data: resultado
      });

    } catch (error) {
      console.error('Error al reactivar reserva admin:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * ✏️ ACTUALIZAR RESERVA REGULAR (Panel Admin)
   * PUT /api/reserva-cupo/admin/:id
   */
  static async actualizarReservaAdmin(req, res) {
    try {
      const { id } = req.params;
      const datos = req.body;

      const resultado = await ReservaCupo.actualizar(parseInt(id, 10), datos);

      // Registro de actividad
      const reqInfo = RequestInfo.extract(req);
      ActividadLog.create({
        usuario_id: req.user?.id || null,
        accion: 'actualizacion_reserva_admin',
        modulo: 'reserva_cupo',
        tabla_afectada: 'reserva_cupo',
        registro_id: resultado.id,
        datos_nuevos: datos,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Actualización de reserva regular ${resultado.codigo_reserva} (${resultado.estudiante_nombre_completo})`
      }).catch(err => console.error('Error log actualización:', err));

      // Sincronizar automáticamente cupos y vacantes para reflejar el cambio de turno/grado de inmediato
      CupoPreinscripcion.sincronizarTodos(resultado.periodo_academico_id).catch(err =>
        console.warn('Advertencia al sincronizar cupos tras actualización admin:', err.message)
      );

      res.json({
        success: true,
        message: 'Reserva de cupo actualizada exitosamente.',
        data: resultado
      });
    } catch (error) {
      console.error('Error al actualizar reserva admin:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * Dibuja el recibo institucional
   */
  static async dibujarContenidoRecibo(doc, reserva) {
    const darkBlue = '#1e3a8a';
    const yellowBorder = '#fbbf24';
    const darkGray = '#1f2937';
    const lightGray = '#6b7280';
    const bgLight = '#f8fafc';
    const borderGray = '#e2e8f0';

    const esHermano = Boolean(
      reserva.hermano_regular_id ||
      (reserva.codigo_reserva && (reserva.codigo_reserva.startsWith('HER-') || reserva.codigo_reserva.startsWith('ESP-')))
    );
    const esEspera = reserva.estado === 'en_espera';
    const esNoContinua = reserva.estado === 'no_continua';
    const esSolicitudAnulacion = reserva.estado === 'solicitud_anulacion';
    const esAnulada = reserva.estado === 'anulada' || reserva.estado === 'cancelada';

    const pageWidth = 542;
    const startX = 35;
    const startY = 25;

    // 1. Marca de agua
    const watermarkPath = path.join(__dirname, '../public/logo.png');
    if (fs.existsSync(watermarkPath)) {
      try {
        doc.save();
        doc.opacity(0.05).image(watermarkPath, 200, 75, { width: 170, height: 170 });
        doc.restore();
      } catch (err) {
        console.log('Marca de agua no cargada');
      }
    }

    // 2. Líneas superiores
    const topBarColor = (esNoContinua || esAnulada) ? '#b91c1c' : (esEspera ? '#d97706' : darkBlue);
    const topBorderColor = (esNoContinua || esAnulada) ? '#fca5a5' : (esEspera ? '#fde68a' : yellowBorder);
    doc.rect(startX, startY, pageWidth, 4).fill(topBarColor);
    doc.rect(startX, startY + 4, pageWidth, 2).fill(topBorderColor);

    // 3. Header con logo y título
    let logoX = startX + 10;
    if (fs.existsSync(watermarkPath)) {
      try {
        doc.image(watermarkPath, logoX, startY + 12, { width: 34, height: 34 });
        logoX += 42;
      } catch (e) { }
    }

    doc.fontSize(10).font('Helvetica-Bold').fillColor(darkBlue)
      .text('U.E.P. LA VOZ DE CRISTO', logoX, startY + 14);
    doc.fontSize(7).font('Helvetica').fillColor(lightGray)
      .text('Educación Cristiana Integral · Inicial - Primaria - Secundaria', logoX, startY + 27);
    doc.text('Potosí - Bolivia', logoX, startY + 36);

    // Caja de Número de Recibo
    const boxReciboX = 370;
    const boxReciboY = startY + 10;
    const boxReciboW = 207;
    const boxReciboH = 38;

    doc.rect(boxReciboX, boxReciboY, boxReciboW, boxReciboH)
      .fillAndStroke(bgLight, (esNoContinua || esAnulada) ? '#b91c1c' : (esEspera ? '#d97706' : darkBlue));

    let tituloReciboBox = 'RECIBO DE RESERVA DE CUPO';
    if (esAnulada) {
      tituloReciboBox = esHermano ? 'RESERVA HERMANO ANULADA' : 'RESERVA ANULADA';
    } else if (esHermano) {
      tituloReciboBox = esEspera ? 'LISTA DE ESPERA FAMILIAR' : 'RESERVA PRIORITARIA HERMANO';
    } else if (esNoContinua) {
      tituloReciboBox = 'CONSTANCIA DE NO CONTINUIDAD';
    }

    doc.fontSize(7.5).font('Helvetica-Bold').fillColor((esNoContinua || esAnulada) ? '#b91c1c' : (esEspera ? '#d97706' : darkBlue))
      .text(tituloReciboBox, boxReciboX, boxReciboY + 6, { width: boxReciboW, align: 'center' });
    doc.fontSize(11).font('Helvetica-Bold').fillColor((esNoContinua || esAnulada) ? '#b91c1c' : (esEspera ? '#d97706' : '#dc2626'))
      .text(reserva.codigo_recibo || reserva.codigo_reserva, boxReciboX, boxReciboY + 19, { width: boxReciboW, align: 'center' });

    // 4. Metadata
    const metaY = startY + 54;
    doc.rect(startX, metaY, pageWidth, 16).fill('#f1f5f9');

    doc.fontSize(7).font('Helvetica-Bold').fillColor(darkGray)
      .text(`FECHA DE EMISIÓN: `, startX + 10, metaY + 4, { continued: true })
      .font('Helvetica').text(`${reserva.fecha_reserva_formateada} hrs.`);

    doc.font('Helvetica-Bold').text(`CÓDIGO: `, startX + 245, metaY + 4, { continued: true })
      .font('Helvetica').fillColor(darkBlue).text(reserva.codigo_reserva);

    let estadoTexto = 'CONFIRMADO';
    let estadoColor = '#16a34a';

    if (esHermano && esEspera) {
      estadoTexto = `EN ESPERA (PUESTO #${reserva.posicion_espera || 1})`;
      estadoColor = '#d97706';
    } else if (esNoContinua) {
      estadoTexto = 'NO CONTINUARÁ';
      estadoColor = '#b91c1c';
    } else if (esSolicitudAnulacion) {
      estadoTexto = 'SOLICITUD ANULACIÓN';
      estadoColor = '#d97706';
    } else if (esAnulada) {
      estadoTexto = 'ANULADA';
      estadoColor = '#b91c1c';
    }

    doc.font('Helvetica-Bold').fillColor(darkGray).text(`ESTADO: `, startX + 415, metaY + 4, { continued: true })
      .font('Helvetica-Bold').fillColor(estadoColor).text(estadoTexto);

    // 5. Sección 1: Estudiante o Hermano
    const sec1Y = metaY + 22;
    doc.rect(startX, sec1Y, pageWidth, 14).fill(topBarColor);
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#ffffff')
      .text(esHermano ? '1. INFORMACIÓN DEL HERMANO POSTULANTE (PRIORIDAD FAMILIAR)' : '1. INFORMACIÓN DEL ESTUDIANTE REGULAR', startX + 8, sec1Y + 3);

    const cont1Y = sec1Y + 14;
    doc.rect(startX, cont1Y, pageWidth, 42).stroke(borderGray);

    if (esHermano) {
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor(darkGray)
        .text('Nombre del Postulante:', startX + 10, cont1Y + 6)
        .font('Helvetica').text(reserva.nombre_completo || reserva.nombres || 'N/A', startX + 115, cont1Y + 6);

      doc.font('Helvetica-Bold')
        .text('Carnet / Certificado:', startX + 320, cont1Y + 6)
        .font('Helvetica').text(reserva.ci || 'Sin CI registrado', startX + 420, cont1Y + 6);

      doc.font('Helvetica-Bold')
        .text('Hermano Regular LVC:', startX + 10, cont1Y + 19)
        .font('Helvetica-Bold').fillColor(darkBlue).text(`${reserva.regular_nombre_completo || 'Estudiante Regular'} (Cód: ${reserva.regular_codigo || 'N/A'})`, startX + 115, cont1Y + 19);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Fecha Nacimiento:', startX + 320, cont1Y + 19)
        .font('Helvetica').text(reserva.fecha_nacimiento_formateada || String(reserva.fecha_nacimiento || 'N/A'), startX + 420, cont1Y + 19);

      doc.font('Helvetica-Bold')
        .text('Tipo de Postulante:', startX + 10, cont1Y + 31)
        .font('Helvetica-Bold').fillColor('#059669').text('HERMANO DE ESTUDIANTE ACTIVO (Prioridad Familiar Institucional)', startX + 115, cont1Y + 31);
    } else {
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor(darkGray)
        .text('Nombre Completo:', startX + 10, cont1Y + 6)
        .font('Helvetica').text(reserva.estudiante_nombre_completo, startX + 90, cont1Y + 6);

      doc.font('Helvetica-Bold')
        .text('Código Estudiante:', startX + 10, cont1Y + 19)
        .font('Helvetica').text(reserva.estudiante_codigo, startX + 90, cont1Y + 19);

      doc.font('Helvetica-Bold')
        .text('Carnet de Identidad (CI):', startX + 220, cont1Y + 19)
        .font('Helvetica').text(reserva.estudiante_ci || 'N/A', startX + 325, cont1Y + 19);

      doc.font('Helvetica-Bold')
        .text('Grado Actual:', startX + 10, cont1Y + 31)
        .font('Helvetica').text(reserva.grado_actual_nombre || 'N/A', startX + 90, cont1Y + 31);
    }

    // 6. Sección 2: Cupo o Declaración
    const sec2Y = cont1Y + 48;
    doc.rect(startX, sec2Y, pageWidth, 14).fill(topBarColor);
    let sec2Titulo = `2. DETALLE DEL CUPO RESERVADO (${reserva.periodo_nombre || 'GESTIÓN 2027'})`;
    if (esHermano) {
      sec2Titulo = esAnulada
        ? `2. RESERVA DE HERMANO ANULADA / CUPO LIBERADO (${reserva.periodo_nombre || 'GESTIÓN 2027'})`
        : esEspera
          ? `2. SOLICITUD EN LISTA DE ESPERA PRIORITARIA (${reserva.periodo_nombre || 'GESTIÓN 2027'})`
          : `2. DETALLE DEL CUPO RESERVADO PARA HERMANO (${reserva.periodo_nombre || 'GESTIÓN 2027'})`;
    } else if (esNoContinua) {
      sec2Titulo = `2. DECLARACIÓN DE NO CONTINUIDAD (${reserva.periodo_nombre || 'GESTIÓN 2027'})`;
    }

    doc.fontSize(8).font('Helvetica-Bold').fillColor('#ffffff')
      .text(sec2Titulo, startX + 8, sec2Y + 3);

    const cont2Y = sec2Y + 14;
    doc.rect(startX, cont2Y, pageWidth, 42).stroke(borderGray);

    if (esHermano) {
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor(darkGray)
        .text('Gestión Académica:', startX + 10, cont2Y + 6)
        .font('Helvetica-Bold').fillColor(darkBlue).text(reserva.periodo_nombre || 'Gestión 2027', startX + 100, cont2Y + 6);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Nivel Académico:', startX + 280, cont2Y + 6)
        .font('Helvetica').text(reserva.nivel_solicitado_nombre || reserva.nivel_destino_nombre || 'Nivel Escolar', startX + 370, cont2Y + 6);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Grado Solicitado:', startX + 10, cont2Y + 19)
        .font('Helvetica-Bold').fillColor(esAnulada ? '#b91c1c' : (esEspera ? '#d97706' : '#16a34a')).text(reserva.grado_solicitado_nombre || reserva.grado_destino_nombre, startX + 100, cont2Y + 19);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Turno Solicitado:', startX + 280, cont2Y + 19)
        .font('Helvetica').text(reserva.turno_solicitado_nombre || reserva.turno_destino_nombre || 'Mañana', startX + 370, cont2Y + 19);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Condición:', startX + 10, cont2Y + 31)
        .font('Helvetica').fillColor(esAnulada ? '#7f1d1d' : lightGray).text(
          esAnulada
            ? `Reserva anulada. El cupo fue liberado formalmente para disposición de la institución educativa.`
            : esEspera
              ? `En Lista de Espera (Puesto #${reserva.posicion_espera || 1}) sujeta a liberación de cupos al cierre de plazo.`
              : `Cupo confirmado directo con prioridad familiar por vacante nativa disponible.`,
          startX + 100, cont2Y + 31
        );

    } else if (esNoContinua) {
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor(darkGray)
        .text('Decisión Declarada:', startX + 10, cont2Y + 6)
        .font('Helvetica-Bold').fillColor('#b91c1c').text('NO CONTINUARÁ EN LA INSTITUCIÓN', startX + 105, cont2Y + 6);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Grado Proyectado:', startX + 310, cont2Y + 6)
        .font('Helvetica').text(`${reserva.grado_destino_nombre} (${reserva.nivel_destino_nombre})`, startX + 395, cont2Y + 6);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Motivo de No Continuidad:', startX + 10, cont2Y + 19)
        .font('Helvetica').fillColor('#7f1d1d').text(reserva.motivo_no_continua || reserva.observaciones || 'Declaración voluntaria del tutor.', startX + 125, cont2Y + 19);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Cupo escolar:', startX + 10, cont2Y + 31)
        .font('Helvetica').fillColor(lightGray).text('Liberado formalmente para disposición de la institución educativa.', startX + 105, cont2Y + 31);
    } else {
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor(darkGray)
        .text('Gestión Académica:', startX + 10, cont2Y + 6)
        .font('Helvetica-Bold').fillColor(darkBlue).text(reserva.periodo_nombre, startX + 100, cont2Y + 6);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Nivel Académico:', startX + 280, cont2Y + 6)
        .font('Helvetica').text(reserva.nivel_destino_nombre, startX + 370, cont2Y + 6);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Grado Proyectado:', startX + 10, cont2Y + 19)
        .font('Helvetica-Bold').fillColor('#16a34a').text(reserva.grado_destino_nombre, startX + 100, cont2Y + 19);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Turno Asignado:', startX + 280, cont2Y + 19)
        .font('Helvetica').text(reserva.turno_destino_nombre || 'Mañana', startX + 370, cont2Y + 19);

      doc.font('Helvetica-Bold').fillColor(darkGray)
        .text('Observaciones:', startX + 10, cont2Y + 31)
        .font('Helvetica').fillColor(lightGray).text(reserva.observaciones || 'Sin observaciones.', startX + 100, cont2Y + 31);
    }

    // 7. Sección 3: Tutor
    const sec3Y = cont2Y + 48;
    doc.rect(startX, sec3Y, pageWidth, 14).fill(topBarColor);
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#ffffff')
      .text('3. DATOS DE LA PERSONA QUE REALIZA EL TRÁMITE', startX + 8, sec3Y + 3);

    const cont3Y = sec3Y + 14;
    doc.rect(startX, cont3Y, pageWidth, 36).stroke(borderGray);

    doc.fontSize(7.5).font('Helvetica-Bold').fillColor(darkGray)
      .text('Nombre del Tutor:', startX + 10, cont3Y + 7)
      .font('Helvetica').text(reserva.tutor_nombre, startX + 95, cont3Y + 7);

    doc.font('Helvetica-Bold')
      .text('Parentesco:', startX + 310, cont3Y + 7)
      .font('Helvetica-Bold').fillColor(darkBlue).text(reserva.tutor_parentesco, startX + 375, cont3Y + 7);

    doc.font('Helvetica-Bold')
      .text('Carnet (CI):', startX + 10, cont3Y + 21)
      .font('Helvetica').text(reserva.tutor_ci, startX + 95, cont3Y + 21);

    doc.font('Helvetica-Bold')
      .text('Celular / WhatsApp:', startX + 310, cont3Y + 21)
      .font('Helvetica').fillColor('#059669').text(reserva.tutor_telefono, startX + 405, cont3Y + 21);

    // 8. QR y Nota
    const qrSectionY = cont3Y + 43;
    const qrData = esHermano
      ? `LVC-HER:${reserva.codigo_reserva}|HERMANO:${reserva.nombre_completo || reserva.nombres || ''}|REGULAR:${reserva.regular_ci || ''}|ESTADO:${reserva.estado}`
      : `LVC-${esNoContinua ? 'NOC' : 'RES'}:${reserva.codigo_reserva}|EST:${reserva.estudiante_ci}|ESTADO:${reserva.estado}|TUTOR:${reserva.tutor_nombre}|GESTION:${reserva.periodo_nombre}`;

    try {
      const qrDataUrl = await QRCode.toDataURL(qrData, { errorCorrectionLevel: 'M', margin: 1, width: 65 });
      const qrBuffer = Buffer.from(qrDataUrl.split(',')[1], 'base64');
      doc.image(qrBuffer, startX + 10, qrSectionY, { width: 55, height: 55 });
    } catch (qrErr) {
      console.error('Error QR:', qrErr);
    }

    if (esHermano && !esAnulada) {
      if (esEspera) {
        doc.rect(startX + 75, qrSectionY, pageWidth - 75, 55).fillAndStroke('#fffbeb', '#fcd34d');
        doc.fontSize(7).font('Helvetica-Bold').fillColor('#b45309')
          .text(`SOLICITUD EN LISTA DE ESPERA PRIORITARIA (PUESTO #${reserva.posicion_espera || 1}):`, startX + 83, qrSectionY + 6);
        doc.font('Helvetica').fillColor('#92400e')
          .text(`• Este comprobante certifica la solicitud de cupo prioritario para hermano nuevo en ${reserva.periodo_nombre || 'Gestión 2027'}.`, startX + 83, qrSectionY + 16)
          .text('• Los hermanos cuentan con la máxima prioridad familiar al cierre del periodo oficial de reserva.', startX + 83, qrSectionY + 26)
          .text('• Secretaría se contactará con el tutor para formalizar la matrícula una vez liberadas las vacantes.', startX + 83, qrSectionY + 36)
          .text('• Verificación oficial mediante escaneo del código QR de la U.E.P. La Voz de Cristo.', startX + 83, qrSectionY + 46);
      } else {
        doc.rect(startX + 75, qrSectionY, pageWidth - 75, 55).fillAndStroke('#f0fdf4', '#86efac');
        doc.fontSize(7).font('Helvetica-Bold').fillColor('#166534')
          .text('CONSTANCIA OFICIAL DE RESERVA DE CUPO PARA HERMANO:', startX + 83, qrSectionY + 6);
        doc.font('Helvetica').fillColor('#14532d')
          .text(`• Este comprobante certifica la asignación oficial de cupo prioritario para la ${reserva.periodo_nombre || 'Gestión 2027'}.`, startX + 83, qrSectionY + 16)
          .text('• El cupo escolar queda reservado con base en la Prioridad Familiar institucional del colegio.', startX + 83, qrSectionY + 26)
          .text('• Conserve este recibo digital o impreso para la formalización de la matrícula en Secretaría.', startX + 83, qrSectionY + 36)
          .text('• Verificación oficial mediante escaneo del código QR de la U.E.P. La Voz de Cristo.', startX + 83, qrSectionY + 46);
      }
    } else if (esNoContinua) {
      doc.rect(startX + 75, qrSectionY, pageWidth - 75, 55).fillAndStroke('#fef2f2', '#fca5a5');
      doc.fontSize(7).font('Helvetica-Bold').fillColor('#991b1b')
        .text('CONSTANCIA OFICIAL DE NO RENOVACIÓN DE CUPO:', startX + 83, qrSectionY + 6);
      doc.font('Helvetica').fillColor('#7f1d1d')
        .text(`• Este comprobante certifica la declaración voluntaria del tutor de NO renovar cupo para la ${reserva.periodo_nombre}.`, startX + 83, qrSectionY + 16)
        .text('• El cupo del estudiante queda oficialmente liberado para ser asignado por el colegio.', startX + 83, qrSectionY + 26)
        .text('• Si la familia cambia de opinión, cualquier reincorporación requerirá trámite presencial en Secretaría.', startX + 83, qrSectionY + 36)
        .text('• Verificación oficial mediante escaneo del código QR de la U.E.P. La Voz de Cristo.', startX + 83, qrSectionY + 46);
    } else if (esAnulada) {
      doc.rect(startX + 75, qrSectionY, pageWidth - 75, 55).fillAndStroke('#fef2f2', '#fca5a5');
      doc.fontSize(7).font('Helvetica-Bold').fillColor('#991b1b')
        .text('RESERVA DE CUPO ANULADA:', startX + 83, qrSectionY + 6);
      doc.font('Helvetica').fillColor('#7f1d1d')
        .text('• La reserva para este estudiante fue anulada formalmente en Dirección / Secretaría.', startX + 83, qrSectionY + 16)
        .text(`• Motivo: ${reserva.motivo_anulacion || 'Anulación solicitada por el tutor/administración'}.`, startX + 83, qrSectionY + 26)
        .text('• Para restituir o reactivar el cupo, debe apersonarse presencialmente a la institución.', startX + 83, qrSectionY + 36)
        .text('• Verificación oficial mediante escaneo del código QR institucional.', startX + 83, qrSectionY + 46);
    } else {
      doc.rect(startX + 75, qrSectionY, pageWidth - 75, 55).fillAndStroke('#fefce8', '#fde047');
      doc.fontSize(7).font('Helvetica-Bold').fillColor('#854d0e')
        .text('CONSTANCIA OFICIAL DE RESERVA DE CUPO:', startX + 83, qrSectionY + 6);
      doc.font('Helvetica').fillColor('#713f12')
        .text(`• Este comprobante certifica la reserva oficial del cupo escolar para la ${reserva.periodo_nombre}.`, startX + 83, qrSectionY + 16)
        .text('• Como estudiante regular, su cupo queda asegurado para la siguiente gestión escolar.', startX + 83, qrSectionY + 26)
        .text('• Conserve este recibo digital o impreso para la formalización de la matrícula en Secretaría.', startX + 83, qrSectionY + 36)
        .text('• Verificación en línea mediante escaneo del código QR oficial de la U.E.P. La Voz de Cristo.', startX + 83, qrSectionY + 46);
    }
  }

  /**
   * 👥 LISTAR HERMANOS REGISTRADOS (Panel Administrativo)
   * GET /api/reserva-cupo/admin/hermanos
   */
  static async listarHermanosAdmin(req, res) {
    try {
      const {
        periodo_academico_id,
        grado_solicitado_id,
        turno_solicitado_id,
        estado,
        estado_entrevista,
        search,
        page,
        limit
      } = req.query;

      const resultado = await ReservaCupoHermano.listarAdmin({
        periodo_academico_id: periodo_academico_id ? parseInt(periodo_academico_id, 10) : undefined,
        grado_solicitado_id: grado_solicitado_id ? parseInt(grado_solicitado_id, 10) : undefined,
        turno_solicitado_id: turno_solicitado_id ? parseInt(turno_solicitado_id, 10) : undefined,
        estado,
        estado_entrevista,
        search,
        page: parseInt(page, 10) || 1,
        limit: parseInt(limit, 10) || 20
      });

      res.json({
        success: true,
        data: resultado
      });

    } catch (error) {
      console.error('Error al listar hermanos admin:', error);
      res.status(500).json({
        success: false,
        message: 'Error al listar hermanos: ' + error.message
      });
    }
  }

  /**
   * ⭐ PROMOVER HERMANO DE LISTA DE ESPERA A CONFIRMADO (Panel Administrativo)
   * POST /api/reserva-cupo/admin/hermanos/:id/promover
   */
  static async promoverHermanoAdmin(req, res) {
    try {
      const { id } = req.params;
      const { motivo } = req.body;

      const resultado = await ReservaCupoHermano.promoverAConfirmado(parseInt(id, 10), {
        motivo_reasignacion: motivo,
        usuario_id: req.user?.id || null
      });

      CupoPreinscripcion.sincronizarTodos(resultado.periodo_academico_id).catch(err =>
        console.warn('Advertencia al sincronizar cupos tras promover hermano:', err.message)
      );

      res.json({
        success: true,
        message: `¡El hermano ${resultado.nombre_completo} ha sido promovido exitosamente a Cupo Confirmado (${resultado.codigo_reserva})!`,
        data: resultado
      });

    } catch (error) {
      console.error('Error al promover hermano:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * ❌ ANULAR RESERVA DE HERMANO (Panel Administrativo)
   * POST /api/reserva-cupo/admin/hermanos/:id/anular
   */
  static async anularHermanoAdmin(req, res) {
    try {
      const { id } = req.params;
      const { motivo } = req.body;
      const usuarioId = req.user?.id || null;

      const resultado = await ReservaCupoHermano.anularReserva(parseInt(id, 10), {
        motivo,
        usuario_id: usuarioId
      });

      const reqInfo = RequestInfo.extract(req);
      ActividadLog.create({
        usuario_id: usuarioId,
        accion: 'anulacion_hermano_admin',
        modulo: 'reserva_cupo_hermano',
        tabla_afectada: 'reserva_cupo_hermano',
        registro_id: resultado.id,
        datos_nuevos: { motivo },
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Reserva de hermano ${resultado.nombre_completo} (${resultado.codigo_reserva}) anulada y cupo liberado por administración`
      }).catch(err => console.error('Error log anulación hermano:', err));

      CupoPreinscripcion.sincronizarTodos(resultado.periodo_academico_id).catch(err =>
        console.warn('Advertencia al sincronizar cupos tras anulación de hermano:', err.message)
      );

      res.json({
        success: true,
        message: `Reserva del hermanito ${resultado.nombre_completo} (${resultado.codigo_reserva}) anulada exitosamente. El cupo ha quedado libre.`,
        data: resultado
      });
    } catch (error) {
      console.error('Error al anular reserva de hermano:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * 🗑️ ELIMINAR RESERVA DE HERMANO (Panel Administrativo)
   * DELETE /api/reserva-cupo/admin/hermanos/:id
   */
  static async eliminarHermanoAdmin(req, res) {
    try {
      const { id } = req.params;
      const { motivo } = req.body || req.query || {};
      const usuarioId = req.user?.id || null;

      const resultado = await ReservaCupoHermano.eliminarReserva(parseInt(id, 10), {
        motivo: motivo || 'Registro duplicado o eliminado por administración',
        usuario_id: usuarioId
      });

      CupoPreinscripcion.sincronizarTodos(resultado.periodo_academico_id).catch(err =>
        console.warn('Advertencia al sincronizar cupos tras eliminación de hermano:', err.message)
      );

      res.json({
        success: true,
        message: `El registro del hermano ${resultado.nombres} ${resultado.apellido_paterno} (${resultado.codigo_reserva}) ha sido eliminado exitosamente. El cupo ha quedado libre.`,
        data: resultado
      });
    } catch (error) {
      console.error('Error al eliminar reserva de hermano:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * ✏️ ACTUALIZAR HERMANO POSTULANTE (Panel Administrativo)
   * PUT /api/reserva-cupo/admin/hermanos/:id
   */
  static async actualizarHermanoAdmin(req, res) {
    try {
      const { id } = req.params;
      const datos = req.body;

      const resultado = await ReservaCupoHermano.actualizar(parseInt(id, 10), datos);

      // Registro de actividad
      const reqInfo = RequestInfo.extract(req);
      ActividadLog.create({
        usuario_id: req.user?.id || null,
        accion: 'actualizacion_hermano_admin',
        modulo: 'reserva_cupo_hermano',
        tabla_afectada: 'reserva_cupo_hermano',
        registro_id: resultado.id,
        datos_nuevos: datos,
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Actualización de datos del hermano ${resultado.nombre_completo} (${resultado.codigo_reserva})`
      }).catch(err => console.error('Error log actualización hermano:', err));

      // Sincronizar cupos y vacantes tras actualizar hermano
      CupoPreinscripcion.sincronizarTodos(resultado.periodo_academico_id).catch(err =>
        console.warn('Advertencia al sincronizar cupos tras actualización hermano:', err.message)
      );

      res.json({
        success: true,
        message: 'Datos del hermano postulante actualizados exitosamente.',
        data: resultado
      });
    } catch (error) {
      console.error('Error al actualizar hermano admin:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * 🔄 REACTIVAR RESERVA DE HERMANO (Panel Administrativo)
   * POST /api/reserva-cupo/admin/hermanos/:id/reactivar
   */
  static async reactivarHermanoAdmin(req, res) {
    try {
      const { id } = req.params;
      const { motivo } = req.body;
      const usuarioId = req.user?.id || null;

      const resultado = await ReservaCupoHermano.reactivarReserva(parseInt(id, 10), {
        motivo,
        usuario_id: usuarioId
      });

      const reqInfo = RequestInfo.extract(req);
      ActividadLog.create({
        usuario_id: usuarioId,
        accion: 'reactivacion_hermano_admin',
        modulo: 'reserva_cupo_hermano',
        tabla_afectada: 'reserva_cupo_hermano',
        registro_id: resultado.id,
        datos_nuevos: { motivo, nuevo_estado: resultado.estado },
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado: 'exitoso',
        mensaje: `Reserva de hermano ${resultado.nombre_completo} (${resultado.codigo_reserva}) reactivada en estado "${resultado.estado}"`
      }).catch(err => console.error('Error log reactivación hermano:', err));

      CupoPreinscripcion.sincronizarTodos(resultado.periodo_academico_id).catch(err =>
        console.warn('Advertencia al sincronizar cupos tras reactivación de hermano:', err.message)
      );

      res.json({
        success: true,
        message: `Reserva del hermanito ${resultado.nombre_completo} reactivada en estado "${resultado.estado}".`,
        data: resultado
      });
    } catch (error) {
      console.error('Error al reactivar reserva de hermano:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * 👨‍👩‍👧‍👦 OBTENER HERMANOS DE LA MISMA FAMILIA (Panel Administrativo)
   * GET /api/reserva-cupo/admin/hermanos/:id/familia
   */
  static async obtenerFamiliaHermano(req, res) {
    try {
      const { id } = req.params;
      const hermano = await ReservaCupoHermano.obtenerPorId(parseInt(id, 10));
      if (!hermano) {
        return res.status(404).json({ success: false, message: 'Hermano no encontrado' });
      }

      const hermanosFamilia = await ReservaCupoHermano.obtenerHermanosMismaFamilia(parseInt(id, 10));
      res.json({
        success: true,
        data: {
          hermano,
          hermanosFamilia
        }
      });
    } catch (error) {
      console.error('Error al obtener familia de hermano:', error);
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * 📅 AGENDAR ENTREVISTA PARA HERMANO O FAMILIA (Panel Administrativo)
   * PATCH /api/reserva-cupo/admin/hermanos/:id/agendar-entrevista
   */
  static async agendarEntrevistaHermano(req, res) {
    try {
      const { id } = req.params;
      const {
        fecha_entrevista,
        modalidad_entrevista,
        lugar_entrevista,
        enlace_entrevista,
        observaciones_entrevista,
        notificar_whatsapp,
        hermano_ids
      } = req.body;

      if (!fecha_entrevista) {
        return res.status(400).json({
          success: false,
          message: 'Debe especificar la fecha y hora de la entrevista'
        });
      }

      const idsToSchedule = Array.isArray(hermano_ids) && hermano_ids.length > 0
        ? hermano_ids.map(Number)
        : [parseInt(id, 10)];

      const hermanosActualizados = idsToSchedule.length > 1
        ? await ReservaCupoHermano.agendarEntrevistaFamiliar(idsToSchedule, {
            fecha_entrevista,
            modalidad_entrevista: modalidad_entrevista || 'presencial',
            lugar_entrevista: lugar_entrevista || 'Dirección del Colegio - Oficina Principal',
            enlace_entrevista,
            observaciones_entrevista
          })
        : [await ReservaCupoHermano.agendarEntrevista(parseInt(id, 10), {
            fecha_entrevista,
            modalidad_entrevista: modalidad_entrevista || 'presencial',
            lugar_entrevista: lugar_entrevista || 'Dirección del Colegio - Oficina Principal',
            enlace_entrevista,
            observaciones_entrevista
          })];

      const hermanoPrincipal = hermanosActualizados[0];

      let whatsappStatus = null;
      if (notificar_whatsapp) {
        try {
          const fechaObj = new Date(fecha_entrevista);
          const fechaTexto = hermanoPrincipal.fecha_entrevista_solo_fecha ||
            fechaObj.toLocaleDateString('es-BO', { day: '2-digit', month: '2-digit', year: 'numeric' });
          const horaTexto = hermanoPrincipal.fecha_entrevista_hora ||
            fechaObj.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' });

          const waRes = await whatsappService.notificarEntrevistaHermano({
            hermano: hermanoPrincipal,
            hermanos: hermanosActualizados,
            fecha_texto: fechaTexto,
            hora_texto: horaTexto,
            modalidad: hermanoPrincipal.modalidad_entrevista,
            lugar: hermanoPrincipal.lugar_entrevista,
            enlace: hermanoPrincipal.enlace_entrevista,
            observaciones: observaciones_entrevista
          });

          if (waRes?.success) {
            for (const hId of idsToSchedule) {
              await ReservaCupoHermano.registrarNotificacionWhatsApp(hId);
            }
            whatsappStatus = { enviado: true };
          } else {
            whatsappStatus = { enviado: false, error: waRes?.error || waRes?.message };
          }
        } catch (waErr) {
          console.warn('⚠️ Error enviando WhatsApp de entrevista:', waErr);
          whatsappStatus = { enviado: false, error: waErr.message };
        }
      }

      const mensaje = hermanosActualizados.length > 1
        ? `Entrevista familiar única agendada exitosamente para ${hermanosActualizados.length} hermanos postulantes.`
        : `Entrevista agendada exitosamente para ${hermanoPrincipal.nombres} ${hermanoPrincipal.apellido_paterno}.`;

      res.json({
        success: true,
        message: mensaje,
        data: hermanoPrincipal,
        hermanos: hermanosActualizados,
        whatsapp: whatsappStatus
      });
    } catch (error) {
      console.error('Error al agendar entrevista de hermano:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * 🔄 ACTUALIZAR ESTADO DE ENTREVISTA (Panel Administrativo)
   * PATCH /api/reserva-cupo/admin/hermanos/:id/estado-entrevista
   */
  static async actualizarEstadoEntrevistaHermano(req, res) {
    try {
      const { id } = req.params;
      const { estado_entrevista, observaciones_entrevista, hermano_ids } = req.body;

      if (!estado_entrevista) {
        return res.status(400).json({
          success: false,
          message: 'Debe especificar el nuevo estado de la entrevista'
        });
      }

      const idsToUpdate = Array.isArray(hermano_ids) && hermano_ids.length > 0
        ? hermano_ids.map(Number)
        : [parseInt(id, 10)];

      const actualizados = [];
      for (const hId of idsToUpdate) {
        const h = await ReservaCupoHermano.actualizarEstadoEntrevista(hId, {
          estado_entrevista,
          observaciones_entrevista
        });
        actualizados.push(h);
      }

      const mensaje = actualizados.length > 1
        ? `Estado de entrevista actualizado a "${estado_entrevista}" para los ${actualizados.length} hermanos.`
        : `Estado de entrevista actualizado a "${estado_entrevista}".`;

      res.json({
        success: true,
        message: mensaje,
        data: actualizados[0],
        hermanos: actualizados
      });
    } catch (error) {
      console.error('Error al actualizar estado de entrevista:', error);
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * 💬 NOTIFICAR O REENVIAR CITACIÓN DE ENTREVISTA POR WHATSAPP
   * POST /api/reserva-cupo/admin/hermanos/:id/notificar-entrevista-whatsapp
   */
  static async notificarEntrevistaHermanoWhatsApp(req, res) {
    try {
      const { id } = req.params;
      const { telefonoDestino } = req.body || {};

      const hermano = await ReservaCupoHermano.obtenerPorId(parseInt(id, 10));
      if (!hermano) {
        return res.status(404).json({ success: false, message: 'Hermano no encontrado' });
      }

      if (!hermano.fecha_entrevista) {
        return res.status(400).json({
          success: false,
          message: 'El postulante no tiene una entrevista programada con fecha y hora.'
        });
      }

      const hermanosFamilia = await ReservaCupoHermano.obtenerHermanosMismaFamilia(parseInt(id, 10));
      const listaHermanos = hermanosFamilia && hermanosFamilia.length > 0 ? hermanosFamilia : [hermano];

      const fechaObj = new Date(hermano.fecha_entrevista);
      const fechaTexto = hermano.fecha_entrevista_solo_fecha ||
        fechaObj.toLocaleDateString('es-BO', { day: '2-digit', month: '2-digit', year: 'numeric' });
      const horaTexto = hermano.fecha_entrevista_hora ||
        fechaObj.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' });

      const waRes = await whatsappService.notificarEntrevistaHermano({
        hermano,
        hermanos: listaHermanos,
        fecha_texto: fechaTexto,
        hora_texto: horaTexto,
        modalidad: hermano.modalidad_entrevista,
        lugar: hermano.lugar_entrevista,
        enlace: hermano.enlace_entrevista,
        observaciones: hermano.observaciones_entrevista,
        telefonoDestino
      });

      if (waRes?.success) {
        for (const hItem of listaHermanos) {
          await ReservaCupoHermano.registrarNotificacionWhatsApp(hItem.id);
        }
      }

      res.json({
        success: waRes?.success || false,
        message: waRes?.success
          ? `Recordatorio enviado exitosamente vía bot de WhatsApp a ${hermano.tutor_nombre} (${hermano.tutor_telefono}).`
          : (waRes?.message || 'El bot de WhatsApp no pudo entregar el mensaje al tutor.'),
        data: waRes
      });
    } catch (error) {
      console.error('Error al notificar entrevista por WhatsApp:', error);
      res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * 📊 LISTAR RESERVAS (Panel Administrativo)
   * GET /api/reserva-cupo/admin/listado
   */
  static async listarAdmin(req, res) {
    try {
      const {
        periodo_academico_id,
        grado_destino_id,
        nivel_destino_id,
        turno_destino_id,
        estado,
        search,
        page,
        limit
      } = req.query;

      const resultado = await ReservaCupo.listar({
        periodo_academico_id: periodo_academico_id ? parseInt(periodo_academico_id, 10) : undefined,
        grado_destino_id: grado_destino_id ? parseInt(grado_destino_id, 10) : undefined,
        nivel_destino_id: nivel_destino_id ? parseInt(nivel_destino_id, 10) : undefined,
        turno_destino_id: turno_destino_id ? parseInt(turno_destino_id, 10) : undefined,
        estado,
        search,
        page: parseInt(page, 10) || 1,
        limit: parseInt(limit, 10) || 20
      });

      res.json({
        success: true,
        data: resultado
      });

    } catch (error) {
      console.error('Error al listar reservas:', error);
      res.status(500).json({
        success: false,
        message: 'Error al listar reservas: ' + error.message
      });
    }
  }

  /**
   * 📈 ESTADÍSTICAS DE RESERVAS (Panel Administrativo)
   * GET /api/reserva-cupo/admin/estadisticas
   */
  static async obtenerEstadisticas(req, res) {
    try {
      const { periodo_academico_id } = req.query;
      const stats = await ReservaCupo.obtenerEstadisticas(
        periodo_academico_id ? parseInt(periodo_academico_id, 10) : null
      );

      res.json({
        success: true,
        data: stats
      });

    } catch (error) {
      console.error('Error al obtener estadísticas de reservas:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener estadísticas: ' + error.message
      });
    }
  }

  /**
   * 📊 EXPORTAR REPORTE DE RESERVAS EN PDF O EXCEL (Estilo Docentes / Reportes)
   * GET /api/reserva-cupo/admin/exportar
   */
  static async exportarReservas(req, res) {
    try {
      const {
        formato = 'pdf',
        periodo_academico_id,
        grado_destino_id,
        nivel_destino_id,
        turno_destino_id,
        estado,
        search,
        tipo_reporte,
        titulo_reporte
      } = req.query;

      let reservas = [];
      const tipo = tipo_reporte || '';

      if (tipo === 'general') {
        // ══ REPORTE GENERAL CONSOLIDADO: NÓMINA COMPLETA (CONFIRMADOS + NO CONTINÚAN + SIN FORMULARIO) ══
        const resultadoAsegurados = await ReservaCupo.obtenerEstudiantesCuposAsegurados({
          grado_destino_id: grado_destino_id ? parseInt(grado_destino_id, 10) : undefined,
          turno_id: turno_destino_id ? parseInt(turno_destino_id, 10) : undefined,
          search: search?.trim() || undefined,
        });

        reservas = (resultadoAsegurados.estudiantes || []).map(e => {
          const esConfirmada = e.estado_confirmacion === 'CONFIRMADO';
          const sinFormulario = e.estado_confirmacion === 'PENDIENTE';

          let estadoFinal = 'no_continua';
          if (esConfirmada) estadoFinal = 'confirmada';
          else if (e.estado_confirmacion === 'SOLICITUD_ANULACION') estadoFinal = 'solicitud_anulacion';
          else if (e.estado_confirmacion === 'ANULADA') estadoFinal = 'anulada';
          else estadoFinal = 'no_continua';

          return {
            estudiante_id: e.estudiante_id,
            estudiante_codigo: e.codigo_estudiante,
            estudiante_ci: e.ci,
            estudiante_nombre_completo: e.nombre_completo,
            apellido_paterno: e.apellido_paterno || '',
            apellido_materno: e.apellido_materno || '',
            nombres: e.nombres || '',
            grado_actual_nombre: e.curso_actual_2026,
            grado_destino_id: e.grado_destino_id,
            grado_destino_nombre: e.grado_destino_nombre,
            turno_destino_id: e.turno_destino_id,
            turno_destino_nombre: e.turno_destino_nombre,
            codigo_recibo: e.codigo_reserva || '—',
            codigo_reserva: e.codigo_reserva || (sinFormulario ? 'SIN REGISTRO' : '—'),
            estado: estadoFinal,
            ha_llenado_formulario: !sinFormulario,
            sin_formulario: sinFormulario,
            motivo_no_continua: sinFormulario
              ? 'No llenó formulario (No continuará)'
              : (e.motivo_no_continua || (estadoFinal === 'no_continua' ? 'Declarado por tutor' : null)),
            tutor_nombre: e.tutor_nombre || 'Sin registrar',
            tutor_parentesco: e.tutor_parentesco || 'Tutor',
            tutor_ci: e.tutor_ci || '',
            tutor_telefono: e.tutor_telefono || '—',
            fecha_reserva: e.fecha_reserva,
            fecha_reserva_formateada: e.fecha_reserva || '—',
          };
        });

      } else {
        const resultado = await ReservaCupo.listar({
          periodo_academico_id: periodo_academico_id ? parseInt(periodo_academico_id, 10) : undefined,
          grado_destino_id: grado_destino_id ? parseInt(grado_destino_id, 10) : undefined,
          nivel_destino_id: nivel_destino_id ? parseInt(nivel_destino_id, 10) : undefined,
          turno_destino_id: turno_destino_id ? parseInt(turno_destino_id, 10) : undefined,
          estado,
          search,
          page: 1,
          limit: 5000
        });

        reservas = (resultado.reservas || []).map(r => ({
          ...r,
          apellido_paterno: r.estudiante_apellido_paterno || '',
          apellido_materno: r.estudiante_apellido_materno || '',
          nombres: r.estudiante_nombres || '',
          ha_llenado_formulario: true,
          sin_formulario: false,
        }));
      }

      // ══ ORDENAR ALFABÉTICAMENTE POR APELLIDO PATERNO (A-Z), MATERNO Y NOMBRES ══
      reservas.sort((a, b) => {
        const apA = (a.apellido_paterno || a.estudiante_apellido_paterno || '').trim();
        const apB = (b.apellido_paterno || b.estudiante_apellido_paterno || '').trim();
        if (apA && apB) {
          const compP = apA.localeCompare(apB, 'es', { sensitivity: 'base' });
          if (compP !== 0) return compP;
        }

        const amA = (a.apellido_materno || a.estudiante_apellido_materno || '').trim();
        const amB = (b.apellido_materno || b.estudiante_apellido_materno || '').trim();
        if (amA && amB) {
          const compM = amA.localeCompare(amB, 'es', { sensitivity: 'base' });
          if (compM !== 0) return compM;
        }

        const nomA = (a.estudiante_nombre_completo || a.nombres || '').trim();
        const nomB = (b.estudiante_nombre_completo || b.nombres || '').trim();
        return nomA.localeCompare(nomB, 'es', { sensitivity: 'base' });
      });

      // Metadatos para encabezados (obtenidos del primer registro o a través del modelo)
      let gradoNombre = null;
      let turnoNombre = null;

      if (reservas.length > 0) {
        if (grado_destino_id) gradoNombre = reservas.find(r => r.grado_destino_id === parseInt(grado_destino_id, 10))?.grado_destino_nombre || reservas[0].grado_destino_nombre;
        if (turno_destino_id) turnoNombre = reservas.find(r => r.turno_destino_id === parseInt(turno_destino_id, 10))?.turno_destino_nombre || reservas[0].turno_destino_nombre;
      }

      if ((!gradoNombre && grado_destino_id) || (!turnoNombre && turno_destino_id) || nivel_destino_id) {
        const paramsMeta = await ReservaCupo.obtenerNombresParametricos({
          grado_id: grado_destino_id,
          turno_id: turno_destino_id,
          nivel_id: nivel_destino_id,
        });
        if (!gradoNombre) gradoNombre = paramsMeta.gradoNombre;
        if (!turnoNombre) turnoNombre = paramsMeta.turnoNombre;
      }

      // ══ ESTADÍSTICAS CALCULADAS ESPECÍFICAMENTE SOBRE EL REPORTE SELECCIONADO ══
      const totalConfirmadas = reservas.filter(r => r.estado === 'confirmada').length;
      const totalNoContinua = reservas.filter(r => r.estado === 'no_continua').length;
      const totalSolicitudAnulacion = reservas.filter(r => r.estado === 'solicitud_anulacion').length;
      const totalAnuladas = reservas.filter(r => r.estado === 'anulada' || r.estado === 'cancelada').length;

      const resumen = {
        total_registros: reservas.length,
        total_confirmadas: totalConfirmadas,
        total_no_continua: totalNoContinua,
        total_solicitud_anulacion: totalSolicitudAnulacion,
        total_anuladas: totalAnuladas,
      };

      // Tarjetas dinámicas según el tipo de reporte solicitado
      let statsCards = [];

      if (tipo === 'general') {
        const totalNoContinuaDeclarado = reservas.filter(r => r.estado === 'no_continua' && r.ha_llenado_formulario).length;
        const totalSinFormulario = reservas.filter(r => r.estado === 'no_continua' && !r.ha_llenado_formulario).length;

        statsCards = [
          { label: 'Total Matrícula', value: reservas.length },
          { label: 'Confirmadas', value: totalConfirmadas },
          { label: 'No Continúa (Declarado)', value: totalNoContinuaDeclarado },
          { label: 'Sin Formulario (No Continúa)', value: totalSinFormulario },
        ];
      } else if (tipo === 'no_continua' || estado === 'no_continua') {
        const manana = reservas.filter(r => (r.turno_destino_nombre || '').toLowerCase().includes('mañana') || r.turno_destino_id === 1).length;
        const tarde = reservas.filter(r => (r.turno_destino_nombre || '').toLowerCase().includes('tarde') || r.turno_destino_id === 2).length;
        statsCards = [
          { label: 'Total No Continuarán', value: reservas.length },
          { label: 'Turno Mañana', value: manana },
          { label: 'Turno Tarde', value: tarde },
          { label: 'Vacantes Liberadas', value: reservas.length },
        ];
      } else if (tipo === 'anulaciones' || estado === 'solicitud_anulacion' || estado === 'anulada') {
        statsCards = [
          { label: 'Total en Trámite / Bajas', value: reservas.length },
          { label: 'Solicitud Anulación', value: totalSolicitudAnulacion },
          { label: 'Anuladas / Canceladas', value: totalAnuladas },
          { label: 'Plazas Liberadas', value: totalAnuladas },
        ];
      } else if (tipo === 'contacto_tutores') {
        const conTelefono = reservas.filter(r => r.tutor_telefono && r.tutor_telefono.trim().length > 0).length;
        const conCI = reservas.filter(r => r.tutor_ci && r.tutor_ci.trim().length > 0).length;
        statsCards = [
          { label: 'Total Registros', value: reservas.length },
          { label: 'Confirmadas', value: totalConfirmadas },
          { label: 'Con Teléfono', value: conTelefono },
          { label: 'Con CI de Tutor', value: conCI },
        ];
      } else if (tipo === 'por_grado') {
        const manana = reservas.filter(r => r.estado === 'confirmada' && ((r.turno_destino_nombre || '').toLowerCase().includes('mañana') || r.turno_destino_id === 1)).length;
        const tarde = reservas.filter(r => r.estado === 'confirmada' && ((r.turno_destino_nombre || '').toLowerCase().includes('tarde') || r.turno_destino_id === 2)).length;
        statsCards = [
          { label: 'Total Confirmadas', value: totalConfirmadas },
          { label: 'Turno Mañana', value: manana },
          { label: 'Turno Tarde', value: tarde },
          { label: 'No Continuarán', value: totalNoContinua },
        ];
      } else {
        // Reporte consolidado o por grado y turno
        statsCards = [
          { label: 'Reservas Confirmadas', value: totalConfirmadas },
          { label: 'No Continuarán', value: totalNoContinua },
          { label: 'Solicitud Anulación', value: totalSolicitudAnulacion },
          { label: 'Anuladas', value: totalAnuladas },
        ];
      }

      let tituloReporteFinal = titulo_reporte || null;
      if (!tituloReporteFinal) {
        if (tipo === 'general') tituloReporteFinal = 'REPORTE GENERAL CONSOLIDADO DE MATRÍCULA 2027';
        else if (tipo === 'no_continua') tituloReporteFinal = 'CONSTANCIAS DE NO CONTINUIDAD 2027';
        else if (tipo === 'anulaciones') tituloReporteFinal = 'CONTROL DE SOLICITUDES Y BAJAS DE CUPO 2027';
        else if (tipo === 'por_grado_turno') tituloReporteFinal = 'NÓMINA OFICIAL POR GRADO Y TURNO 2027';
        else if (tipo === 'por_grado') tituloReporteFinal = 'NÓMINA OFICIAL POR GRADO DESTINO 2027';
        else if (tipo === 'por_nivel') tituloReporteFinal = 'REPORTE OFICIAL POR NIVEL EDUCATIVO 2027';
        else if (tipo === 'contacto_tutores') tituloReporteFinal = 'PADRÓN DE CONTACTO DE TUTORES 2027';
        else tituloReporteFinal = 'REPORTE OFICIAL DE RESERVAS Y NO CONTINUIDAD';
      }

      const meta = {
        gradoNombre,
        turnoNombre,
        tituloReporte: tituloReporteFinal,
        tipoReporte: tipo,
        statsCards,
      };

      if (formato === 'excel') {
        return await ReservaCupoController._excelReservas(res, reservas, resumen, meta);
      } else {
        return ReservaCupoController._pdfReservas(res, reservas, resumen, meta);
      }

    } catch (error) {
      console.error('Error al exportar reservas:', error);
      res.status(500).json({
        success: false,
        message: 'Error al exportar reporte: ' + error.message
      });
    }
  }

  /**
   * Generación de PDF institucional tipo Docente / Calificaciones
   */
  static _pdfReservas(res, reservas, resumen, meta = {}) {
    const pdf = new PDFGenerator({ margin: 35, landscape: true, title: 'Reporte de Reservas de Cupos 2027' });
    const fechaStr = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=Reporte_Reservas_Cupos_2027_${fechaStr}.pdf`);
    pdf.pipe(res);

    const subtituloPartes = ['Gestión Académica 2027', 'Estudiantes Regulares'];
    if (meta.gradoNombre) subtituloPartes.push(meta.gradoNombre);
    if (meta.turnoNombre) subtituloPartes.push(`Turno ${meta.turnoNombre}`);
    subtituloPartes.push('U.E.P. La Voz de Cristo');

    pdf.drawHeader(
      (meta.tituloReporte || 'REPORTE OFICIAL DE RESERVAS Y NO CONTINUIDAD').toUpperCase(),
      subtituloPartes.join(' · ')
    );

    const infoItems = [
      { label: 'Gestión Destino', value: 'Gestión 2027' },
      { label: 'Fecha de Emisión', value: formatearFecha(new Date(), 'largo') },
    ];
    if (meta.gradoNombre) {
      infoItems.push({ label: 'Grado Destino', value: meta.gradoNombre });
    } else {
      infoItems.push({ label: 'Grado Destino', value: 'Todos los Grados (Consolidado)' });
    }
    if (meta.turnoNombre) {
      infoItems.push({ label: 'Turno', value: `Turno ${meta.turnoNombre}` });
    } else {
      infoItems.push({ label: 'Turnos', value: 'Consolidado Global (Mañana y Tarde)' });
    }
    infoItems.push({ label: 'Total Registros', value: (reservas.length).toString() });
    infoItems.push({ label: 'Confirmadas', value: (resumen?.total_confirmadas || 0).toString() });
    infoItems.push({ label: 'No Continuarán', value: (resumen?.total_no_continua || 0).toString() });

    pdf.drawInfoBox(infoItems, 2);

    pdf.drawSection('RESUMEN DE REGISTROS');
    const cardsToDraw = (meta.statsCards && meta.statsCards.length > 0)
      ? meta.statsCards
      : [
        { label: 'Reservas Confirmadas', value: resumen?.total_confirmadas || 0 },
        { label: 'No Continuarán', value: resumen?.total_no_continua || 0 },
        { label: 'Solicitud Anulación', value: resumen?.total_solicitud_anulacion || 0 },
        { label: 'Anuladas', value: resumen?.total_anuladas || 0 },
      ];
    pdf.drawStatsGrid(cardsToDraw, cardsToDraw.length);

    pdf.drawSection('DETALLE DE ESTUDIANTES');
    const headers = ['#', 'Nº Recibo', 'Cód. Reserva', 'Estudiante', 'CI', 'Grado 2027', 'Turno', 'Decisión / Estado', 'Persona que Tramitó', 'Teléfono'];
    const colWidths = [20, 60, 60, 130, 50, 85, 55, 75, 100, 55];

    const formatearEstado = (est, r) => {
      if (r?.sin_formulario) return 'NO CONT. (SIN FORM.)';
      switch (est) {
        case 'confirmada': return 'CONFIRMADA';
        case 'no_continua': return 'NO CONTINÚA';
        case 'solicitud_anulacion': return 'SOL. ANULACIÓN';
        case 'anulada': return 'ANULADA';
        case 'cancelada': return 'CANCELADA';
        default: return (est || '').toUpperCase();
      }
    };

    const rows = reservas.map((r, idx) => [
      (idx + 1).toString(),
      r.codigo_recibo || '—',
      r.codigo_reserva || '—',
      r.estudiante_nombre_completo || '—',
      r.estudiante_ci || '—',
      r.grado_destino_nombre || '—',
      r.turno_destino_nombre ? `Turno ${r.turno_destino_nombre}` : '—',
      formatearEstado(r.estado, r),
      `${r.tutor_nombre} (${r.tutor_parentesco})`,
      r.tutor_telefono || '—'
    ]);

    pdf.drawTable(headers, rows, { columnWidths: colWidths });
    pdf.end();
  }

  /**
   * Generación de Excel con estilos institucionales
   */
  static async _excelReservas(res, reservas, resumen, meta = {}) {
    const excel = new ExcelGenerator();
    const ws = excel.createSheet('Reservas de Cupos 2027', { landscape: true });

    const subtituloExcel = ['Gestión Académica 2027', 'Estudiantes Regulares'];
    if (meta.gradoNombre) subtituloExcel.push(meta.gradoNombre);
    if (meta.turnoNombre) subtituloExcel.push(`Turno ${meta.turnoNombre}`);
    subtituloExcel.push('U.E.P. La Voz de Cristo');

    excel.addTitle(
      ws,
      (meta.tituloReporte || 'REPORTE OFICIAL DE RESERVAS Y NO CONTINUIDAD').toUpperCase(),
      subtituloExcel.join(' · ')
    );

    const infoBoxItems = [
      { label: 'Gestión', value: 'Gestión 2027' },
      { label: 'Fecha de Emisión', value: formatearFecha(new Date(), 'largo') },
    ];
    if (meta.gradoNombre) {
      infoBoxItems.push({ label: 'Grado Destino', value: meta.gradoNombre });
    } else {
      infoBoxItems.push({ label: 'Grado Destino', value: 'Todos los Grados (Consolidado)' });
    }
    if (meta.turnoNombre) {
      infoBoxItems.push({ label: 'Turno', value: `Turno ${meta.turnoNombre}` });
    } else {
      infoBoxItems.push({ label: 'Turnos', value: 'Consolidado Global (Mañana y Tarde)' });
    }
    infoBoxItems.push({ label: 'Total Registros', value: reservas.length });
    infoBoxItems.push({ label: 'Confirmadas', value: resumen?.total_confirmadas || 0 });
    infoBoxItems.push({ label: 'No Continuarán', value: resumen?.total_no_continua || 0 });

    excel.addInfoBox(ws, infoBoxItems);

    const cardsToDrawExcel = (meta.statsCards && meta.statsCards.length > 0)
      ? meta.statsCards
      : [
        { label: 'Confirmadas', value: resumen?.total_confirmadas || 0 },
        { label: 'No Continuarán', value: resumen?.total_no_continua || 0 },
        { label: 'Solicitud Anulación', value: resumen?.total_solicitud_anulacion || 0 },
        { label: 'Anuladas', value: resumen?.total_anuladas || 0 },
      ];
    excel.addStats(ws, cardsToDrawExcel, cardsToDrawExcel.length);

    const formatearEstado = (est, r) => {
      if (r?.sin_formulario) return 'No llenó formulario (No continuará)';
      switch (est) {
        case 'confirmada': return 'Confirmada';
        case 'no_continua': return 'No Continuará (Declarado)';
        case 'solicitud_anulacion': return 'Solicitud Anulación';
        case 'anulada': return 'Anulada';
        case 'cancelada': return 'Cancelada';
        default: return est || '—';
      }
    };

    const headers = [
      '#',
      'Nº Recibo',
      'Cód. Reserva',
      'Estudiante',
      'CI',
      'Grado Actual',
      'Grado Destino (2027)',
      'Turno Destino',
      'Estado / Decisión',
      'Situación Formulario',
      'Motivo Detallado',
      'Persona que Tramitó',
      'Parentesco',
      'CI Tutor',
      'Teléfono / WhatsApp',
      'Fecha Registro'
    ];
    const rows = reservas.map((r, idx) => [
      idx + 1,
      r.codigo_recibo || '—',
      r.codigo_reserva || '—',
      r.estudiante_nombre_completo || '—',
      r.estudiante_ci || '—',
      r.grado_actual_nombre || '—',
      r.grado_destino_nombre || '—',
      r.turno_destino_nombre ? `Turno ${r.turno_destino_nombre}` : '—',
      formatearEstado(r.estado, r),
      r.sin_formulario ? 'Sin Formulario' : (r.ha_llenado_formulario ? 'Formulario Completado' : '—'),
      r.motivo_no_continua || r.motivo_anulacion || r.observaciones || (r.sin_formulario ? 'No llenó formulario (No continuará)' : '—'),
      r.tutor_nombre || '—',
      r.tutor_parentesco || '—',
      r.tutor_ci || '—',
      r.tutor_telefono || '—',
      r.fecha_reserva_formateada || '—'
    ]);

    excel.addTable(ws, headers, rows, {
      sectionTitle: 'LISTA DE ESTUDIANTES REGULARES (GESTIÓN 2027)',
      columnWidths: [6, 16, 16, 28, 14, 18, 20, 16, 22, 20, 28, 24, 14, 14, 16, 18]
    });

    excel.addFooter(ws);

    const fechaStr = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=Reporte_Reservas_Cupos_2027_${fechaStr}.xlsx`);
    await excel.write(res);
    res.end();
  }

  /**
   * 📊 EXPORTAR REPORTE DE HERMANOS EN PDF O EXCEL (Prioridad Familiar)
   * GET /api/reserva-cupo/admin/hermanos/exportar
   */
  static async exportarHermanos(req, res) {
    try {
      const {
        formato = 'pdf',
        periodo_academico_id,
        grado_solicitado_id,
        turno_solicitado_id,
        estado,
        estado_entrevista,
        tipo_reporte = 'padron',
        search
      } = req.query;

      const esCronograma = tipo_reporte === 'cronograma' || tipo_reporte === 'cronograma_entrevistas';

      const resultado = await ReservaCupoHermano.listarAdmin({
        periodo_academico_id: periodo_academico_id ? parseInt(periodo_academico_id, 10) : undefined,
        grado_solicitado_id: grado_solicitado_id ? parseInt(grado_solicitado_id, 10) : undefined,
        turno_solicitado_id: turno_solicitado_id ? parseInt(turno_solicitado_id, 10) : undefined,
        estado: estado || undefined,
        estado_entrevista: estado_entrevista || undefined,
        search: search || undefined,
        orden_por: esCronograma ? 'fecha_entrevista' : 'fecha_reserva',
        orden_dir: 'ASC',
        page: 1,
        limit: 5000
      });

      const hermanos = resultado.hermanos || [];
      const totalConfirmadasHermanos = hermanos.filter(h => h.estado === 'confirmada').length;
      const totalEnEsperaHermanos = hermanos.filter(h => h.estado === 'en_espera').length;
      const totalSolAnulacionHermanos = hermanos.filter(h => h.estado === 'solicitud_anulacion').length;
      const totalAnuladasHermanos = hermanos.filter(h => h.estado === 'anulada' || h.estado === 'cancelada').length;

      const resumen = {
        total_postulantes: hermanos.length,
        total_confirmadas: totalConfirmadasHermanos,
        total_en_espera: totalEnEsperaHermanos,
        total_solicitud_anulacion: totalSolAnulacionHermanos,
        total_anuladas: totalAnuladasHermanos,
      };

      if (esCronograma) {
        if (formato === 'excel') {
          return await ReservaCupoController._excelCronogramaHermanos(res, hermanos, resumen);
        } else {
          return ReservaCupoController._pdfCronogramaHermanos(res, hermanos, resumen);
        }
      }

      if (formato === 'excel') {
        return await ReservaCupoController._excelHermanos(res, hermanos, resumen);
      } else {
        return ReservaCupoController._pdfHermanos(res, hermanos, resumen);
      }

    } catch (error) {
      console.error('Error al exportar hermanos:', error);
      res.status(500).json({
        success: false,
        message: 'Error al exportar reporte de hermanos: ' + error.message
      });
    }
  }

  /**
   * Generación de PDF oficial para hermanos postulantes (Prioridad Familiar)
   */
  static _pdfHermanos(res, hermanos, resumen) {
    const pdf = new PDFGenerator({ margin: 35, landscape: true, title: 'Reporte de Hermanos Postulantes 2027' });
    const fechaStr = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=Reporte_Hermanos_Postulantes_2027_${fechaStr}.pdf`);
    pdf.pipe(res);

    pdf.drawHeader(
      'PADRÓN OFICIAL DE HERMANOS POSTULANTES 2027',
      'Gestión Académica 2027 · Prioridad Familiar Institucional · U.E.P. La Voz de Cristo'
    );

    pdf.drawInfoBox([
      { label: 'Gestión Destino', value: 'Gestión 2027' },
      { label: 'Fecha de Emisión', value: formatearFecha(new Date(), 'largo') },
      { label: 'Total Postulantes', value: (hermanos.length).toString() },
      { label: 'Cupos Confirmados', value: (resumen?.total_confirmadas || 0).toString() },
      { label: 'En Lista de Espera', value: (resumen?.total_en_espera || 0).toString() },
    ], 2);

    pdf.drawSection('RESUMEN DE PRIORIDAD FAMILIAR');
    pdf.drawStatsGrid([
      { label: 'Confirmadas (Cupo Directo)', value: resumen?.total_confirmadas || 0 },
      { label: 'En Lista de Espera', value: resumen?.total_en_espera || 0 },
      { label: 'Solicitud Anulación', value: resumen?.total_solicitud_anulacion || 0 },
      { label: 'Anuladas / Canceladas', value: resumen?.total_anuladas || 0 },
    ], 4);

    pdf.drawSection('DETALLE DE HERMANOS POSTULANTES');
    const headers = [
      '#',
      'Nº Recibo',
      'Cód. Reserva',
      'Hermanito(a) Postulante',
      'CI',
      'Grado Solicitado',
      'Turno',
      'Hermano Regular Respaldo',
      'Estado / Condición',
      'Tutor / Familiar',
      'Teléfono'
    ];
    const colWidths = [20, 60, 60, 110, 48, 70, 45, 115, 75, 90, 50];

    const formatearEstado = (h) => {
      if (h.estado === 'confirmada') return 'CONFIRMADA';
      if (h.estado === 'en_espera') return `EN ESPERA (#${h.posicion_espera || 1})`;
      if (h.estado === 'solicitud_anulacion') return 'SOL. ANULACIÓN';
      if (h.estado === 'anulada') return 'ANULADA';
      return (h.estado || '').toUpperCase();
    };

    const rows = hermanos.map((h, idx) => [
      (idx + 1).toString(),
      h.codigo_recibo || '—',
      h.codigo_reserva || '—',
      h.nombre_completo || `${h.nombres} ${h.apellido_paterno}`,
      h.ci || 'Sin CI',
      h.grado_solicitado_nombre || '—',
      h.turno_solicitado_nombre || '—',
      `${h.regular_nombre_completo || '—'} (${h.regular_codigo || '—'})`,
      formatearEstado(h),
      `${h.tutor_nombre} (${h.tutor_parentesco})`,
      h.tutor_telefono || '—'
    ]);

    pdf.drawTable(headers, rows, { columnWidths: colWidths });
    pdf.end();
  }

  /**
   * Generación de Excel con estilos institucionales para hermanos
   */
  static async _excelHermanos(res, hermanos, resumen) {
    const excel = new ExcelGenerator();
    const ws = excel.createSheet('Hermanos Postulantes 2027', { landscape: true });

    excel.addTitle(
      ws,
      'PADRÓN OFICIAL DE HERMANOS POSTULANTES 2027',
      'Gestión Académica 2027 · Prioridad Familiar Institucional · U.E.P. La Voz de Cristo'
    );

    excel.addInfoBox(ws, [
      { label: 'Gestión', value: 'Gestión 2027' },
      { label: 'Fecha de Emisión', value: formatearFecha(new Date(), 'largo') },
      { label: 'Total Postulantes', value: hermanos.length },
      { label: 'Cupos Confirmados', value: resumen?.total_confirmadas || 0 },
      { label: 'En Lista de Espera', value: resumen?.total_en_espera || 0 },
    ]);

    excel.addStats(ws, [
      { label: 'Confirmadas (Cupo Directo)', value: resumen?.total_confirmadas || 0 },
      { label: 'En Lista de Espera', value: resumen?.total_en_espera || 0 },
      { label: 'Solicitud Anulación', value: resumen?.total_solicitud_anulacion || 0 },
      { label: 'Anuladas / Canceladas', value: resumen?.total_anuladas || 0 },
    ], 4);

    const formatearEstado = (h) => {
      if (h.estado === 'confirmada') return 'Confirmada (Cupo Directo)';
      if (h.estado === 'en_espera') return `En Espera (Puesto #${h.posicion_espera || 1})`;
      if (h.estado === 'solicitud_anulacion') return 'Solicitud Anulación';
      if (h.estado === 'anulada') return 'Anulada';
      return h.estado || '—';
    };

    const headers = [
      '#',
      'Nº Recibo',
      'Cód. Reserva',
      'Hermanito(a) Postulante',
      'CI Postulante',
      'Fecha Nacimiento',
      'Grado Solicitado',
      'Turno Solicitado',
      'Estado / Condición',
      'Puesto Espera',
      'Hermano Regular (Colegio)',
      'CI Hermano Regular',
      'Cód Hermano Regular',
      'Tutor / Familiar',
      'Parentesco',
      'CI Tutor',
      'Teléfono / WhatsApp',
      'Fecha Registro'
    ];

    const rows = hermanos.map((h, idx) => [
      idx + 1,
      h.codigo_recibo || '—',
      h.codigo_reserva || '—',
      h.nombre_completo || `${h.nombres} ${h.apellido_paterno}`,
      h.ci || 'Sin CI',
      h.fecha_nacimiento_formateada || h.fecha_nacimiento || '—',
      h.grado_solicitado_nombre || '—',
      h.turno_solicitado_nombre || '—',
      formatearEstado(h),
      h.posicion_espera ? `#${h.posicion_espera}` : '0',
      h.regular_nombre_completo || '—',
      h.regular_ci || '—',
      h.regular_codigo || '—',
      h.tutor_nombre || '—',
      h.tutor_parentesco || '—',
      h.tutor_ci || '—',
      h.tutor_telefono || '—',
      h.fecha_reserva_formateada || '—'
    ]);

    excel.addTable(ws, headers, rows, {
      sectionTitle: 'PADRÓN DE POSTULANTES CON PRIORIDAD FAMILIAR (HERMANOS 2027)',
      columnWidths: [6, 16, 16, 26, 14, 16, 18, 16, 22, 14, 26, 14, 16, 24, 14, 14, 16, 18]
    });

    excel.addFooter(ws);

    const fechaStr = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=Reporte_Hermanos_Postulantes_2027_${fechaStr}.xlsx`);
    await excel.write(res);
    res.end();
  }

  /**
   * 📅 Generación de PDF oficial para Cronograma de Entrevistas (Prioridad Familiar)
   */
  static _pdfCronogramaHermanos(res, hermanos, resumen) {
    const pdf = new PDFGenerator({ margin: 35, landscape: true, title: 'Cronograma Oficial de Entrevistas 2027' });
    const fechaStr = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=Cronograma_Entrevistas_Hermanos_2027_${fechaStr}.pdf`);
    pdf.pipe(res);

    pdf.drawHeader(
      'CRONOGRAMA OFICIAL DE ENTREVISTAS - PRIORIDAD FAMILIAR 2027',
      'Agenda Cronológica Institucional · Unidad Educativa Privada La Voz de Cristo'
    );

    const totalProgramadas = hermanos.filter(h => h.estado_entrevista === 'programada').length;
    const totalAprobadas = hermanos.filter(h => h.estado_entrevista === 'aprobada' || h.estado_entrevista === 'realizada').length;
    const totalPendientes = hermanos.filter(h => !h.fecha_entrevista || h.estado_entrevista === 'pendiente').length;
    const totalNoAsistio = hermanos.filter(h => h.estado_entrevista === 'no_asistio').length;

    pdf.drawInfoBox([
      { label: 'Gestión Académica', value: 'Gestión 2027' },
      { label: 'Fecha de Emisión', value: formatearFecha(new Date(), 'largo') },
      { label: 'Total Postulantes', value: (hermanos.length).toString() },
      { label: 'Citas Programadas', value: totalProgramadas.toString() },
      { label: 'Entrevistas Aprobadas', value: totalAprobadas.toString() },
      { label: 'Pendientes por Agendar', value: totalPendientes.toString() },
    ], 3);

    pdf.drawSection('ESTADO GENERAL DEL CRONOGRAMA');
    pdf.drawStatsGrid([
      { label: 'Programadas (En Agenda)', value: totalProgramadas },
      { label: 'Aprobadas / Realizadas', value: totalAprobadas },
      { label: 'Pendientes de Agendar', value: totalPendientes },
      { label: 'No Asistieron', value: totalNoAsistio },
    ], 4);

    pdf.drawSection('AGENDA DE ENTREVISTAS (ORDEN CRONOLÓGICO)');
    const headers = [
      '#',
      'Fecha / Hora',
      'Hermanito(a) Postulante',
      'Grado y Turno',
      'Hermano Regular (Respaldo)',
      'Tutor / Familiar',
      'Teléfono WhatsApp',
      'Modalidad y Ubicación',
      'Estado Cita'
    ];
    // Ancho total disponible en orientación horizontal = 722 pt
    const colWidths = [18, 70, 114, 90, 112, 105, 54, 89, 70];

    const formatearEstadoEntrevista = (h) => {
      if (h.estado_entrevista === 'programada') return 'PROGRAMADA';
      if (h.estado_entrevista === 'aprobada') return 'APROBADA';
      if (h.estado_entrevista === 'realizada') return 'REALIZADA';
      if (h.estado_entrevista === 'no_asistio') return 'NO ASISTIÓ';
      if (!h.fecha_entrevista) return 'SIN AGENDAR';
      return (h.estado_entrevista || 'PENDIENTE').toUpperCase();
    };

    const formatearUbicacion = (h) => {
      if (h.modalidad_entrevista === 'virtual') {
        return h.enlace_entrevista ? `Virtual (${h.enlace_entrevista})` : 'Virtual (Meet)';
      }
      const lugar = (h.lugar_entrevista || '').trim();
      if (!lugar || lugar.toLowerCase().includes('dirección') || lugar.toLowerCase().includes('direccion')) {
        return 'Presencial (Dirección)';
      }
      return `Presencial (${lugar})`;
    };

    const rows = hermanos.map((h, idx) => [
      (idx + 1).toString(),
      h.fecha_entrevista_formateada || (h.fecha_entrevista ? new Date(h.fecha_entrevista).toLocaleString('es-BO', { dateStyle: 'short', timeStyle: 'short' }) : 'Sin agendar'),
      h.nombre_completo || `${h.nombres} ${h.apellido_paterno}`,
      `${h.grado_solicitado_nombre || '—'} (${h.turno_solicitado_nombre || '—'})`,
      h.regular_nombre_completo ? `${h.regular_nombre_completo}${h.regular_codigo ? ` [${h.regular_codigo}]` : ''}` : '—',
      h.tutor_nombre ? `${h.tutor_nombre}${h.tutor_parentesco ? ` (${h.tutor_parentesco})` : ''}` : '—',
      h.tutor_telefono || '—',
      formatearUbicacion(h),
      formatearEstadoEntrevista(h)
    ]);

    pdf.drawTable(headers, rows, { columnWidths: colWidths, fontSize: 7.5 });
    pdf.end();
  }

  /**
   * 📅 Generación de Excel oficial para Cronograma de Entrevistas (Prioridad Familiar)
   */
  static async _excelCronogramaHermanos(res, hermanos, resumen) {
    const excel = new ExcelGenerator();
    const ws = excel.createSheet('Cronograma Entrevistas 2027', { landscape: true });

    excel.addTitle(
      ws,
      'CRONOGRAMA OFICIAL DE ENTREVISTAS - PRIORIDAD FAMILIAR 2027',
      'Agenda Cronológica Institucional · Unidad Educativa Privada La Voz de Cristo'
    );

    const totalProgramadas = hermanos.filter(h => h.estado_entrevista === 'programada').length;
    const totalAprobadas = hermanos.filter(h => h.estado_entrevista === 'aprobada' || h.estado_entrevista === 'realizada').length;
    const totalPendientes = hermanos.filter(h => !h.fecha_entrevista || h.estado_entrevista === 'pendiente').length;
    const totalNoAsistio = hermanos.filter(h => h.estado_entrevista === 'no_asistio').length;

    excel.addInfoBox(ws, [
      { label: 'Gestión Destino', value: 'Gestión 2027' },
      { label: 'Fecha de Emisión', value: formatearFecha(new Date(), 'largo') },
      { label: 'Total Postulantes', value: hermanos.length },
      { label: 'Citas Programadas', value: totalProgramadas },
      { label: 'Entrevistas Aprobadas', value: totalAprobadas },
      { label: 'Pendientes por Agendar', value: totalPendientes },
    ]);

    excel.addStats(ws, [
      { label: 'Programadas (En Agenda)', value: totalProgramadas },
      { label: 'Aprobadas / Realizadas', value: totalAprobadas },
      { label: 'Pendientes de Agendar', value: totalPendientes },
      { label: 'No Asistieron', value: totalNoAsistio },
    ], 4);

    const formatearEstadoEntrevista = (h) => {
      if (h.estado_entrevista === 'programada') return 'Programada';
      if (h.estado_entrevista === 'aprobada') return 'Aprobada';
      if (h.estado_entrevista === 'realizada') return 'Realizada';
      if (h.estado_entrevista === 'no_asistio') return 'No Asistió';
      if (!h.fecha_entrevista) return 'Sin Agendar';
      return h.estado_entrevista || 'Pendiente';
    };

    const headers = [
      '#',
      'Fecha Entrevista',
      'Hora',
      'Estado Cita',
      'Modalidad',
      'Lugar / Enlace',
      'Hermanito(a) Postulante',
      'CI Postulante',
      'Grado Solicitado',
      'Turno Solicitado',
      'Hermano Regular (Colegio)',
      'Código Regular',
      'Tutor / Familiar',
      'Parentesco',
      'Teléfono / WhatsApp',
      'Código Reserva',
      'Observaciones'
    ];

    const rows = hermanos.map((h, idx) => [
      idx + 1,
      h.fecha_entrevista_solo_fecha || '—',
      h.fecha_entrevista_hora || '—',
      formatearEstadoEntrevista(h),
      h.modalidad_entrevista ? h.modalidad_entrevista.toUpperCase() : 'PRESENCIAL',
      h.modalidad_entrevista === 'virtual' ? (h.enlace_entrevista || 'Virtual Meet') : (h.lugar_entrevista || 'Dirección del Colegio'),
      h.nombre_completo || `${h.nombres} ${h.apellido_paterno}`,
      h.ci || 'Sin CI',
      h.grado_solicitado_nombre || '—',
      h.turno_solicitado_nombre || '—',
      h.regular_nombre_completo || '—',
      h.regular_codigo || '—',
      h.tutor_nombre || '—',
      h.tutor_parentesco || '—',
      h.tutor_telefono || '—',
      h.codigo_reserva || '—',
      h.observaciones_entrevista || '—'
    ]);

    excel.addTable(ws, headers, rows, {
      sectionTitle: 'AGENDA CRONOLÓGICA DE ENTREVISTAS (GESTIÓN 2027)',
      columnWidths: [6, 16, 12, 16, 14, 28, 26, 14, 18, 16, 26, 16, 24, 14, 18, 16, 30]
    });

    excel.addFooter(ws);

    const fechaStr = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=Cronograma_Entrevistas_Hermanos_2027_${fechaStr}.xlsx`);
    await excel.write(res);
    res.end();
  }

  /**
   * 📊 BALANCE DE CUPOS ASEGURADOS (CONTINUIDAD REGULAR)
   * GET /api/reserva-cupo/admin/cupos-asegurados
   */
  static async obtenerBalanceCuposAsegurados(req, res) {
    try {
      const anioDestino = parseInt(req.query.anio_destino || '2027', 10);
      const balance = await ReservaCupo.obtenerBalanceCuposAsegurados({ anioDestino });
      res.json({
        success: true,
        data: balance
      });
    } catch (error) {
      console.error('Error al obtener balance de cupos asegurados:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener balance de cupos asegurados',
        error: error.message
      });
    }
  }

  /**
   * 📋 DETALLE DE ESTUDIANTES CON CUPO ASEGURADO
   * GET /api/reserva-cupo/admin/cupos-asegurados/estudiantes
   */
  static async obtenerEstudiantesCuposAsegurados(req, res) {
    try {
      const {
        grado_destino_id,
        turno_destino_id,
        estado_confirmacion,
        busqueda,
        limite,
        pagina
      } = req.query;

      const resultado = await ReservaCupo.obtenerEstudiantesCuposAsegurados({
        grado_destino_id: grado_destino_id ? parseInt(grado_destino_id, 10) : undefined,
        turno_id: turno_destino_id ? parseInt(turno_destino_id, 10) : undefined,
        estado_filtro: estado_confirmacion === 'confirmados' ? 'confirmada' : estado_confirmacion === 'pendientes' ? 'pendiente' : estado_confirmacion === 'no_continua' ? 'no_continua' : undefined,
        search: busqueda,
        limite: limite ? parseInt(limite, 10) : 100,
        pagina: pagina ? parseInt(pagina, 10) : 1,
        anioDestino: 2027
      });

      res.json({
        success: true,
        data: resultado
      });
    } catch (error) {
      console.error('Error al obtener estudiantes con cupo asegurado:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener estudiantes con cupo asegurado',
        error: error.message
      });
    }
  }

  /**
   * 📲 ENVIAR / REENVIAR CONFIRMACIÓN DE RESERVA POR WHATSAPP
   * POST /api/reserva-cupo/notificar-whatsapp/:codigo
   * Público
   */
  static async enviarConfirmacionWhatsApp(req, res) {
    try {
      const { codigo } = req.params;
      const { telefono } = req.body || {};

      let reserva = await ReservaCupo.obtenerPorCodigo(codigo);
      if (!reserva) {
        reserva = await ReservaCupoHermano.obtenerPorCodigo(codigo);
      }

      if (!reserva) {
        return res.status(404).json({
          success: false,
          message: 'No se encontró la reserva con el código especificado'
        });
      }

      const telDestino = telefono || reserva.tutor_telefono;
      if (!telDestino) {
        return res.status(400).json({
          success: false,
          message: 'La reserva no cuenta con un número de teléfono / WhatsApp registrado'
        });
      }

      const resultado = await whatsappService.notificarReservaCupoIndividual(reserva, telDestino);

      if (!resultado.success) {
        return res.status(500).json({
          success: false,
          message: resultado.error || 'No se pudo enviar el mensaje de WhatsApp. Verifique el número e intente de nuevo.'
        });
      }

      res.json({
        success: true,
        message: `Mensaje de confirmación enviado exitosamente vía WhatsApp a ${telDestino}`
      });

    } catch (error) {
      console.error('Error al enviar WhatsApp de reserva:', error);
      res.status(500).json({
        success: false,
        message: 'Error al enviar WhatsApp: ' + error.message
      });
    }
  }

  /**
   * 📲 ENVIAR WHATSAPP DESDE PANEL ADMINISTRATIVO
   * POST /api/reserva-cupo/admin/:id/enviar-whatsapp
   */
  static async enviarWhatsAppAdmin(req, res) {
    try {
      const { id } = req.params;
      const { tipo = 'regular', telefono } = req.body || {};

      let reserva = null;
      if (tipo === 'hermano') {
        reserva = await ReservaCupoHermano.obtenerPorId(id);
      } else {
        reserva = await ReservaCupo.obtenerPorId(id);
      }

      if (!reserva) {
        return res.status(404).json({
          success: false,
          message: 'Reserva no encontrada'
        });
      }

      const telDestino = telefono || reserva.tutor_telefono;
      if (!telDestino) {
        return res.status(400).json({
          success: false,
          message: 'No hay número de WhatsApp registrado para este registro'
        });
      }

      const resultado = await whatsappService.notificarReservaCupoIndividual(reserva, telDestino);

      if (!resultado.success) {
        return res.status(500).json({
          success: false,
          message: resultado.error || 'Error al enviar mensaje vía WhatsApp'
        });
      }

      res.json({
        success: true,
        message: `Mensaje oficial de confirmación enviado a ${telDestino}`
      });

    } catch (error) {
      console.error('Error al enviar WhatsApp desde admin:', error);
      res.status(500).json({
        success: false,
        message: 'Error al enviar WhatsApp: ' + error.message
      });
    }
  }

  /**
   * Genera el buffer binario del recibo PDF usando PDFDocument
   */
  static async generarBufferReciboPDF(reserva) {
    return new Promise(async (resolve, reject) => {
      try {
        const doc = new PDFDocument({
          size: 'LETTER',
          margins: { top: 25, bottom: 25, left: 35, right: 35 }
        });
        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        await ReservaCupoController.dibujarContenidoRecibo(doc, reserva);
        doc.end();
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * 📎 ENVIAR RECIBO OFICIAL EN PDF ADJUNTO VÍA WHATSAPP
   * POST /api/reserva-cupo/notificar-whatsapp/:codigo/documento
   */
  static async enviarDocumentoPDFWhatsApp(req, res) {
    try {
      const { codigo } = req.params;
      const { telefono } = req.body || {};

      let reserva = await ReservaCupo.obtenerPorCodigo(codigo);
      if (!reserva) {
        reserva = await ReservaCupoHermano.obtenerPorCodigo(codigo);
      }

      if (!reserva) {
        return res.status(404).json({
          success: false,
          message: 'No se encontró la reserva con el código especificado'
        });
      }

      const telDestino = telefono || reserva.tutor_telefono;
      if (!telDestino) {
        return res.status(400).json({
          success: false,
          message: 'No hay número de teléfono / WhatsApp registrado para enviar el comprobante'
        });
      }

      // 1. Generar el buffer del PDF oficial
      const pdfBuffer = await ReservaCupoController.generarBufferReciboPDF(reserva);
      const base64Pdf = pdfBuffer.toString('base64');
      const nombreEst = reserva.estudiante_nombre_completo ||
        `${reserva.estudiante_nombres || reserva.nombres || ''} ${reserva.estudiante_apellido_paterno || reserva.apellido_paterno || ''}`.trim() ||
        'Estudiante';
      const fileName = `Recibo_Reserva_${reserva.codigo_reserva}.pdf`;
      const caption = `📄 Recibo Oficial de Trámite de Cupo - ${nombreEst} (${reserva.codigo_reserva})`;

      // 2. Enviar como documento PDF vía Evolution API
      const resultado = await whatsappService.enviarDocumento({
        to: telDestino,
        documentUrlOrBase64: base64Pdf,
        fileName,
        caption
      });

      if (!resultado.success) {
        return res.status(500).json({
          success: false,
          message: resultado.error || 'No se pudo enviar el documento PDF por WhatsApp'
        });
      }

      res.json({
        success: true,
        message: `Comprobante PDF oficial enviado directamente a WhatsApp (${telDestino})`
      });

    } catch (error) {
      console.error('Error al enviar documento PDF por WhatsApp:', error);
      res.status(500).json({
        success: false,
        message: 'Error al enviar PDF por WhatsApp: ' + error.message
      });
    }
  }

  /**
   * 📲 RECORDATORIO DE CONTINUIDAD POR WHATSAPP (EVOLUTION API)
   * POST /api/reserva-cupo/admin/recordatorio-continuidad/whatsapp
   */
  static async enviarRecordatorioContinuidadWhatsApp(req, res) {
    try {
      const {
        estudiante_id,
        tutor_telefono,
        tutor_nombre,
        nombre_completo,
        ci,
        grado_destino_nombre,
        turno_destino_nombre,
        mensaje_personalizado,
        anio_destino = 2027
      } = req.body || {};

      let telDestino = tutor_telefono;
      let nomTutor = tutor_nombre;
      let nomEst = nombre_completo;
      let ciEst = ci;
      let gradoDest = grado_destino_nombre;
      let turnoDest = turno_destino_nombre;

      // Si falta algún dato y se tiene el estudiante_id, buscarlo en la BD
      if (estudiante_id && (!telDestino || !nomEst)) {
        const estQuery = `
          SELECT 
            e.id, 
            TRIM(CONCAT(e.nombres, ' ', e.apellido_paterno, ' ', COALESCE(e.apellido_materno, ''))) as nombre_completo,
            e.ci,
            COALESCE(pf.celular, pf.telefono, e.telefono) as telefono_tutor,
            TRIM(CONCAT(pf.nombres, ' ', pf.apellido_paterno)) as nombre_tutor
          FROM estudiante e
          LEFT JOIN estudiante_tutor et ON et.estudiante_id = e.id AND et.es_tutor_principal = true
          LEFT JOIN padre_familia pf ON et.padre_familia_id = pf.id
          WHERE e.id = $1
          LIMIT 1
        `;
        const estRes = await pool.query(estQuery, [estudiante_id]);
        if (estRes.rows.length > 0) {
          const row = estRes.rows[0];
          nomEst = nomEst || row.nombre_completo;
          ciEst = ciEst || row.ci;
          telDestino = telDestino || row.telefono_tutor;
          nomTutor = nomTutor || row.nombre_tutor;
        }
      }

      if (!telDestino) {
        return res.status(400).json({
          success: false,
          message: 'No hay número de WhatsApp registrado para este tutor/estudiante'
        });
      }

      const resultado = await whatsappService.notificarRecordatorioContinuidad({
        estudiante: {
          nombre_completo: nomEst,
          ci: ciEst,
          grado_destino_nombre: gradoDest,
          turno_destino_nombre: turnoDest,
          tutor_nombre: nomTutor,
          tutor_telefono: telDestino
        },
        telefonoDestino: telDestino,
        tutor_nombre: nomTutor,
        mensaje_personalizado,
        anio_destino
      });

      if (!resultado.success) {
        return res.status(500).json({
          success: false,
          message: resultado.error || 'No se pudo enviar el recordatorio vía WhatsApp (Evolution API)'
        });
      }

      res.json({
        success: true,
        message: `Recordatorio de cupo asegurado enviado exitosamente vía WhatsApp a ${telDestino}`
      });

    } catch (error) {
      console.error('Error al enviar recordatorio de continuidad vía WhatsApp:', error);
      res.status(500).json({
        success: false,
        message: 'Error al enviar recordatorio: ' + error.message
      });
    }
  }

  /**
   * 📲 RECORDATORIOS DE CONTINUIDAD MASIVOS POR WHATSAPP (EVOLUTION API)
   * POST /api/reserva-cupo/admin/recordatorio-continuidad/whatsapp-masivo
   */
  static async enviarRecordatorioContinuidadMasivoWhatsApp(req, res) {
    try {
      const { estudiantes = [], anio_destino = 2027 } = req.body || {};

      if (!Array.isArray(estudiantes) || estudiantes.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No se enviaron estudiantes para notificar'
        });
      }

      const conTelefono = estudiantes.filter(e => Boolean(e.tutor_telefono));
      if (conTelefono.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Ninguno de los estudiantes seleccionados cuenta con teléfono celular registrado'
        });
      }

      // Ejecutar mediante el motor de campaña con cola Anti-Baneo
      const resultado = await whatsappService.ejecutarCampanaMasivaContinuidad({
        estudiantes: conTelefono,
        anio_destino
      });

      res.json(resultado);

    } catch (error) {
      console.error('Error en envío masivo de recordatorios WhatsApp:', error);
      res.status(500).json({
        success: false,
        message: error.message || 'Error en envío masivo de recordatorios'
      });
    }
  }

  /**
   * 🚀 INICIAR CAMPAÑA MASIVA DE RECORDATORIOS ANTI-BANEO (COLEGIO COMPLETO O GRADO)
   * POST /api/reserva-cupo/admin/recordatorio-continuidad/campana-iniciar
   */
  static async iniciarCampanaRecordatoriosMasivos(req, res) {
    try {
      const {
        grado_destino_id,
        delay_min_seg = 7,
        delay_max_seg = 14,
        anio_destino = 2027
      } = req.body || {};

      // Consultar los estudiantes pendientes desde la base de datos
      const resultado = await ReservaCupo.obtenerEstudiantesCuposAsegurados({
        grado_destino_id: grado_destino_id && grado_destino_id !== 'todos' ? parseInt(grado_destino_id, 10) : undefined,
        estado_filtro: 'pendiente',
        anioDestino: anio_destino
      });

      const pendientes = resultado.estudiantes || [];
      const conTelefono = pendientes.filter(e => Boolean(e.tutor_telefono));

      if (conTelefono.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No se encontraron estudiantes pendientes con teléfono registrado para esta campaña.'
        });
      }

      const campanaRes = await whatsappService.ejecutarCampanaMasivaContinuidad({
        estudiantes: conTelefono,
        delayMinMs: Math.max(5000, parseInt(delay_min_seg, 10) * 1000),
        delayMaxMs: Math.max(8000, parseInt(delay_max_seg, 10) * 1000),
        anio_destino
      });

      res.json(campanaRes);
    } catch (error) {
      console.error('Error al iniciar campaña masiva de recordatorios:', error);
      res.status(500).json({
        success: false,
        message: error.message || 'Error al iniciar campaña masiva'
      });
    }
  }

  /**
   * 📊 CONSULTAR ESTADO EN TIEMPO REAL DE LA CAMPAÑA MASIVA
   * GET /api/reserva-cupo/admin/recordatorio-continuidad/campana-estado
   */
  static async obtenerEstadoCampanaWhatsApp(req, res) {
    try {
      const estado = whatsappService.obtenerEstadoCampana();
      res.json({
        success: true,
        data: estado
      });
    } catch (error) {
      console.error('Error al obtener estado de campaña:', error);
      res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }

  /**
   * 🛑 DETENER CAMPAÑA MASIVA EN CURSO
   * POST /api/reserva-cupo/admin/recordatorio-continuidad/campana-detener
   */
  static async detenerCampanaWhatsApp(req, res) {
    try {
      const resp = whatsappService.detenerCampana();
      res.json(resp);
    } catch (error) {
      console.error('Error al detener campaña:', error);
      res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }
}

export default ReservaCupoController;
