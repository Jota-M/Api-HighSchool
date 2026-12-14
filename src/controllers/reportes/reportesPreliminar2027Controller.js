// controllers/reportes/reportesPreliminar2027Controller.js
import { pool } from '../../db/pool.js';
import PDFGenerator from '../../services/reportes/pdfGenerator.js';
import ExcelGenerator from '../../services/reportes/excelGenerator.js';
import { formatearTelefono } from '../../services/reportes/reportStyles.js';

class ReportesPreliminar2027Controller {
  /**
   * GET /api/reportes/preliminar-2027
   * Lista preliminar de estudiantes para la gestión destino (por defecto 2027):
   * - Regulares: confirmados + pendientes (sin formulario); excluye no_continua, anulada, cancelada
   * - Hermanos: con cupo confirmado (estado = 'confirmada')
   * - Preinscripciones: con cupo asignado o aprobadas/convertidas
   */
  static async generarReporte(req, res) {
    try {
      const {
        grado_id,
        turno_id,
        tipo_estudiante = 'todos',
        anio_destino = 2027,
        formato = 'pdf',
      } = req.query;

      const anioDest = parseInt(anio_destino, 10) || 2027;
      const anioAct = anioDest - 1;

      const perDestRes = await pool.query(
        'SELECT id, nombre FROM periodo_academico WHERE nombre ILIKE $1 ORDER BY fecha_inicio ASC LIMIT 1',
        [`%${anioDest}%`]
      );
      const periodoDestinoId = perDestRes.rows[0]?.id || null;
      const periodoDestinoNombre = perDestRes.rows[0]?.nombre || `Gestión ${anioDest}`;

      const perActRes = await pool.query(
        'SELECT id, nombre FROM periodo_academico WHERE nombre ILIKE $1 ORDER BY fecha_inicio ASC LIMIT 1',
        [`%${anioAct}%`]
      );
      const periodoActualId = perActRes.rows[0]?.id || null;

      const params = [periodoDestinoId];
      let pIdx = 2;
      const whereParts = ['1=1'];

      if (grado_id && grado_id !== 'todos') {
        whereParts.push(`grado_id = $${pIdx++}`);
        params.push(parseInt(grado_id, 10));
      }

      if (turno_id && turno_id !== 'todos') {
        whereParts.push(`turno_id = $${pIdx++}`);
        params.push(parseInt(turno_id, 10));
      }

      if (tipo_estudiante && tipo_estudiante !== 'todos') {
        const tipoNorm = tipo_estudiante.toLowerCase();
        if (tipoNorm === 'regular') {
          whereParts.push(`tipo_key = 'regular'`);
        } else if (tipoNorm === 'hermano') {
          whereParts.push(`tipo_key = 'hermano'`);
        } else if (tipoNorm === 'preinscripcion') {
          whereParts.push(`tipo_key = 'preinscripcion'`);
        }
      }

      const whereClause = whereParts.join(' AND ');

      const query = `
        WITH estudiantes_proyectados AS (
          SELECT 
            m.estudiante_id,
            p.turno_id AS turno_origen_id,
            (
              SELECT g_sig.id 
              FROM grado g_sig
              INNER JOIN nivel_academico na_sig ON g_sig.nivel_academico_id = na_sig.id
              WHERE (na_sig.orden > na_act.orden) OR (na_sig.orden = na_act.orden AND g_sig.orden > g_act.orden)
              ORDER BY na_sig.orden ASC, g_sig.orden ASC
              LIMIT 1
            ) AS grado_destino_id
          FROM matricula m
          INNER JOIN periodo_academico pa ON m.periodo_academico_id = pa.id
          INNER JOIN paralelo p ON m.paralelo_id = p.id
          INNER JOIN grado g_act ON p.grado_id = g_act.id
          INNER JOIN nivel_academico na_act ON g_act.nivel_academico_id = na_act.id
          INNER JOIN estudiante e ON m.estudiante_id = e.id
          WHERE m.estado = 'activo'
            AND m.deleted_at IS NULL
            AND e.activo = true
            AND e.deleted_at IS NULL
            ${periodoActualId ? `AND m.periodo_academico_id = ${periodoActualId}` : `AND pa.nombre ILIKE '%${anioAct}%'`}
        ),
        regulares_proyectados AS (
          SELECT DISTINCT ON (e.id)
            'regular' AS tipo_key,
            'Regular' AS tipo_label,
            COALESCE(r.codigo_recibo, r.codigo_reserva, e.codigo) AS codigo,
            e.apellido_paterno,
            COALESCE(e.apellido_materno, '') AS apellido_materno,
            e.nombres,
            TRIM(CONCAT(e.apellido_paterno, ' ', COALESCE(e.apellido_materno, ''), ' ', e.nombres)) AS nombre_completo,
            COALESCE(NULLIF(TRIM(e.ci), ''), '—') AS ci,
            gd.id AS grado_id,
            gd.nombre AS grado_nombre,
            gd.orden AS grado_orden,
            nd.nombre AS nivel_nombre,
            nd.orden AS nivel_orden,
            td.id AS turno_id,
            td.nombre AS turno_nombre,
            CASE 
              WHEN r.estado = 'confirmada' THEN 'Confirmado'
              WHEN r.estado = 'solicitud_anulacion' THEN 'Solicitud Anulación'
              ELSE 'Pendiente'
            END AS estado_detalle,
            CASE 
              WHEN r.estado = 'confirmada' THEN 'regular_confirmado'
              ELSE 'regular_pendiente'
            END AS subtipo_stat,
            COALESCE(
              NULLIF(TRIM(r.tutor_nombre), ''),
              NULLIF(TRIM(CONCAT(pf.nombres, ' ', pf.apellido_paterno)), ''),
              'Sin registrar'
            ) AS tutor_nombre,
            COALESCE(
              NULLIF(TRIM(r.tutor_telefono), ''),
              NULLIF(TRIM(pf.celular), ''),
              NULLIF(TRIM(pf.telefono), ''),
              NULLIF(TRIM(e.telefono), ''),
              NULLIF(TRIM(e.contacto_emergencia), ''),
              '—'
            ) AS tutor_telefono
          FROM estudiantes_proyectados ep
          INNER JOIN estudiante e ON ep.estudiante_id = e.id
          LEFT JOIN reserva_cupo r ON r.estudiante_id = e.id
            AND r.deleted_at IS NULL
            AND ($1::int IS NULL OR r.periodo_academico_id = $1 OR r.periodo_academico_id IS NULL)
          INNER JOIN grado gd ON COALESCE(r.grado_destino_id, ep.grado_destino_id) = gd.id
          INNER JOIN nivel_academico nd ON gd.nivel_academico_id = nd.id
          INNER JOIN turno td ON COALESCE(r.turno_destino_id, ep.turno_origen_id) = td.id
          LEFT JOIN LATERAL (
            SELECT pf_in.nombres, pf_in.apellido_paterno, pf_in.celular, pf_in.telefono
            FROM estudiante_tutor et
            INNER JOIN padre_familia pf_in ON et.padre_familia_id = pf_in.id
            WHERE et.estudiante_id = e.id
              AND pf_in.deleted_at IS NULL
            ORDER BY et.es_tutor_principal DESC NULLS LAST, et.id ASC
            LIMIT 1
          ) pf ON true
          WHERE (r.estado IS NULL OR r.estado NOT IN ('no_continua', 'anulada', 'cancelada'))
          ORDER BY e.id, r.id DESC NULLS LAST
        ),
        regulares_manuales AS (
          SELECT DISTINCT ON (e.id)
            'regular' AS tipo_key,
            'Regular' AS tipo_label,
            COALESCE(rc.codigo_recibo, rc.codigo_reserva, e.codigo) AS codigo,
            e.apellido_paterno,
            COALESCE(e.apellido_materno, '') AS apellido_materno,
            e.nombres,
            TRIM(CONCAT(e.apellido_paterno, ' ', COALESCE(e.apellido_materno, ''), ' ', e.nombres)) AS nombre_completo,
            COALESCE(NULLIF(TRIM(e.ci), ''), '—') AS ci,
            gd.id AS grado_id,
            gd.nombre AS grado_nombre,
            gd.orden AS grado_orden,
            nd.nombre AS nivel_nombre,
            nd.orden AS nivel_orden,
            td.id AS turno_id,
            td.nombre AS turno_nombre,
            'Confirmado' AS estado_detalle,
            'regular_confirmado' AS subtipo_stat,
            COALESCE(
              NULLIF(TRIM(rc.tutor_nombre), ''),
              NULLIF(TRIM(CONCAT(pf.nombres, ' ', pf.apellido_paterno)), ''),
              'Sin registrar'
            ) AS tutor_nombre,
            COALESCE(
              NULLIF(TRIM(rc.tutor_telefono), ''),
              NULLIF(TRIM(pf.celular), ''),
              NULLIF(TRIM(pf.telefono), ''),
              NULLIF(TRIM(e.telefono), ''),
              NULLIF(TRIM(e.contacto_emergencia), ''),
              '—'
            ) AS tutor_telefono
          FROM reserva_cupo rc
          INNER JOIN estudiante e ON rc.estudiante_id = e.id
          INNER JOIN grado gd ON rc.grado_destino_id = gd.id
          INNER JOIN nivel_academico nd ON gd.nivel_academico_id = nd.id
          INNER JOIN turno td ON rc.turno_destino_id = td.id
          LEFT JOIN LATERAL (
            SELECT pf_in.nombres, pf_in.apellido_paterno, pf_in.celular, pf_in.telefono
            FROM estudiante_tutor et
            INNER JOIN padre_familia pf_in ON et.padre_familia_id = pf_in.id
            WHERE et.estudiante_id = e.id
              AND pf_in.deleted_at IS NULL
            ORDER BY et.es_tutor_principal DESC NULLS LAST, et.id ASC
            LIMIT 1
          ) pf ON true
          WHERE rc.deleted_at IS NULL
            AND rc.estado = 'confirmada'
            AND e.deleted_at IS NULL
            AND ($1::int IS NULL OR rc.periodo_academico_id = $1 OR rc.periodo_academico_id IS NULL)
            AND NOT EXISTS (
              SELECT 1 FROM estudiantes_proyectados ep2 WHERE ep2.estudiante_id = rc.estudiante_id
            )
          ORDER BY e.id, rc.id DESC
        ),
        hermanos_confirmados AS (
          SELECT
            'hermano' AS tipo_key,
            'Hermano' AS tipo_label,
            COALESCE(rh.codigo_reserva, 'HERM-' || rh.id) AS codigo,
            rh.apellido_paterno,
            COALESCE(rh.apellido_materno, '') AS apellido_materno,
            rh.nombres,
            TRIM(CONCAT(rh.apellido_paterno, ' ', COALESCE(rh.apellido_materno, ''), ' ', rh.nombres)) AS nombre_completo,
            COALESCE(NULLIF(TRIM(rh.ci), ''), '—') AS ci,
            gd.id AS grado_id,
            gd.nombre AS grado_nombre,
            gd.orden AS grado_orden,
            nd.nombre AS nivel_nombre,
            nd.orden AS nivel_orden,
            td.id AS turno_id,
            td.nombre AS turno_nombre,
            'Confirmado' AS estado_detalle,
            'hermano_confirmado' AS subtipo_stat,
            COALESCE(NULLIF(TRIM(rh.tutor_nombre), ''), 'Sin registrar') AS tutor_nombre,
            COALESCE(NULLIF(TRIM(rh.tutor_telefono), ''), '—') AS tutor_telefono
          FROM reserva_cupo_hermano rh
          INNER JOIN grado gd ON rh.grado_solicitado_id = gd.id
          INNER JOIN nivel_academico nd ON gd.nivel_academico_id = nd.id
          INNER JOIN turno td ON rh.turno_solicitado_id = td.id
          WHERE rh.deleted_at IS NULL
            AND rh.estado = 'confirmada'
            AND ($1::int IS NULL OR rh.periodo_academico_id = $1 OR rh.periodo_academico_id IS NULL)
        ),
        preinscripciones_con_cupo AS (
          SELECT
            'preinscripcion' AS tipo_key,
            'Preinscripción' AS tipo_label,
            pi.codigo_inscripcion AS codigo,
            pe.apellido_paterno,
            COALESCE(pe.apellido_materno, '') AS apellido_materno,
            pe.nombres,
            TRIM(CONCAT(pe.apellido_paterno, ' ', COALESCE(pe.apellido_materno, ''), ' ', pe.nombres)) AS nombre_completo,
            COALESCE(NULLIF(TRIM(pe.ci), ''), '—') AS ci,
            gd.id AS grado_id,
            gd.nombre AS grado_nombre,
            gd.orden AS grado_orden,
            nd.nombre AS nivel_nombre,
            nd.orden AS nivel_orden,
            td.id AS turno_id,
            td.nombre AS turno_nombre,
            CASE 
              WHEN pi.estado = 'aprobada' THEN 'Aprobada'
              WHEN pi.estado = 'convertida' THEN 'Convertida'
              ELSE 'Cupo Asignado'
            END AS estado_detalle,
            'preinscripcion_cupo' AS subtipo_stat,
            COALESCE(NULLIF(TRIM(CONCAT(pt.nombres, ' ', pt.apellido_paterno)), ''), 'Sin registrar') AS tutor_nombre,
            COALESCE(NULLIF(TRIM(pt.telefono), ''), '—') AS tutor_telefono
          FROM pre_inscripcion pi
          INNER JOIN pre_estudiante pe ON pi.id = pe.pre_inscripcion_id
          INNER JOIN grado gd ON pi.grado_id = gd.id
          INNER JOIN nivel_academico nd ON gd.nivel_academico_id = nd.id
          INNER JOIN turno td ON pi.turno_preferido_id = td.id
          LEFT JOIN LATERAL (
            SELECT pt_in.nombres, pt_in.apellido_paterno, pt_in.telefono
            FROM pre_tutor pt_in
            WHERE pt_in.pre_inscripcion_id = pi.id
            ORDER BY pt_in.es_tutor_principal DESC NULLS LAST, pt_in.id ASC
            LIMIT 1
          ) pt ON true
          WHERE pi.deleted_at IS NULL
            AND ($1::int IS NULL OR pi.periodo_academico_id = $1 OR pi.periodo_academico_id IS NULL)
            AND (pi.tiene_cupo_asignado = true OR pi.estado IN ('aprobada', 'convertida'))
            AND pi.estado NOT IN ('rechazada', 'cancelada', 'en_espera')
        ),
        consolidado AS (
          SELECT * FROM regulares_proyectados
          UNION ALL
          SELECT * FROM regulares_manuales
          UNION ALL
          SELECT * FROM hermanos_confirmados
          UNION ALL
          SELECT * FROM preinscripciones_con_cupo
        )
        SELECT *
        FROM consolidado
        WHERE ${whereClause}
        ORDER BY nivel_orden ASC, grado_orden ASC, turno_nombre ASC, apellido_paterno ASC, apellido_materno ASC, nombres ASC
      `;

      const result = await pool.query(query, params);
      const estudiantes = result.rows;

      const stats = {
        total: estudiantes.length,
        regulares_confirmados: estudiantes.filter(e => e.subtipo_stat === 'regular_confirmado').length,
        regulares_pendientes: estudiantes.filter(e => e.subtipo_stat === 'regular_pendiente').length,
        hermanos: estudiantes.filter(e => e.subtipo_stat === 'hermano_confirmado').length,
        preinscripciones: estudiantes.filter(e => e.subtipo_stat === 'preinscripcion_cupo').length,
      };

      // Resumen agrupado por grado y turno (para hoja resumen en Excel)
      const resumenMap = new Map();
      for (const e of estudiantes) {
        const key = `${e.nivel_orden}-${e.grado_orden}-${e.grado_id}-${e.turno_id}`;
        if (!resumenMap.has(key)) {
          resumenMap.set(key, {
            nivel_nombre: e.nivel_nombre,
            grado_nombre: e.grado_nombre,
            turno_nombre: e.turno_nombre,
            regulares_confirmados: 0,
            regulares_pendientes: 0,
            hermanos: 0,
            preinscripciones: 0,
            total: 0,
          });
        }
        const item = resumenMap.get(key);
        if (e.subtipo_stat === 'regular_confirmado') item.regulares_confirmados++;
        else if (e.subtipo_stat === 'regular_pendiente') item.regulares_pendientes++;
        else if (e.subtipo_stat === 'hermano_confirmado') item.hermanos++;
        else if (e.subtipo_stat === 'preinscripcion_cupo') item.preinscripciones++;
        item.total++;
      }
      const resumenPorGrado = Array.from(resumenMap.values());

      // Obtener nombres de filtros para subtítulo
      let gradoNombre = null;
      let turnoNombre = null;
      if (grado_id && grado_id !== 'todos') {
        const gRes = await pool.query('SELECT nombre FROM grado WHERE id = $1', [parseInt(grado_id, 10)]);
        gradoNombre = gRes.rows[0]?.nombre || null;
      }
      if (turno_id && turno_id !== 'todos') {
        const tRes = await pool.query('SELECT nombre FROM turno WHERE id = $1', [parseInt(turno_id, 10)]);
        turnoNombre = tRes.rows[0]?.nombre || null;
      }

      const data = {
        estudiantes,
        stats,
        resumenPorGrado,
        meta: {
          anioDestino: anioDest,
          periodoDestinoNombre,
          gradoNombre,
          turnoNombre,
          tipoEstudiante: tipo_estudiante,
        },
      };

      if (formato === 'excel') {
        return await ReportesPreliminar2027Controller._generarExcel(res, data);
      }
      return await ReportesPreliminar2027Controller._generarPDF(res, data);
    } catch (error) {
      console.error('Error al generar informe preliminar 2027:', error);
      res.status(500).json({
        success: false,
        message: 'Error al generar informe preliminar: ' + error.message,
      });
    }
  }

  static _buildSubtitulo(meta) {
    const partes = [`Gestión ${meta.anioDestino}`];
    if (meta.gradoNombre) partes.push(`Grado: ${meta.gradoNombre}`);
    if (meta.turnoNombre) partes.push(`Turno: ${meta.turnoNombre}`);
    if (meta.tipoEstudiante && meta.tipoEstudiante !== 'todos') {
      const labels = {
        regular: 'Solo Regulares',
        hermano: 'Solo Hermanos',
        preinscripcion: 'Solo Preinscripciones',
      };
      partes.push(labels[meta.tipoEstudiante] || meta.tipoEstudiante);
    }
    return partes.join('  |  ');
  }

  // ==========================================
  // 📄 GENERADOR PDF
  // ==========================================
  static async _generarPDF(res, data) {
    const { estudiantes, stats, meta } = data;
    const pdf = new PDFGenerator({
      landscape: true,
      title: `Lista Preliminar Estudiantes ${meta.anioDestino}`,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=lista-preliminar-${meta.anioDestino}.pdf`
    );

    pdf.pipe(res);

    pdf.drawHeader(
      `LISTA PRELIMINAR DE ESTUDIANTES ${meta.anioDestino}`,
      ReportesPreliminar2027Controller._buildSubtitulo(meta),
      { docId: `PRELIMINAR-${meta.anioDestino}` }
    );

    pdf.drawStatsGrid(
      [
        { label: `Total Preliminar ${meta.anioDestino}`, value: stats.total },
        { label: 'Regulares Confirmados', value: stats.regulares_confirmados },
        { label: 'Regulares Pendientes', value: stats.regulares_pendientes },
        { label: 'Hermanos con Cupo', value: stats.hermanos },
        { label: 'Preinscripción con Cupo', value: stats.preinscripciones },
      ],
      5
    );

    pdf.drawSection('NÓMINA PRELIMINAR DE ESTUDIANTES (ORDENADA POR GRADO, TURNO Y APELLIDO)');

    const rows = estudiantes.map((e, idx) => {
      const tel = e.tutor_telefono && e.tutor_telefono !== '—' ? formatearTelefono(e.tutor_telefono) : '—';
      const contacto = e.tutor_nombre && e.tutor_nombre !== 'Sin registrar'
        ? `${e.tutor_nombre}\n${tel}`
        : tel;

      return [
        idx + 1,
        e.tipo_label,
        e.codigo || '—',
        e.nombre_completo,
        e.ci || '—',
        e.grado_nombre,
        e.turno_nombre,
        e.estado_detalle,
        contacto,
      ];
    });

    // Ancho interior letter landscape = 702pt
    pdf.drawTable(
      ['#', 'Tipo', 'Código', 'Apellidos y Nombres', 'CI', 'Grado 2027', 'Turno', 'Estado', 'Tutor / Teléfono'],
      rows,
      {
        columnWidths: [24, 68, 72, 168, 62, 95, 55, 74, 84],
        rowHeight: 20,
        fontSize: 7.2,
      }
    );

    pdf.end();
  }

  // ==========================================
  // 📊 GENERADOR EXCEL
  // ==========================================
  static async _generarExcel(res, data) {
    const { estudiantes, stats, resumenPorGrado, meta } = data;
    const excel = new ExcelGenerator();

    // Hoja 1: Nómina completa
    const ws = excel.createSheet(`Lista Preliminar ${meta.anioDestino}`, { landscape: true });

    excel.addTitle(
      ws,
      `LISTA PRELIMINAR DE ESTUDIANTES ${meta.anioDestino}`,
      ReportesPreliminar2027Controller._buildSubtitulo(meta),
      { docId: `PRELIMINAR-${meta.anioDestino}` }
    );

    excel.addStats(
      ws,
      [
        { label: `Total Preliminar ${meta.anioDestino}`, value: stats.total },
        { label: 'Regulares Confirmados', value: stats.regulares_confirmados },
        { label: 'Regulares Pendientes', value: stats.regulares_pendientes },
        { label: 'Hermanos con Cupo', value: stats.hermanos },
        { label: 'Preinscripciones con Cupo', value: stats.preinscripciones },
      ],
      2
    );

    const rows = estudiantes.map((e, idx) => [
      idx + 1,
      e.tipo_label,
      e.codigo || '—',
      e.apellido_paterno || '',
      e.apellido_materno || '',
      e.nombres || '',
      e.ci || '—',
      e.grado_nombre,
      e.nivel_nombre,
      e.turno_nombre,
      e.estado_detalle,
      e.tutor_nombre || 'Sin registrar',
      e.tutor_telefono || '—',
    ]);

    excel.addTable(
      ws,
      [
        '#',
        'Tipo',
        'Código',
        'Apellido Paterno',
        'Apellido Materno',
        'Nombres',
        'CI',
        `Grado ${meta.anioDestino}`,
        'Nivel',
        'Turno',
        'Estado',
        'Tutor',
        'Teléfono Tutor',
      ],
      rows,
      {
        sectionTitle: 'NÓMINA PRELIMINAR DE ESTUDIANTES',
        columnWidths: [6, 15, 16, 18, 18, 22, 13, 20, 14, 12, 16, 26, 16],
      }
    );

    excel.addFooter(ws);

    // Hoja 2: Resumen por Grado y Turno
    const wsResumen = excel.createSheet('Resumen por Grado', { landscape: false });
    excel.addTitle(
      wsResumen,
      `RESUMEN POR GRADO Y TURNO — ${meta.anioDestino}`,
      ReportesPreliminar2027Controller._buildSubtitulo(meta),
      { docId: `RESUMEN-${meta.anioDestino}` }
    );

    const resumenRows = resumenPorGrado.map(r => [
      r.nivel_nombre,
      r.grado_nombre,
      r.turno_nombre,
      r.regulares_confirmados,
      r.regulares_pendientes,
      r.hermanos,
      r.preinscripciones,
      r.total,
    ]);

    excel.addTable(
      wsResumen,
      [
        'Nivel',
        'Grado',
        'Turno',
        'Reg. Confirmados',
        'Reg. Pendientes',
        'Hermanos',
        'Preinscripciones',
        'Total',
      ],
      resumenRows,
      {
        sectionTitle: `PROYECCIÓN DE ESTUDIANTES ${meta.anioDestino}`,
        columnWidths: [16, 22, 14, 16, 16, 12, 16, 12],
      }
    );

    excel.addFooter(wsResumen);

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=lista-preliminar-${meta.anioDestino}.xlsx`
    );

    await excel.write(res);
    res.end();
  }
}

export default ReportesPreliminar2027Controller;
