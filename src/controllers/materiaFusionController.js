// server/src/controllers/materiaFusionController.js
import { pool } from '../db/pool.js';
import {
  normalizarCodigoMateria,
  determinarNivelTipo,
  obtenerMallaOficial,
  obtenerReglasGrado,
  guardarReglaFusion,
  eliminarReglaFusion,
} from '../services/materiaFusionService.js';
import { normalizarCampo } from '../services/reportes/libretaEscolarPdf.js';

class MateriaFusionController {
  // GET /materia-fusion?periodo_academico_id=X&grado_id=Y
  static async listarPorGrado(req, res) {
    try {
      const gradoId = parseInt(req.query.grado_id, 10);
      if (!Number.isInteger(gradoId) || gradoId <= 0) {
        return res.status(400).json({
          success: false,
          message: 'grado_id es requerido y debe ser un número válido.',
        });
      }

      // 1. Resolver período académico (enviado o activo)
      let periodoId = req.query.periodo_academico_id
        ? parseInt(req.query.periodo_academico_id, 10)
        : null;

      let periodo = null;
      if (periodoId) {
        const pRes = await pool.query(
          `SELECT id, nombre, codigo, activo FROM public.periodo_academico WHERE id = $1`,
          [periodoId]
        );
        periodo = pRes.rows[0] || null;
      } else {
        const pRes = await pool.query(
          `SELECT id, nombre, codigo, activo FROM public.periodo_academico WHERE activo = true ORDER BY id DESC LIMIT 1`
        );
        periodo = pRes.rows[0] || null;
      }

      if (!periodo) {
        return res.status(404).json({
          success: false,
          message: 'No se encontró el período académico especificado.',
        });
      }

      // 2. Obtener grado y nivel
      const gRes = await pool.query(`
        SELECT g.id, g.nombre, g.codigo, g.orden,
               n.id AS nivel_id, n.codigo AS nivel_codigo, n.nombre AS nivel_nombre, n.modalidad_evaluacion
        FROM public.grado g
        INNER JOIN public.nivel_academico n ON n.id = g.nivel_academico_id
        WHERE g.id = $1 AND g.deleted_at IS NULL
      `, [gradoId]);

      const grado = gRes.rows[0];
      if (!grado) {
        return res.status(404).json({
          success: false,
          message: 'Grado no encontrado.',
        });
      }

      const nivelTipo = determinarNivelTipo(grado.nivel_codigo, grado.nivel_nombre, grado.modalidad_evaluacion);
      const mallaOficial = obtenerMallaOficial(nivelTipo, grado.orden);

      // 3. Materias asignadas al grado
      const gmRes = await pool.query(`
        SELECT
          gm.id        AS grado_materia_id,
          gm.orden     AS gm_orden,
          gm.nota_minima_aprobacion,
          m.id         AS materia_id,
          m.codigo     AS materia_codigo,
          m.nombre     AS materia_nombre,
          m.color      AS materia_color,
          ac.nombre    AS area_nombre,
          ac.orden     AS area_orden
        FROM public.grado_materia gm
        INNER JOIN public.materia m ON m.id = gm.materia_id
        LEFT JOIN public.area_conocimiento ac ON ac.id = m.area_conocimiento_id
        WHERE gm.grado_id = $1
          AND gm.activo = true
          AND m.deleted_at IS NULL
        ORDER BY COALESCE(ac.orden, 99) ASC, gm.orden ASC, m.nombre ASC
      `, [gradoId]);

      // 4. Reglas activas
      const { fusionesAgrupadas, origenesExternos } = await obtenerReglasGrado(periodo.id, gradoId);

      const materiasGrado = gmRes.rows.map((row) => {
        const codigoNorm = normalizarCodigoMateria(row.materia_codigo);
        const defOficial = mallaOficial.get(codigoNorm);
        const campo = normalizarCampo(row.area_nombre);
        return {
          grado_materia_id: Number(row.grado_materia_id),
          materia_id: Number(row.materia_id),
          materia_codigo: String(row.materia_codigo || '').trim(),
          materia_nombre: String(row.materia_nombre || '').trim(),
          materia_color: row.materia_color || null,
          campo_titulo: campo.titulo,
          campo_orden: campo.orden,
          es_oficial_sie: Boolean(defOficial),
          nombre_oficial: defOficial?.nombre || null,
          orden_oficial: defOficial?.orden ?? (100 + Number(row.gm_orden ?? 99)),
          es_componente_externo: origenesExternos.has(Number(row.grado_materia_id)),
        };
      }).sort((a, b) => {
        if (a.es_oficial_sie !== b.es_oficial_sie) return a.es_oficial_sie ? -1 : 1;
        if (a.campo_orden !== b.campo_orden) return a.campo_orden - b.campo_orden;
        return a.orden_oficial - b.orden_oficial;
      });

      res.json({
        success: true,
        data: {
          periodo,
          grado: { ...grado, nivel_tipo: nivelTipo },
          materiasGrado,
          fusiones: fusionesAgrupadas,
        },
      });
    } catch (error) {
      console.error('Error al listar fusiones de materias:', error);
      res.status(500).json({
        success: false,
        message: 'Error al listar fusiones de materias: ' + error.message,
      });
    }
  }

  // PUT /materia-fusion/regla
  static async guardarRegla(req, res) {
    try {
      const {
        periodo_academico_id,
        grado_id,
        grado_materia_destino_id,
        componentes,
        aplicar_a_nivel = false,
      } = req.body;

      const resultado = await guardarReglaFusion({
        periodoAcademicoId: periodo_academico_id,
        gradoId: grado_id,
        destinoGmId: grado_materia_destino_id,
        componentes,
        aplicarANivel: Boolean(aplicar_a_nivel),
      });

      res.json({
        success: true,
        message: aplicar_a_nivel
          ? `Regla aplicada a ${resultado.gradosAplicados?.length ?? 0} grado(s) del nivel.`
          : 'Regla de fusión guardada correctamente.',
        data: resultado,
      });
    } catch (error) {
      const status = error.status || 500;
      res.status(status).json({
        success: false,
        message: error.message || 'Error al guardar la regla de fusión.',
      });
    }
  }

  // DELETE /materia-fusion/regla
  static async eliminarRegla(req, res) {
    try {
      const periodo_academico_id = req.body?.periodo_academico_id ?? req.query?.periodo_academico_id;
      const grado_id = req.body?.grado_id ?? req.query?.grado_id;
      const grado_materia_destino_id = req.body?.grado_materia_destino_id ?? req.query?.grado_materia_destino_id;
      const aplicar_a_nivel = req.body?.aplicar_a_nivel ?? req.query?.aplicar_a_nivel === 'true';

      const resultado = await eliminarReglaFusion({
        periodoAcademicoId: periodo_academico_id,
        gradoId: grado_id,
        destinoGmId: grado_materia_destino_id,
        aplicarANivel: Boolean(aplicar_a_nivel),
      });

      res.json({
        success: true,
        message: 'Regla de fusión eliminada correctamente.',
        data: resultado,
      });
    } catch (error) {
      const status = error.status || 500;
      res.status(status).json({
        success: false,
        message: error.message || 'Error al eliminar la regla de fusión.',
      });
    }
  }
}

export default MateriaFusionController;
