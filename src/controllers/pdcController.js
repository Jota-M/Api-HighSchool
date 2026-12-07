// controllers/pdcController.js
import { pool } from '../db/pool.js';
import Pdc from '../models/Pdc.js';
import ActividadLog from '../models/actividadLog.js';
import {
  crearPdcSchema,
  actualizarContenidoSchema,
  actualizarMetaSchema,
  regenerarPdcSchema,
  estadoPdcSchema,
} from '../schemas/pdcSchemas.js';
import { generarPDC, regenerarPDC } from '../services/pdcAiService.js';
import { exportarPdcDocx, exportarPdcPdf } from '../services/pdcExportService.js';

async function resolveDocente(req, res) {
  const usuarioId = req.user?.id;
  if (!usuarioId) {
    res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    return null;
  }
  const docente = await Pdc.findDocenteByUsuarioId(usuarioId);
  if (!docente) {
    res.status(403).json({
      success: false,
      message: 'Solo usuarios con perfil de docente pueden acceder a PDC',
    });
    return null;
  }
  return docente;
}

async function logActividad(req, { accion, registro_id, datos_anteriores = null, datos_nuevos = null, mensaje }) {
  try {
    await ActividadLog.create({
      usuario_id: req.user?.id,
      accion,
      modulo: 'pdc',
      tabla_afectada: 'pdc',
      registro_id,
      datos_anteriores,
      datos_nuevos,
      ip_address: req.ip,
      user_agent: req.get('user-agent'),
      resultado: 'exitoso',
      mensaje,
    });
  } catch (err) {
    console.warn('[PDC] No se pudo registrar actividad_log:', err.message);
  }
}

export class PdcController {
  static async obtenerCuota(req, res) {
    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;
      const cuota = await Pdc.getCuotaMensual(docente.id);
      return res.json({ success: true, data: cuota });
    } catch (err) {
      console.error('[PDC] Error en obtenerCuota:', err);
      return res.status(500).json({ success: false, message: 'Error al consultar cuota' });
    }
  }

  static async obtenerOpciones(req, res) {
    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;
      const opciones = await Pdc.getOpcionesDocente(docente.id);
      return res.json({ success: true, data: { opciones } });
    } catch (err) {
      console.error('[PDC] Error en obtenerOpciones:', err);
      return res.status(500).json({ success: false, message: 'Error al obtener opciones del docente' });
    }
  }

  static async siguienteNumero(req, res) {
    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;
      const { periodo_academico_id, grado_materia_id, trimestre } = req.query;
      if (!periodo_academico_id || !grado_materia_id || !trimestre) {
        return res.status(400).json({
          success: false,
          message: 'Faltan parámetros periodo_academico_id, grado_materia_id o trimestre',
        });
      }
      const siguiente = await Pdc.getNextNumero(
        docente.id,
        Number(periodo_academico_id),
        Number(grado_materia_id),
        Number(trimestre)
      );
      return res.json({ success: true, data: { siguiente } });
    } catch (err) {
      console.error('[PDC] Error en siguienteNumero:', err);
      return res.status(500).json({ success: false, message: 'Error al calcular siguiente número' });
    }
  }

  static async listar(req, res) {
    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;
      const result = await Pdc.findAllByDocente(docente.id, req.query);
      return res.json({ success: true, data: result });
    } catch (err) {
      console.error('[PDC] Error en listar:', err);
      return res.status(500).json({ success: false, message: 'Error al listar PDC' });
    }
  }

  static async obtenerPorId(req, res) {
    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;
      const pdc = await Pdc.findByIdAndDocente(Number(req.params.id), docente.id);
      if (!pdc) {
        return res.status(404).json({ success: false, message: 'PDC no encontrado' });
      }
      return res.json({ success: true, data: { pdc } });
    } catch (err) {
      console.error('[PDC] Error en obtenerPorId:', err);
      return res.status(500).json({ success: false, message: 'Error al obtener PDC' });
    }
  }

  static async crear(req, res) {
    const parsed = crearPdcSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || 'Datos inválidos',
        errors: parsed.error.issues,
      });
    }

    const docente = await resolveDocente(req, res);
    if (!docente) return;

    const input = parsed.data;
    const asignacion = await Pdc.verificarAsignacion(
      docente.id,
      input.grado_materia_id,
      input.periodo_academico_id
    );
    if (!asignacion) {
      return res.status(403).json({
        success: false,
        message: 'No tienes una asignación activa para ese curso, materia y periodo',
      });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [docente.id]);

      const cuota = await Pdc.getCuotaMensual(docente.id, client);
      if (cuota.restantes <= 0) {
        await client.query('ROLLBACK');
        return res.status(429).json({
          success: false,
          message: `Has alcanzado tu cuota mensual de ${cuota.limite} generaciones. Se reinicia el ${cuota.reinicia_el}.`,
          data: { cuota },
        });
      }

      const aiRes = await generarPDC({
        ...input,
        grado: asignacion.grado_nombre,
        materia: asignacion.materia_nombre,
      });

      const pdc = await Pdc.create(
        {
          docente_id: docente.id,
          periodo_academico_id: input.periodo_academico_id,
          grado_materia_id: input.grado_materia_id,
          nivel: asignacion.nivel_nombre?.toUpperCase().includes('INICIAL')
            ? 'INICIAL'
            : asignacion.nivel_nombre?.toUpperCase().includes('PRIMARIA')
              ? 'PRIMARIA'
              : 'SECUNDARIA',
          numero: input.numero,
          trimestre: input.trimestre,
          fecha_inicio: input.fecha_inicio,
          fecha_fin: input.fecha_fin,
          semanas: input.semanas,
          contenidos_input: input.contenidos,
          prompt_adicional: input.prompt_adicional || null,
          con_adaptaciones_generales: input.adaptaciones_generales,
          con_adaptaciones_significativas: input.adaptaciones_significativas,
          contenido: aiRes.contenido,
        },
        client
      );

      await Pdc.registrarUsoIA(
        {
          docente_id: docente.id,
          pdc_id: pdc.id,
          tipo: 'GENERAR',
          alcance: 'TODO',
          restriccion: input.prompt_adicional || null,
          tokens_entrada: aiRes.tokens_entrada,
          tokens_salida: aiRes.tokens_salida,
          exitoso: true,
        },
        client
      );

      await client.query('COMMIT');

      await logActividad(req, {
        accion: 'CREAR_PDC',
        registro_id: pdc.id,
        datos_nuevos: { numero: pdc.numero, trimestre: pdc.trimestre, semanas: pdc.semanas },
        mensaje: `Creó PDC N.º ${pdc.numero} (${asignacion.grado_nombre} - ${asignacion.materia_nombre})`,
      });

      return res.status(201).json({ success: true, data: { pdc } });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});

      if (err.code === '23505') {
        return res.status(409).json({
          success: false,
          message: `Ya existe un PDC N.º ${input.numero} activo para este curso, materia y trimestre.`,
        });
      }

      if (err.status === 502 || err.status === 504) {
        await Pdc.registrarUsoIA({
          docente_id: docente.id,
          tipo: 'GENERAR',
          alcance: 'TODO',
          restriccion: input.prompt_adicional || null,
          exitoso: false,
          error: err.message,
        }).catch(() => {});

        return res.status(err.status).json({
          success: false,
          message: err.message,
        });
      }

      console.error('[PDC] Error en crear:', err);
      return res.status(500).json({ success: false, message: 'Error interno al generar PDC' });
    } finally {
      client.release();
    }
  }

  static async actualizarContenido(req, res) {
    const parsed = actualizarContenidoSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || 'Contenido inválido',
        errors: parsed.error.issues,
      });
    }

    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;

      const result = await Pdc.updateContenido(
        Number(req.params.id),
        docente.id,
        parsed.data.contenido,
        parsed.data.version
      );

      if (result.status === 'NOT_FOUND') {
        return res.status(404).json({ success: false, message: 'PDC no encontrado' });
      }
      if (result.status === 'LOCKED') {
        return res.status(423).json({
          success: false,
          message: 'El PDC está finalizado. Reábrelo para editar.',
        });
      }
      if (result.status === 'CONFLICT') {
        return res.status(409).json({
          success: false,
          message: 'El PDC fue modificado en otra pestaña o sesión.',
          data: { versionActual: result.currentVersion },
        });
      }

      return res.json({
        success: true,
        data: { version: result.version, actualizado_en: result.actualizado_en },
      });
    } catch (err) {
      console.error('[PDC] Error en actualizarContenido:', err);
      return res.status(500).json({ success: false, message: 'Error al guardar PDC' });
    }
  }

  static async actualizarMeta(req, res) {
    const parsed = actualizarMetaSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || 'Metadatos inválidos',
      });
    }

    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;

      const result = await Pdc.updateMeta(Number(req.params.id), docente.id, parsed.data);
      if (result.status === 'NOT_FOUND') {
        return res.status(404).json({ success: false, message: 'PDC no encontrado' });
      }
      if (result.status === 'LOCKED') {
        return res.status(423).json({ success: false, message: 'El PDC está finalizado.' });
      }
      return res.json({ success: true, data: { pdc: result.pdc } });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({
          success: false,
          message: 'Ya existe otro PDC con ese número en el mismo trimestre y materia.',
        });
      }
      console.error('[PDC] Error en actualizarMeta:', err);
      return res.status(500).json({ success: false, message: 'Error al actualizar metadatos' });
    }
  }

  static async regenerar(req, res) {
    const parsed = regenerarPdcSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || 'Parámetros de regeneración inválidos',
      });
    }

    const docente = await resolveDocente(req, res);
    if (!docente) return;

    const pdcId = Number(req.params.id);
    const { alcance, indice_semana, restriccion } = parsed.data;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [docente.id]);

      const pdc = await Pdc.findByIdAndDocente(pdcId, docente.id, client);
      if (!pdc) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'PDC no encontrado' });
      }
      if (pdc.estado === 'FINALIZADO') {
        await client.query('ROLLBACK');
        return res.status(423).json({ success: false, message: 'El PDC está finalizado. Reábrelo para regenerar.' });
      }
      if (alcance === 'SEMANA' && (indice_semana < 0 || indice_semana >= pdc.contenido.bloques.length)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Índice de semana inválido' });
      }

      const cuota = await Pdc.getCuotaMensual(docente.id, client);
      if (cuota.restantes <= 0) {
        await client.query('ROLLBACK');
        return res.status(429).json({
          success: false,
          message: `Has alcanzado tu cuota mensual de ${cuota.limite} generaciones. Se reinicia el ${cuota.reinicia_el}.`,
          data: { cuota },
        });
      }

      const aiRes = await regenerarPDC(pdc, alcance, indice_semana, restriccion);
      const updated = await Pdc.saveRegenerado(pdcId, docente.id, aiRes.contenido, client);

      await Pdc.registrarUsoIA(
        {
          docente_id: docente.id,
          pdc_id: pdcId,
          tipo: 'REGENERAR',
          alcance,
          restriccion: restriccion || null,
          tokens_entrada: aiRes.tokens_entrada,
          tokens_salida: aiRes.tokens_salida,
          exitoso: true,
        },
        client
      );

      await client.query('COMMIT');

      await logActividad(req, {
        accion: 'REGENERAR_PDC',
        registro_id: pdcId,
        datos_nuevos: { alcance, indice_semana, restriccion },
        mensaje: `Regeneró PDC N.º ${pdc.numero} (${alcance})`,
      });

      return res.json({ success: true, data: { pdc: updated } });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});

      if (err.status === 502 || err.status === 504) {
        await Pdc.registrarUsoIA({
          docente_id: docente.id,
          pdc_id: pdcId,
          tipo: 'REGENERAR',
          alcance,
          restriccion: restriccion || null,
          exitoso: false,
          error: err.message,
        }).catch(() => {});

        return res.status(err.status).json({ success: false, message: err.message });
      }

      console.error('[PDC] Error en regenerar:', err);
      return res.status(500).json({ success: false, message: 'Error interno al regenerar PDC' });
    } finally {
      client.release();
    }
  }

  static async deshacer(req, res) {
    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;

      const result = await Pdc.deshacer(Number(req.params.id), docente.id);
      if (result.status === 'NOT_FOUND') {
        return res.status(404).json({ success: false, message: 'PDC no encontrado' });
      }
      if (result.status === 'LOCKED') {
        return res.status(423).json({ success: false, message: 'El PDC está finalizado.' });
      }
      if (result.status === 'NO_HISTORY') {
        return res.status(400).json({ success: false, message: 'No hay cambios previos para deshacer' });
      }
      return res.json({ success: true, data: { pdc: result.pdc } });
    } catch (err) {
      console.error('[PDC] Error en deshacer:', err);
      return res.status(500).json({ success: false, message: 'Error al deshacer' });
    }
  }

  static async duplicar(req, res) {
    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;

      const copia = await Pdc.duplicar(Number(req.params.id), docente.id);
      if (!copia) {
        return res.status(404).json({ success: false, message: 'PDC no encontrado' });
      }
      return res.status(201).json({ success: true, data: { pdc: copia } });
    } catch (err) {
      console.error('[PDC] Error en duplicar:', err);
      return res.status(500).json({ success: false, message: 'Error al duplicar PDC' });
    }
  }

  static async cambiarEstado(req, res) {
    const parsed = estadoPdcSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ success: false, message: 'Estado inválido' });
    }

    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;

      const pdc = await Pdc.updateEstado(Number(req.params.id), docente.id, parsed.data.estado);
      if (!pdc) {
        return res.status(404).json({ success: false, message: 'PDC no encontrado' });
      }
      return res.json({ success: true, data: { pdc } });
    } catch (err) {
      console.error('[PDC] Error en cambiarEstado:', err);
      return res.status(500).json({ success: false, message: 'Error al cambiar estado' });
    }
  }

  static async eliminar(req, res) {
    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;

      const id = Number(req.params.id);
      const ok = await Pdc.softDelete(id, docente.id);
      if (!ok) {
        return res.status(404).json({ success: false, message: 'PDC no encontrado' });
      }

      await logActividad(req, {
        accion: 'ELIMINAR_PDC',
        registro_id: id,
        mensaje: `Eliminó PDC #${id}`,
      });

      return res.json({ success: true, message: 'PDC eliminado correctamente' });
    } catch (err) {
      console.error('[PDC] Error en eliminar:', err);
      return res.status(500).json({ success: false, message: 'Error al eliminar PDC' });
    }
  }

  static async exportar(req, res) {
    try {
      const docente = await resolveDocente(req, res);
      if (!docente) return;

      const formato = String(req.query.formato || 'pdf').toLowerCase();
      if (formato !== 'pdf' && formato !== 'docx') {
        return res.status(400).json({ success: false, message: 'Formato inválido (usa pdf o docx)' });
      }

      const id = Number(req.params.id);
      const pdc = await Pdc.findByIdAndDocente(id, docente.id);
      if (!pdc) {
        return res.status(404).json({ success: false, message: 'PDC no encontrado' });
      }

      const slug = `PDC-${pdc.numero}-${pdc.grado_nombre}-${pdc.materia_nombre}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_');

      if (formato === 'pdf') {
        const buffer = await exportarPdcPdf(pdc);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${slug}.pdf"`);
        await logActividad(req, {
          accion: 'EXPORTAR_PDC',
          registro_id: id,
          datos_nuevos: { formato: 'pdf' },
          mensaje: `Exportó PDC N.º ${pdc.numero} a PDF`,
        });
        return res.send(buffer);
      }

      const buffer = await exportarPdcDocx(pdc);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${slug}.docx"`);
      await logActividad(req, {
        accion: 'EXPORTAR_PDC',
        registro_id: id,
        datos_nuevos: { formato: 'docx' },
        mensaje: `Exportó PDC N.º ${pdc.numero} a DOCX`,
      });
      return res.send(buffer);
    } catch (err) {
      console.error('[PDC] Error en exportar:', err);
      return res.status(500).json({ success: false, message: 'Error al exportar PDC' });
    }
  }
}

export default PdcController;
