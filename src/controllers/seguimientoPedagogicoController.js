// controllers/seguimientoPedagogicoController.js
import {
  ObservacionPedagogica,
  AcuseReciboPadre,
  CategoriaObservacion
} from '../models/SeguimientoPedagogico.js';
import { pool } from '../db/pool.js';
import whatsappService from '../utils/whatsappService.js';
import ActividadLog from '../models/actividadLog.js';
import RequestInfo  from '../utils/requestInfo.js';

// =============================================
// OBSERVACIONES PEDAGÓGICAS (DOCENTE)
// =============================================
class ObservacionPedagogicaController {

  static async _verificarAccesoMatricula(req, matricula_id, observacion = null) {
    const rolesAdmin = new Set([
      'super_admin', 'admin', 'administrador',
      'director', 'direccion', 'secretaria'
    ]);
    const esAdmin = req.user?.roles?.some(r =>
      rolesAdmin.has(String(r.nombre || '').toLowerCase())
    );
    if (esAdmin) return { permitido: true };

    const docenteResult = await pool.query(
      `SELECT id FROM docente WHERE usuario_id = $1 AND activo = true AND deleted_at IS NULL`,
      [req.user.id]
    );
    const docente = docenteResult.rows[0];
    if (!docente) {
      return {
        permitido: false,
        message: 'El usuario autenticado no tiene perfil de docente activo ni rol administrativo'
      };
    }

    if (observacion && Number(observacion.docente_id) === Number(docente.id)) {
      return { permitido: true, docente_id: docente.id };
    }

    const tieneAcceso = await ObservacionPedagogica.verificarAccesoDocenteMatricula(
      docente.id,
      parseInt(matricula_id, 10)
    );
    if (!tieneAcceso) {
      return {
        permitido: false,
        message: 'No tienes acceso a este estudiante o no corresponde a tus cursos asignados'
      };
    }

    return { permitido: true, docente_id: docente.id };
  }

  // GET /api/seguimiento/observaciones
  static async listar(req, res) {
    try {
      const {
        page, limit,
        matricula_id, docente_id, asignacion_docente_id, periodo_academico_id,
        categoria_observacion_id, nivel_relevancia,
        visible_para_padre, fecha_inicio, fecha_fin
      } = req.query;

      const result = await ObservacionPedagogica.findAll({
        page:  parseInt(page)  || 1,
        limit: parseInt(limit) || 20,
        matricula_id:            matricula_id            ? parseInt(matricula_id)            : undefined,
        docente_id:              docente_id              ? parseInt(docente_id)              : undefined,
        asignacion_docente_id:   asignacion_docente_id   ? parseInt(asignacion_docente_id)   : undefined,
        periodo_academico_id:    periodo_academico_id    ? parseInt(periodo_academico_id)    : undefined,
        categoria_observacion_id:categoria_observacion_id? parseInt(categoria_observacion_id): undefined,
        nivel_relevancia,
        visible_para_padre:
          visible_para_padre !== undefined
            ? visible_para_padre === 'true'
            : undefined,
        fecha_inicio,
        fecha_fin
      });

      res.json({ success: true, data: result });
    } catch (error) {
      console.error('Error al listar observaciones:', error);
      res.status(500).json({
        success: false,
        message: 'Error al listar observaciones: ' + error.message
      });
    }
  }

  // GET /api/seguimiento/observaciones/:id
  static async obtenerPorId(req, res) {
    try {
      const observacion = await ObservacionPedagogica.findById(req.params.id);
      if (!observacion) {
        return res.status(404).json({ success: false, message: 'Observación no encontrada' });
      }

      const [historial, acuses] = await Promise.all([
        ObservacionPedagogica.getHistorial(req.params.id),
        AcuseReciboPadre.findByObservacion(req.params.id)
      ]);

      res.json({ success: true, data: { observacion, historial, acuses } });
    } catch (error) {
      console.error('Error al obtener observación:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener observación: ' + error.message
      });
    }
  }

  // POST /api/seguimiento/observaciones
  static async crear(req, res) {
    try {
      const {
        matricula_id, asignacion_docente_id, periodo_academico_id,
        categoria_observacion_id, nivel_relevancia, descripcion,
        fecha_ocurrencia, plantilla_id, visible_para_padre,
        notificar_whatsapp = false, padre_ids = null, mensaje_adicional_whatsapp = null
      } = req.body;

      // Validaciones básicas
      if (!matricula_id || !periodo_academico_id || !categoria_observacion_id || !descripcion) {
        return res.status(400).json({
          success: false,
          message: 'matricula_id, periodo_academico_id, categoria_observacion_id y descripcion son requeridos'
        });
      }

      // Obtener docente_id desde el usuario autenticado
      const docenteResult = await pool.query(
        `SELECT id FROM docente WHERE usuario_id = $1 AND activo = true AND deleted_at IS NULL`,
        [req.user.id]
      );

      if (!docenteResult.rows[0]) {
        return res.status(403).json({
          success: false,
          message: 'El usuario autenticado no tiene perfil de docente activo'
        });
      }

      const docente_id = docenteResult.rows[0].id;
      const debePublicar = Boolean(visible_para_padre || notificar_whatsapp);

      const observacion = await ObservacionPedagogica.create({
        docente_id,
        matricula_id,
        asignacion_docente_id: asignacion_docente_id || null,
        periodo_academico_id,
        categoria_observacion_id,
        nivel_relevancia:      nivel_relevancia || 'informativo',
        descripcion,
        fecha_ocurrencia:      fecha_ocurrencia || new Date().toISOString().split('T')[0],
        plantilla_id:          plantilla_id     || null,
        visible_para_padre:    debePublicar,
        publicado_por:         debePublicar ? req.user.id : null
      });

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id:     req.user.id,
        accion:         'crear',
        modulo:         'seguimiento_pedagogico',
        tabla_afectada: 'observacion_pedagogica',
        registro_id:    observacion.id,
        datos_nuevos:   observacion,
        ip_address:     reqInfo.ip,
        user_agent:     reqInfo.userAgent,
        resultado:      'exitoso',
        mensaje:        `Observación creada: ${observacion.codigo_observacion}`
      });

      let whatsapp = null;
      let mensajeRespuesta = 'Observación registrada exitosamente';

      if (notificar_whatsapp) {
        try {
          const obsEnriquecida = await ObservacionPedagogica.findById(observacion.id);
          whatsapp = await whatsappService.notificarObservacionPedagogica({
            observacion: obsEnriquecida || observacion,
            padre_ids,
            mensaje_adicional: mensaje_adicional_whatsapp
          });

          const estadoWa = whatsapp.enviados > 0
            ? (whatsapp.fallidos > 0 ? 'parcial' : 'enviado')
            : 'fallido';

          await ObservacionPedagogica.registrarHistorialWhatsApp({
            observacion_id: observacion.id,
            usuario_id: req.user.id,
            estado: estadoWa,
            comentario: whatsapp.message
          }).catch(err => console.warn('⚠️ Error al registrar historial WhatsApp:', err.message));

          if (whatsapp.success) {
            mensajeRespuesta = `Observación registrada y ${whatsapp.message.toLowerCase()}`;
          } else {
            mensajeRespuesta = `Observación registrada, pero no se pudo enviar por WhatsApp: ${whatsapp.message}`;
          }
        } catch (waErr) {
          console.error('Error al notificar observación por WhatsApp:', waErr);
          whatsapp = {
            success: false,
            total_destinatarios: 0,
            enviados: 0,
            fallidos: 0,
            resultados: [],
            message: waErr.message || 'Error al enviar notificación por WhatsApp'
          };
          mensajeRespuesta = 'Observación registrada, pero ocurrió un error al enviar por WhatsApp';
        }
      }

      res.status(201).json({
        success: true,
        message: mensajeRespuesta,
        data: whatsapp ? { observacion, whatsapp } : { observacion }
      });
    } catch (error) {
      console.error('Error al crear observación:', error);
      res.status(500).json({
        success: false,
        message: 'Error al crear observación: ' + error.message
      });
    }
  }

  // PATCH /api/seguimiento/observaciones/:id
  static async actualizar(req, res) {
    try {
      const { id } = req.params;
      const { categoria_observacion_id, nivel_relevancia, descripcion, fecha_ocurrencia } = req.body;

      const anterior = await ObservacionPedagogica.findById(id);
      if (!anterior) {
        return res.status(404).json({ success: false, message: 'Observación no encontrada' });
      }

      const observacion = await ObservacionPedagogica.update(id, {
        categoria_observacion_id, nivel_relevancia, descripcion, fecha_ocurrencia
      });

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id:      req.user.id,
        accion:          'actualizar',
        modulo:          'seguimiento_pedagogico',
        tabla_afectada:  'observacion_pedagogica',
        registro_id:     parseInt(id),
        datos_anteriores:{ descripcion: anterior.descripcion, nivel_relevancia: anterior.nivel_relevancia },
        datos_nuevos:    { descripcion: observacion.descripcion, nivel_relevancia: observacion.nivel_relevancia },
        ip_address:      reqInfo.ip,
        user_agent:      reqInfo.userAgent,
        resultado:       'exitoso',
        mensaje:         `Observación actualizada: ${anterior.codigo_observacion}`
      });

      res.json({
        success: true,
        message: 'Observación actualizada exitosamente',
        data: { observacion }
      });
    } catch (error) {
      console.error('Error al actualizar observación:', error);
      const status = error.message.includes('no encontrada') ? 404 : 500;
      res.status(status).json({ success: false, message: error.message });
    }
  }

  // PATCH /api/seguimiento/observaciones/:id/visibilidad
  // Publica o oculta la observación al padre
  static async cambiarVisibilidad(req, res) {
    try {
      const { id } = req.params;
      const { visible_para_padre } = req.body;

      if (visible_para_padre === undefined) {
        return res.status(400).json({
          success: false,
          message: 'visible_para_padre es requerido (true/false)'
        });
      }

      const anterior = await ObservacionPedagogica.findById(id);
      if (!anterior) {
        return res.status(404).json({ success: false, message: 'Observación no encontrada' });
      }

      const observacion = await ObservacionPedagogica.cambiarVisibilidad(id, {
        visible_para_padre,
        publicado_por: req.user.id
      });

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id:      req.user.id,
        accion:          'cambiar_visibilidad',
        modulo:          'seguimiento_pedagogico',
        tabla_afectada:  'observacion_pedagogica',
        registro_id:     parseInt(id),
        datos_anteriores:{ visible_para_padre: anterior.visible_para_padre },
        datos_nuevos:    { visible_para_padre: observacion.visible_para_padre },
        ip_address:      reqInfo.ip,
        user_agent:      reqInfo.userAgent,
        resultado:       'exitoso',
        mensaje:         `Observación ${observacion.codigo_observacion} → ${visible_para_padre ? 'publicada al padre' : 'ocultada'}`
      });

      res.json({
        success: true,
        message: visible_para_padre
          ? 'Observación publicada al padre de familia'
          : 'Observación ocultada',
        data: { observacion }
      });
    } catch (error) {
      console.error('Error al cambiar visibilidad:', error);
      const status = error.message.includes('no encontrada') ? 404 : 500;
      res.status(status).json({ success: false, message: error.message });
    }
  }

  // DELETE /api/seguimiento/observaciones/:id
  static async eliminar(req, res) {
    try {
      const observacion = await ObservacionPedagogica.softDelete(req.params.id);

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id:     req.user.id,
        accion:         'eliminar',
        modulo:         'seguimiento_pedagogico',
        tabla_afectada: 'observacion_pedagogica',
        registro_id:    parseInt(req.params.id),
        datos_anteriores: observacion,
        ip_address:     reqInfo.ip,
        user_agent:     reqInfo.userAgent,
        resultado:      'exitoso',
        mensaje:        `Observación eliminada: ${observacion.codigo_observacion}`
      });

      res.json({
        success: true,
        message: 'Observación eliminada exitosamente',
        data: { observacion }
      });
    } catch (error) {
      console.error('Error al eliminar observación:', error);
      const status = error.message.includes('no encontrada') ? 404 : 500;
      res.status(status).json({ success: false, message: error.message });
    }
  }

  // GET /api/seguimiento/observaciones/:id/historial
  static async obtenerHistorial(req, res) {
    try {
      const historial = await ObservacionPedagogica.getHistorial(req.params.id);
      res.json({ success: true, data: { historial } });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Error al obtener historial: ' + error.message
      });
    }
  }

  // GET /api/seguimiento/linea-tiempo
  // Query: ?matricula_id=X&periodo_academico_id=Y&categoria_id=Z&nivel_relevancia=W
  static async getLineaTiempo(req, res) {
    try {
      const {
        matricula_id, periodo_academico_id, categoria_id,
        nivel_relevancia, solo_visibles_padre
      } = req.query;

      if (!matricula_id) {
        return res.status(400).json({
          success: false,
          message: 'matricula_id es requerido'
        });
      }

      const observacionesRaw = await ObservacionPedagogica.getLineaTiempo({
        matricula_id:         parseInt(matricula_id),
        periodo_academico_id: periodo_academico_id ? parseInt(periodo_academico_id) : null,
        categoria_id:         categoria_id         ? parseInt(categoria_id)         : null,
        nivel_relevancia:      nivel_relevancia     || null,
        solo_visibles_padre:  solo_visibles_padre === 'true'
      });

      const resumenWa = await ObservacionPedagogica.getResumenWhatsAppPorObservaciones(
        observacionesRaw.map(o => o.observacion_id)
      );

      const observaciones = observacionesRaw.map(o => {
        const info = resumenWa[o.observacion_id];
        return {
          ...o,
          notificado_whatsapp: Boolean(info && info.total_envios_whatsapp > 0),
          total_envios_whatsapp: info?.total_envios_whatsapp ?? 0,
          ultimo_envio_whatsapp: info?.ultimo_envio_whatsapp ?? null
        };
      });

      res.json({ success: true, data: { observaciones, total: observaciones.length } });
    } catch (error) {
      console.error('Error al obtener línea de tiempo:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener línea de tiempo: ' + error.message
      });
    }
  }

  // GET /api/seguimiento/resumen-asignacion
  // Query: ?asignacion_docente_id=X&periodo_academico_id=Y
  static async getResumenPorAsignacion(req, res) {
    try {
      const { asignacion_docente_id, periodo_academico_id } = req.query;

      if (!asignacion_docente_id) {
        return res.status(400).json({
          success: false,
          message: 'asignacion_docente_id es requerido'
        });
      }

      const resumen = await ObservacionPedagogica.getResumenPorAsignacion({
        asignacion_docente_id: parseInt(asignacion_docente_id),
        periodo_academico_id:  periodo_academico_id ? parseInt(periodo_academico_id) : null
      });

      res.json({ success: true, data: { resumen, total: resumen.length } });
    } catch (error) {
      console.error('Error al obtener resumen:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener resumen: ' + error.message
      });
    }
  }

  // GET /seguimiento/matricula/:matricula_id/padres-whatsapp
  static async obtenerPadresWhatsApp(req, res) {
    try {
      const matriculaId = parseInt(req.params.matricula_id, 10);
      if (!Number.isInteger(matriculaId) || matriculaId <= 0) {
        return res.status(400).json({
          success: false,
          message: 'matricula_id inválido'
        });
      }

      const acceso = await ObservacionPedagogicaController._verificarAccesoMatricula(req, matriculaId);
      if (!acceso.permitido) {
        return res.status(403).json({
          success: false,
          message: acceso.message
        });
      }

      const padres = await whatsappService.obtenerPadresWhatsAppPorMatricula(matriculaId);
      res.json({ success: true, data: { padres } });
    } catch (error) {
      console.error('Error al obtener padres para WhatsApp:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener tutores del estudiante: ' + error.message
      });
    }
  }

  // POST /seguimiento/observaciones/:id/notificar-whatsapp
  static async notificarWhatsApp(req, res) {
    try {
      const obsId = parseInt(req.params.id, 10);
      if (!Number.isInteger(obsId) || obsId <= 0) {
        return res.status(400).json({
          success: false,
          message: 'ID de observación inválido'
        });
      }

      const { padre_ids = null, mensaje_adicional = null, publicar_para_padre = false } = req.body || {};

      const observacion = await ObservacionPedagogica.findById(obsId);
      if (!observacion || !observacion.activo) {
        return res.status(404).json({
          success: false,
          message: 'Observación no encontrada'
        });
      }

      const acceso = await ObservacionPedagogicaController._verificarAccesoMatricula(
        req,
        observacion.matricula_id,
        observacion
      );
      if (!acceso.permitido) {
        return res.status(403).json({
          success: false,
          message: acceso.message
        });
      }

      if (publicar_para_padre === true && !observacion.visible_para_padre) {
        await ObservacionPedagogica.cambiarVisibilidad(obsId, {
          visible_para_padre: true,
          publicado_por: req.user.id
        });
        observacion.visible_para_padre = true;
      }

      const resultado = await whatsappService.notificarObservacionPedagogica({
        observacion,
        padre_ids,
        mensaje_adicional
      });

      const estadoWa = resultado.enviados > 0
        ? (resultado.fallidos > 0 ? 'parcial' : 'enviado')
        : 'fallido';

      await ObservacionPedagogica.registrarHistorialWhatsApp({
        observacion_id: obsId,
        usuario_id: req.user.id,
        estado: estadoWa,
        comentario: resultado.message
      }).catch(err => console.warn('⚠️ Error al registrar historial WhatsApp:', err.message));

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id:     req.user.id,
        accion:         'notificar_whatsapp',
        modulo:         'seguimiento_pedagogico',
        tabla_afectada: 'observacion_pedagogica',
        registro_id:    obsId,
        datos_nuevos: {
          codigo_observacion: observacion.codigo_observacion,
          enviados: resultado.enviados,
          fallidos: resultado.fallidos,
          total_destinatarios: resultado.total_destinatarios,
          visible_para_padre: observacion.visible_para_padre
        },
        ip_address: reqInfo.ip,
        user_agent: reqInfo.userAgent,
        resultado:  resultado.success ? 'exitoso' : 'fallido',
        mensaje:    `WhatsApp ${observacion.codigo_observacion}: ${resultado.message}`
      }).catch(err => console.warn('⚠️ Error al registrar ActividadLog:', err.message));

      if (resultado.total_destinatarios === 0) {
        return res.status(400).json({
          success: false,
          message: resultado.message,
          data: { ...resultado, visible_para_padre: observacion.visible_para_padre }
        });
      }

      if (resultado.enviados === 0) {
        return res.status(502).json({
          success: false,
          message: resultado.message,
          data: { ...resultado, visible_para_padre: observacion.visible_para_padre }
        });
      }

      res.json({
        success: true,
        message: resultado.message,
        data: { ...resultado, visible_para_padre: observacion.visible_para_padre }
      });
    } catch (error) {
      console.error('Error al notificar observación por WhatsApp:', error);
      res.status(500).json({
        success: false,
        message: 'Error al enviar notificación por WhatsApp: ' + error.message
      });
    }
  }
}

// =============================================
// ACUSE DE RECIBO (PADRE DE FAMILIA)
// =============================================
class AcuseReciboController {

  // POST /api/seguimiento/acuse
  static async registrar(req, res) {
    try {
      const { observacion_pedagogica_id, padre_familia_id, comentario_padre } = req.body;

      if (!observacion_pedagogica_id || !padre_familia_id) {
        return res.status(400).json({
          success: false,
          message: 'observacion_pedagogica_id y padre_familia_id son requeridos'
        });
      }

      const acuse = await AcuseReciboPadre.create({
        observacion_pedagogica_id,
        padre_familia_id,
        comentario_padre: comentario_padre || null
      });

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id:     req.user.id,
        accion:         'acusar_recibo',
        modulo:         'seguimiento_pedagogico',
        tabla_afectada: 'acuse_recibo_padre',
        registro_id:    acuse.id,
        datos_nuevos:   acuse,
        ip_address:     reqInfo.ip,
        user_agent:     reqInfo.userAgent,
        resultado:      'exitoso',
        mensaje:        `Acuse de recibo registrado: observación ${observacion_pedagogica_id}`
      });

      res.status(201).json({
        success: true,
        message: 'Acuse de recibo registrado exitosamente',
        data: { acuse }
      });
    } catch (error) {
      console.error('Error al registrar acuse:', error);
      const status = error.message.includes('no encontrada') ? 404 : 500;
      res.status(status).json({ success: false, message: error.message });
    }
  }

  // GET /api/seguimiento/padre/resumen
  // Query: ?padre_familia_id=X&periodo_academico_id=Y
  static async getResumenPadre(req, res) {
    try {
      const { padre_familia_id, periodo_academico_id } = req.query;

      if (!padre_familia_id) {
        return res.status(400).json({
          success: false,
          message: 'padre_familia_id es requerido'
        });
      }

      const resumen = await AcuseReciboPadre.getResumenPadre({
        padre_familia_id:     parseInt(padre_familia_id),
        periodo_academico_id: periodo_academico_id ? parseInt(periodo_academico_id) : null
      });

      res.json({ success: true, data: { resumen } });
    } catch (error) {
      console.error('Error al obtener resumen del padre:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener resumen: ' + error.message
      });
    }
  }

  // GET /api/seguimiento/padre/observaciones-hijo
  // Query: ?matricula_id=X&padre_familia_id=Y&periodo_academico_id=Z
  static async getObservacionesHijo(req, res) {
    try {
      const { matricula_id, padre_familia_id, periodo_academico_id } = req.query;

      if (!matricula_id || !padre_familia_id) {
        return res.status(400).json({
          success: false,
          message: 'matricula_id y padre_familia_id son requeridos'
        });
      }

      const observaciones = await AcuseReciboPadre.getObservacionesHijo({
        matricula_id:         parseInt(matricula_id),
        padre_familia_id:     parseInt(padre_familia_id),
        periodo_academico_id: periodo_academico_id ? parseInt(periodo_academico_id) : null
      });

      const no_leidas = observaciones.filter(o => !o.ya_leido).length;

      res.json({
        success: true,
        data: {
          observaciones,
          total:     observaciones.length,
          no_leidas
        }
      });
    } catch (error) {
      console.error('Error al obtener observaciones del hijo:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener observaciones: ' + error.message
      });
    }
  }
}

// =============================================
// CATEGORÍAS Y PLANTILLAS
// =============================================
class CategoriaObservacionController {

  // GET /api/seguimiento/categorias
  static async listar(req, res) {
    try {
      const categorias = await CategoriaObservacion.findAll();
      res.json({ success: true, data: { categorias } });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Error al obtener categorías: ' + error.message
      });
    }
  }

  // GET /api/seguimiento/plantillas
  // Query: ?categoria_id=X (opcional, si no se pasa devuelve todas)
  static async listarPlantillas(req, res) {
    try {
      const { categoria_id } = req.query;

      const plantillas = categoria_id
        ? await CategoriaObservacion.getPlantillas(parseInt(categoria_id))
        : await CategoriaObservacion.getAllPlantillas();

      res.json({ success: true, data: { plantillas } });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Error al obtener plantillas: ' + error.message
      });
    }
  }
}

export {
  ObservacionPedagogicaController,
  AcuseReciboController,
  CategoriaObservacionController
};