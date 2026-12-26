// models/Asistencia.js
import { pool } from '../db/pool.js';

// =============================================
// SOLICITUD PERMISO
// =============================================
class SolicitudPermiso {

  // Generar código único: SOL-2025-000001
  static async generarCodigo() {
    const anio = new Date().getFullYear();
    const query = `
      SELECT codigo_solicitud
      FROM solicitud_permiso
      WHERE codigo_solicitud LIKE $1
      ORDER BY codigo_solicitud DESC
      LIMIT 1
    `;
    const result = await pool.query(query, [`SOL-${anio}-%`]);

    if (result.rows.length === 0) {
      return `SOL-${anio}-000001`;
    }

    const ultimo = result.rows[0].codigo_solicitud;
    const partes = ultimo.split('-');
    const num = parseInt(partes[partes.length - 1]) + 1;
    return `SOL-${anio}-${num.toString().padStart(6, '0')}`;
  }

  // Crear solicitud de permiso
  static async create(data) {
    const {
      estudiante_id, padre_familia_id, asignacion_docente_id,
      fecha_ausencia, es_dia_completo, hora_inicio, hora_fin,
      motivo, descripcion, archivo_adjunto_url
    } = data;

    const codigo_solicitud = await this.generarCodigo();

    const query = `
      INSERT INTO solicitud_permiso (
        codigo_solicitud, estudiante_id, padre_familia_id, asignacion_docente_id,
        fecha_ausencia, es_dia_completo, hora_inicio, hora_fin,
        motivo, descripcion, archivo_adjunto_url
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `;

    const result = await pool.query(query, [
      codigo_solicitud, estudiante_id, padre_familia_id, asignacion_docente_id || null,
      fecha_ausencia, es_dia_completo ?? true, hora_inicio || null, hora_fin || null,
      motivo, descripcion || null, archivo_adjunto_url || null
    ]);

    // Insertar historial inicial
    await pool.query(`
      INSERT INTO solicitud_permiso_historial
        (solicitud_permiso_id, estado_anterior, estado_nuevo, comentario)
      VALUES ($1, NULL, 'pendiente', 'Solicitud creada')
    `, [result.rows[0].id]);

    return result.rows[0];
  }

  // Listar solicitudes con filtros
  static async findAll(filters = {}) {
    const {
      page = 1, limit = 10,
      estudiante_id, padre_familia_id, estado,
      fecha_inicio, fecha_fin, asignacion_docente_id
    } = filters;
    const offset = (page - 1) * limit;

    let where = [];
    let params = [];
    let p = 1;

    if (estudiante_id) {
      where.push(`sp.estudiante_id = $${p++}`);
      params.push(estudiante_id);
    }
    if (padre_familia_id) {
      where.push(`sp.padre_familia_id = $${p++}`);
      params.push(padre_familia_id);
    }
    if (estado) {
      where.push(`sp.estado = $${p++}`);
      params.push(estado);
    }
    if (fecha_inicio) {
      where.push(`sp.fecha_ausencia >= $${p++}`);
      params.push(fecha_inicio);
    }
    if (fecha_fin) {
      where.push(`sp.fecha_ausencia <= $${p++}`);
      params.push(fecha_fin);
    }
    if (asignacion_docente_id) {
      where.push(`(
        sp.asignacion_docente_id = $${p}
        OR (
          sp.asignacion_docente_id IS NULL
          AND EXISTS (
            SELECT 1
            FROM asignacion_docente ad_f
            INNER JOIN matricula m_f
              ON COALESCE(m_f.paralelo_cursado_id, m_f.paralelo_id) = ad_f.paralelo_id
              AND m_f.periodo_academico_id = ad_f.periodo_academico_id
              AND m_f.estado = 'activo'
              AND m_f.deleted_at IS NULL
            WHERE ad_f.id = $${p}
              AND m_f.estudiante_id = sp.estudiante_id
              AND (
                EXISTS (
                  SELECT 1
                  FROM horario_detalle hd_f
                  INNER JOIN horario h_f ON hd_f.horario_id = h_f.id
                  WHERE (
                    hd_f.asignacion_docente_id = ad_f.id
                    OR (
                      hd_f.asignacion_docente_id IS NULL
                      AND hd_f.grado_materia_id = ad_f.grado_materia_id
                      AND h_f.paralelo_id = ad_f.paralelo_id
                    )
                  )
                    AND hd_f.activo = true
                    AND h_f.estado = 'publicado'
                    AND h_f.deleted_at IS NULL
                    AND hd_f.dia_semana = EXTRACT(ISODOW FROM sp.fecha_ausencia)::integer
                )
                OR NOT EXISTS (
                  SELECT 1
                  FROM horario h_pub
                  WHERE h_pub.paralelo_id = ad_f.paralelo_id
                    AND h_pub.periodo_academico_id = ad_f.periodo_academico_id
                    AND h_pub.estado = 'publicado'
                    AND h_pub.deleted_at IS NULL
                )
              )
          )
        )
      )`);
      params.push(asignacion_docente_id);
      p++;
    }

    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const countResult = await pool.query(
      `SELECT COUNT(*) FROM solicitud_permiso sp ${whereClause}`,
      params
    );
    const total = parseInt(countResult.rows[0].count);

    const dataQuery = `
      SELECT
        sp.*,
        e.nombres      AS estudiante_nombres,
        e.apellidos    AS estudiante_apellidos,
        e.codigo       AS estudiante_codigo,
        pf.nombres     AS padre_nombres,
        pf.apellidos   AS padre_apellidos,
        pf.telefono    AS padre_telefono,
        mat.nombre     AS materia_nombre,
        u.username     AS revisado_por_username
      FROM solicitud_permiso sp
      INNER JOIN estudiante e      ON sp.estudiante_id = e.id
      LEFT JOIN  padre_familia pf  ON sp.padre_familia_id = pf.id
      LEFT JOIN  asignacion_docente ad ON sp.asignacion_docente_id = ad.id
      LEFT JOIN  grado_materia gm  ON ad.grado_materia_id = gm.id
      LEFT JOIN  materia mat       ON gm.materia_id = mat.id
      LEFT JOIN  usuarios u        ON sp.revisado_por = u.id
      ${whereClause}
      ORDER BY sp.created_at DESC
      LIMIT $${p} OFFSET $${p + 1}
    `;

    const result = await pool.query(dataQuery, [...params, limit, offset]);

    return {
      solicitudes: result.rows,
      paginacion: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  // Obtener por ID
  static async findById(id) {
    const query = `
      SELECT
        sp.*,
        e.nombres      AS estudiante_nombres,
        e.apellidos    AS estudiante_apellidos,
        e.codigo       AS estudiante_codigo,
        e.foto_url     AS estudiante_foto,
        pf.nombres     AS padre_nombres,
        pf.apellidos   AS padre_apellidos,
        pf.telefono    AS padre_telefono,
        mat.nombre     AS materia_nombre,
        u.username     AS revisado_por_username
      FROM solicitud_permiso sp
      INNER JOIN estudiante e      ON sp.estudiante_id = e.id
      LEFT JOIN  padre_familia pf  ON sp.padre_familia_id = pf.id
      LEFT JOIN  asignacion_docente ad ON sp.asignacion_docente_id = ad.id
      LEFT JOIN  grado_materia gm  ON ad.grado_materia_id = gm.id
      LEFT JOIN  materia mat       ON gm.materia_id = mat.id
      LEFT JOIN  usuarios u        ON sp.revisado_por = u.id
      WHERE sp.id = $1
    `;
    const result = await pool.query(query, [id]);
    return result.rows[0];
  }

  // Resolver padre_familia_id a partir del usuario autenticado
  static async resolverPadreFamiliaId(usuario_id) {
    const result = await pool.query(
      `SELECT id FROM padre_familia WHERE usuario_id = $1 AND deleted_at IS NULL LIMIT 1`,
      [usuario_id]
    );
    return result.rows[0]?.id || null;
  }

  // Aprobar o rechazar solicitud
  static async cambiarEstado(id, { estado, revisado_por, motivo_rechazo, observaciones_revisor }) {
    const estadosValidos = ['aprobada', 'rechazada', 'cancelada'];
    if (!estadosValidos.includes(estado)) {
      throw new Error(`Estado inválido: ${estado}`);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const query = `
        UPDATE solicitud_permiso
        SET
          estado                = $1,
          revisado_por          = $2,
          fecha_revision        = CURRENT_TIMESTAMP,
          motivo_rechazo        = $3,
          observaciones_revisor = $4,
          updated_at            = CURRENT_TIMESTAMP
        WHERE id = $5
          AND estado = 'pendiente'
        RETURNING *
      `;

      const result = await client.query(query, [
        estado, revisado_por,
        motivo_rechazo || null, observaciones_revisor || null,
        id
      ]);

      if (!result.rows[0]) {
        throw new Error('Solicitud no encontrada o ya fue procesada');
      }

      const solicitud = result.rows[0];
      let asistencias_sincronizadas = 0;

      if (estado === 'aprobada') {
        const matRes = await client.query(`
          SELECT id, COALESCE(paralelo_cursado_id, paralelo_id) AS paralelo_id, periodo_academico_id
          FROM matricula
          WHERE estudiante_id = $1 AND estado = 'activo' AND deleted_at IS NULL
          ORDER BY id DESC
          LIMIT 1
        `, [solicitud.estudiante_id]);

        const matricula = matRes.rows[0];
        if (matricula) {
          let asignacionIds = [];
          if (solicitud.asignacion_docente_id) {
            asignacionIds = [solicitud.asignacion_docente_id];
          } else {
            const asigRes = await client.query(`
              SELECT DISTINCT ad.id
              FROM asignacion_docente ad
              WHERE ad.paralelo_id = $1
                AND ad.periodo_academico_id = $2
                AND ad.activo = true
                AND ad.deleted_at IS NULL
                AND (
                  EXISTS (
                    SELECT 1
                    FROM horario_detalle hd
                    INNER JOIN horario h ON hd.horario_id = h.id
                    WHERE (
                      hd.asignacion_docente_id = ad.id
                      OR (
                        hd.asignacion_docente_id IS NULL
                        AND hd.grado_materia_id = ad.grado_materia_id
                        AND h.paralelo_id = ad.paralelo_id
                      )
                    )
                      AND hd.activo = true
                      AND h.estado = 'publicado'
                      AND h.deleted_at IS NULL
                      AND hd.dia_semana = EXTRACT(ISODOW FROM $3::date)::integer
                  )
                  OR EXISTS (
                    SELECT 1
                    FROM asistencia a_ex
                    WHERE a_ex.matricula_id = $4
                      AND a_ex.asignacion_docente_id = ad.id
                      AND a_ex.fecha = $3::date
                  )
                )
            `, [matricula.paralelo_id, matricula.periodo_academico_id, solicitud.fecha_ausencia, matricula.id]);
            asignacionIds = asigRes.rows.map(r => r.id);
          }

          const justificacion = 'Permiso aprobado: ' + solicitud.motivo;
          for (const asigId of asignacionIds) {
            const syncRes = await client.query(`
              INSERT INTO asistencia (
                matricula_id, asignacion_docente_id, fecha, estado,
                solicitud_permiso_id, justificacion, marcado_por,
                hora_marcacion, dispositivo, observaciones
              )
              VALUES ($1, $2, $3, 'justificado', $4, $5, $6, CURRENT_TIME, 'sistema', $7)
              ON CONFLICT (matricula_id, asignacion_docente_id, fecha)
              DO UPDATE SET
                estado               = 'justificado',
                solicitud_permiso_id = EXCLUDED.solicitud_permiso_id,
                justificacion        = EXCLUDED.justificacion,
                updated_at           = CURRENT_TIMESTAMP
              WHERE asistencia.estado IN ('ausente', 'falta_parcial', 'justificado')
              RETURNING id
            `, [
              matricula.id,
              asigId,
              solicitud.fecha_ausencia,
              solicitud.id,
              justificacion,
              revisado_por,
              solicitud.descripcion || null,
            ]);
            asistencias_sincronizadas += syncRes.rowCount || 0;
          }
        }
      }

      await client.query('COMMIT');
      return { ...solicitud, asistencias_sincronizadas };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // Historial de una solicitud
  static async getHistorial(solicitud_permiso_id) {
    const query = `
      SELECT
        sph.*,
        u.username AS usuario_username
      FROM solicitud_permiso_historial sph
      LEFT JOIN usuarios u ON sph.usuario_id = u.id
      WHERE sph.solicitud_permiso_id = $1
      ORDER BY sph.created_at ASC
    `;
    const result = await pool.query(query, [solicitud_permiso_id]);
    return result.rows;
  }

  // Verificar si ya existe solicitud para la misma fecha/estudiante
  static async existeParaFecha(estudiante_id, fecha_ausencia, asignacion_docente_id = null) {
    const query = `
      SELECT id FROM solicitud_permiso
      WHERE estudiante_id = $1
        AND fecha_ausencia = $2
        AND estado NOT IN ('rechazada', 'cancelada')
        AND (
          $3::INTEGER IS NULL
          OR asignacion_docente_id = $3
          OR asignacion_docente_id IS NULL
        )
      LIMIT 1
    `;
    const result = await pool.query(query, [estudiante_id, fecha_ausencia, asignacion_docente_id]);
    return result.rows[0] || null;
  }
}

// =============================================
// ASISTENCIA
// =============================================
class Asistencia {

  // Validar si la fecha corresponde al horario de la materia
  static async validarHorarioClase(asignacion_docente_id, fecha) {
    const DIAS_NOMBRES = {
      1: 'Lunes', 2: 'Martes', 3: 'Miércoles', 4: 'Jueves', 5: 'Viernes', 6: 'Sábado', 7: 'Domingo'
    };

    const diaSemanaRes = await pool.query('SELECT EXTRACT(ISODOW FROM $1::date)::integer AS dia', [fecha]);
    const diaSemana = diaSemanaRes.rows[0]?.dia;

    if (diaSemana === 7) {
      return {
        valida: false,
        motivo: 'No se pueden registrar asistencias los días domingo.',
        dia_semana: 7,
        dia_semana_nombre: 'Domingo',
        dias_permitidos: []
      };
    }

    // Verificar si el paralelo y periodo tienen horario publicado
    const horarioPubRes = await pool.query(`
      SELECT h.id
      FROM asignacion_docente ad
      INNER JOIN horario h 
        ON h.paralelo_id = ad.paralelo_id 
        AND h.periodo_academico_id = ad.periodo_academico_id
        AND h.estado = 'publicado'
        AND h.deleted_at IS NULL
      WHERE ad.id = $1
      LIMIT 1
    `, [asignacion_docente_id]);

    // Si aún no existe horario escolar oficial publicado, no se puede tomar asistencia
    if (horarioPubRes.rows.length === 0) {
      return {
        valida: false,
        sin_horario_publicado: true,
        motivo: 'El curso no cuenta con un horario escolar oficial publicado. No se puede registrar asistencia sin un horario oficial publicado.',
        dia_semana: diaSemana,
        dia_semana_nombre: DIAS_NOMBRES[diaSemana] || 'Día',
        dias_permitidos: []
      };
    }

    // Verificar si esta materia/asignación tiene clase en este dia_semana
    const claseRes = await pool.query(`
      SELECT 
        COUNT(hd.id) AS cantidad_bloques,
        STRING_AGG(CONCAT(SUBSTRING(bh.hora_inicio::text FROM 1 FOR 5), ' - ', SUBSTRING(bh.hora_fin::text FROM 1 FOR 5)), ', ' ORDER BY bh.hora_inicio) AS horarios_texto,
        MIN(bh.hora_inicio) AS hora_inicio,
        MAX(bh.hora_fin) AS hora_fin,
        STRING_AGG(DISTINCT hd.aula, ', ') AS aula
      FROM horario_detalle hd
      INNER JOIN horario h ON hd.horario_id = h.id
      INNER JOIN bloque_horario bh ON hd.bloque_horario_id = bh.id
      INNER JOIN asignacion_docente ad ON ad.id = $1
      WHERE (hd.asignacion_docente_id = ad.id OR (hd.asignacion_docente_id IS NULL AND hd.grado_materia_id = ad.grado_materia_id AND h.paralelo_id = ad.paralelo_id))
        AND hd.activo = true
        AND h.estado = 'publicado'
        AND h.deleted_at IS NULL
        AND hd.dia_semana = $2
    `, [asignacion_docente_id, diaSemana]);

    // Obtener todos los días permitidos según horario
    const diasPermitidosRes = await pool.query(`
      SELECT DISTINCT hd.dia_semana
      FROM horario_detalle hd
      INNER JOIN horario h ON hd.horario_id = h.id
      INNER JOIN asignacion_docente ad ON ad.id = $1
      WHERE (hd.asignacion_docente_id = ad.id OR (hd.asignacion_docente_id IS NULL AND hd.grado_materia_id = ad.grado_materia_id AND h.paralelo_id = ad.paralelo_id))
        AND hd.activo = true
        AND h.estado = 'publicado'
        AND h.deleted_at IS NULL
      ORDER BY hd.dia_semana
    `, [asignacion_docente_id]);

    const diasPermitidosNums = diasPermitidosRes.rows.map(r => r.dia_semana);
    const diasPermitidosNombres = diasPermitidosNums.map(d => DIAS_NOMBRES[d] || `Día ${d}`);

    const tieneClase = parseInt(claseRes.rows[0]?.cantidad_bloques || '0') > 0;

    let motivo = null;
    if (!tieneClase) {
      if (diasPermitidosNombres.length > 0) {
        motivo = `La materia no tiene clases programadas los ${DIAS_NOMBRES[diaSemana] || 'este día'} según el horario escolar publicado. Días con clase: ${diasPermitidosNombres.join(', ')}.`;
      } else {
        motivo = 'La materia no tiene clases asignadas en el horario escolar oficial publicado.';
      }
    }

    return {
      valida: tieneClase,
      motivo,
      dia_semana: diaSemana,
      dia_semana_nombre: DIAS_NOMBRES[diaSemana] || 'Día',
      dias_permitidos: diasPermitidosNombres,
      horarios_texto: claseRes.rows[0]?.horarios_texto || null,
      hora_inicio: claseRes.rows[0]?.hora_inicio || null,
      hora_fin: claseRes.rows[0]?.hora_fin || null,
      aula: claseRes.rows[0]?.aula || null
    };
  }

  // Registrar asistencia (individual)
  static async create(data) {
    const {
      matricula_id, asignacion_docente_id, fecha, estado,
      solicitud_permiso_id, justificacion, marcado_por,
      hora_marcacion, dispositivo, observaciones
    } = data;

    // Validar según horario escolar
    const validacion = await this.validarHorarioClase(asignacion_docente_id, fecha);
    if (!validacion.valida) {
      throw new Error(validacion.motivo);
    }

    const query = `
      INSERT INTO asistencia (
        matricula_id, asignacion_docente_id, fecha, estado,
        solicitud_permiso_id, justificacion, marcado_por,
        hora_marcacion, dispositivo, observaciones
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (matricula_id, asignacion_docente_id, fecha)
      DO UPDATE SET
        estado               = EXCLUDED.estado,
        solicitud_permiso_id = EXCLUDED.solicitud_permiso_id,
        justificacion        = EXCLUDED.justificacion,
        marcado_por          = EXCLUDED.marcado_por,
        hora_marcacion       = EXCLUDED.hora_marcacion,
        dispositivo          = EXCLUDED.dispositivo,
        observaciones        = EXCLUDED.observaciones,
        updated_at           = CURRENT_TIMESTAMP
      RETURNING *
    `;

    const result = await pool.query(query, [
      matricula_id, asignacion_docente_id, fecha, estado,
      solicitud_permiso_id || null, justificacion || null, marcado_por,
      hora_marcacion || new Date().toTimeString().slice(0, 8),
      dispositivo || 'web', observaciones || null
    ]);

    return result.rows[0];
  }

  // Registrar asistencia masiva (lista completa de un paralelo/materia)
  // data.registros = [{ matricula_id, estado, observaciones? }, ...]
  static async registrarMasivo({ asignacion_docente_id, fecha, marcado_por, dispositivo, registros }) {
    // Validar según horario escolar
    const validacion = await this.validarHorarioClase(asignacion_docente_id, fecha);
    if (!validacion.valida) {
      throw new Error(validacion.motivo);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Validar que todas las matrículas del payload pertenecen al paralelo
      // Y al período académico correctos de esta asignación docente.
      // Esto evita que lleguen IDs de otros grados por error o manipulación.
      const matriculaIds = registros.map(r => r.matricula_id);

      const validacionRes = await client.query(`
        SELECT m.id
        FROM matricula m
        INNER JOIN asignacion_docente ad ON ad.id = $1
        WHERE m.id                   = ANY($2::int[])
          AND COALESCE(m.paralelo_cursado_id, m.paralelo_id) = ad.paralelo_id
          AND m.periodo_academico_id = ad.periodo_academico_id
          AND m.estado               = 'activo'
          AND m.deleted_at           IS NULL
      `, [asignacion_docente_id, matriculaIds]);

      const idsValidos = new Set(validacionRes.rows.map(r => r.id));
      const idsInvalidos = matriculaIds.filter(id => !idsValidos.has(id));

      if (idsInvalidos.length > 0) {
        throw new Error(
          `Las siguientes matrículas no pertenecen a este paralelo/período: ${idsInvalidos.join(', ')}`
        );
      }

      const hora_marcacion = new Date().toTimeString().slice(0, 8);
      const resultados = [];

      for (const reg of registros) {
        const q = `
          INSERT INTO asistencia (
            matricula_id, asignacion_docente_id, fecha, estado,
            solicitud_permiso_id, justificacion, marcado_por,
            hora_marcacion, dispositivo, observaciones
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT (matricula_id, asignacion_docente_id, fecha)
          DO UPDATE SET
            estado               = EXCLUDED.estado,
            solicitud_permiso_id = CASE
              WHEN EXCLUDED.estado = 'justificado'
                THEN COALESCE(EXCLUDED.solicitud_permiso_id, asistencia.solicitud_permiso_id)
              ELSE EXCLUDED.solicitud_permiso_id
            END,
            justificacion        = CASE
              WHEN EXCLUDED.estado = 'justificado'
                THEN COALESCE(EXCLUDED.justificacion, asistencia.justificacion)
              ELSE EXCLUDED.justificacion
            END,
            marcado_por          = EXCLUDED.marcado_por,
            hora_marcacion       = EXCLUDED.hora_marcacion,
            observaciones        = EXCLUDED.observaciones,
            updated_at           = CURRENT_TIMESTAMP
          RETURNING *
        `;
        const r = await client.query(q, [
          reg.matricula_id, asignacion_docente_id, fecha, reg.estado,
          reg.solicitud_permiso_id || null, reg.justificacion || null, marcado_por,
          hora_marcacion, dispositivo || 'web', reg.observaciones || null
        ]);
        resultados.push(r.rows[0]);
      }

      await client.query('COMMIT');
      return resultados;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // Listar asistencia con filtros
  static async findAll(filters = {}) {
    const {
      page = 1, limit = 10,
      matricula_id, asignacion_docente_id,
      fecha, fecha_inicio, fecha_fin, estado
    } = filters;
    const offset = (page - 1) * limit;

    let where = [];
    let params = [];
    let p = 1;

    if (matricula_id) {
      where.push(`a.matricula_id = $${p++}`);
      params.push(matricula_id);
    }
    if (asignacion_docente_id) {
      where.push(`a.asignacion_docente_id = $${p++}`);
      params.push(asignacion_docente_id);
    }
    if (fecha) {
      where.push(`a.fecha = $${p++}`);
      params.push(fecha);
    }
    if (fecha_inicio) {
      where.push(`a.fecha >= $${p++}`);
      params.push(fecha_inicio);
    }
    if (fecha_fin) {
      where.push(`a.fecha <= $${p++}`);
      params.push(fecha_fin);
    }
    if (estado) {
      where.push(`a.estado = $${p++}`);
      params.push(estado);
    }

    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const countResult = await pool.query(
      `SELECT COUNT(*) FROM asistencia a ${whereClause}`,
      params
    );
    const total = parseInt(countResult.rows[0].count);

    const dataQuery = `
      SELECT
        a.*,
        e.nombres           AS estudiante_nombres,
        e.apellidos         AS estudiante_apellidos,
        e.codigo            AS estudiante_codigo,
        mat.nombre          AS materia_nombre,
        u.username          AS marcado_por_username,
        sp.codigo_solicitud AS permiso_codigo
      FROM asistencia a
      INNER JOIN matricula m         ON a.matricula_id = m.id
      INNER JOIN estudiante e        ON m.estudiante_id = e.id
      INNER JOIN asignacion_docente ad ON a.asignacion_docente_id = ad.id
      INNER JOIN grado_materia gm    ON ad.grado_materia_id = gm.id
      INNER JOIN materia mat         ON gm.materia_id = mat.id
      INNER JOIN usuarios u          ON a.marcado_por = u.id
      LEFT JOIN  solicitud_permiso sp ON a.solicitud_permiso_id = sp.id
      ${whereClause}
      ORDER BY a.fecha DESC, e.apellidos, e.nombres
      LIMIT $${p} OFFSET $${p + 1}
    `;

    const result = await pool.query(dataQuery, [...params, limit, offset]);

    return {
      asistencias: result.rows,
      paginacion: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  // Obtener asistencia por ID
  static async findById(id) {
    const query = `
      SELECT
        a.*,
        e.nombres   AS estudiante_nombres,
        e.apellidos AS estudiante_apellidos,
        e.codigo    AS estudiante_codigo,
        mat.nombre  AS materia_nombre,
        u.username  AS marcado_por_username,
        sp.codigo_solicitud AS permiso_codigo
      FROM asistencia a
      INNER JOIN matricula m           ON a.matricula_id = m.id
      INNER JOIN estudiante e          ON m.estudiante_id = e.id
      INNER JOIN asignacion_docente ad ON a.asignacion_docente_id = ad.id
      INNER JOIN grado_materia gm      ON ad.grado_materia_id = gm.id
      INNER JOIN materia mat           ON gm.materia_id = mat.id
      INNER JOIN usuarios u            ON a.marcado_por = u.id
      LEFT JOIN  solicitud_permiso sp  ON a.solicitud_permiso_id = sp.id
      WHERE a.id = $1
    `;
    const result = await pool.query(query, [id]);
    return result.rows[0];
  }

  // Actualizar registro de asistencia
  static async update(id, data) {
    const { estado, justificacion, observaciones, solicitud_permiso_id } = data;

    const query = `
      UPDATE asistencia
      SET
        estado               = COALESCE($1, estado),
        justificacion        = $2,
        observaciones        = $3,
        solicitud_permiso_id = $4,
        updated_at           = CURRENT_TIMESTAMP
      WHERE id = $5
      RETURNING *
    `;

    const result = await pool.query(query, [
      estado, justificacion || null,
      observaciones || null, solicitud_permiso_id || null,
      id
    ]);
    return result.rows[0];
  }

  // Reporte de asistencia (llama al stored procedure)
  static async getReporte({ matricula_id, asignacion_docente_id, fecha_inicio, fecha_fin }) {
    const query = `
      SELECT * FROM reporte_asistencia_estudiante($1, $2, $3, $4)
    `;
    const result = await pool.query(query, [
      matricula_id,
      asignacion_docente_id || null,
      fecha_inicio || null,
      fecha_fin || null
    ]);
    return result.rows;
  }

  // Obtener asistencia del día para una asignación docente (lista de paralelo)
  static async getListaDia({ asignacion_docente_id, fecha }) {
    const query = `
      SELECT
        a.id,
        COALESCE(a.estado, CASE WHEN sp.id IS NOT NULL THEN 'justificado' END) AS estado,
        a.hora_marcacion,
        a.observaciones,
        COALESCE(a.solicitud_permiso_id, sp.id) AS solicitud_permiso_id,
        COALESCE(a.justificacion, CASE WHEN sp.id IS NOT NULL THEN 'Permiso aprobado: ' || sp.motivo END) AS justificacion,
        (sp.id IS NOT NULL) AS tiene_permiso_aprobado,
        sp.id               AS permiso_id,
        sp.codigo_solicitud AS permiso_codigo,
        sp.motivo           AS permiso_motivo,
        sp.es_dia_completo  AS permiso_es_dia_completo,
        sp.hora_inicio      AS permiso_hora_inicio,
        sp.hora_fin         AS permiso_hora_fin,
        sp.descripcion      AS permiso_descripcion,
        m.id                AS matricula_id,
        e.id                AS estudiante_id,
        e.codigo            AS estudiante_codigo,
        e.nombres           AS estudiante_nombres,
        e.apellidos         AS estudiante_apellidos,
        e.foto_url          AS estudiante_foto
      FROM asignacion_docente ad
      -- Con el JOIN directo obtenemos paralelo_id Y periodo_academico_id en un solo paso
      INNER JOIN matricula m
        ON  COALESCE(m.paralelo_cursado_id, m.paralelo_id) = ad.paralelo_id
        AND m.periodo_academico_id = ad.periodo_academico_id
        AND m.estado               = 'activo'
        AND m.deleted_at           IS NULL
      INNER JOIN estudiante e ON e.id = m.estudiante_id
      LEFT JOIN asistencia a
        ON  a.matricula_id          = m.id
        AND a.asignacion_docente_id = $1
        AND a.fecha                 = $2
      LEFT JOIN LATERAL (
        SELECT
          sp1.id,
          sp1.codigo_solicitud,
          sp1.motivo,
          sp1.es_dia_completo,
          sp1.hora_inicio,
          sp1.hora_fin,
          sp1.descripcion
        FROM solicitud_permiso sp1
        WHERE sp1.estudiante_id = e.id
          AND sp1.fecha_ausencia = $2::date
          AND sp1.estado = 'aprobada'
          AND (sp1.asignacion_docente_id = $1 OR sp1.asignacion_docente_id IS NULL)
        ORDER BY (sp1.asignacion_docente_id IS NOT NULL) DESC, sp1.id DESC
        LIMIT 1
      ) sp ON true
      WHERE ad.id     = $1
        AND ad.activo = true
      ORDER BY e.apellidos, e.nombres
    `;

    const result = await pool.query(query, [asignacion_docente_id, fecha]);
    return result.rows;
  }
  static async getMisAsignaciones({ usuario_id, fecha, solo_del_dia = false }) {
    let whereExtra = '';
    if (solo_del_dia) {
      whereExtra = 'AND COALESCE(h_dia.cantidad_bloques, 0) > 0';
    }

    const query = `
      SELECT
        ad.id                     AS asignacion_id,
        ad.es_titular,
        ad.grado_materia_id,
        -- Materia
        mat.id                    AS materia_id,
        mat.nombre                AS materia_nombre,
        mat.codigo                AS materia_codigo,
        mat.color                 AS materia_color,
        -- Grado y nivel
        g.id                      AS grado_id,
        g.nombre                  AS grado_nombre,
        n.nombre                  AS nivel_nombre,
        -- Paralelo y turno
        p.id                      AS paralelo_id,
        p.nombre                  AS paralelo_nombre,
        p.aula,
        t.nombre                  AS turno_nombre,
        t.hora_inicio             AS turno_hora_inicio,
        t.hora_fin                AS turno_hora_fin,
        -- Período académico
        pa.id                     AS periodo_academico_id,
        pa.nombre                 AS periodo_nombre,
        pe.id                     AS periodo_evaluacion_id,
        -- Resumen del día para esta asignación
        COUNT(DISTINCT m.id)      AS total_estudiantes,
        COUNT(DISTINCT a.id)      AS total_marcados,
        COUNT(DISTINCT m.id) - COUNT(DISTINCT a.id) AS total_pendientes,
        COUNT(DISTINCT CASE WHEN a.estado = 'presente'      THEN a.id END) AS presentes,
        COUNT(DISTINCT CASE WHEN a.estado = 'ausente'       THEN a.id END) AS ausentes,
        COUNT(DISTINCT CASE WHEN a.estado = 'tardanza'      THEN a.id END) AS tardanzas,
        COUNT(DISTINCT CASE WHEN a.estado = 'justificado'   THEN a.id END) AS justificados,
        COUNT(DISTINCT CASE WHEN a.estado = 'falta_parcial' THEN a.id END) AS faltas_parciales,
        -- ¿Ya se tomó asistencia hoy? (true si todos están marcados)
        CASE
          WHEN COUNT(DISTINCT m.id) > 0 AND COUNT(DISTINCT m.id) = COUNT(DISTINCT a.id) THEN true
          ELSE false
        END                       AS asistencia_completa,
        -- Información del Horario
        COALESCE(h_dia.cantidad_bloques, 0) > 0 AS tiene_clase_hoy,
        COALESCE(h_dia.cantidad_bloques, 0)     AS total_bloques_dia,
        h_dia.horarios_texto                    AS horarios_dia,
        h_dia.hora_inicio                       AS hora_inicio_dia,
        h_dia.hora_fin                          AS hora_fin_dia,
        h_dia.aula_horario                      AS aula_dia,
        COALESCE(h_gen.dias_con_clase, '{}')    AS dias_con_clase,
        h_gen.dias_texto                        AS dias_texto
      FROM docente d
      INNER JOIN asignacion_docente ad  ON ad.docente_id          = d.id
                                       AND ad.activo              = true
                                       AND ad.deleted_at          IS NULL
      INNER JOIN grado_materia gm       ON ad.grado_materia_id    = gm.id
      INNER JOIN materia mat            ON gm.materia_id          = mat.id
      INNER JOIN grado g                ON gm.grado_id            = g.id
      INNER JOIN nivel_academico n      ON g.nivel_academico_id   = n.id
      INNER JOIN paralelo p             ON ad.paralelo_id         = p.id
      INNER JOIN turno t                ON p.turno_id             = t.id
      INNER JOIN periodo_academico pa   ON ad.periodo_academico_id = pa.id
      LEFT JOIN periodo_evaluacion pe
        ON  pe.periodo_academico_id = pa.id
        AND pe.activo               = true
        AND CURRENT_DATE BETWEEN pe.fecha_inicio AND pe.fecha_fin
      -- Matrículas activas de ese paralelo/período
      LEFT JOIN matricula m
        ON  COALESCE(m.paralelo_cursado_id, m.paralelo_id) = ad.paralelo_id
        AND m.periodo_academico_id = ad.periodo_academico_id
        AND m.estado               = 'activo'
        AND m.deleted_at           IS NULL
      -- Asistencia del día solicitado
      LEFT JOIN asistencia a
        ON  a.matricula_id          = m.id
        AND a.asignacion_docente_id = ad.id
        AND a.fecha                 = $2
      LEFT JOIN LATERAL (
        SELECT 
          COUNT(hd.id) AS cantidad_bloques,
          STRING_AGG(CONCAT(SUBSTRING(bh.hora_inicio::text FROM 1 FOR 5), ' - ', SUBSTRING(bh.hora_fin::text FROM 1 FOR 5)), ', ' ORDER BY bh.hora_inicio) AS horarios_texto,
          MIN(bh.hora_inicio) AS hora_inicio,
          MAX(bh.hora_fin) AS hora_fin,
          STRING_AGG(DISTINCT hd.aula, ', ') AS aula_horario
        FROM horario_detalle hd
        JOIN horario h ON hd.horario_id = h.id
        JOIN bloque_horario bh ON hd.bloque_horario_id = bh.id
        WHERE (hd.asignacion_docente_id = ad.id OR (hd.asignacion_docente_id IS NULL AND hd.grado_materia_id = ad.grado_materia_id AND h.paralelo_id = ad.paralelo_id))
          AND hd.activo = true
          AND h.estado = 'publicado'
          AND h.deleted_at IS NULL
          AND hd.dia_semana = EXTRACT(ISODOW FROM $2::date)::integer
      ) h_dia ON true
      LEFT JOIN LATERAL (
        SELECT 
          ARRAY_AGG(DISTINCT hd.dia_semana ORDER BY hd.dia_semana) AS dias_con_clase,
          STRING_AGG(DISTINCT 
            CASE hd.dia_semana 
              WHEN 1 THEN 'Lun' 
              WHEN 2 THEN 'Mar' 
              WHEN 3 THEN 'Mié' 
              WHEN 4 THEN 'Jue' 
              WHEN 5 THEN 'Vie' 
              WHEN 6 THEN 'Sáb' 
            END, ', ') AS dias_texto
        FROM horario_detalle hd
        JOIN horario h ON hd.horario_id = h.id
        WHERE (hd.asignacion_docente_id = ad.id OR (hd.asignacion_docente_id IS NULL AND hd.grado_materia_id = ad.grado_materia_id AND h.paralelo_id = ad.paralelo_id))
          AND hd.activo = true
          AND h.estado = 'publicado'
          AND h.deleted_at IS NULL
      ) h_gen ON true
      WHERE d.usuario_id = $1
        ${whereExtra}
      GROUP BY
        ad.id, ad.es_titular,
        mat.id, mat.nombre, mat.codigo, mat.color,
        g.id, g.nombre, g.orden, n.nombre, n.orden,
        p.id, p.nombre, p.aula,
        t.nombre, t.hora_inicio, t.hora_fin,
        pa.id, pa.nombre, pe.id,
        h_dia.cantidad_bloques, h_dia.horarios_texto, h_dia.hora_inicio, h_dia.hora_fin, h_dia.aula_horario,
        h_gen.dias_con_clase, h_gen.dias_texto
      ORDER BY n.orden ASC, g.orden ASC, p.nombre ASC, mat.nombre ASC
    `;

    const result = await pool.query(query, [usuario_id, fecha]);
    return result.rows;
  }
  static async getReporteClase({ asignacion_docente_id, fecha_inicio = null, fecha_fin = null }) {
    const query = `
      SELECT * FROM reporte_asistencia_clase($1, $2, $3)
    `;
    const result = await pool.query(query, [asignacion_docente_id, fecha_inicio, fecha_fin]);
    return result.rows;
  }
 
  // Resumen agregado de la clase (totales en un solo row)
  static async getResumenClase({ asignacion_docente_id, fecha_inicio = null, fecha_fin = null }) {
    const query = `
      SELECT * FROM resumen_asistencia_clase($1, $2, $3)
    `;
    const result = await pool.query(query, [asignacion_docente_id, fecha_inicio, fecha_fin]);
    return result.rows[0] || null;
  }
 
  // Eliminar registro (soft: pone estado null no, eliminación real solo admin)
  // Para el docente usamos update → en vez de delete proveemos corrección
  static async corregir(id, { estado, justificacion, observaciones, solicitud_permiso_id, corregido_por }) {
    // Primero verificar que existe
    const check = await pool.query('SELECT id FROM asistencia WHERE id = $1', [id]);
    if (!check.rows[0]) throw new Error('Registro de asistencia no encontrado');
 
    const query = `
      UPDATE asistencia
      SET
        estado               = COALESCE($1, estado),
        justificacion        = $2,
        observaciones        = $3,
        solicitud_permiso_id = $4,
        marcado_por          = $5,
        updated_at           = CURRENT_TIMESTAMP
      WHERE id = $6
      RETURNING *
    `;
    const result = await pool.query(query, [
      estado,
      justificacion        || null,
      observaciones        || null,
      solicitud_permiso_id || null,
      corregido_por,
      id,
    ]);
    return result.rows[0];
  }
}

export { SolicitudPermiso, Asistencia };