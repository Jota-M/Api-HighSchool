// services/cursoVacacionalService.js
import { pool } from '../db/pool.js';
import { PeriodoVacacional, CursoVacacional, PagoVacacional, InscripcionVacacional } from '../models/CursoVacacional.js';
import { inhabilitarQR } from './sipService.js';
import whatsappService from '../utils/whatsappService.js';
import InscripcionVacacionalPDFController from '../controllers/inscripcionVacacionalPDFController.js';

function normalizarDias(diasSemana) {
  if (!diasSemana) return [];
  return diasSemana
    .split(',')
    .map((d) =>
      d
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
    )
    .filter(Boolean);
}

function haySolapamientoHorario(cursoA, cursoB) {
  const diasA = normalizarDias(cursoA?.dias_semana);
  const diasB = normalizarDias(cursoB?.dias_semana);

  if (diasA.length === 0 || diasB.length === 0) return null;

  const diasComunes = diasA.filter((dia) => diasB.includes(dia));
  if (diasComunes.length === 0) return null;

  if (cursoA.fecha_inicio && cursoA.fecha_fin && cursoB.fecha_inicio && cursoB.fecha_fin) {
    const iniA = new Date(cursoA.fecha_inicio);
    const finA = new Date(cursoA.fecha_fin);
    const iniB = new Date(cursoB.fecha_inicio);
    const finB = new Date(cursoB.fecha_fin);
    if (finA < iniB || finB < iniA) return null;
  }

  const inicioA = cursoA.hora_inicio?.toString().slice(0, 5);
  const finA = cursoA.hora_fin?.toString().slice(0, 5);
  const inicioB = cursoB.hora_inicio?.toString().slice(0, 5);
  const finB = cursoB.hora_fin?.toString().slice(0, 5);

  if (!inicioA || !finA || !inicioB || !finB) return null;

  if (inicioA < finB && finA > inicioB) {
    return { dias_comunes: diasComunes };
  }

  return null;
}

function normalizarMonto(valor) {
  const numero = Number(valor);
  return Number.isFinite(numero) ? Number(numero.toFixed(2)) : null;
}

class CursoVacacionalService {
  /**
   * Validar que el periodo esté activo y permita inscripciones
   */
  static async validarPeriodoActivo(periodo_id) {
    const periodo = await PeriodoVacacional.findById(periodo_id);
    
    if (!periodo) {
      return {
        valido: false,
        mensaje: 'Periodo no encontrado'
      };
    }

    if (!periodo.activo) {
      return {
        valido: false,
        mensaje: 'El periodo no está activo'
      };
    }

    if (!periodo.permite_inscripciones) {
      return {
        valido: false,
        mensaje: 'El periodo no permite inscripciones'
      };
    }

    const hoy = new Date();
    const fechaInicio = new Date(periodo.fecha_inicio_inscripciones);
    const fechaFin = new Date(periodo.fecha_fin_inscripciones);
    fechaFin.setHours(23, 59, 59, 999);

    if (hoy < fechaInicio) {
      return {
        valido: false,
        mensaje: 'Las inscripciones aún no han iniciado'
      };
    }

    if (hoy > fechaFin) {
      return {
        valido: false,
        mensaje: 'El periodo de inscripciones ha finalizado'
      };
    }

    return {
      valido: true,
      periodo
    };
  }

  /**
   * Validar disponibilidad de cupos en un curso
   */
  static async validarDisponibilidadCupos(curso_id) {
    const curso = await CursoVacacional.findById(curso_id);
    
    if (!curso) {
      return {
        disponible: false,
        mensaje: 'Curso no encontrado'
      };
    }

    if (!curso.activo) {
      return {
        disponible: false,
        mensaje: 'El curso no está activo'
      };
    }

    const disponibilidad = await CursoVacacional.checkDisponibilidad(curso_id);

    if (!disponibilidad.disponible) {
      return {
        disponible: false,
        mensaje: 'El curso no tiene cupos disponibles',
        cupos_totales: disponibilidad.cupos_totales,
        cupos_ocupados: disponibilidad.cupos_ocupados
      };
    }

    return {
      disponible: true,
      curso,
      cupos_disponibles: disponibilidad.cupos_disponibles
    };
  }

  /**
   * Verificar si un estudiante ya está inscrito en un curso
   */
  static async verificarInscripcionDuplicada(curso_id, ci) {
    if (!ci) return { duplicada: false };

    const query = `
      SELECT id, codigo_inscripcion, estado
      FROM inscripcion_vacacional
      WHERE curso_vacacional_id = $1 
        AND ci = $2 
        AND estado NOT IN ('rechazado', 'retirado', 'expirado')
        AND deleted_at IS NULL
    `;

    const result = await pool.query(query, [curso_id, ci]);

    if (result.rows.length > 0) {
      return {
        duplicada: true,
        inscripcion_existente: result.rows[0]
      };
    }

    return { duplicada: false };
  }

  /**
   * Calcular estadísticas completas de un periodo
   */
  static async calcularEstadisticasPeriodo(periodo_id) {
    return InscripcionVacacional.getEstadisticas(periodo_id);
  }

  /**
   * Obtener cursos más populares de un periodo
   */
  static async obtenerCursosPopulares(periodo_id, limit = 5) {
    const query = `
      SELECT 
        cv.id,
        cv.nombre,
        cv.codigo,
        cv.cupos_totales,
        cv.cupos_ocupados,
        cv.cupos_disponibles,
        cv.costo,
        COUNT(iv.id) as total_inscripciones,
        ROUND((cv.cupos_ocupados::numeric / cv.cupos_totales::numeric) * 100, 2) as porcentaje_ocupacion
      FROM curso_vacacional cv
      LEFT JOIN inscripcion_vacacional iv ON cv.id = iv.curso_vacacional_id 
        AND iv.deleted_at IS NULL
      WHERE cv.periodo_vacacional_id = $1 AND cv.deleted_at IS NULL
      GROUP BY cv.id
      ORDER BY cv.cupos_ocupados DESC, total_inscripciones DESC
      LIMIT $2
    `;

    const result = await pool.query(query, [periodo_id, limit]);
    return result.rows;
  }

  /**
   * Obtener ingresos por curso
   */
  static async obtenerIngresosPorCurso(periodo_id) {
    const query = `
      SELECT 
        cv.id,
        cv.nombre,
        cv.codigo,
        COUNT(iv.id) as total_inscripciones,
        COUNT(CASE WHEN iv.pago_verificado = true THEN 1 END) as pagos_verificados,
        COALESCE(SUM(DISTINCT pg.monto_pagado), 0) as total_ingresos,
        COALESCE(SUM(DISTINCT CASE WHEN iv.pago_verificado = true THEN pg.monto_pagado ELSE 0 END), 0) as ingresos_verificados
      FROM curso_vacacional cv
      LEFT JOIN inscripcion_vacacional iv ON cv.id = iv.curso_vacacional_id 
        AND iv.deleted_at IS NULL
      LEFT JOIN pago_vacacional pg ON pg.codigo_grupo = iv.codigo_grupo
        AND pg.anulado = false
        AND (pg.metodo_pago = 'efectivo' OR (pg.metodo_pago = 'qr' AND pg.qr_estado = 'pagado'))
      WHERE cv.periodo_vacacional_id = $1 AND cv.deleted_at IS NULL
      GROUP BY cv.id
      ORDER BY total_ingresos DESC
    `;

    const result = await pool.query(query, [periodo_id]);
    return result.rows;
  }

  /**
   * Validar datos de inscripción
   */
  static validarDatosInscripcion(datos) {
    const errores = [];

    // Validar datos del estudiante
    if (!datos.nombres || datos.nombres.trim().length < 2) {
      errores.push('El nombre del estudiante es requerido (mínimo 2 caracteres)');
    }

    if (!datos.apellido_paterno || datos.apellido_paterno.trim().length < 2) {
      errores.push('El apellido paterno es requerido (mínimo 2 caracteres)');
    }

    if (!datos.fecha_nacimiento) {
      errores.push('La fecha de nacimiento es requerida');
    } else {
      const fechaNac = new Date(datos.fecha_nacimiento);
      const hoy = new Date();
      const edad = Math.floor((hoy - fechaNac) / (365.25 * 24 * 60 * 60 * 1000));
      
      if (edad < 3 || edad > 18) {
        errores.push('La edad del estudiante debe estar entre 3 y 18 años');
      }
    }

    if (datos.ci && (datos.ci.length < 5 || datos.ci.length > 15)) {
      errores.push('El CI debe tener entre 5 y 15 caracteres');
    }

    if (datos.telefono && datos.telefono.length < 7) {
      errores.push('El teléfono debe tener al menos 7 dígitos');
    }

    if (datos.email && !this.validarEmail(datos.email)) {
      errores.push('El email del estudiante no es válido');
    }

    // Validar datos del tutor
    if (!datos.nombre_tutor || datos.nombre_tutor.trim().length < 3) {
      errores.push('El nombre del tutor es requerido (mínimo 3 caracteres)');
    }

    if (datos.ci_tutor && (datos.ci_tutor.trim().length < 5 || datos.ci_tutor.trim().length > 20)) {
      errores.push('El CI del tutor debe tener entre 5 y 20 caracteres');
    }

    if (!datos.telefono_tutor || datos.telefono_tutor.length < 7) {
      errores.push('El teléfono del tutor es requerido (mínimo 7 dígitos)');
    }

    // Validar pago
    if (!datos.monto_pagado || parseFloat(datos.monto_pagado) <= 0) {
      errores.push('El monto pagado debe ser mayor a 0');
    }

    return {
      valido: errores.length === 0,
      errores
    };
  }

  /**
   * Validar formato de email
   */
  static validarEmail(email) {
    const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return regex.test(email);
  }

  /**
   * Generar reporte de inscripciones por estado
   */
  static async generarReportePorEstado(periodo_id) {
    const query = `
      SELECT 
        iv.estado,
        COUNT(*) as cantidad,
        COALESCE(SUM(DISTINCT pg.monto_pagado), 0) as total_ingresos,
        json_agg(
          json_build_object(
            'id', iv.id,
            'codigo', iv.codigo_inscripcion,
            'codigo_grupo', iv.codigo_grupo,
            'estudiante', iv.nombres || ' ' || iv.apellido_paterno,
            'curso', cv.nombre,
            'monto', COALESCE(pg.monto_pagado, 0),
            'metodo_pago', pg.metodo_pago,
            'fecha_inscripcion', iv.created_at
          )
          ORDER BY iv.created_at DESC
        ) as inscripciones
      FROM inscripcion_vacacional iv
      INNER JOIN curso_vacacional cv ON iv.curso_vacacional_id = cv.id
      LEFT JOIN pago_vacacional pg ON pg.codigo_grupo = iv.codigo_grupo AND pg.anulado = false
      WHERE cv.periodo_vacacional_id = $1 AND iv.deleted_at IS NULL
      GROUP BY iv.estado
      ORDER BY cantidad DESC
    `;

    const result = await pool.query(query, [periodo_id]);
    return result.rows;
  }

  /**
   * Verificar conflictos de horario al inscribirse
   */
  static async verificarConflictoHorario(curso_id, ci) {
    if (!ci) return { conflicto: false };

    const query = `
      SELECT 
        cv.id,
        cv.nombre,
        cv.dias_semana,
        cv.hora_inicio,
        cv.hora_fin,
        cv.fecha_inicio,
        cv.fecha_fin
      FROM inscripcion_vacacional iv
      INNER JOIN curso_vacacional cv ON iv.curso_vacacional_id = cv.id
      WHERE iv.ci = $1 
        AND iv.estado IN ('pago_verificado', 'activo')
        AND iv.deleted_at IS NULL
        AND cv.id != $2
        AND cv.deleted_at IS NULL
    `;

    const result = await pool.query(query, [ci, curso_id]);

    if (result.rows.length === 0) {
      return { conflicto: false };
    }

    const cursoNuevo = await CursoVacacional.findById(curso_id);

    for (const cursoExistente of result.rows) {
      const cruce = haySolapamientoHorario(cursoNuevo, cursoExistente);
      if (cruce) {
        return {
          conflicto: true,
          curso_conflictivo: cursoExistente,
          dias_comunes: cruce.dias_comunes
        };
      }
    }

    return { conflicto: false };
  }

  /**
   * Verifica si existen cruces de horario entre los cursos seleccionados en una misma inscripción/paquete
   */
  static verificarConflictosEntreCursos(cursosLista = []) {
    for (let i = 0; i < cursosLista.length; i++) {
      for (let j = i + 1; j < cursosLista.length; j++) {
        const cursoA = cursosLista[i];
        const cursoB = cursosLista[j];
        const cruce = haySolapamientoHorario(cursoA, cursoB);
        if (cruce) {
          return {
            conflicto: true,
            cursoA,
            cursoB,
            dias_comunes: cruce.dias_comunes,
          };
        }
      }
    }
    return { conflicto: false };
  }

  /**
   * Confirma un pago QR vacacional (usado por Webhook SIP y Plan B consultarEstado)
   */
  static async confirmarPagoQrVacacional(
    { alias, idQr, numeroOrdenOriginante, monto, moneda, nombreCliente, documentoCliente, cuentaCliente },
    verificadoPor = null
  ) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const pago = await PagoVacacional.findByQrData(alias, client, { forUpdate: true });
      if (!pago) {
        await client.query('ROLLBACK');
        return { encontrado: false, motivo: 'alias_no_encontrado' };
      }

      if (pago.qr_estado === 'pagado') {
        await client.query('ROLLBACK');
        return { encontrado: true, yaProcesado: true, codigo_grupo: pago.codigo_grupo, pago };
      }

      const idQrEsperado = pago.transaccion_id;
      if (idQrEsperado && idQr && idQr !== idQrEsperado) {
        await client.query('ROLLBACK');
        return {
          encontrado: true,
          valido: false,
          motivo: `idQr no coincide (esperado: ${idQrEsperado}, recibido: ${idQr})`,
        };
      }

      if (monto !== undefined && monto !== null) {
        const montoEsperado = normalizarMonto(pago.monto_pagado);
        const montoRecibido = normalizarMonto(monto);
        if (montoRecibido === null || montoEsperado === null || Math.abs(montoRecibido - montoEsperado) > 0.01) {
          await client.query('ROLLBACK');
          return {
            encontrado: true,
            valido: false,
            motivo: `monto no coincide (esperado: ${montoEsperado}, recibido: ${monto})`,
          };
        }
      }

      const monedaRecibida = typeof moneda === 'string' ? moneda.toUpperCase() : null;
      if (monedaRecibida && monedaRecibida !== 'BOB') {
        await client.query('ROLLBACK');
        return {
          encontrado: true,
          valido: false,
          motivo: `moneda inválida (${moneda})`,
        };
      }

      // Verificar si alguna inscripción del grupo había expirado y re-reservar cupo si es posible
      const inscripcionesGrupo = await InscripcionVacacional.findByCodigoGrupo(pago.codigo_grupo, client);
      let obsCupo = '';
      for (const insc of inscripcionesGrupo) {
        if (insc.estado === 'expirado') {
          try {
            await CursoVacacional.incrementarCupo(insc.curso_vacacional_id, client);
          } catch {
            obsCupo += ` | [AVISO: curso ${insc.curso_vacacional_id} sin cupo al llegar pago tardío]`;
          }
        }
      }

      const observacionPagador = ` | Pagador: ${nombreCliente || 'N/D'} CI:${documentoCliente || 'N/D'} Cuenta:${cuentaCliente || 'N/D'}${obsCupo}`;

      const pagoActualizado = await PagoVacacional.marcarQrPagado(
        pago.id,
        {
          transaccion_id: idQr || pago.transaccion_id,
          numero_referencia: numeroOrdenOriginante || null,
          banco_origen: nombreCliente || null,
          observaciones_extra: observacionPagador,
        },
        client
      );

      await InscripcionVacacional.marcarPagadoPorGrupo(pago.codigo_grupo, verificadoPor, client);

      await client.query('COMMIT');

      // Envío automático no bloqueante del comprobante PDF por WhatsApp al tutor
      CursoVacacionalService.notificarPagoConfirmadoWhatsApp(pago.codigo_grupo)
        .catch((err) => console.error('[VacacionalWhatsApp] Error en notificación QR:', err.message));

      return {
        encontrado: true,
        valido: true,
        yaProcesado: false,
        procesado: true,
        codigo_grupo: pago.codigo_grupo,
        pago: pagoActualizado,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Cron job: expira inscripciones pendientes pasados 30 min, inhabilita QR en SIP y libera cupos
   */
  static async liberarInscripcionesVencidas() {
    const gruposVencidos = await pool.query(`
      SELECT DISTINCT codigo_grupo
      FROM inscripcion_vacacional
      WHERE estado = 'pendiente'
        AND pago_verificado = false
        AND fecha_limite_pago IS NOT NULL
        AND fecha_limite_pago < CURRENT_TIMESTAMP
        AND deleted_at IS NULL
    `);

    let liberados = 0;

    for (const { codigo_grupo } of gruposVencidos.rows) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const inscripciones = await client.query(
          `SELECT id, curso_vacacional_id, estado
           FROM inscripcion_vacacional
           WHERE codigo_grupo = $1
             AND estado = 'pendiente'
             AND pago_verificado = false
             AND deleted_at IS NULL
           FOR UPDATE`,
          [codigo_grupo]
        );

        if (inscripciones.rows.length === 0) {
          await client.query('ROLLBACK');
          continue;
        }

        const pago = await PagoVacacional.findUltimoPorGrupo(codigo_grupo, client);
        if (pago && pago.metodo_pago === 'qr' && pago.qr_estado === 'generado') {
          if (pago.qr_data) {
            try {
              await inhabilitarQR(pago.qr_data);
            } catch (sipErr) {
              console.warn(`[VacacionalCron] No se pudo inhabilitar QR ${pago.qr_data}: ${sipErr.message}`);
            }
          }
          await PagoVacacional.marcarQrExpirado(pago.id, client);
        }

        await client.query(
          `UPDATE inscripcion_vacacional
           SET estado = 'expirado',
               updated_at = CURRENT_TIMESTAMP
           WHERE codigo_grupo = $1
             AND estado = 'pendiente'
             AND deleted_at IS NULL`,
          [codigo_grupo]
        );

        for (const row of inscripciones.rows) {
          await CursoVacacional.decrementarCupo(row.curso_vacacional_id, client);
        }

        await client.query('COMMIT');
        liberados++;
      } catch (error) {
        await client.query('ROLLBACK');
        console.error(`[VacacionalCron] Error al expirar grupo ${codigo_grupo}:`, error.message);
      } finally {
        client.release();
      }
    }

    return { liberados };
  }

  /**
   * Envía de forma no bloqueante el comprobante PDF por WhatsApp al tutor cuando el pago ha sido confirmado.
   */
  static async notificarPagoConfirmadoWhatsApp(codigo_grupo) {
    try {
      const resultadoPdf = await InscripcionVacacionalPDFController.generarBufferPDFPorGrupo(codigo_grupo);
      if (!resultadoPdf) {
        console.warn(`[VacacionalWhatsApp] Grupo ${codigo_grupo} sin datos para generar recibo`);
        return { skipped: true, reason: 'not_found' };
      }

      const { buffer, fileName, inscripcion, inscripcionesGrupo } = resultadoPdf;
      const telefono = (inscripcion.telefono_tutor || '').toString().trim();
      if (!telefono) {
        console.warn(`[VacacionalWhatsApp] Grupo ${codigo_grupo} sin telefono_tutor`);
        return { skipped: true, reason: 'no_phone' };
      }

      const caption = InscripcionVacacionalPDFController.construirCaptionWhatsApp(
        inscripcion,
        inscripcionesGrupo
      );

      const resultado = await whatsappService.enviarDocumento({
        to: telefono,
        documentUrlOrBase64: buffer.toString('base64'),
        fileName,
        caption,
      });

      if (!resultado.success) {
        console.warn(`[VacacionalWhatsApp] Falló envío para ${codigo_grupo} (${telefono}): ${resultado.error}`);
      } else {
        console.log(`✅ [VacacionalWhatsApp] Comprobante enviado para grupo ${codigo_grupo} -> ${telefono}`);
      }

      return resultado;
    } catch (error) {
      console.error(`[VacacionalWhatsApp] Error inesperado al notificar grupo ${codigo_grupo}:`, error.message);
      return { success: false, error: error.message };
    }
  }
}

export default CursoVacacionalService;