// models/CursoVacacional.js
import { pool } from '../db/pool.js';

// =============================================
// PAQUETE VACACIONAL
// =============================================
class PaqueteVacacional {
  static async findAll(filters = {}) {
    const { search, activo, periodo_vacacional_id, tipo_regla, soloActivos = false } = filters;

    const whereConditions = ['p.deleted_at IS NULL'];
    const queryParams = [];
    let paramCounter = 1;

    if (soloActivos) {
      whereConditions.push('p.activo = true');
    } else if (activo !== undefined) {
      whereConditions.push(`p.activo = $${paramCounter}`);
      queryParams.push(activo);
      paramCounter++;
    }

    if (periodo_vacacional_id) {
      whereConditions.push(`p.periodo_vacacional_id = $${paramCounter}`);
      queryParams.push(periodo_vacacional_id);
      paramCounter++;
    }

    if (tipo_regla) {
      whereConditions.push(`p.tipo_regla = $${paramCounter}`);
      queryParams.push(tipo_regla);
      paramCounter++;
    }

    if (search) {
      whereConditions.push(`(p.nombre ILIKE $${paramCounter} OR COALESCE(p.descripcion, '') ILIKE $${paramCounter})`);
      queryParams.push(`%${search}%`);
      paramCounter++;
    }

    const query = `
      SELECT p.*,
        pv.nombre as periodo_nombre,
        pv.codigo as periodo_codigo,
        (SELECT COUNT(DISTINCT COALESCE(iv.codigo_grupo, iv.id::text))
         FROM inscripcion_vacacional iv
         WHERE iv.paquete_id = p.id AND iv.deleted_at IS NULL) as total_inscripciones
      FROM paquete_vacacional p
      LEFT JOIN periodo_vacacional pv ON p.periodo_vacacional_id = pv.id
      WHERE ${whereConditions.join(' AND ')}
      ORDER BY pv.anio DESC NULLS LAST,
               CASE WHEN p.tipo_regla = 'paquete_fijo' THEN 0 ELSE 1 END,
               p.cantidad_cursos ASC,
               p.precio ASC
    `;
    const result = await pool.query(query, queryParams);
    return result.rows;
  }

  static async findByPeriodo(periodo_vacacional_id, client = null) {
    const conn = client || pool;
    const query = `
      SELECT * FROM paquete_vacacional
      WHERE periodo_vacacional_id = $1 AND activo = true AND deleted_at IS NULL
      ORDER BY cantidad_cursos ASC, precio ASC
    `;
    const result = await conn.query(query, [periodo_vacacional_id]);
    return result.rows;
  }

  static async findById(id, { incluirInactivos = false } = {}) {
    const activoCond = incluirInactivos ? '' : 'AND p.activo = true';
    const query = `
      SELECT p.*,
        pv.nombre as periodo_nombre,
        pv.codigo as periodo_codigo
      FROM paquete_vacacional p
      LEFT JOIN periodo_vacacional pv ON p.periodo_vacacional_id = pv.id
      WHERE p.id = $1 AND p.deleted_at IS NULL ${activoCond}
    `;
    const result = await pool.query(query, [id]);
    return result.rows[0];
  }

  static async findByCantidad(cantidad_cursos, periodo_vacacional_id = null) {
    const params = [cantidad_cursos];
    let periodoCond = '';
    if (periodo_vacacional_id) {
      periodoCond = 'AND periodo_vacacional_id = $2';
      params.push(periodo_vacacional_id);
    }
    const query = `
      SELECT * FROM paquete_vacacional
      WHERE cantidad_cursos = $1 AND activo = true AND deleted_at IS NULL ${periodoCond}
    `;
    const result = await pool.query(query, params);
    return result.rows[0];
  }

  static async create(data) {
    const {
      periodo_vacacional_id,
      nombre,
      tipo_regla = 'paquete_fijo',
      cantidad_cursos,
      precio,
      descripcion,
      activo,
    } = data;
    const query = `
      INSERT INTO paquete_vacacional (periodo_vacacional_id, nombre, tipo_regla, cantidad_cursos, precio, descripcion, activo)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `;
    const result = await pool.query(query, [
      parseInt(periodo_vacacional_id, 10),
      nombre.trim(),
      tipo_regla || 'paquete_fijo',
      parseInt(cantidad_cursos, 10),
      parseFloat(precio),
      descripcion?.trim() || null,
      activo ?? true,
    ]);
    return result.rows[0];
  }

  static async update(id, data) {
    const {
      periodo_vacacional_id,
      nombre,
      tipo_regla,
      cantidad_cursos,
      precio,
      descripcion,
      activo,
    } = data;
    const actualizarDescripcion = descripcion !== undefined;
    const query = `
      UPDATE paquete_vacacional
      SET periodo_vacacional_id = COALESCE($1, periodo_vacacional_id),
          nombre = COALESCE($2, nombre),
          tipo_regla = COALESCE($3, tipo_regla),
          cantidad_cursos = COALESCE($4, cantidad_cursos),
          precio = COALESCE($5, precio),
          descripcion = CASE WHEN $6::boolean THEN $7 ELSE descripcion END,
          activo = COALESCE($8, activo),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $9 AND deleted_at IS NULL
      RETURNING *
    `;
    const result = await pool.query(query, [
      periodo_vacacional_id !== undefined ? parseInt(periodo_vacacional_id, 10) : null,
      nombre !== undefined ? nombre.trim() : null,
      tipo_regla !== undefined ? tipo_regla : null,
      cantidad_cursos !== undefined ? parseInt(cantidad_cursos, 10) : null,
      precio !== undefined ? parseFloat(precio) : null,
      actualizarDescripcion,
      actualizarDescripcion ? (descripcion?.trim() || null) : null,
      activo !== undefined ? activo : null,
      id,
    ]);
    return result.rows[0];
  }

  static async softDelete(id) {
    const query = `
      UPDATE paquete_vacacional
      SET deleted_at = CURRENT_TIMESTAMP,
          activo = false,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING id
    `;
    const result = await pool.query(query, [id]);
    return result.rows[0];
  }
}

// =============================================
// PERIODO VACACIONAL
// =============================================
class PeriodoVacacional {
  static async create(data) {
    const {
      nombre, codigo, tipo, anio, fecha_inicio, fecha_fin,
      fecha_inicio_inscripciones, fecha_fin_inscripciones,
      activo, permite_inscripciones, descripcion
    } = data;

    const query = `
      INSERT INTO periodo_vacacional (
        nombre, codigo, tipo, anio, fecha_inicio, fecha_fin,
        fecha_inicio_inscripciones, fecha_fin_inscripciones,
        activo, permite_inscripciones, descripcion
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `;

    const result = await pool.query(query, [
      nombre, codigo, tipo, anio, fecha_inicio, fecha_fin,
      fecha_inicio_inscripciones, fecha_fin_inscripciones,
      activo ?? true, permite_inscripciones ?? true, descripcion
    ]);

    return result.rows[0];
  }

  static async findAll(filters = {}) {
    const { page = 1, limit = 10, search, tipo, anio, activo } = filters;
    const offset = (page - 1) * limit;

    let whereConditions = ['pv.deleted_at IS NULL'];
    let queryParams = [];
    let paramCounter = 1;

    if (search) {
      whereConditions.push(`(
        pv.nombre ILIKE $${paramCounter} OR 
        pv.codigo ILIKE $${paramCounter}
      )`);
      queryParams.push(`%${search}%`);
      paramCounter++;
    }

    if (tipo) {
      whereConditions.push(`pv.tipo = $${paramCounter}`);
      queryParams.push(tipo);
      paramCounter++;
    }

    if (anio) {
      whereConditions.push(`pv.anio = $${paramCounter}`);
      queryParams.push(anio);
      paramCounter++;
    }

    if (activo !== undefined) {
      whereConditions.push(`pv.activo = $${paramCounter}`);
      queryParams.push(activo);
      paramCounter++;
    }

    const whereClause = whereConditions.join(' AND ');

    const countQuery = `
      SELECT COUNT(*)
      FROM periodo_vacacional pv
      WHERE ${whereClause}
    `;
    const countResult = await pool.query(countQuery, queryParams);
    const total = parseInt(countResult.rows[0].count);

    const dataQuery = `
      SELECT pv.*,
        (SELECT COUNT(*) FROM curso_vacacional cv 
         WHERE cv.periodo_vacacional_id = pv.id AND cv.deleted_at IS NULL) as total_cursos,
        (SELECT COALESCE(SUM(cv.cupos_ocupados), 0) FROM curso_vacacional cv 
         WHERE cv.periodo_vacacional_id = pv.id AND cv.deleted_at IS NULL) as total_inscritos
      FROM periodo_vacacional pv
      WHERE ${whereClause}
      ORDER BY pv.anio DESC, pv.fecha_inicio DESC
      LIMIT $${paramCounter} OFFSET $${paramCounter + 1}
    `;

    const result = await pool.query(dataQuery, [...queryParams, limit, offset]);

    return {
      periodos: result.rows,
      paginacion: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  static async findById(id) {
    const query = `
      SELECT pv.*,
        (SELECT COUNT(*) FROM curso_vacacional cv 
         WHERE cv.periodo_vacacional_id = pv.id AND cv.deleted_at IS NULL) as total_cursos,
        (SELECT COALESCE(SUM(cv.cupos_ocupados), 0) FROM curso_vacacional cv 
         WHERE cv.periodo_vacacional_id = pv.id AND cv.deleted_at IS NULL) as total_inscritos,
        (SELECT COALESCE(SUM(cv.cupos_totales), 0) FROM curso_vacacional cv 
         WHERE cv.periodo_vacacional_id = pv.id AND cv.deleted_at IS NULL) as total_cupos
      FROM periodo_vacacional pv
      WHERE pv.id = $1 AND pv.deleted_at IS NULL
    `;

    const result = await pool.query(query, [id]);
    return result.rows[0];
  }

  static async update(id, data) {
    const {
      nombre, tipo, anio, fecha_inicio, fecha_fin,
      fecha_inicio_inscripciones, fecha_fin_inscripciones,
      activo, permite_inscripciones, descripcion
    } = data;

    const query = `
      UPDATE periodo_vacacional
      SET nombre = $1, tipo = $2, anio = $3, fecha_inicio = $4,
          fecha_fin = $5, fecha_inicio_inscripciones = $6,
          fecha_fin_inscripciones = $7, activo = $8,
          permite_inscripciones = $9, descripcion = $10,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $11 AND deleted_at IS NULL
      RETURNING *
    `;

    const result = await pool.query(query, [
      nombre, tipo, anio, fecha_inicio, fecha_fin,
      fecha_inicio_inscripciones, fecha_fin_inscripciones,
      activo, permite_inscripciones, descripcion, id
    ]);

    return result.rows[0];
  }

  static async softDelete(id) {
    const query = `
      UPDATE periodo_vacacional
      SET deleted_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING id
    `;
    const result = await pool.query(query, [id]);
    return result.rows[0];
  }

  static async getActivo() {
    const query = `
      SELECT * FROM periodo_vacacional
      WHERE activo = true 
        AND permite_inscripciones = true
        AND CURRENT_DATE BETWEEN fecha_inicio_inscripciones AND fecha_fin_inscripciones
        AND deleted_at IS NULL
      ORDER BY fecha_inicio DESC
      LIMIT 1
    `;
    const result = await pool.query(query);
    return result.rows[0];
  }
}

// =============================================
// CURSO VACACIONAL
// =============================================
class CursoVacacional {
  static async create(data, client = null) {
    const conn = client || pool;

    const {
      periodo_vacacional_id, materia_id, grado_id, nombre, codigo,
      descripcion, fecha_inicio, fecha_fin, dias_semana, hora_inicio,
      hora_fin, cupos_totales, costo, aula, requisitos, activo,
      foto_url, foto_public_id
    } = data;

    const query = `
      INSERT INTO curso_vacacional (
        periodo_vacacional_id, materia_id, grado_id, nombre, codigo,
        descripcion, fecha_inicio, fecha_fin, dias_semana, hora_inicio,
        hora_fin, cupos_totales, cupos_ocupados, costo, aula, requisitos, 
        activo, foto_url, foto_public_id
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
      RETURNING *
    `;

    const result = await conn.query(query, [
      periodo_vacacional_id, materia_id, grado_id, nombre, codigo,
      descripcion, fecha_inicio, fecha_fin, dias_semana, hora_inicio,
      hora_fin, cupos_totales, 0, costo, aula, requisitos, activo ?? true,
      foto_url || null, foto_public_id || null
    ]);

    return result.rows[0];
  }

  static async findAll(filters = {}) {
    const { 
      page = 1, limit = 10, search, periodo_vacacional_id, 
      grado_id, activo, con_cupos 
    } = filters;
    const offset = (page - 1) * limit;

    let whereConditions = ['cv.deleted_at IS NULL'];
    let queryParams = [];
    let paramCounter = 1;

    if (search) {
      whereConditions.push(`(
        cv.nombre ILIKE $${paramCounter} OR 
        cv.codigo ILIKE $${paramCounter}
      )`);
      queryParams.push(`%${search}%`);
      paramCounter++;
    }

    if (periodo_vacacional_id) {
      whereConditions.push(`cv.periodo_vacacional_id = $${paramCounter}`);
      queryParams.push(periodo_vacacional_id);
      paramCounter++;
    }

    if (grado_id) {
      whereConditions.push(`cv.grado_id = $${paramCounter}`);
      queryParams.push(grado_id);
      paramCounter++;
    }

    if (activo !== undefined) {
      whereConditions.push(`cv.activo = $${paramCounter}`);
      queryParams.push(activo);
      paramCounter++;
    }

    if (con_cupos === true || con_cupos === 'true') {
      whereConditions.push(`cv.cupos_disponibles > 0`);
    }

    const whereClause = whereConditions.join(' AND ');

    const countQuery = `
      SELECT COUNT(*)
      FROM curso_vacacional cv
      WHERE ${whereClause}
    `;
    const countResult = await pool.query(countQuery, queryParams);
    const total = parseInt(countResult.rows[0].count);

    const dataQuery = `
      SELECT cv.*,
        pv.nombre as periodo_nombre,
        pv.tipo as periodo_tipo,
        g.nombre as grado_nombre,
        m.nombre as materia_nombre
      FROM curso_vacacional cv
      INNER JOIN periodo_vacacional pv ON cv.periodo_vacacional_id = pv.id
      LEFT JOIN grado g ON cv.grado_id = g.id
      LEFT JOIN materia m ON cv.materia_id = m.id
      WHERE ${whereClause}
      ORDER BY cv.fecha_inicio ASC, cv.nombre ASC
      LIMIT $${paramCounter} OFFSET $${paramCounter + 1}
    `;

    const result = await pool.query(dataQuery, [...queryParams, limit, offset]);

    return {
      cursos: result.rows,
      paginacion: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  static async findById(id) {
    const query = `
      SELECT cv.*,
        pv.nombre as periodo_nombre,
        pv.tipo as periodo_tipo,
        pv.fecha_inicio as periodo_fecha_inicio,
        pv.fecha_fin as periodo_fecha_fin,
        g.nombre as grado_nombre,
        m.nombre as materia_nombre,
        (SELECT COUNT(*) FROM inscripcion_vacacional iv 
         WHERE iv.curso_vacacional_id = cv.id AND iv.deleted_at IS NULL) as total_inscripciones
      FROM curso_vacacional cv
      INNER JOIN periodo_vacacional pv ON cv.periodo_vacacional_id = pv.id
      LEFT JOIN grado g ON cv.grado_id = g.id
      LEFT JOIN materia m ON cv.materia_id = m.id
      WHERE cv.id = $1 AND cv.deleted_at IS NULL
    `;

    const result = await pool.query(query, [id]);
    return result.rows[0];
  }

  static async update(id, data) {
    const {
      nombre, descripcion, fecha_inicio, fecha_fin, dias_semana,
      hora_inicio, hora_fin, cupos_totales, costo, aula, requisitos, activo,
      foto_url, foto_public_id
    } = data;

    const query = `
      UPDATE curso_vacacional
      SET nombre = $1, descripcion = $2, fecha_inicio = $3,
          fecha_fin = $4, dias_semana = $5, hora_inicio = $6,
          hora_fin = $7, cupos_totales = $8, costo = $9,
          aula = $10, requisitos = $11, activo = $12,
          foto_url = COALESCE($13, foto_url),
          foto_public_id = COALESCE($14, foto_public_id),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $15 AND deleted_at IS NULL
      RETURNING *
    `;

    const result = await pool.query(query, [
      nombre, descripcion, fecha_inicio, fecha_fin, dias_semana,
      hora_inicio, hora_fin, cupos_totales, costo, aula, requisitos,
      activo, foto_url, foto_public_id, id
    ]);

    return result.rows[0];
  }

  static async updateFoto(id, foto_url, foto_public_id) {
    const query = `
      UPDATE curso_vacacional
      SET foto_url = $1, foto_public_id = $2, updated_at = CURRENT_TIMESTAMP
      WHERE id = $3 AND deleted_at IS NULL
      RETURNING *
    `;
    const result = await pool.query(query, [foto_url, foto_public_id, id]);
    return result.rows[0];
  }

  static async deleteFoto(id) {
    const query = `
      UPDATE curso_vacacional
      SET foto_url = NULL, foto_public_id = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING *
    `;
    const result = await pool.query(query, [id]);
    return result.rows[0];
  }

  static async softDelete(id) {
    const checkQuery = `
      SELECT COUNT(*) FROM inscripcion_vacacional 
      WHERE curso_vacacional_id = $1 
        AND estado IN ('pago_verificado', 'activo') 
        AND deleted_at IS NULL
    `;
    const checkResult = await pool.query(checkQuery, [id]);

    if (parseInt(checkResult.rows[0].count) > 0) {
      throw new Error('No se puede eliminar un curso con inscripciones activas');
    }

    const query = `
      UPDATE curso_vacacional
      SET deleted_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING id, foto_public_id
    `;
    const result = await pool.query(query, [id]);
    return result.rows[0];
  }

  static async findByIdForUpdate(id, client) {
    const query = `
      SELECT * FROM curso_vacacional
      WHERE id = $1 AND deleted_at IS NULL
      FOR UPDATE
    `;
    const result = await client.query(query, [id]);
    return result.rows[0];
  }

  static async incrementarCupo(id, client = null) {
    const conn = client || pool;
    const query = `
      UPDATE curso_vacacional
      SET cupos_ocupados = cupos_ocupados + 1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
        AND deleted_at IS NULL
        AND cupos_ocupados < cupos_totales
      RETURNING *
    `;
    const result = await conn.query(query, [id]);
    if (result.rows.length === 0) {
      throw new Error('No hay cupos disponibles en este curso');
    }
    return result.rows[0];
  }

  static async decrementarCupo(id, client = null) {
    const conn = client || pool;
    const query = `
      UPDATE curso_vacacional
      SET cupos_ocupados = GREATEST(cupos_ocupados - 1, 0),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING *
    `;
    const result = await conn.query(query, [id]);
    return result.rows[0];
  }

  static async checkDisponibilidad(id) {
    const query = `
      SELECT cupos_totales, cupos_ocupados, cupos_disponibles
      FROM curso_vacacional
      WHERE id = $1 AND deleted_at IS NULL
    `;
    const result = await pool.query(query, [id]);
    const curso = result.rows[0];

    return {
      cupos_totales: curso.cupos_totales,
      cupos_ocupados: curso.cupos_ocupados,
      cupos_disponibles: curso.cupos_disponibles,
      disponible: curso.cupos_disponibles > 0
    };
  }
}

// =============================================
// PAGO VACACIONAL (QR SIP + EFECTIVO)
// =============================================
class PagoVacacional {
  static async generateCodigoPago(client = null) {
    const conn = client || pool;
    if (client) {
      await client.query('LOCK TABLE pago_vacacional IN SHARE ROW EXCLUSIVE MODE');
    }

    const year = new Date().getFullYear();
    const prefix = `PVAC-${year}-`;
    const query = `
      SELECT codigo_pago
      FROM pago_vacacional
      WHERE codigo_pago LIKE $1
      ORDER BY codigo_pago DESC
      LIMIT 1
    `;
    const result = await conn.query(query, [`${prefix}%`]);

    if (result.rows.length === 0) {
      return `${prefix}0001`;
    }

    const parts = result.rows[0].codigo_pago.split('-');
    const lastNum = parseInt(parts[parts.length - 1], 10) || 0;
    return `${prefix}${(lastNum + 1).toString().padStart(4, '0')}`;
  }

  static async generateReciboInterno(client = null) {
    const conn = client || pool;
    if (client) {
      await client.query('LOCK TABLE pago_vacacional IN SHARE ROW EXCLUSIVE MODE');
    }

    const year = new Date().getFullYear();
    const prefix = `REC-EF-${year}-`;
    const query = `
      SELECT recibo_interno
      FROM pago_vacacional
      WHERE recibo_interno IS NOT NULL
        AND metodo_pago = 'efectivo'
        AND recibo_interno LIKE $1
      ORDER BY recibo_interno DESC
      LIMIT 1
    `;
    const result = await conn.query(query, [`${prefix}%`]);

    if (result.rows.length === 0) {
      return `${prefix}0001`;
    }

    const parts = result.rows[0].recibo_interno.split('-');
    const lastNum = parseInt(parts[parts.length - 1], 10) || 0;
    return `${prefix}${(lastNum + 1).toString().padStart(4, '0')}`;
  }

  static async createEfectivo(data, client = null) {
    const conn = client || pool;
    const {
      codigo_grupo,
      monto_pagado,
      recibo_interno,
      registrado_por,
      observaciones = null,
    } = data;

    const codigo_pago = await this.generateCodigoPago(conn);

    const query = `
      INSERT INTO pago_vacacional (
        codigo_pago, codigo_grupo, monto_pagado, metodo_pago,
        recibo_interno, fecha_pago, registrado_por, observaciones
      )
      VALUES ($1, $2, $3, 'efectivo', $4, CURRENT_TIMESTAMP, $5, $6)
      RETURNING *
    `;

    const result = await conn.query(query, [
      codigo_pago,
      codigo_grupo,
      monto_pagado,
      recibo_interno,
      registrado_por,
      observaciones,
    ]);
    return result.rows[0];
  }

  static async createQrGenerado(data, client = null) {
    const conn = client || pool;
    const {
      codigo_grupo,
      monto_pagado,
      qr_data,
      qr_image_url,
      qr_expiracion,
      transaccion_id,
      registrado_por = null,
      observaciones = null,
    } = data;

    const codigo_pago = await this.generateCodigoPago(conn);

    const query = `
      INSERT INTO pago_vacacional (
        codigo_pago, codigo_grupo, monto_pagado, metodo_pago,
        qr_data, qr_image_url, qr_expiracion, qr_estado,
        transaccion_id, registrado_por, observaciones
      )
      VALUES ($1, $2, $3, 'qr', $4, $5, $6, 'generado', $7, $8, $9)
      RETURNING *
    `;

    const result = await conn.query(query, [
      codigo_pago,
      codigo_grupo,
      monto_pagado,
      qr_data,
      qr_image_url,
      qr_expiracion,
      transaccion_id,
      registrado_por,
      observaciones,
    ]);
    return result.rows[0];
  }

  static async createQrEstatico(data, client = null) {
    const conn = client || pool;
    const {
      codigo_grupo,
      monto_pagado,
      numero_referencia,
      comprobante_pago_url,
      comprobante_public_id = null,
      registrado_por = null,
      observaciones = null,
    } = data;

    const codigo_pago = await this.generateCodigoPago(conn);

    const query = `
      INSERT INTO pago_vacacional (
        codigo_pago, codigo_grupo, monto_pagado, metodo_pago,
        qr_estado, numero_referencia, comprobante_pago_url,
        comprobante_public_id, registrado_por, observaciones
      )
      VALUES ($1, $2, $3, 'qr_estatico', 'pendiente', $4, $5, $6, $7, $8)
      RETURNING *
    `;

    const result = await conn.query(query, [
      codigo_pago,
      codigo_grupo,
      monto_pagado,
      numero_referencia,
      comprobante_pago_url,
      comprobante_public_id,
      registrado_por,
      observaciones,
    ]);
    return result.rows[0];
  }

  static async marcarQrEstaticoPagado(id, verificado_por = null, client = null) {
    const conn = client || pool;
    const query = `
      UPDATE pago_vacacional
      SET qr_estado = 'pagado',
          registrado_por = COALESCE(registrado_por, $2),
          fecha_pago = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      RETURNING *
    `;
    const result = await conn.query(query, [id, verificado_por]);
    return result.rows[0];
  }

  static async findByQrData(alias, client = null, { forUpdate = false } = {}) {
    const conn = client || pool;
    const lock = forUpdate ? 'FOR UPDATE' : '';
    const query = `
      SELECT *
      FROM pago_vacacional
      WHERE qr_data = $1 AND anulado = false
      ORDER BY created_at DESC
      LIMIT 1
      ${lock}
    `;
    const result = await conn.query(query, [alias]);
    return result.rows[0];
  }

  static async findActivoPorGrupo(codigo_grupo, client = null) {
    const conn = client || pool;
    const query = `
      SELECT *
      FROM pago_vacacional
      WHERE codigo_grupo = $1
        AND metodo_pago = 'qr'
        AND qr_estado = 'generado'
        AND qr_expiracion > CURRENT_TIMESTAMP
        AND anulado = false
      ORDER BY created_at DESC
      LIMIT 1
    `;
    const result = await conn.query(query, [codigo_grupo]);
    return result.rows[0];
  }

  static async findUltimoPorGrupo(codigo_grupo, client = null) {
    const conn = client || pool;
    const query = `
      SELECT *
      FROM pago_vacacional
      WHERE codigo_grupo = $1 AND anulado = false
      ORDER BY created_at DESC
      LIMIT 1
    `;
    const result = await conn.query(query, [codigo_grupo]);
    return result.rows[0];
  }

  static async marcarQrPagado(id, data, client = null) {
    const conn = client || pool;
    const {
      transaccion_id = null,
      numero_referencia = null,
      banco_origen = null,
      observaciones_extra = null,
    } = data;

    const query = `
      UPDATE pago_vacacional
      SET qr_estado = 'pagado',
          transaccion_id = COALESCE($1, transaccion_id),
          numero_referencia = COALESCE($2, numero_referencia),
          banco_origen = COALESCE($3, banco_origen),
          fecha_pago = CURRENT_TIMESTAMP,
          observaciones = CASE
            WHEN $4::text IS NOT NULL THEN COALESCE(observaciones, '') || $4
            ELSE observaciones
          END,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
      RETURNING *
    `;

    const result = await conn.query(query, [
      transaccion_id,
      numero_referencia,
      banco_origen,
      observaciones_extra,
      id,
    ]);
    return result.rows[0];
  }

  static async marcarQrExpirado(id, client = null) {
    const conn = client || pool;
    const query = `
      UPDATE pago_vacacional
      SET qr_estado = 'expirado',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND qr_estado = 'generado'
      RETURNING *
    `;
    const result = await conn.query(query, [id]);
    return result.rows[0];
  }

  static async marcarQrCanceladoPorGrupo(codigo_grupo, client = null) {
    const conn = client || pool;
    const query = `
      UPDATE pago_vacacional
      SET qr_estado = 'cancelado',
          updated_at = CURRENT_TIMESTAMP
      WHERE codigo_grupo = $1
        AND metodo_pago = 'qr'
        AND qr_estado = 'generado'
        AND anulado = false
      RETURNING *
    `;
    const result = await conn.query(query, [codigo_grupo]);
    return result.rows;
  }
}

// =============================================
// INSCRIPCION VACACIONAL
// =============================================
class InscripcionVacacional {
  static async create(data, client = null) {
    const conn = client || pool;

    const {
      codigo_inscripcion, codigo_grupo, paquete_id, curso_vacacional_id,
      nombres, apellido_paterno, apellido_materno, fecha_nacimiento, ci,
      genero, telefono, email, nombre_tutor, ci_tutor, telefono_tutor,
      parentesco_tutor, estado, observaciones,
      pago_verificado, verificado_por, fecha_verificacion,
      fecha_limite_pago,
    } = data;

    const query = `
      INSERT INTO inscripcion_vacacional (
        codigo_inscripcion, codigo_grupo, paquete_id, curso_vacacional_id,
        nombres, apellido_paterno, apellido_materno, fecha_nacimiento, ci,
        genero, telefono, email, nombre_tutor, ci_tutor, telefono_tutor,
        parentesco_tutor, estado, observaciones,
        pago_verificado, verificado_por, fecha_verificacion, fecha_limite_pago
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
              $16, $17, $18, $19, $20, $21, $22)
      RETURNING *
    `;

    const result = await conn.query(query, [
      codigo_inscripcion,
      codigo_grupo,
      paquete_id || null,
      curso_vacacional_id,
      nombres,
      apellido_paterno,
      apellido_materno || null,
      fecha_nacimiento,
      ci || null,
      genero || null,
      telefono || null,
      email || null,
      nombre_tutor,
      ci_tutor || null,
      telefono_tutor,
      parentesco_tutor || null,
      estado || 'pendiente',
      observaciones || null,
      pago_verificado || false,
      verificado_por || null,
      fecha_verificacion || null,
      fecha_limite_pago || null,
    ]);

    return result.rows[0];
  }

  static async generateCodigoInscripcion(curso_id, client = null) {
    const conn = client || pool;

    if (client) {
      await client.query('LOCK TABLE inscripcion_vacacional IN SHARE ROW EXCLUSIVE MODE');
    }

    const query = `
      SELECT codigo_inscripcion 
      FROM inscripcion_vacacional 
      WHERE curso_vacacional_id = $1 
        AND codigo_inscripcion IS NOT NULL
      ORDER BY codigo_inscripcion DESC 
      LIMIT 1
    `;

    const result = await conn.query(query, [curso_id]);

    if (result.rows.length === 0) {
      return `INS-VAC-${curso_id}-0001`;
    }

    const lastCodigo = result.rows[0].codigo_inscripcion;
    const parts = lastCodigo.split('-');
    const lastNum = parseInt(parts[parts.length - 1], 10) || 0;
    const newNum = (lastNum + 1).toString().padStart(4, '0');

    return `INS-VAC-${curso_id}-${newNum}`;
  }

  static async generateCodigoGrupo(client = null) {
    const conn = client || pool;

    if (client) {
      await client.query('LOCK TABLE inscripcion_vacacional IN SHARE ROW EXCLUSIVE MODE');
    }

    const year = new Date().getFullYear();
    const prefix = `GRP-${year}-`;
    const query = `
      SELECT codigo_grupo 
      FROM inscripcion_vacacional 
      WHERE codigo_grupo LIKE $1
      ORDER BY codigo_grupo DESC 
      LIMIT 1
    `;

    const result = await conn.query(query, [`${prefix}%`]);

    if (result.rows.length === 0) {
      return `${prefix}0001`;
    }

    const lastCodigo = result.rows[0].codigo_grupo;
    const parts = lastCodigo.split('-');
    const lastNum = parseInt(parts[parts.length - 1], 10) || 0;
    const newNum = (lastNum + 1).toString().padStart(4, '0');

    return `${prefix}${newNum}`;
  }

  static async findAll(filters = {}) {
    const { 
      page = 1, limit = 10, search, curso_vacacional_id, 
      periodo_vacacional_id, estado, pago_verificado, codigo_grupo
    } = filters;
    const offset = (page - 1) * limit;

    let whereConditions = ['iv.deleted_at IS NULL'];
    let queryParams = [];
    let paramCounter = 1;

    if (search) {
      whereConditions.push(`(
        iv.nombres ILIKE $${paramCounter} OR 
        iv.apellido_paterno ILIKE $${paramCounter} OR 
        iv.apellido_materno ILIKE $${paramCounter} OR
        iv.ci ILIKE $${paramCounter} OR
        iv.codigo_inscripcion ILIKE $${paramCounter} OR
        iv.codigo_grupo ILIKE $${paramCounter} OR
        iv.telefono_tutor ILIKE $${paramCounter}
      )`);
      queryParams.push(`%${search}%`);
      paramCounter++;
    }

    if (curso_vacacional_id) {
      whereConditions.push(`iv.curso_vacacional_id = $${paramCounter}`);
      queryParams.push(curso_vacacional_id);
      paramCounter++;
    }

    if (periodo_vacacional_id) {
      whereConditions.push(`cv.periodo_vacacional_id = $${paramCounter}`);
      queryParams.push(periodo_vacacional_id);
      paramCounter++;
    }

    if (estado) {
      whereConditions.push(`iv.estado = $${paramCounter}`);
      queryParams.push(estado);
      paramCounter++;
    }

    if (pago_verificado !== undefined) {
      whereConditions.push(`iv.pago_verificado = $${paramCounter}`);
      queryParams.push(pago_verificado);
      paramCounter++;
    }

    if (codigo_grupo) {
      whereConditions.push(`iv.codigo_grupo = $${paramCounter}`);
      queryParams.push(codigo_grupo);
      paramCounter++;
    }

    const whereClause = whereConditions.join(' AND ');

    const countQuery = `
      SELECT COUNT(*)
      FROM inscripcion_vacacional iv
      INNER JOIN curso_vacacional cv ON iv.curso_vacacional_id = cv.id
      WHERE ${whereClause}
    `;
    const countResult = await pool.query(countQuery, queryParams);
    const total = parseInt(countResult.rows[0].count, 10);

    const dataQuery = `
      SELECT iv.*,
        cv.nombre as curso_nombre,
        cv.codigo as curso_codigo,
        cv.costo as curso_costo,
        pv.nombre as periodo_nombre,
        pv.tipo as periodo_tipo,
        pk.nombre as paquete_nombre,
        pk.cantidad_cursos as paquete_cantidad,
        pk.tipo_regla as paquete_tipo_regla,
        pg.id as pago_id,
        pg.codigo_pago,
        COALESCE(pg.monto_pagado, 0) as monto_pagado,
        pg.metodo_pago,
        pg.recibo_interno,
        pg.qr_data,
        pg.qr_expiracion,
        pg.qr_estado,
        pg.transaccion_id,
        pg.banco_origen,
        pg.numero_referencia,
        pg.comprobante_pago_url,
        pg.fecha_pago,
        pg.observaciones as observaciones_pago
      FROM inscripcion_vacacional iv
      INNER JOIN curso_vacacional cv ON iv.curso_vacacional_id = cv.id
      INNER JOIN periodo_vacacional pv ON cv.periodo_vacacional_id = pv.id
      LEFT JOIN paquete_vacacional pk ON iv.paquete_id = pk.id
      LEFT JOIN LATERAL (
        SELECT *
        FROM pago_vacacional p
        WHERE p.codigo_grupo = iv.codigo_grupo AND p.anulado = false
        ORDER BY p.created_at DESC
        LIMIT 1
      ) pg ON true
      WHERE ${whereClause}
      ORDER BY iv.created_at DESC
      LIMIT $${paramCounter} OFFSET $${paramCounter + 1}
    `;

    const result = await pool.query(dataQuery, [...queryParams, limit, offset]);

    return {
      inscripciones: result.rows,
      paginacion: {
        total,
        page: parseInt(page, 10),
        limit: parseInt(limit, 10),
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  static async findById(id) {
    const query = `
      SELECT iv.*,
        cv.nombre as curso_nombre,
        cv.codigo as curso_codigo,
        cv.costo as curso_costo,
        cv.fecha_inicio as curso_fecha_inicio,
        cv.fecha_fin as curso_fecha_fin,
        cv.dias_semana as curso_dias_semana,
        cv.hora_inicio as curso_hora_inicio,
        cv.hora_fin as curso_hora_fin,
        pv.nombre as periodo_nombre,
        pv.tipo as periodo_tipo,
        pk.nombre as paquete_nombre,
        pk.cantidad_cursos as paquete_cantidad,
        pk.precio as paquete_precio,
        pk.tipo_regla as paquete_tipo_regla,
        u.username as verificado_por_username,
        pg.id as pago_id,
        pg.codigo_pago,
        COALESCE(pg.monto_pagado, 0) as monto_pagado,
        pg.metodo_pago,
        pg.recibo_interno,
        pg.qr_data,
        pg.qr_image_url,
        pg.qr_expiracion,
        pg.qr_estado,
        pg.transaccion_id,
        pg.banco_origen,
        pg.numero_referencia,
        pg.comprobante_pago_url,
        pg.fecha_pago,
        pg.observaciones as observaciones_pago
      FROM inscripcion_vacacional iv
      INNER JOIN curso_vacacional cv ON iv.curso_vacacional_id = cv.id
      INNER JOIN periodo_vacacional pv ON cv.periodo_vacacional_id = pv.id
      LEFT JOIN paquete_vacacional pk ON iv.paquete_id = pk.id
      LEFT JOIN usuarios u ON iv.verificado_por = u.id
      LEFT JOIN LATERAL (
        SELECT *
        FROM pago_vacacional p
        WHERE p.codigo_grupo = iv.codigo_grupo AND p.anulado = false
        ORDER BY p.created_at DESC
        LIMIT 1
      ) pg ON true
      WHERE iv.id = $1 AND iv.deleted_at IS NULL
    `;

    const result = await pool.query(query, [id]);
    return result.rows[0];
  }

  static async findByCodigoGrupo(codigo_grupo, client = null) {
    const conn = client || pool;
    const query = `
      SELECT iv.*,
        cv.nombre as curso_nombre,
        cv.codigo as curso_codigo,
        cv.costo as curso_costo,
        cv.dias_semana as curso_dias_semana,
        cv.hora_inicio as curso_hora_inicio,
        cv.hora_fin as curso_hora_fin,
        cv.aula as curso_aula,
        cv.fecha_inicio as curso_fecha_inicio,
        cv.fecha_fin as curso_fecha_fin,
        pv.nombre as periodo_nombre,
        pv.tipo as periodo_tipo,
        pk.nombre as paquete_nombre,
        pk.cantidad_cursos as paquete_cantidad,
        pk.precio as paquete_precio,
        pk.tipo_regla as paquete_tipo_regla,
        pg.id as pago_id,
        pg.codigo_pago,
        COALESCE(pg.monto_pagado, 0) as monto_pagado,
        pg.metodo_pago,
        pg.recibo_interno,
        pg.qr_data,
        pg.qr_image_url,
        pg.qr_expiracion,
        pg.qr_estado,
        pg.transaccion_id,
        pg.banco_origen,
        pg.numero_referencia,
        pg.comprobante_pago_url,
        pg.fecha_pago,
        pg.observaciones as observaciones_pago
      FROM inscripcion_vacacional iv
      INNER JOIN curso_vacacional cv ON iv.curso_vacacional_id = cv.id
      INNER JOIN periodo_vacacional pv ON cv.periodo_vacacional_id = pv.id
      LEFT JOIN paquete_vacacional pk ON iv.paquete_id = pk.id
      LEFT JOIN LATERAL (
        SELECT *
        FROM pago_vacacional p
        WHERE p.codigo_grupo = iv.codigo_grupo AND p.anulado = false
        ORDER BY p.created_at DESC
        LIMIT 1
      ) pg ON true
      WHERE iv.codigo_grupo = $1 AND iv.deleted_at IS NULL
      ORDER BY iv.created_at ASC
    `;

    const result = await conn.query(query, [codigo_grupo]);
    return result.rows;
  }

  static async update(id, data) {
    const {
      nombres, apellido_paterno, apellido_materno, fecha_nacimiento,
      ci, genero, telefono, email, nombre_tutor, ci_tutor, telefono_tutor,
      parentesco_tutor, observaciones
    } = data;

    const query = `
      UPDATE inscripcion_vacacional
      SET nombres = $1, apellido_paterno = $2, apellido_materno = $3,
          fecha_nacimiento = $4, ci = $5, genero = $6, telefono = $7,
          email = $8, nombre_tutor = $9, ci_tutor = $10, telefono_tutor = $11,
          parentesco_tutor = $12, observaciones = $13,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $14 AND deleted_at IS NULL
      RETURNING *
    `;

    const result = await pool.query(query, [
      nombres, apellido_paterno, apellido_materno, fecha_nacimiento,
      ci, genero, telefono, email, nombre_tutor, ci_tutor, telefono_tutor,
      parentesco_tutor, observaciones, id
    ]);

    return result.rows[0];
  }

  static async changeStatus(id, estado, motivo_rechazo = null, client = null) {
    const conn = client || pool;
    const query = `
      UPDATE inscripcion_vacacional
      SET estado = $1, motivo_rechazo = $2, updated_at = CURRENT_TIMESTAMP
      WHERE id = $3 AND deleted_at IS NULL
      RETURNING *
    `;

    const result = await conn.query(query, [estado, motivo_rechazo, id]);
    return result.rows[0];
  }

  static async marcarPagadoPorGrupo(codigo_grupo, verificado_por = null, client = null) {
    const conn = client || pool;
    const query = `
      UPDATE inscripcion_vacacional
      SET pago_verificado = true,
          verificado_por = COALESCE($2, verificado_por),
          fecha_verificacion = CURRENT_TIMESTAMP,
          estado = CASE
            WHEN estado IN ('pendiente', 'expirado') THEN 'pago_verificado'
            ELSE estado
          END,
          updated_at = CURRENT_TIMESTAMP
      WHERE codigo_grupo = $1 AND deleted_at IS NULL
      RETURNING *
    `;

    const result = await conn.query(query, [codigo_grupo, verificado_por]);
    return result.rows;
  }

  static async softDelete(id, client = null) {
    const conn = client || pool;
    const query = `
      UPDATE inscripcion_vacacional
      SET deleted_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING id
    `;
    const result = await conn.query(query, [id]);
    return result.rows[0];
  }

  static async getEstadisticas(periodo_vacacional_id) {
    const query = `
      WITH inscripciones_periodo AS (
        SELECT iv.id, iv.codigo_grupo, iv.estado, iv.pago_verificado
        FROM inscripcion_vacacional iv
        INNER JOIN curso_vacacional cv ON iv.curso_vacacional_id = cv.id
        WHERE cv.periodo_vacacional_id = $1 AND iv.deleted_at IS NULL
      ),
      pagos_periodo AS (
        SELECT DISTINCT pg.id, pg.monto_pagado
        FROM pago_vacacional pg
        INNER JOIN inscripciones_periodo ip ON ip.codigo_grupo = pg.codigo_grupo
        WHERE pg.anulado = false
          AND (pg.metodo_pago = 'efectivo' OR (pg.metodo_pago IN ('qr', 'qr_estatico') AND pg.qr_estado = 'pagado'))
      )
      SELECT
        (SELECT COUNT(*) FROM inscripciones_periodo) as total_inscripciones,
        (SELECT COUNT(*) FROM inscripciones_periodo WHERE estado = 'pendiente') as pendientes,
        (SELECT COUNT(*) FROM inscripciones_periodo WHERE estado = 'pago_verificado') as verificadas,
        (SELECT COUNT(*) FROM inscripciones_periodo WHERE estado = 'activo') as activas,
        (SELECT COUNT(*) FROM inscripciones_periodo WHERE estado = 'completado') as completadas,
        (SELECT COUNT(*) FROM inscripciones_periodo WHERE estado = 'retirado') as retiradas,
        (SELECT COUNT(*) FROM inscripciones_periodo WHERE estado = 'rechazado') as rechazadas,
        (SELECT COUNT(*) FROM inscripciones_periodo WHERE estado = 'expirado') as expiradas,
        (SELECT COUNT(*) FROM inscripciones_periodo WHERE pago_verificado = true) as pagos_verificados,
        (SELECT COALESCE(SUM(monto_pagado), 0) FROM pagos_periodo) as total_ingresos,
        (SELECT COUNT(DISTINCT codigo_grupo) FROM inscripciones_periodo) as total_estudiantes
    `;

    const result = await pool.query(query, [periodo_vacacional_id]);
    return result.rows[0];
  }

  static async contarCursosPagadosEnPeriodo(periodo_vacacional_id, ci, client = null) {
    if (!periodo_vacacional_id || !ci || !String(ci).trim()) return 0;
    const conn = client || pool;
    const query = `
      SELECT COUNT(*)::int AS total
      FROM inscripcion_vacacional iv
      INNER JOIN curso_vacacional cv ON iv.curso_vacacional_id = cv.id
      WHERE cv.periodo_vacacional_id = $1
        AND UPPER(TRIM(iv.ci)) = UPPER(TRIM($2))
        AND iv.pago_verificado = true
        AND iv.estado IN ('pago_verificado', 'activo', 'completado')
        AND iv.deleted_at IS NULL
    `;
    const result = await conn.query(query, [periodo_vacacional_id, String(ci).trim()]);
    return parseInt(result.rows[0]?.total, 10) || 0;
  }

  static async findByCurso(curso_vacacional_id, estado = null) {
    let query = `
      SELECT iv.*,
        pg.codigo_pago,
        COALESCE(pg.monto_pagado, 0) as monto_pagado,
        pg.metodo_pago,
        pg.recibo_interno,
        pg.qr_estado
      FROM inscripcion_vacacional iv
      LEFT JOIN LATERAL (
        SELECT *
        FROM pago_vacacional p
        WHERE p.codigo_grupo = iv.codigo_grupo AND p.anulado = false
        ORDER BY p.created_at DESC
        LIMIT 1
      ) pg ON true
      WHERE iv.curso_vacacional_id = $1 AND iv.deleted_at IS NULL
    `;

    const params = [curso_vacacional_id];

    if (estado) {
      query += ` AND iv.estado = $2`;
      params.push(estado);
    }

    query += ` ORDER BY iv.apellido_paterno, iv.apellido_materno, iv.nombres`;

    const result = await pool.query(query, params);
    return result.rows;
  }
}

export { PaqueteVacacional, PeriodoVacacional, CursoVacacional, PagoVacacional, InscripcionVacacional };