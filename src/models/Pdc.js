// models/Pdc.js
import { pool } from '../db/pool.js';

export const PDC_CUOTA_MENSUAL = Math.max(
  1,
  parseInt(process.env.PDC_CUOTA_MENSUAL || '20', 10) || 20
);

export const INCLUIR_DECIDIR_V1 = false; // Constante reservada para activar DECIDIR en fase 2

class Pdc {
  static async findDocenteByUsuarioId(usuarioId, client = null) {
    const db = client || pool;
    const { rows } = await db.query(
      `SELECT id, usuario_id, codigo, nombres, apellido_paterno, apellido_materno, apellidos, especialidad
       FROM docente
       WHERE usuario_id = $1 AND deleted_at IS NULL AND activo = true
       LIMIT 1`,
      [usuarioId]
    );
    return rows[0] || null;
  }

  /**
   * Opciones de curso (grado + materia) y periodo académico donde el docente tiene asignación activa.
   */
  static async getOpcionesDocente(docenteId) {
    const { rows } = await pool.query(
      `SELECT DISTINCT
         ad.grado_materia_id,
         ad.periodo_academico_id,
         g.id AS grado_id,
         g.nombre AS grado_nombre,
         g.orden AS grado_orden,
         na.nombre AS nivel_nombre,
         na.codigo AS nivel_codigo,
         m.id AS materia_id,
         m.nombre AS materia_nombre,
         m.codigo AS materia_codigo,
         pa.nombre AS periodo_nombre,
         pa.activo AS periodo_activo
       FROM asignacion_docente ad
       INNER JOIN grado_materia gm ON ad.grado_materia_id = gm.id
       INNER JOIN grado g ON gm.grado_id = g.id
       INNER JOIN nivel_academico na ON g.nivel_academico_id = na.id
       INNER JOIN materia m ON gm.materia_id = m.id
       INNER JOIN periodo_academico pa ON ad.periodo_academico_id = pa.id
       WHERE ad.docente_id = $1
         AND ad.deleted_at IS NULL
         AND ad.activo = true
       ORDER BY pa.activo DESC, g.orden ASC, m.nombre ASC`,
      [docenteId]
    );
    return rows;
  }

  static async verificarAsignacion(docenteId, gradoMateriaId, periodoAcademicoId, client = null) {
    const db = client || pool;
    const { rows } = await db.query(
      `SELECT
         ad.grado_materia_id,
         ad.periodo_academico_id,
         g.nombre AS grado_nombre,
         na.nombre AS nivel_nombre,
         m.nombre AS materia_nombre,
         pa.nombre AS periodo_nombre
       FROM asignacion_docente ad
       INNER JOIN grado_materia gm ON ad.grado_materia_id = gm.id
       INNER JOIN grado g ON gm.grado_id = g.id
       INNER JOIN nivel_academico na ON g.nivel_academico_id = na.id
       INNER JOIN materia m ON gm.materia_id = m.id
       INNER JOIN periodo_academico pa ON ad.periodo_academico_id = pa.id
       WHERE ad.docente_id = $1
         AND ad.grado_materia_id = $2
         AND ad.periodo_academico_id = $3
         AND ad.deleted_at IS NULL
         AND ad.activo = true
       LIMIT 1`,
      [docenteId, gradoMateriaId, periodoAcademicoId]
    );
    return rows[0] || null;
  }

  static async getNextNumero(docenteId, periodoAcademicoId, gradoMateriaId, trimestre) {
    const { rows } = await pool.query(
      `SELECT COALESCE(MAX(numero), 0) + 1 AS siguiente
       FROM pdc
       WHERE docente_id = $1
         AND periodo_academico_id = $2
         AND grado_materia_id = $3
         AND trimestre = $4
         AND eliminado_en IS NULL`,
      [docenteId, periodoAcademicoId, gradoMateriaId, trimestre]
    );
    return Number(rows[0]?.siguiente || 1);
  }

  /**
   * Calcula cuota mensual en zona horaria America/La_Paz.
   */
  static async getCuotaMensual(docenteId, client = null) {
    const db = client || pool;
    const { rows } = await db.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE exitoso = true
             AND date_trunc('month', creado_en AT TIME ZONE 'America/La_Paz') =
                 date_trunc('month', now() AT TIME ZONE 'America/La_Paz')
         )::int AS usadas,
         to_char(
           (date_trunc('month', now() AT TIME ZONE 'America/La_Paz') + interval '1 month')::date,
           'YYYY-MM-DD'
         ) AS reinicia_el
       FROM pdc_uso_ia
       WHERE docente_id = $1`,
      [docenteId]
    );

    const usadas = rows[0]?.usadas ?? 0;
    const limite = PDC_CUOTA_MENSUAL;
    return {
      limite,
      usadas,
      restantes: Math.max(0, limite - usadas),
      reinicia_el: rows[0]?.reinicia_el,
    };
  }

  static async registrarUsoIA(
    {
      docente_id,
      pdc_id = null,
      tipo,
      alcance = null,
      restriccion = null,
      tokens_entrada = null,
      tokens_salida = null,
      exitoso,
      error = null,
    },
    client = null
  ) {
    const db = client || pool;
    const { rows } = await db.query(
      `INSERT INTO pdc_uso_ia (
         docente_id, pdc_id, tipo, alcance, restriccion,
         tokens_entrada, tokens_salida, exitoso, error
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        docente_id,
        pdc_id,
        tipo,
        alcance,
        restriccion,
        tokens_entrada,
        tokens_salida,
        exitoso,
        error,
      ]
    );
    return rows[0];
  }

  static async findAllByDocente(docenteId, filters = {}) {
    const {
      page = 1,
      limit = 20,
      periodo_academico_id,
      trimestre,
      grado_materia_id,
      estado,
      q,
    } = filters;
    const offset = (page - 1) * limit;

    const conditions = ['p.docente_id = $1', 'p.eliminado_en IS NULL'];
    const params = [docenteId];
    let idx = 2;

    if (periodo_academico_id) {
      conditions.push(`p.periodo_academico_id = $${idx++}`);
      params.push(Number(periodo_academico_id));
    }
    if (trimestre) {
      conditions.push(`p.trimestre = $${idx++}`);
      params.push(Number(trimestre));
    }
    if (grado_materia_id) {
      conditions.push(`p.grado_materia_id = $${idx++}`);
      params.push(Number(grado_materia_id));
    }
    if (estado) {
      conditions.push(`p.estado = $${idx++}`);
      params.push(estado);
    }
    if (q && q.trim()) {
      conditions.push(`(p.contenidos_input ILIKE $${idx} OR g.nombre ILIKE $${idx} OR m.nombre ILIKE $${idx})`);
      params.push(`%${q.trim()}%`);
      idx++;
    }

    const where = conditions.join(' AND ');

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM pdc p
       INNER JOIN grado_materia gm ON p.grado_materia_id = gm.id
       INNER JOIN grado g ON gm.grado_id = g.id
       INNER JOIN materia m ON gm.materia_id = m.id
       WHERE ${where}`,
      params
    );

    const listParams = [...params, Number(limit), Number(offset)];
    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.docente_id,
         p.periodo_academico_id,
         p.grado_materia_id,
         p.nivel,
         p.numero,
         p.trimestre,
         to_char(p.fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio,
         to_char(p.fecha_fin, 'YYYY-MM-DD') AS fecha_fin,
         p.semanas,
         p.contenidos_input,
         p.estado,
         p.version,
         (p.contenido_anterior IS NOT NULL) AS puede_deshacer,
         p.creado_en,
         p.actualizado_en,
         g.nombre AS grado_nombre,
         na.nombre AS nivel_nombre,
         m.nombre AS materia_nombre,
         pa.nombre AS periodo_nombre
       FROM pdc p
       INNER JOIN grado_materia gm ON p.grado_materia_id = gm.id
       INNER JOIN grado g ON gm.grado_id = g.id
       INNER JOIN nivel_academico na ON g.nivel_academico_id = na.id
       INNER JOIN materia m ON gm.materia_id = m.id
       INNER JOIN periodo_academico pa ON p.periodo_academico_id = pa.id
       WHERE ${where}
       ORDER BY p.actualizado_en DESC, p.id DESC
       LIMIT $${idx++} OFFSET $${idx}`,
      listParams
    );

    const total = countRes.rows[0]?.total ?? 0;
    return {
      items: rows,
      pagination: {
        total,
        page: Number(page),
        limit: Number(limit),
        totalPages: Math.max(1, Math.ceil(total / Number(limit))),
      },
    };
  }

  static async findByIdAndDocente(id, docenteId, client = null) {
    const db = client || pool;
    const { rows } = await db.query(
      `SELECT
         p.id,
         p.docente_id,
         p.periodo_academico_id,
         p.grado_materia_id,
         p.nivel,
         p.numero,
         p.trimestre,
         to_char(p.fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio,
         to_char(p.fecha_fin, 'YYYY-MM-DD') AS fecha_fin,
         p.semanas,
         p.contenidos_input,
         p.prompt_adicional,
         p.con_adaptaciones_generales,
         p.con_adaptaciones_significativas,
         p.contenido,
         p.schema_version,
         (p.contenido_anterior IS NOT NULL) AS puede_deshacer,
         p.contenido_anterior,
         p.estado,
         p.version,
         p.creado_en,
         p.actualizado_en,
         d.nombres AS docente_nombres,
         d.apellidos AS docente_apellidos,
         g.nombre AS grado_nombre,
         na.nombre AS nivel_nombre,
         m.nombre AS materia_nombre,
         pa.nombre AS periodo_nombre
       FROM pdc p
       INNER JOIN docente d ON p.docente_id = d.id
       INNER JOIN grado_materia gm ON p.grado_materia_id = gm.id
       INNER JOIN grado g ON gm.grado_id = g.id
       INNER JOIN nivel_academico na ON g.nivel_academico_id = na.id
       INNER JOIN materia m ON gm.materia_id = m.id
       INNER JOIN periodo_academico pa ON p.periodo_academico_id = pa.id
       WHERE p.id = $1 AND p.docente_id = $2 AND p.eliminado_en IS NULL
       LIMIT 1`,
      [id, docenteId]
    );
    return rows[0] || null;
  }

  static async create(data, client = null) {
    const db = client || pool;
    const {
      docente_id,
      periodo_academico_id,
      grado_materia_id,
      nivel = 'SECUNDARIA',
      numero,
      trimestre,
      fecha_inicio,
      fecha_fin,
      semanas,
      contenidos_input,
      prompt_adicional = null,
      con_adaptaciones_generales = true,
      con_adaptaciones_significativas = false,
      contenido,
    } = data;

    const { rows } = await db.query(
      `INSERT INTO pdc (
         docente_id, periodo_academico_id, grado_materia_id, nivel,
         numero, trimestre, fecha_inicio, fecha_fin, semanas,
         contenidos_input, prompt_adicional,
         con_adaptaciones_generales, con_adaptaciones_significativas,
         contenido, schema_version
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,1)
       RETURNING id`,
      [
        docente_id,
        periodo_academico_id,
        grado_materia_id,
        nivel,
        numero,
        trimestre,
        fecha_inicio,
        fecha_fin,
        semanas,
        contenidos_input,
        prompt_adicional,
        con_adaptaciones_generales,
        con_adaptaciones_significativas,
        JSON.stringify(contenido),
      ]
    );
    return this.findByIdAndDocente(rows[0].id, docente_id, db);
  }

  /**
   * Guardado automático con control de concurrencia optimista.
   */
  static async updateContenido(id, docenteId, contenido, expectedVersion) {
    const current = await this.findByIdAndDocente(id, docenteId);
    if (!current) return { status: 'NOT_FOUND' };
    if (current.estado === 'FINALIZADO') return { status: 'LOCKED', current };
    if (current.version !== expectedVersion) {
      return { status: 'CONFLICT', currentVersion: current.version, current };
    }

    const { rows } = await pool.query(
      `UPDATE pdc
       SET contenido = $1,
           semanas = $2,
           version = version + 1,
           actualizado_en = now()
       WHERE id = $3 AND docente_id = $4 AND version = $5 AND estado = 'BORRADOR' AND eliminado_en IS NULL
       RETURNING version, actualizado_en`,
      [
        JSON.stringify(contenido),
        Math.min(12, Math.max(1, contenido.bloques.length)),
        id,
        docenteId,
        expectedVersion,
      ]
    );

    if (!rows[0]) {
      const refreshed = await this.findByIdAndDocente(id, docenteId);
      return { status: 'CONFLICT', currentVersion: refreshed?.version, current: refreshed };
    }

    return { status: 'OK', version: rows[0].version, actualizado_en: rows[0].actualizado_en };
  }

  static async updateMeta(id, docenteId, meta) {
    const current = await this.findByIdAndDocente(id, docenteId);
    if (!current) return { status: 'NOT_FOUND' };
    if (current.estado === 'FINALIZADO') return { status: 'LOCKED' };

    const fields = [];
    const params = [];
    let idx = 1;

    if (meta.numero !== undefined) {
      fields.push(`numero = $${idx++}`);
      params.push(meta.numero);
    }
    if (meta.trimestre !== undefined) {
      fields.push(`trimestre = $${idx++}`);
      params.push(meta.trimestre);
    }
    if (meta.fecha_inicio !== undefined) {
      fields.push(`fecha_inicio = $${idx++}`);
      params.push(meta.fecha_inicio);
    }
    if (meta.fecha_fin !== undefined) {
      fields.push(`fecha_fin = $${idx++}`);
      params.push(meta.fecha_fin);
    }

    if (fields.length === 0) return { status: 'OK', pdc: current };

    fields.push(`version = version + 1`, `actualizado_en = now()`);
    params.push(id, docenteId);

    await pool.query(
      `UPDATE pdc SET ${fields.join(', ')}
       WHERE id = $${idx++} AND docente_id = $${idx} AND eliminado_en IS NULL`,
      params
    );

    return { status: 'OK', pdc: await this.findByIdAndDocente(id, docenteId) };
  }

  static async saveRegenerado(id, docenteId, nuevoContenido, client = null) {
    const db = client || pool;
    await db.query(
      `UPDATE pdc
       SET contenido_anterior = contenido,
           contenido = $1,
           semanas = $2,
           version = version + 1,
           actualizado_en = now()
       WHERE id = $3 AND docente_id = $4 AND eliminado_en IS NULL`,
      [
        JSON.stringify(nuevoContenido),
        Math.min(12, Math.max(1, nuevoContenido.bloques.length)),
        id,
        docenteId,
      ]
    );
    return this.findByIdAndDocente(id, docenteId, db);
  }

  static async deshacer(id, docenteId) {
    const current = await this.findByIdAndDocente(id, docenteId);
    if (!current) return { status: 'NOT_FOUND' };
    if (current.estado === 'FINALIZADO') return { status: 'LOCKED' };
    if (!current.contenido_anterior) return { status: 'NO_HISTORY' };

    await pool.query(
      `UPDATE pdc
       SET contenido = contenido_anterior,
           contenido_anterior = NULL,
           semanas = jsonb_array_length(contenido_anterior->'bloques'),
           version = version + 1,
           actualizado_en = now()
       WHERE id = $1 AND docente_id = $2 AND eliminado_en IS NULL`,
      [id, docenteId]
    );

    return { status: 'OK', pdc: await this.findByIdAndDocente(id, docenteId) };
  }

  static async duplicar(id, docenteId) {
    const current = await this.findByIdAndDocente(id, docenteId);
    if (!current) return null;

    const siguienteNumero = await this.getNextNumero(
      docenteId,
      current.periodo_academico_id,
      current.grado_materia_id,
      current.trimestre
    );

    return this.create({
      docente_id: docenteId,
      periodo_academico_id: current.periodo_academico_id,
      grado_materia_id: current.grado_materia_id,
      nivel: current.nivel,
      numero: siguienteNumero,
      trimestre: current.trimestre,
      fecha_inicio: current.fecha_inicio,
      fecha_fin: current.fecha_fin,
      semanas: current.semanas,
      contenidos_input: current.contenidos_input,
      prompt_adicional: current.prompt_adicional,
      con_adaptaciones_generales: current.con_adaptaciones_generales,
      con_adaptaciones_significativas: current.con_adaptaciones_significativas,
      contenido: current.contenido,
    });
  }

  static async updateEstado(id, docenteId, estado) {
    const { rowCount } = await pool.query(
      `UPDATE pdc
       SET estado = $1,
           version = version + 1,
           actualizado_en = now()
       WHERE id = $2 AND docente_id = $3 AND eliminado_en IS NULL`,
      [estado, id, docenteId]
    );
    if (!rowCount) return null;
    return this.findByIdAndDocente(id, docenteId);
  }

  static async softDelete(id, docenteId) {
    const { rowCount } = await pool.query(
      `UPDATE pdc
       SET eliminado_en = now(),
           actualizado_en = now()
       WHERE id = $1 AND docente_id = $2 AND eliminado_en IS NULL`,
      [id, docenteId]
    );
    return rowCount > 0;
  }
}

export default Pdc;
