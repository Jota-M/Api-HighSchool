// services/cursoVacacionalService.js
import { pool } from '../db/pool.js';
import { PaqueteVacacional, PeriodoVacacional, CursoVacacional, PagoVacacional, InscripcionVacacional } from '../models/CursoVacacional.js';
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

/**
 * Función pura que calcula la mejor tarifa aplicable para una selección de cursos,
 * considerando reglas de paquete fijo y tarifas por volumen acumulativas en el periodo.
 */
export function calcularCotizacion({ cursosLista = [], reglas = [], cursosPrevios = 0 }) {
  const cursosNuevos = cursosLista.length;
  const previos = Math.max(0, parseInt(cursosPrevios, 10) || 0);
  const totalAcumulado = previos + cursosNuevos;
  const precioOriginal = Number(
    cursosLista.reduce((acc, c) => acc + Number(c.costo || 0), 0).toFixed(2)
  );

  // 1. Reglas 'precio_unitario_desde' aplicables (por total acumulado)
  let candidataVolumen = null;
  if (cursosNuevos > 0) {
    const reglasVolumen = reglas
      .filter(
        (r) =>
          r.activo !== false &&
          r.tipo_regla === 'precio_unitario_desde' &&
          totalAcumulado >= Number(r.cantidad_cursos)
      )
      .map((r) => ({
        regla: r,
        monto: Number((Number(r.precio) * cursosNuevos).toFixed(2)),
      }))
      .filter((item) => item.monto <= precioOriginal)
      .sort((a, b) => {
        if (a.monto !== b.monto) return a.monto - b.monto;
        return Number(b.regla.cantidad_cursos) - Number(a.regla.cantidad_cursos);
      });

    if (reglasVolumen.length > 0) {
      candidataVolumen = reglasVolumen[0];
    }
  }

  // 2. Reglas 'paquete_fijo' aplicables (por cantidad exacta de cursos nuevos)
  let candidataPaqueteFijo = null;
  if (cursosNuevos > 0) {
    const reglasFijas = reglas
      .filter(
        (r) =>
          r.activo !== false &&
          (r.tipo_regla === 'paquete_fijo' || !r.tipo_regla) &&
          Number(r.cantidad_cursos) === cursosNuevos
      )
      .map((r) => ({
        regla: r,
        monto: Number(Number(r.precio).toFixed(2)),
      }))
      .sort((a, b) => a.monto - b.monto);

    if (reglasFijas.length > 0) {
      candidataPaqueteFijo = reglasFijas[0];
    }
  }

  // 3. Elegir la mejor tarifa (menor monto; empate favorece precio_unitario_desde)
  let elegida = null;
  if (candidataVolumen && candidataPaqueteFijo) {
    elegida =
      candidataVolumen.monto <= candidataPaqueteFijo.monto
        ? candidataVolumen
        : candidataPaqueteFijo;
  } else {
    elegida = candidataVolumen || candidataPaqueteFijo;
  }

  const montoFinal = elegida ? elegida.monto : precioOriginal;
  const reglaAplicada = elegida
    ? {
        id: elegida.regla.id,
        nombre: elegida.regla.nombre,
        tipo_regla: elegida.regla.tipo_regla || 'paquete_fijo',
        cantidad_cursos: Number(elegida.regla.cantidad_cursos),
        precio: Number(elegida.regla.precio),
        descripcion: elegida.regla.descripcion || null,
      }
    : null;

  const ahorro = Number(Math.max(0, precioOriginal - montoFinal).toFixed(2));
  const porcentaje_ahorro =
    precioOriginal > 0 ? Math.round((ahorro / precioOriginal) * 100) : 0;
  const precio_unitario_efectivo =
    cursosNuevos > 0 ? Number((montoFinal / cursosNuevos).toFixed(2)) : 0;
  const aplico_acumulativo = Boolean(
    reglaAplicada &&
      reglaAplicada.tipo_regla === 'precio_unitario_desde' &&
      previos > 0 &&
      cursosNuevos < reglaAplicada.cantidad_cursos
  );

  // 4. Siguiente nivel de descuento (banner motivacional)
  const candidatosSiguiente = [];

  for (const r of reglas) {
    if (r.activo === false) continue;
    const cantidad = Number(r.cantidad_cursos);
    const precio = Number(r.precio);

    if (r.tipo_regla === 'precio_unitario_desde') {
      if (cantidad > totalAcumulado) {
        if (cursosNuevos === 0 || precio < precio_unitario_efectivo) {
          candidatosSiguiente.push({
            id: r.id,
            nombre: r.nombre,
            tipo_regla: 'precio_unitario_desde',
            cantidad_cursos: cantidad,
            faltan_cursos: cantidad - totalAcumulado,
            precio_objetivo: precio,
            precio_unitario_objetivo: precio,
          });
        }
      }
    }
  }

  for (const r of reglas) {
    if (r.activo === false) continue;
    if (r.tipo_regla && r.tipo_regla !== 'paquete_fijo') continue;
    const cantidad = Number(r.cantidad_cursos);
    const precio = Number(r.precio);
    if (cantidad <= cursosNuevos) continue;

    const unitarioPaquete = cantidad > 0 ? precio / cantidad : precio;
    const yaSuperadoPorVolumen =
      reglaAplicada?.tipo_regla === 'precio_unitario_desde' &&
      reglaAplicada.precio <= unitarioPaquete;

    if (!yaSuperadoPorVolumen) {
      candidatosSiguiente.push({
        id: r.id,
        nombre: r.nombre,
        tipo_regla: 'paquete_fijo',
        cantidad_cursos: cantidad,
        faltan_cursos: cantidad - cursosNuevos,
        precio_objetivo: precio,
        precio_unitario_objetivo: Number(unitarioPaquete.toFixed(2)),
      });
    }
  }

  candidatosSiguiente.sort((a, b) => {
    if (a.faltan_cursos !== b.faltan_cursos) return a.faltan_cursos - b.faltan_cursos;
    return a.precio_unitario_objetivo - b.precio_unitario_objetivo;
  });

  const siguiente_nivel = candidatosSiguiente[0] || null;

  return {
    cursos_previos: previos,
    cursos_nuevos: cursosNuevos,
    total_acumulado: totalAcumulado,
    precio_original: precioOriginal,
    monto_final: montoFinal,
    precio_unitario_efectivo,
    ahorro,
    porcentaje_ahorro,
    regla_aplicada: reglaAplicada,
    siguiente_nivel,
    aplico_acumulativo,
  };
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
  static async verificarInscripcionDuplicada(curso_id, ci, client = null) {
    if (!ci || !String(ci).trim()) return { duplicada: false };
    const conn = client || pool;

    const query = `
      SELECT id, codigo_inscripcion, estado
      FROM inscripcion_vacacional
      WHERE curso_vacacional_id = $1 
        AND UPPER(TRIM(ci)) = UPPER(TRIM($2))
        AND estado NOT IN ('rechazado', 'retirado', 'expirado')
        AND deleted_at IS NULL
    `;

    const result = await conn.query(query, [curso_id, String(ci).trim()]);

    if (result.rows.length > 0) {
      return {
        duplicada: true,
        inscripcion_existente: result.rows[0]
      };
    }

    return { duplicada: false };
  }

  /**
   * Método estático delegando al calculador puro de cotización
   */
  static calcularCotizacion(params) {
    return calcularCotizacion(params);
  }

  /**
   * Cotiza una selección de cursos consultando reglas y cursos previos pagados del estudiante en el periodo
   */
  static async cotizarInscripcion({
    cursosIds = [],
    periodo_vacacional_id = null,
    ci = null,
    cursosLista = null,
    client = null,
  }) {
    const conn = client || pool;
    let cursosResueltos = cursosLista;

    if (!cursosResueltos) {
      const idsLimpios = [...new Set(
        (Array.isArray(cursosIds) ? cursosIds : [])
          .map((id) => parseInt(id, 10))
          .filter((id) => !isNaN(id) && id > 0)
      )];

      if (idsLimpios.length > 0) {
        const res = await conn.query(
          `SELECT id, periodo_vacacional_id, nombre, costo, activo
           FROM curso_vacacional
           WHERE id = ANY($1::int[]) AND deleted_at IS NULL`,
          [idsLimpios]
        );
        cursosResueltos = res.rows;
      } else {
        cursosResueltos = [];
      }
    }

    const periodosUnicos = [...new Set(cursosResueltos.map((c) => c.periodo_vacacional_id))];
    if (periodosUnicos.length > 1) {
      const err = new Error('Todos los cursos seleccionados deben pertenecer al mismo periodo vacacional');
      err.status = 400;
      throw err;
    }

    const periodoId = periodo_vacacional_id
      ? parseInt(periodo_vacacional_id, 10)
      : periodosUnicos[0] || null;

    if (
      periodo_vacacional_id &&
      periodosUnicos.length === 1 &&
      periodosUnicos[0] !== parseInt(periodo_vacacional_id, 10)
    ) {
      const err = new Error('Los cursos seleccionados no pertenecen al periodo indicado');
      err.status = 400;
      throw err;
    }

    const reglas = periodoId
      ? await PaqueteVacacional.findByPeriodo(periodoId, conn)
      : [];
    const cursosPrevios = periodoId
      ? await InscripcionVacacional.contarCursosPagadosEnPeriodo(periodoId, ci, conn)
      : 0;

    return {
      periodo_vacacional_id: periodoId,
      ...calcularCotizacion({
        cursosLista: cursosResueltos,
        reglas,
        cursosPrevios,
      }),
    };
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
        AND (pg.metodo_pago = 'efectivo' OR (pg.metodo_pago IN ('qr', 'qr_estatico') AND pg.qr_estado = 'pagado'))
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
  static async verificarConflictoHorario(curso_id, ci, client = null) {
    if (!ci || !String(ci).trim()) return { conflicto: false };
    const conn = client || pool;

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
      WHERE UPPER(TRIM(iv.ci)) = UPPER(TRIM($1))
        AND iv.estado IN ('pago_verificado', 'activo')
        AND iv.deleted_at IS NULL
        AND cv.id != $2
        AND cv.deleted_at IS NULL
    `;

    const result = await conn.query(query, [String(ci).trim(), curso_id]);

    if (result.rows.length === 0) {
      return { conflicto: false };
    }

    const cursoNuevoRes = await conn.query(
      `SELECT id, nombre, dias_semana, hora_inicio, hora_fin, fecha_inicio, fecha_fin
       FROM curso_vacacional
       WHERE id = $1 AND deleted_at IS NULL`,
      [curso_id]
    );
    const cursoNuevo = cursoNuevoRes.rows[0];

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
   * Verifica manualmente un pago por QR estático + comprobante (Admin).
   * Dispara el trigger de centralización a ingreso y envía comprobante PDF por WhatsApp.
   */
  static async verificarPagoManualVacacional(codigo_grupo, verificadoPor = null) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const pago = await PagoVacacional.findUltimoPorGrupo(codigo_grupo, client);
      if (!pago || pago.metodo_pago !== 'qr_estatico') {
        await client.query('ROLLBACK');
        const err = new Error('No se encontró un pago por QR estático asociado a esta inscripción');
        err.status = 404;
        throw err;
      }

      if (pago.qr_estado === 'pagado') {
        await client.query('ROLLBACK');
        const err = new Error('El pago ya fue verificado anteriormente');
        err.status = 400;
        throw err;
      }

      const pagoActualizado = await PagoVacacional.marcarQrEstaticoPagado(
        pago.id,
        verificadoPor,
        client
      );

      const inscripciones = await InscripcionVacacional.marcarPagadoPorGrupo(
        codigo_grupo,
        verificadoPor,
        client
      );

      await client.query('COMMIT');

      CursoVacacionalService.notificarPagoConfirmadoWhatsApp(codigo_grupo)
        .catch((err) => console.error('[VacacionalWhatsApp] Error en notificación QR estático:', err.message));

      return {
        codigo_grupo,
        pago: pagoActualizado,
        inscripciones,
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

  /**
   * Envía de forma no bloqueante un aviso de recepción por WhatsApp al tutor
   * cuando sube su comprobante de QR estático (antes de la aprobación administrativa).
   */
  static async notificarComprobanteRecibidoWhatsApp(codigo_grupo) {
    try {
      const inscripcionesGrupo = await InscripcionVacacional.findByCodigoGrupo(codigo_grupo);
      if (!inscripcionesGrupo || inscripcionesGrupo.length === 0) {
        console.warn(`[VacacionalWhatsApp] Grupo ${codigo_grupo} sin inscripciones para aviso de recepción`);
        return { skipped: true, reason: 'not_found' };
      }

      const inscripcion = inscripcionesGrupo[0];
      const telefono = (inscripcion.telefono_tutor || '').toString().trim();
      if (!telefono) {
        console.warn(`[VacacionalWhatsApp] Grupo ${codigo_grupo} sin telefono_tutor`);
        return { skipped: true, reason: 'no_phone' };
      }

      const estudiante = [inscripcion.nombres, inscripcion.apellido_paterno, inscripcion.apellido_materno]
        .filter(Boolean)
        .join(' ');
      const montoTotal = Number(inscripcion.monto_pagado || 0).toFixed(2);
      const detalleCursos = inscripcionesGrupo
        .map((item) => {
          const horaIni = item.curso_hora_inicio ? item.curso_hora_inicio.toString().slice(0, 5) : '';
          const horaFin = item.curso_hora_fin ? item.curso_hora_fin.toString().slice(0, 5) : '';
          const horario = [item.curso_dias_semana, horaIni && horaFin ? `${horaIni}-${horaFin}` : '']
            .filter(Boolean)
            .join(' · ');
          return `• ${item.curso_nombre}${horario ? ` (${horario})` : ''}`;
        })
        .join('\n');

      const body = [
        '📩 *Solicitud de Inscripción Recibida — Cursos Vacacionales*',
        '*U.E.P. La Voz de Cristo*',
        '',
        `Hola *${inscripcion.nombre_tutor || 'estimado tutor'}*, recibimos la inscripción y el comprobante de pago de *${estudiante}*.`,
        inscripcion.periodo_nombre ? `📅 *Periodo:* ${inscripcion.periodo_nombre}` : null,
        '',
        '*Cursos seleccionados:*',
        detalleCursos,
        '',
        `💰 *Monto reportado:* Bs. ${montoTotal}`,
        inscripcion.numero_referencia ? `🧾 *N° Comprobante:* ${inscripcion.numero_referencia}` : null,
        `🔖 *Código de grupo:* ${inscripcion.codigo_grupo}`,
        '',
        '⏳ *Estado:* En verificación por administración.',
        'Apenas confirmemos tu pago, te enviaremos tu *recibo oficial en PDF* por este mismo WhatsApp.',
      ]
        .filter((line) => line !== null)
        .join('\n');

      const resultado = await whatsappService.enviarMensaje({
        to: telefono,
        body,
      });

      if (!resultado.success) {
        console.warn(`[VacacionalWhatsApp] Falló aviso de recepción para ${codigo_grupo} (${telefono}): ${resultado.error}`);
      } else {
        console.log(`✅ [VacacionalWhatsApp] Aviso de recepción enviado para grupo ${codigo_grupo} -> ${telefono}`);
      }

      return resultado;
    } catch (error) {
      console.error(`[VacacionalWhatsApp] Error inesperado en aviso de recepción ${codigo_grupo}:`, error.message);
      return { success: false, error: error.message };
    }
  }
}

export default CursoVacacionalService;