// controllers/padreController.js
import { pool } from '../db/pool.js';
import ActividadLog from '../models/actividadLog.js';
import RequestInfo from '../utils/requestInfo.js';
import {
  generarLibretaEscolarPDF,
  normalizarCampo,
  numeroALiteralES,
} from '../services/reportes/libretaEscolarPdf.js';
import {
  normalizarCodigoMateria,
  determinarNivelTipo,
  obtenerMallaOficial,
  obtenerReglasGrado,
  calcularNotaConsolidadaTrimestre,
} from '../services/materiaFusionService.js';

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

  // GET /padre/hijos/:estudiante_id/materias-dia?fecha=YYYY-MM-DD
  static async getMateriasDiaHijo(req, res) {
    try {
      const estudianteId = parseInt(req.params.estudiante_id, 10);
      if (!Number.isInteger(estudianteId) || estudianteId <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Identificador de estudiante inválido',
        });
      }

      const fechaParam = String(req.query.fecha || '').trim();
      const hoy = new Date();
      const hoyIso = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
      const fecha = fechaParam || hoyIso;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
        return res.status(400).json({
          success: false,
          message: 'Formato de fecha inválido. Usá YYYY-MM-DD.',
        });
      }

      // Verificar vínculo padre → hijo y obtener matrícula activa
      const matRes = await pool.query(`
        SELECT
          m.id AS matricula_id,
          COALESCE(m.paralelo_cursado_id, m.paralelo_id) AS paralelo_id,
          m.periodo_academico_id
        FROM padre_familia pf
        INNER JOIN estudiante_tutor et ON et.padre_familia_id = pf.id
        INNER JOIN estudiante e
          ON e.id = et.estudiante_id
          AND e.activo = true
          AND e.deleted_at IS NULL
        INNER JOIN matricula m
          ON m.estudiante_id = e.id
          AND m.estado = 'activo'
          AND m.deleted_at IS NULL
        WHERE pf.usuario_id = $1
          AND e.id = $2
        ORDER BY m.id DESC
        LIMIT 1
      `, [req.user.id, estudianteId]);

      if (!matRes.rows[0]) {
        return res.status(403).json({
          success: false,
          message: 'No tenés acceso a este estudiante o no tiene matrícula activa',
        });
      }

      const { paralelo_id, periodo_academico_id } = matRes.rows[0];

      const DIAS_NOMBRES = {
        1: 'Lunes',
        2: 'Martes',
        3: 'Miércoles',
        4: 'Jueves',
        5: 'Viernes',
        6: 'Sábado',
        7: 'Domingo',
      };
      const diaRes = await pool.query(
        'SELECT EXTRACT(ISODOW FROM $1::date)::integer AS dia',
        [fecha]
      );
      const diaSemana = diaRes.rows[0]?.dia;
      const diaSemanaNombre = DIAS_NOMBRES[diaSemana] || 'Día';

      if (diaSemana === 7) {
        return res.json({
          success: true,
          data: {
            fecha,
            dia_semana: 7,
            dia_semana_nombre: diaSemanaNombre,
            tiene_horario_publicado: true,
            es_domingo: true,
            mensaje: 'Los domingos no hay clases programadas.',
            materias: [],
          },
        });
      }

      const horPubRes = await pool.query(`
        SELECT id
        FROM horario
        WHERE paralelo_id = $1
          AND periodo_academico_id = $2
          AND estado = 'publicado'
          AND deleted_at IS NULL
        LIMIT 1
      `, [paralelo_id, periodo_academico_id]);

      const tieneHorarioPublicado = horPubRes.rows.length > 0;
      let materias = [];

      if (tieneHorarioPublicado) {
        const matsRes = await pool.query(`
          SELECT
            ad.id AS asignacion_docente_id,
            TRIM(mat.nombre) AS materia_nombre,
            mat.color AS materia_color,
            SUBSTRING(MIN(bh.hora_inicio)::text FROM 1 FOR 5) AS hora_inicio,
            SUBSTRING(MAX(bh.hora_fin)::text FROM 1 FOR 5) AS hora_fin,
            STRING_AGG(
              CONCAT(
                SUBSTRING(bh.hora_inicio::text FROM 1 FOR 5),
                ' - ',
                SUBSTRING(bh.hora_fin::text FROM 1 FOR 5)
              ),
              ', ' ORDER BY bh.hora_inicio
            ) AS horarios_texto,
            STRING_AGG(DISTINCT hd.aula, ', ') AS aula,
            TRIM(COALESCE(d.nombres, '') || ' ' || COALESCE(d.apellidos, '')) AS docente_nombre
          FROM horario h
          INNER JOIN horario_detalle hd ON hd.horario_id = h.id AND hd.activo = true
          INNER JOIN bloque_horario bh ON bh.id = hd.bloque_horario_id
          INNER JOIN asignacion_docente ad
            ON ad.paralelo_id = h.paralelo_id
            AND ad.periodo_academico_id = h.periodo_academico_id
            AND ad.activo = true
            AND ad.deleted_at IS NULL
            AND (
              hd.asignacion_docente_id = ad.id
              OR (hd.asignacion_docente_id IS NULL AND hd.grado_materia_id = ad.grado_materia_id)
            )
          INNER JOIN grado_materia gm ON gm.id = ad.grado_materia_id
          INNER JOIN materia mat ON mat.id = gm.materia_id
          LEFT JOIN docente d ON d.id = ad.docente_id
          WHERE h.paralelo_id = $1
            AND h.periodo_academico_id = $2
            AND h.estado = 'publicado'
            AND h.deleted_at IS NULL
            AND hd.dia_semana = $3
          GROUP BY ad.id, mat.nombre, mat.color, d.nombres, d.apellidos
          ORDER BY MIN(bh.hora_inicio) ASC, TRIM(mat.nombre) ASC
        `, [paralelo_id, periodo_academico_id, diaSemana]);
        materias = matsRes.rows;
      } else {
        const matsRes = await pool.query(`
          SELECT
            ad.id AS asignacion_docente_id,
            TRIM(mat.nombre) AS materia_nombre,
            mat.color AS materia_color,
            NULL::text AS hora_inicio,
            NULL::text AS hora_fin,
            NULL::text AS horarios_texto,
            NULL::text AS aula,
            TRIM(COALESCE(d.nombres, '') || ' ' || COALESCE(d.apellidos, '')) AS docente_nombre
          FROM asignacion_docente ad
          INNER JOIN grado_materia gm ON gm.id = ad.grado_materia_id
          INNER JOIN materia mat ON mat.id = gm.materia_id
          LEFT JOIN docente d ON d.id = ad.docente_id
          WHERE ad.paralelo_id = $1
            AND ad.periodo_academico_id = $2
            AND ad.activo = true
            AND ad.deleted_at IS NULL
          ORDER BY TRIM(mat.nombre) ASC
        `, [paralelo_id, periodo_academico_id]);
        materias = matsRes.rows;
      }

      res.json({
        success: true,
        data: {
          fecha,
          dia_semana: diaSemana,
          dia_semana_nombre: diaSemanaNombre,
          tiene_horario_publicado: tieneHorarioPublicado,
          es_domingo: false,
          mensaje: tieneHorarioPublicado && materias.length === 0
            ? `No hay materias programadas para el ${diaSemanaNombre.toLowerCase()}.`
            : null,
          materias,
        },
      });
    } catch (error) {
      console.error('Error al obtener materias del día del hijo:', error);
      res.status(500).json({
        success: false,
        message: 'Error al obtener las materias del día: ' + error.message,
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
        SET estado = 'cancelada', revisado_por = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
        RETURNING *
      `, [id, usuario_id]);

      const solicitud = result.rows[0];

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

      // Mapear notas por trimestre: { 1: Map<gmId, nota>, 2: ..., 3: ... }
      const notasPorTrimestre = {
        1: new Map(),
        2: new Map(),
        3: new Map(),
      };
      for (const r of calRes.rows) {
        const ord = Number(r.periodo_orden);
        if (ord >= 1 && ord <= 3 && r.nota_final !== null && r.nota_final !== undefined) {
          notasPorTrimestre[ord].set(Number(r.grado_materia_id), Math.round(Number(r.nota_final)));
        }
      }

      // Cargar reglas de fusión / ponderación activas para esta gestión y grado
      const { reglasPorDestino, origenesExternos } = await obtenerReglasGrado(
        est.periodo_academico_id,
        est.grado_id
      );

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
        const gmId = Number(row.grado_materia_id);
        const codigoNorm = normalizarCodigoMateria(row.materia_codigo);
        const defOficial = mallaOficial.get(codigoNorm);
        const campo = normalizarCampo(row.area_nombre);
        const notaMinima = Number(row.nota_minima_aprobacion ?? 51);

        // Materias de apoyo (no oficiales): NO van a la libreta PDF ni afectan promoción.
        // Si ya están integradas en una materia fusionada (origenesExternos), no se duplican en `materiasApoyo`.
        if (!defOficial) {
          if (origenesExternos.has(gmId)) {
            continue;
          }
          const t1Raw = notasPorTrimestre[1].get(gmId);
          const t2Raw = notasPorTrimestre[2].get(gmId);
          const t3Raw = notasPorTrimestre[3].get(gmId);
          const tiene1Raw = t1Raw !== undefined;
          const tiene2Raw = t2Raw !== undefined;
          const tiene3Raw = t3Raw !== undefined;
          if (tiene1Raw || tiene2Raw || tiene3Raw) {
            const tieneTodosRaw = tiene1Raw && tiene2Raw && tiene3Raw;
            const promRaw = tieneTodosRaw ? Math.round((t1Raw + t2Raw + t3Raw) / 3) : 0;
            materiasApoyo.push({
              nombre: String(row.materia_nombre || '').trim(),
              codigo: String(row.materia_codigo || '').trim(),
              campo: campo.titulo,
              t1: tiene1Raw ? t1Raw : 0,
              t2: tiene2Raw ? t2Raw : 0,
              t3: tiene3Raw ? t3Raw : 0,
              tiene1: tiene1Raw,
              tiene2: tiene2Raw,
              tiene3: tiene3Raw,
              tieneTodos: tieneTodosRaw,
              promedioNumeral: promRaw,
              promedioLiteral: tieneTodosRaw ? numeroALiteralES(promRaw) : '_ _ _',
            });
          }
          continue;
        }

        // Materia oficial: consolidar nota de cada trimestre (aplica regla si existe)
        const res1 = calcularNotaConsolidadaTrimestre(gmId, notasPorTrimestre[1], reglasPorDestino);
        const res2 = calcularNotaConsolidadaTrimestre(gmId, notasPorTrimestre[2], reglasPorDestino);
        const res3 = calcularNotaConsolidadaTrimestre(gmId, notasPorTrimestre[3], reglasPorDestino);

        const tiene1 = res1.tieneNota;
        const tiene2 = res2.tieneNota;
        const tiene3 = res3.tieneNota;
        const n1 = res1.nota;
        const n2 = res2.nota;
        const n3 = res3.nota;
        const tieneTodos = tiene1 && tiene2 && tiene3;

        let promedioNumeral = 0;
        let promedioLiteral = '_ _ _';
        let aprobadoAnual = null;

        if (tieneTodos) {
          promedioNumeral = Math.round((n1 + n2 + n3) / 3);
          promedioLiteral = numeroALiteralES(promedioNumeral);
          aprobadoAnual = promedioNumeral >= notaMinima;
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

        // Metadata de fusión (solo usada en la UI de pantalla; el PDF no la imprime)
        const reglaDestino = reglasPorDestino.get(gmId);
        const fusion = reglaDestino && reglaDestino.length > 0
          ? {
              componentes: reglaDestino.map((comp) => ({
                codigo: comp.origen_codigo,
                nombre: comp.origen_nombre,
                porcentaje: comp.porcentaje,
                t1: notasPorTrimestre[1].has(comp.origen_gm_id) ? notasPorTrimestre[1].get(comp.origen_gm_id) : null,
                t2: notasPorTrimestre[2].has(comp.origen_gm_id) ? notasPorTrimestre[2].get(comp.origen_gm_id) : null,
                t3: notasPorTrimestre[3].has(comp.origen_gm_id) ? notasPorTrimestre[3].get(comp.origen_gm_id) : null,
              })),
              incompleta: { 1: res1.incompleta, 2: res2.incompleta, 3: res3.incompleta },
              faltantes: { 1: res1.faltantes, 2: res2.faltantes, 3: res3.faltantes },
            }
          : null;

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
          fusion,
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