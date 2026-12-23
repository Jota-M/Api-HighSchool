// controllers/padreController.js
import { pool } from '../db/pool.js';
import ActividadLog from '../models/actividadLog.js';
import RequestInfo from '../utils/requestInfo.js';
import {
  generarLibretaEscolarPDF,
  normalizarCampo,
  numeroALiteralES,
} from '../services/reportes/libretaEscolarPdf.js';

function normalizarCodigoMateria(codigo = '') {
  return String(codigo || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toUpperCase();
}

// Catálogo curricular oficial por nivel y grado (códigos normalizados sin tildes)
const MALLA_OFICIAL_PRIMARIA = [
  { codigo: 'COCOM', orden: 1, nombre: 'COMUNICACIÓN Y LENGUAJES (CASTELLANA, ORIGINARIA Y LENGUA EXTRANJERA)' },
  { codigo: 'COCIE', orden: 2, nombre: 'CIENCIAS SOCIALES' },
  { codigo: 'COEDU', orden: 3, nombre: 'EDUCACIÓN FÍSICA Y DEPORTES' },
  { codigo: 'COEDUM', orden: 4, nombre: 'EDUCACIÓN MUSICAL' },
  { codigo: 'COART', orden: 5, nombre: 'ARTES PLÁSTICAS Y VISUALES' },
  { codigo: 'CIMAT', orden: 6, nombre: 'MATEMÁTICA' },
  { codigo: 'CITEC', orden: 7, nombre: 'TÉCNICA TECNOLÓGICA' },
  { codigo: 'VICIE', orden: 8, nombre: 'CIENCIAS NATURALES' },
  { codigo: 'COVAL', orden: 9, nombre: 'VALORES, ESPIRITUALIDAD Y RELIGIONES' },
];

const MALLA_OFICIAL_SECUNDARIA_1_2 = [
  { codigo: 'COCOM', orden: 1, nombre: 'COMUNICACIÓN Y LENGUAJES: LENGUA CASTELLANA Y ORIGINARIA' },
  { codigo: 'COLEN-E', orden: 2, nombre: 'LENGUA EXTRANJERA' },
  { codigo: 'COCIE', orden: 3, nombre: 'CIENCIAS SOCIALES' },
  { codigo: 'COEDU', orden: 4, nombre: 'EDUCACIÓN FÍSICA Y DEPORTES' },
  { codigo: 'COEDUM', orden: 5, nombre: 'EDUCACIÓN MUSICAL' },
  { codigo: 'COART', orden: 6, nombre: 'ARTES PLÁSTICAS Y VISUALES' },
  { codigo: 'CIMAT', orden: 7, nombre: 'MATEMÁTICA' },
  { codigo: 'CITEC-G', orden: 8, nombre: 'TÉCNICA TECNOLÓGICA GENERAL' },
  { codigo: 'VIBIO', orden: 9, nombre: 'CIENCIAS NATURALES: BIOLOGÍA - GEOGRAFÍA' },
  { codigo: 'COCOS', orden: 10, nombre: 'COSMOVISIONES, FILOSOFÍA Y SICOLOGÍA' },
  { codigo: 'COVAL', orden: 11, nombre: 'VALORES, ESPIRITUALIDAD Y RELIGIONES' },
];

const MALLA_OFICIAL_SECUNDARIA_3_6 = [
  { codigo: 'COCOM', orden: 1, nombre: 'COMUNICACIÓN Y LENGUAJES: LENGUA CASTELLANA Y ORIGINARIA' },
  { codigo: 'COLEN-E', orden: 2, nombre: 'LENGUA EXTRANJERA' },
  { codigo: 'COCIE', orden: 3, nombre: 'CIENCIAS SOCIALES' },
  { codigo: 'COEDU', orden: 4, nombre: 'EDUCACIÓN FÍSICA Y DEPORTES' },
  { codigo: 'COEDUM', orden: 5, nombre: 'EDUCACIÓN MUSICAL' },
  { codigo: 'COART', orden: 6, nombre: 'ARTES PLÁSTICAS Y VISUALES' },
  { codigo: 'CIMAT', orden: 7, nombre: 'MATEMÁTICA' },
  { codigo: 'VIBIO', orden: 8, nombre: 'CIENCIAS NATURALES: BIOLOGÍA - GEOGRAFÍA' },
  { codigo: 'VIFIS', orden: 9, nombre: 'CIENCIAS NATURALES: FÍSICA' },
  { codigo: 'VIQUI', orden: 10, nombre: 'CIENCIAS NATURALES: QUÍMICA' },
  { codigo: 'COCOS', orden: 11, nombre: 'COSMOVISIONES, FILOSOFÍA Y SICOLOGÍA' },
  { codigo: 'COVAL', orden: 12, nombre: 'VALORES, ESPIRITUALIDAD Y RELIGIONES' },
];

function obtenerMallaOficial(nivelTipo, gradoOrden) {
  if (nivelTipo === 'primaria') {
    return new Map(MALLA_OFICIAL_PRIMARIA.map((m) => [m.codigo, m]));
  }
  if (nivelTipo === 'secundaria') {
    const lista = Number(gradoOrden) <= 2 ? MALLA_OFICIAL_SECUNDARIA_1_2 : MALLA_OFICIAL_SECUNDARIA_3_6;
    return new Map(lista.map((m) => [m.codigo, m]));
  }
  return new Map();
}

function determinarNivelTipo(nivelCodigo = '', nivelNombre = '', modalidadEvaluacion = '') {
  const cod = String(nivelCodigo || '').trim().toUpperCase();
  if (cod === 'EDU-INI') return 'inicial';
  if (cod === 'EDU-PRI') return 'primaria';
  if (cod === 'EDU-SEC') return 'secundaria';

  const mod = String(modalidadEvaluacion || '').toLowerCase();
  const nom = String(nivelNombre || '').toLowerCase();
  if (mod === 'cualitativa' || nom.includes('inicial')) return 'inicial';
  if (nom.includes('primaria')) return 'primaria';
  return 'secundaria';
}

function formatearAnioEscolaridad(gradoOrden, gradoNombre = '', paraleloNombre = '') {
  const mapaOrden = {
    1: 'PRIMERO',
    2: 'SEGUNDO',
    3: 'TERCERO',
    4: 'CUARTO',
    5: 'QUINTO',
    6: 'SEXTO',
  };

  let gradoBase = mapaOrden[Number(gradoOrden)] || '';

  if (!gradoBase) {
    const norm = String(gradoNombre || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .trim();

    if (/\b(PRE\s*-?\s*KINDER|PREKINDER|1RA|1RO|1°|1ER|PRIMERO|PRIMER)\b/.test(norm)) {
      gradoBase = 'PRIMERO';
    } else if (/\b(KINDER|2DA|2DO|2°|SEGUNDO)\b/.test(norm)) {
      gradoBase = 'SEGUNDO';
    } else if (/\b(3RA|3RO|3°|TERCERO|TERCER)\b/.test(norm)) {
      gradoBase = 'TERCERO';
    } else if (/\b(4TA|4TO|4°|CUARTO)\b/.test(norm)) {
      gradoBase = 'CUARTO';
    } else if (/\b(5TA|5TO|5°|QUINTO)\b/.test(norm)) {
      gradoBase = 'QUINTO';
    } else if (/\b(6TA|6TO|6°|SEXTO)\b/.test(norm)) {
      gradoBase = 'SEXTO';
    } else {
      gradoBase = norm;
    }
  }

  const par = String(paraleloNombre || '').trim().toUpperCase();
  return par ? `${gradoBase} - ${par}` : gradoBase;
}

function extraerGestion(periodoNombre = '') {
  const match = String(periodoNombre || '').match(/\b(20\d{2})\b/);
  return match ? match[1] : String(new Date().getFullYear());
}

function slugArchivo(texto = '') {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

class PadreController {

  static async getHijos(req, res) {
    try {
      const usuario_id = req.user.id;

      const query = `
        SELECT
          pf.id                     AS padre_familia_id,
          e.id                      AS estudiante_id,
          e.codigo                  AS codigo,
          e.nombres                 AS nombres,
          e.apellidos               AS apellidos,
          e.foto_url                AS foto_url,
          et.es_tutor_principal,
          pf.parentesco,
          m.id                      AS matricula_id,
          m.numero_matricula,
          m.estado                  AS estado_matricula,
          m.es_becado,
          m.es_repitente,
          p.id                      AS paralelo_id,
          p.nombre                  AS paralelo_nombre,
          p.aula                    AS aula,
          g.nombre                  AS grado_nombre,
          n.nombre                  AS nivel_nombre,
          t.nombre                  AS turno_nombre,
          pa.id                     AS periodo_academico_id,
          pa.nombre                 AS periodo_nombre
        FROM padre_familia pf
        INNER JOIN estudiante_tutor et  ON et.padre_familia_id = pf.id
        INNER JOIN estudiante e         ON e.id = et.estudiante_id
                                       AND e.activo = true
                                       AND e.deleted_at IS NULL
        INNER JOIN matricula m          ON m.estudiante_id = e.id
                                       AND m.estado = 'activo'
                                       AND m.deleted_at IS NULL
        INNER JOIN paralelo p           ON p.id = m.paralelo_id
        INNER JOIN grado g              ON g.id = p.grado_id
        INNER JOIN nivel_academico n    ON n.id = g.nivel_academico_id
        INNER JOIN turno t              ON t.id = p.turno_id
        INNER JOIN periodo_academico pa ON pa.id = m.periodo_academico_id
                                       AND pa.activo = true
                                       AND pa.deleted_at IS NULL
        WHERE pf.usuario_id = $1
        ORDER BY et.es_tutor_principal DESC, e.apellidos, e.nombres
      `;

      const result = await pool.query(query, [usuario_id]);

      if (result.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'No se encontraron estudiantes vinculados a este usuario'
        });
      }

      res.json({
        success: true,
        data: { hijos: result.rows }
      });
    } catch (error) {
      console.error('Error al obtener hijos del padre:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener los datos del estudiante: ' + error.message
      });
    }
  }

  static async cancelarPermiso(req, res) {
    try {
      const { id } = req.params;
      const usuario_id = req.user.id;

      const verificacion = await pool.query(`
        SELECT sp.id, sp.estado, sp.codigo_solicitud
        FROM solicitud_permiso sp
        INNER JOIN estudiante e        ON sp.estudiante_id    = e.id
        INNER JOIN estudiante_tutor et ON et.estudiante_id    = e.id
        INNER JOIN padre_familia pf    ON et.padre_familia_id = pf.id
        WHERE sp.id         = $1
          AND pf.usuario_id = $2
          AND sp.estado     = 'pendiente'
      `, [id, usuario_id]);

      if (!verificacion.rows[0]) {
        return res.status(404).json({
          success: false,
          message: 'Solicitud no encontrada, ya fue procesada, o no pertenece a tu hijo/a'
        });
      }

      const result = await pool.query(`
        UPDATE solicitud_permiso
        SET estado = 'cancelada', updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
        RETURNING *
      `, [id]);

      const solicitud = result.rows[0];

      await pool.query(`
        INSERT INTO solicitud_permiso_historial
          (solicitud_permiso_id, estado_anterior, estado_nuevo, usuario_id, comentario)
        VALUES ($1, 'pendiente', 'cancelada', $2, 'Cancelada por el padre de familia')
      `, [solicitud.id, usuario_id]);

      const reqInfo = RequestInfo.extract(req);
      await ActividadLog.create({
        usuario_id,
        accion:           'cancelar',
        modulo:           'solicitud_permiso',
        tabla_afectada:   'solicitud_permiso',
        registro_id:      solicitud.id,
        datos_anteriores: { estado: 'pendiente' },
        datos_nuevos:     { estado: 'cancelada' },
        ip_address:       reqInfo.ip,
        user_agent:       reqInfo.userAgent,
        resultado:        'exitoso',
        mensaje:          `Permiso ${solicitud.codigo_solicitud} cancelado por el padre`
      });

      res.json({
        success: true,
        message: 'Solicitud cancelada exitosamente',
        data: { solicitud }
      });
    } catch (error) {
      console.error('Error al cancelar permiso:', error);
      res.status(500).json({
        success: false,
        message: 'Error al cancelar la solicitud: ' + error.message
      });
    }
  }

  // ──────────────────────────────────────────────
  // Helper privado: obtiene y estructura los datos
  // oficiales de la libreta + materias de apoyo
  // ──────────────────────────────────────────────
  static async _obtenerDatosLibreta(matriculaId, usuario_id) {
    // 1. Verificar propiedad padre → hijo y traer datos del estudiante/curso
    const infoRes = await pool.query(`
      SELECT
        m.id                      AS matricula_id,
        m.periodo_academico_id,
        e.id                      AS estudiante_id,
        e.rude,
        e.ci,
        e.codigo,
        e.nombres,
        e.apellidos,
        e.apellido_paterno,
        e.apellido_materno,
        p.id                      AS paralelo_id,
        p.nombre                  AS paralelo_nombre,
        g.id                      AS grado_id,
        g.nombre                  AS grado_nombre,
        g.orden                   AS grado_orden,
        n.codigo                  AS nivel_codigo,
        n.nombre                  AS nivel_nombre,
        n.modalidad_evaluacion,
        t.nombre                  AS turno_nombre,
        pa.nombre                 AS periodo_academico_nombre
      FROM matricula m
      INNER JOIN estudiante e         ON e.id = m.estudiante_id
                                     AND e.deleted_at IS NULL
      INNER JOIN estudiante_tutor et  ON et.estudiante_id = e.id
      INNER JOIN padre_familia pf     ON pf.id = et.padre_familia_id
      INNER JOIN paralelo p           ON p.id = m.paralelo_id
      INNER JOIN grado g              ON g.id = p.grado_id
      INNER JOIN nivel_academico n    ON n.id = g.nivel_academico_id
      INNER JOIN turno t              ON t.id = p.turno_id
      INNER JOIN periodo_academico pa ON pa.id = m.periodo_academico_id
      WHERE m.id = $1
        AND pf.usuario_id = $2
        AND m.deleted_at IS NULL
      LIMIT 1
    `, [matriculaId, usuario_id]);

    if (!infoRes.rows[0]) {
      return {
        errorStatus: 403,
        errorMessage: 'No tenés acceso a la libreta de esta matrícula',
      };
    }

    const est = infoRes.rows[0];
    const nivelTipo = determinarNivelTipo(est.nivel_codigo, est.nivel_nombre, est.modalidad_evaluacion);
    const gestion = extraerGestion(est.periodo_academico_nombre);
    const anioEscolaridad = formatearAnioEscolaridad(est.grado_orden, est.grado_nombre, est.paralelo_nombre);

    const apellidosComp = [est.apellido_paterno, est.apellido_materno]
      .filter(Boolean)
      .join(' ')
      .trim() || String(est.apellidos || '').trim();
    const nombreCompleto = `${apellidosComp} ${String(est.nombres || '').trim()}`.trim().toUpperCase();
    const codigoRude = est.rude || est.ci || est.codigo || '—';

    // 2. Obtener los trimestres activos del período académico
    const perRes = await pool.query(`
      SELECT id, nombre, orden
      FROM periodo_evaluacion
      WHERE periodo_academico_id = $1
        AND activo = true
      ORDER BY orden ASC
    `, [est.periodo_academico_id]);

    const periodos = perRes.rows;

    let datosPDF = {
      nivelTipo,
      gestion,
      turno: String(est.turno_nombre || 'MAÑANA').toUpperCase(),
      codigoRude,
      nombreCompleto,
      anioEscolaridad,
      codigoBarras: est.rude || `503${String(est.matricula_id).padStart(7, '0')}`,
    };

    const materiasApoyo = [];
    let resumen = {};

    if (nivelTipo === 'inicial') {
      // 3A. EDUCACIÓN INICIAL: solo informes publicados
      const infRes = await pool.query(`
        SELECT pe.orden, ic.texto
        FROM informe_cualitativo ic
        INNER JOIN periodo_evaluacion pe ON pe.id = ic.periodo_evaluacion_id
        WHERE ic.matricula_id = $1
          AND pe.periodo_academico_id = $2
          AND ic.estado = 'publicado'
        ORDER BY pe.orden ASC
      `, [matriculaId, est.periodo_academico_id]);

      const informes = { 1: '', 2: '', 3: '' };
      let trimestresPublicados = 0;
      for (const row of infRes.rows) {
        const ord = Number(row.orden);
        if (ord >= 1 && ord <= 3 && row.texto && String(row.texto).trim() !== '') {
          informes[ord] = String(row.texto).trim();
          trimestresPublicados++;
        }
      }

      const tresCompletos = Boolean(informes[1] && informes[2] && informes[3]);
      datosPDF = {
        ...datosPDF,
        informes,
        informeAnual: tresCompletos
          ? 'La o el Estudiante ha sido promovido(a) al año de escolaridad inmediato superior'
          : '',
      };
      resumen = { trimestresPublicados };
    } else {
      // 3B. PRIMARIA Y SECUNDARIA: materias del grado + calificacion_periodo
      const gmRes = await pool.query(`
        SELECT
          gm.id                    AS grado_materia_id,
          gm.orden                 AS gm_orden,
          gm.nota_minima_aprobacion,
          m.nombre                 AS materia_nombre,
          m.codigo                 AS materia_codigo,
          ac.nombre                AS area_nombre,
          ac.orden                 AS area_orden
        FROM grado_materia gm
        INNER JOIN materia m           ON m.id = gm.materia_id
        LEFT JOIN area_conocimiento ac ON ac.id = m.area_conocimiento_id
        WHERE gm.grado_id = $1
          AND gm.activo = true
          AND m.deleted_at IS NULL
        ORDER BY COALESCE(ac.orden, 99) ASC, gm.orden ASC, m.nombre ASC
      `, [est.grado_id]);

      const calRes = await pool.query(`
        SELECT
          cp.grado_materia_id,
          pe.orden AS periodo_orden,
          cp.nota_final,
          cp.aprobado
        FROM calificacion_periodo cp
        INNER JOIN periodo_evaluacion pe ON pe.id = cp.periodo_evaluacion_id
        WHERE cp.matricula_id = $1
          AND pe.periodo_academico_id = $2
      `, [matriculaId, est.periodo_academico_id]);

      // Mapear notas por `${grado_materia_id}_${orden}`
      const mapaNotas = new Map();
      for (const r of calRes.rows) {
        if (r.nota_final !== null && r.nota_final !== undefined) {
          mapaNotas.set(`${r.grado_materia_id}_${Number(r.periodo_orden)}`, Math.round(Number(r.nota_final)));
        }
      }

      // Agrupar materias filtrando y ordenando según la malla oficial del nivel y grado
      const mallaOficial = obtenerMallaOficial(nivelTipo, est.grado_orden);
      const gruposMap = new Map();
      const trimestresPresentes = new Set();
      let materiasIncluidas = 0;
      let todasConTresTrimestres = true;
      let algunaReprobadaAnual = false;

      // Acumuladores para resumen en pantalla (materias oficiales)
      let sumaPromedios = 0;
      let materiasConPromedio = 0;
      let aprobadas = 0;
      let reprobadas = 0;
      let sinNota = 0;

      for (const row of gmRes.rows) {
        const n1 = mapaNotas.get(`${row.grado_materia_id}_1`);
        const n2 = mapaNotas.get(`${row.grado_materia_id}_2`);
        const n3 = mapaNotas.get(`${row.grado_materia_id}_3`);

        const tiene1 = n1 !== undefined;
        const tiene2 = n2 !== undefined;
        const tiene3 = n3 !== undefined;
        const tieneAlgunaNota = tiene1 || tiene2 || tiene3;
        const tieneTodos = tiene1 && tiene2 && tiene3;

        const codigoNorm = normalizarCodigoMateria(row.materia_codigo);
        const defOficial = mallaOficial.get(codigoNorm);
        const campo = normalizarCampo(row.area_nombre);
        const notaMinima = Number(row.nota_minima_aprobacion ?? 51);

        let promedioNumeral = 0;
        let promedioLiteral = '_ _ _';
        let aprobadoAnual = null;

        if (tieneTodos) {
          promedioNumeral = Math.round((n1 + n2 + n3) / 3);
          promedioLiteral = numeroALiteralES(promedioNumeral);
          aprobadoAnual = promedioNumeral >= notaMinima;
        }

        // Materias de apoyo (no oficiales): NO van a la libreta PDF ni afectan promoción,
        // pero si tienen notas se devuelven en `materiasApoyo` para mostrarlas en pantalla
        if (!defOficial) {
          if (tieneAlgunaNota) {
            materiasApoyo.push({
              nombre: String(row.materia_nombre || '').trim(),
              codigo: String(row.materia_codigo || '').trim(),
              campo: campo.titulo,
              t1: tiene1 ? n1 : 0,
              t2: tiene2 ? n2 : 0,
              t3: tiene3 ? n3 : 0,
              tiene1,
              tiene2,
              tiene3,
              tieneTodos,
              promedioNumeral,
              promedioLiteral,
            });
          }
          continue;
        }

        materiasIncluidas++;
        if (tiene1) trimestresPresentes.add(1);
        if (tiene2) trimestresPresentes.add(2);
        if (tiene3) trimestresPresentes.add(3);

        if (!gruposMap.has(campo.key)) {
          gruposMap.set(campo.key, {
            key: campo.key,
            titulo: campo.titulo,
            orden: campo.orden,
            materias: [],
          });
        }

        if (tieneTodos) {
          if (!aprobadoAnual) algunaReprobadaAnual = true;
        } else {
          todasConTresTrimestres = false;
        }

        // Resumen con promedio de las notas disponibles de la materia oficial
        const notasDisp = [tiene1 ? n1 : null, tiene2 ? n2 : null, tiene3 ? n3 : null].filter((v) => v !== null);
        if (notasDisp.length > 0) {
          const promActualMat = Math.round(notasDisp.reduce((a, b) => a + b, 0) / notasDisp.length);
          sumaPromedios += promActualMat;
          materiasConPromedio++;
          if (promActualMat >= notaMinima) aprobadas++;
          else reprobadas++;
        } else {
          sinNota++;
        }

        gruposMap.get(campo.key).materias.push({
          nombre: defOficial.nombre,
          codigo: String(row.materia_codigo || '').trim(),
          ordenOficial: defOficial.orden,
          t1: tiene1 ? n1 : 0,
          t2: tiene2 ? n2 : 0,
          t3: tiene3 ? n3 : 0,
          tiene1,
          tiene2,
          tiene3,
          tieneTodos,
          notaMinima,
          aprobadoAnual,
          promedioNumeral,
          promedioLiteral,
        });
      }

      if (materiasIncluidas === 0) {
        todasConTresTrimestres = false;
      }

      const camposAgrupados = Array.from(gruposMap.values())
        .map((g) => ({
          ...g,
          materias: g.materias.sort((a, b) => a.ordenOficial - b.ordenOficial),
        }))
        .sort((a, b) => a.orden - b.orden);

      // Verificar que realmente existan los 3 trimestres configurados antes de emitir promoción
      const existenTresPeriodos = [1, 2, 3].every((ord) =>
        periodos.some((p) => Number(p.orden) === ord)
      );

      let informePromocion = '';
      if (todasConTresTrimestres && existenTresPeriodos) {
        informePromocion = algunaReprobadaAnual
          ? 'La o el Estudiante ha sido retenido(a) en el año de escolaridad.'
          : 'La o el Estudiante ha sido promovido(a) al año de escolaridad inmediato superior.';
      }

      datosPDF = {
        ...datosPDF,
        camposAgrupados,
        informePromocion,
      };

      resumen = {
        totalMaterias: materiasIncluidas,
        trimestresConNota: trimestresPresentes.size,
        promedioActual: materiasConPromedio > 0 ? Math.round(sumaPromedios / materiasConPromedio) : null,
        aprobadas,
        reprobadas,
        sinNota,
      };
    }

    const apellidoSlug = slugArchivo(apellidosComp || est.codigo || String(matriculaId));
    const filename = `libreta_${nivelTipo}_${apellidoSlug}_${gestion}.pdf`;

    return { datosPDF, materiasApoyo, resumen, filename };
  }

  // ──────────────────────────────────────────────
  // GET /padre/libreta/:matricula_id
  // Devuelve la estructura JSON oficial de la
  // libreta para mostrar en pantalla + materias de apoyo
  // ──────────────────────────────────────────────
  static async obtenerLibretaJSON(req, res) {
    try {
      const matriculaId = parseInt(req.params.matricula_id, 10);
      if (!Number.isInteger(matriculaId) || matriculaId <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Identificador de matrícula inválido',
        });
      }

      const resultado = await PadreController._obtenerDatosLibreta(matriculaId, req.user.id);
      if (resultado.errorStatus) {
        return res.status(resultado.errorStatus).json({
          success: false,
          message: resultado.errorMessage,
        });
      }

      res.json({
        success: true,
        data: {
          ...resultado.datosPDF,
          materiasApoyo: resultado.materiasApoyo,
          resumen: resultado.resumen,
        },
      });
    } catch (error) {
      console.error('Error al obtener libreta escolar JSON:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener la libreta escolar: ' + error.message,
      });
    }
  }

  // ──────────────────────────────────────────────
  // GET /padre/libreta/:matricula_id/pdf
  // Descarga la Libreta Escolar Electrónica oficial
  // (Inicial, Primaria o Secundaria) en formato PDF
  // ──────────────────────────────────────────────
  static async descargarLibretaPDF(req, res) {
    try {
      const matriculaId = parseInt(req.params.matricula_id, 10);
      if (!Number.isInteger(matriculaId) || matriculaId <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Identificador de matrícula inválido',
        });
      }

      const resultado = await PadreController._obtenerDatosLibreta(matriculaId, req.user.id);
      if (resultado.errorStatus) {
        return res.status(resultado.errorStatus).json({
          success: false,
          message: resultado.errorMessage,
        });
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${resultado.filename}"`);
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');

      await generarLibretaEscolarPDF(resultado.datosPDF, res);
    } catch (error) {
      console.error('Error al generar libreta escolar PDF:', error);
      if (!res.headersSent) {
        return res.status(500).json({
          success: false,
          message: 'Error al generar la libreta escolar: ' + error.message,
        });
      }
      res.end();
    }
  }
}

export default PadreController;