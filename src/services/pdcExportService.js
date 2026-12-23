// services/pdcExportService.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  ImageRun,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HEADER_IMAGE_PATH = path.resolve(__dirname, '../assets/pdc-header.png');

const DISTRITO = process.env.PDC_DISTRITO || 'POTOSI';
const UNIDAD_EDUCATIVA = process.env.PDC_UNIDAD_EDUCATIVA || 'LA VOZ DE CRISTO';

function getHeaderImageBuffer() {
  try {
    if (fs.existsSync(HEADER_IMAGE_PATH)) {
      return fs.readFileSync(HEADER_IMAGE_PATH);
    }
  } catch {
    // Fallback sin imagen si no existe el archivo
  }
  return null;
}

export function renderPDCDocumento(pdc) {
  const c = pdc.contenido;
  const anio = String(pdc.periodo_nombre || '').match(/\d{4}/)?.[0] || pdc.periodo_nombre || '';
  const trimestres = { 1: 'Primero', 2: 'Segundo', 3: 'Tercero' };
  const trimestreTexto = trimestres[Number(pdc.trimestre)] || `Trimestre ${pdc.trimestre || ''}`;
  const nivelUpper = (pdc.nivel_nombre || pdc.nivel || 'SECUNDARIA').toUpperCase();
  const subtituloNivel = nivelUpper.includes('INICIAL')
    ? 'PLAN DE DESARROLLO CURRICULAR DE NIVEL INICIAL'
    : 'PLAN DE DESARROLLO CURRICULAR DE NIVEL PRIMARIO – SECUNDARIA';

  return {
    subtituloNivel,
    titulo: `PLAN DE DESARROLLO CURRICULAR Nº ${pdc.numero}`,
    referenciales: {
      distrito: DISTRITO.toUpperCase(),
      unidadEducativa: UNIDAD_EDUCATIVA.toUpperCase(),
      nivelGestion: `${nivelUpper} - ${anio}`.trim(),
      anioEscolaridad: (pdc.grado_nombre || '').toUpperCase(),
      maestro: `${pdc.docente_nombres} ${pdc.docente_apellidos}`.trim().toUpperCase(),
      area: (pdc.materia_nombre || '').toUpperCase(),
      periodoFechas: `Del: ${pdc.fecha_inicio} al ${pdc.fecha_fin}`,
      trimestre: trimestreTexto,
    },
    contenido: c,
  };
}

/**
 * Genera el PDF en memoria usando pdfkit (Carta vertical, mismo estilo que pdc modelo).
 */
export function exportarPdcPdf(pdc) {
  return new Promise((resolve, reject) => {
    try {
      const docData = renderPDCDocumento(pdc);
      const headerBuf = getHeaderImageBuffer();
      const doc = new PDFDocument({
        size: 'LETTER',
        margins: { top: 29, bottom: 34, left: 29, right: 29 }, // ~0.4 in
        bufferPages: true,
      });

      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const startX = doc.page.margins.left;
      const bottomLimit = doc.page.height - doc.page.margins.bottom - 14;

      const drawHeaderBanner = () => {
        if (headerBuf) {
          const bannerH = 64;
          doc.image(headerBuf, startX, doc.page.margins.top, {
            width: pageWidth,
            height: bannerH,
          });
          doc.y = doc.page.margins.top + bannerH + 4;
        } else {
          doc
            .font('Helvetica-Bold')
            .fontSize(9)
            .text(`${docData.referenciales.unidadEducativa} · DISTRITO ${docData.referenciales.distrito}`, {
              align: 'center',
            });
          doc.moveDown(0.3);
        }
        doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8.5).text(docData.subtituloNivel, startX, doc.y, {
          width: pageWidth,
          align: 'center',
        });
        doc.font('Helvetica-Bold').fontSize(9).text(docData.titulo, startX, doc.y + 1, {
          width: pageWidth,
          align: 'center',
        });
        doc.y += 6;
      };

      drawHeaderBanner();

      // Sección 1: Datos referenciales (6 filas igual al modelo2)
      doc.font('Helvetica-Bold').fontSize(8.5).text('1. DATOS REFERENCIALES', startX);
      doc.moveDown(0.2);

      const colW1 = [
        pageWidth * (2320 / 11078),
        pageWidth * (3043 / 11078),
        pageWidth * (2755 / 11078),
        pageWidth * (2960 / 11078),
      ];

      const drawRefRow4 = (c0, c1, c2, c3) => {
        const h = 17;
        const y = doc.y;
        const vals = [c0, c1, c2, c3];
        let x = startX;
        for (let i = 0; i < 4; i++) {
          doc.rect(x, y, colW1[i], h).stroke('#94a3b8');
          doc
            .fillColor('#0f172a')
            .font(i % 2 === 0 ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(8)
            .text(vals[i], x + 4, y + 4.5, { width: colW1[i] - 8, ellipsis: true });
          x += colW1[i];
        }
        doc.y = y + h;
      };

      const drawRefRow2 = (label, value) => {
        const h = 17;
        const y = doc.y;
        const spanW = colW1[1] + colW1[2] + colW1[3];
        doc.rect(startX, y, colW1[0], h).stroke('#94a3b8');
        doc.rect(startX + colW1[0], y, spanW, h).stroke('#94a3b8');
        doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8).text(label, startX + 4, y + 4.5, {
          width: colW1[0] - 8,
        });
        doc.font('Helvetica').fontSize(8).text(value, startX + colW1[0] + 4, y + 4.5, {
          width: spanW - 8,
          ellipsis: true,
        });
        doc.y = y + h;
      };

      drawRefRow4('Distrito', docData.referenciales.distrito, 'Unidad Educativa', docData.referenciales.unidadEducativa);
      drawRefRow4('Nivel', docData.referenciales.nivelGestion, 'Año de Escolaridad', docData.referenciales.anioEscolaridad);
      drawRefRow2('Maestro', docData.referenciales.maestro);
      drawRefRow2('Área', docData.referenciales.area);
      drawRefRow2('Fechas', docData.referenciales.periodoFechas);
      drawRefRow2('Trimestre', docData.referenciales.trimestre);
      doc.y += 8;

      // Sección 2: Desarrollo y Objetivo holístico de nivel
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8.5).text('2. DESARROLLO', startX);
      doc.moveDown(0.2);
      if (docData.contenido.objetivo_holistico_nivel) {
        doc.font('Helvetica-Bold').fontSize(8.2).text('Objetivo holístico de nivel', startX);
        doc.font('Helvetica').fontSize(7.8).text(docData.contenido.objetivo_holistico_nivel, startX, doc.y + 1, {
          width: pageWidth,
          align: 'justify',
        });
        doc.moveDown(0.45);
      }

      // Tabla 2: 6 columnas (mismas proporciones que el modelo Word: 1330, 1108, 4653, 1329, 886, 1772)
      const sum6 = 1330 + 1108 + 4653 + 1329 + 886 + 1772;
      const colWidths = [
        pageWidth * (1330 / sum6), // 0: Objetivo de aprendizaje (combinada)
        pageWidth * (1108 / sum6), // 1: Contenidos
        pageWidth * (4653 / sum6), // 2: Momentos del proceso formativo
        pageWidth * (1329 / sum6), // 3: Recursos
        pageWidth * (886 / sum6),  // 4: Períodos
        pageWidth * (1772 / sum6), // 5: Criterios de evaluación (combinada)
      ];
      const colX = [];
      {
        let acc = startX;
        for (const w of colWidths) {
          colX.push(acc);
          acc += w;
        }
      }
      const headers = [
        'Objetivo de aprendizaje',
        'Contenidos',
        'Momentos del proceso formativo',
        'Recursos',
        'Períodos',
        'Criterios de evaluación',
      ];

      const drawTableHeader = () => {
        const hy = doc.y;
        const headerH = 26;
        doc.rect(startX, hy, pageWidth, headerH).fillAndStroke('#F3F4F6', '#94a3b8');
        doc.fillColor('#0f172a');
        for (let i = 0; i < headers.length; i++) {
          doc.font('Helvetica-Bold').fontSize(7.4).text(headers[i], colX[i] + 3, hy + 5, {
            width: colWidths[i] - 6,
            align: 'center',
          });
          if (i > 0) {
            doc.moveTo(colX[i], hy).lineTo(colX[i], hy + headerH).stroke('#94a3b8');
          }
        }
        doc.y = hy + headerH;
      };

      // Calcular altura de Objetivo y Criterios (para garantizar que quepan en la celda combinada)
      doc.font('Helvetica').fontSize(7.2);
      const hObjetivo = doc.heightOfString(docData.contenido.objetivo_aprendizaje || '', {
        width: colWidths[0] - 6,
      }) + 12;

      let hCriterios = 8;
      for (const dim of ['SER', 'SABER', 'HACER']) {
        doc.font('Helvetica-Bold').fontSize(7.4);
        hCriterios += doc.heightOfString(`${dim}:`, { width: colWidths[5] - 6 }) + 2;
        doc.font('Helvetica').fontSize(7);
        for (const item of docData.contenido.criterios[dim] || []) {
          hCriterios += doc.heightOfString(`• ${item}`, { width: colWidths[5] - 6 }) + 1.5;
        }
        hCriterios += 3;
      }

      drawTableHeader();

      let pageMergeTopY = doc.y;
      let mergedContentDrawn = false;

      const closeMergedPageBorders = (topY, bottomY) => {
        // Bordes verticales de todas las columnas + borde inferior de la tabla en la página
        for (let i = 0; i <= colWidths.length; i++) {
          const xLine = i < colWidths.length ? colX[i] : startX + pageWidth;
          doc.moveTo(xLine, topY).lineTo(xLine, bottomY).stroke('#cbd5e1');
        }
        doc.moveTo(startX, bottomY).lineTo(startX + pageWidth, bottomY).stroke('#cbd5e1');
      };

      const drawMergedColumnsContent = (topY) => {
        // Col 0: Objetivo de aprendizaje
        doc.fillColor('#0f172a').font('Helvetica').fontSize(7.2).text(
          docData.contenido.objetivo_aprendizaje || '',
          colX[0] + 3,
          topY + 5,
          { width: colWidths[0] - 6 }
        );

        // Col 5: Criterios de evaluación (SER / SABER / HACER subrayados en un solo bloque)
        let cy = topY + 5;
        const cx = colX[5] + 3;
        const cw = colWidths[5] - 6;
        for (const dim of ['SER', 'SABER', 'HACER']) {
          doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(7.4).text(`${dim}:`, cx, cy, {
            width: cw,
            underline: true,
          });
          cy = doc.y + 1.5;
          doc.font('Helvetica').fontSize(7);
          for (const item of docData.contenido.criterios[dim] || []) {
            doc.text(`• ${item}`, cx, cy, { width: cw });
            cy = doc.y + 1;
          }
          cy += 3;
        }
      };

      const bloques = docData.contenido.bloques;
      for (let bIdx = 0; bIdx < bloques.length; bIdx++) {
        const bloque = bloques[bIdx];
        const isLast = bIdx === bloques.length - 1;

        doc.font('Helvetica-Bold').fontSize(7.4);
        const hTitle = doc.heightOfString(bloque.titulo || '', { width: colWidths[1] - 6 });
        doc.font('Helvetica').fontSize(7.2);
        const subtemasText = (bloque.contenidos || []).map((s) => `• ${s}`).join('\n');
        const hSub = doc.heightOfString(subtemasText, { width: colWidths[1] - 6 });
        const hCont = hTitle + hSub + 4;

        let hMom = 0;
        for (const [label, body] of [
          ['PRÁCTICA:', bloque.momentos.practica],
          ['TEORÍA:', bloque.momentos.teoria],
          ['VALORACIÓN:', bloque.momentos.valoracion],
          ['PRODUCCIÓN:', bloque.momentos.produccion],
        ]) {
          doc.font('Helvetica-Bold').fontSize(7.4);
          hMom += doc.heightOfString(label, { width: colWidths[2] - 6 });
          doc.font('Helvetica').fontSize(7.3);
          hMom += doc.heightOfString(body || '', { width: colWidths[2] - 6 }) + 3;
        }

        doc.font('Helvetica').fontSize(7.3);
        const hRec = doc.heightOfString(bloque.recursos || '', { width: colWidths[3] - 6 });
        const hPer = doc.heightOfString(bloque.periodos || '', { width: colWidths[4] - 6 });
        let rowH = Math.max(hCont, hMom, hRec, hPer) + 12;

        // Si es la última fila y la tabla está en una sola página, asegurar altura suficiente para Objetivo y Criterios
        if (isLast && !mergedContentDrawn) {
          const minNeeded = Math.max(hObjetivo, hCriterios);
          const usedOnPage = doc.y - pageMergeTopY;
          if (usedOnPage + rowH < minNeeded) {
            rowH = Math.max(rowH, minNeeded - usedOnPage);
          }
        }

        if (doc.y + rowH > bottomLimit) {
          closeMergedPageBorders(pageMergeTopY, doc.y);
          doc.addPage();
          drawHeaderBanner();
          drawTableHeader();
          pageMergeTopY = doc.y;
        }

        const ry = doc.y;

        if (!mergedContentDrawn) {
          drawMergedColumnsContent(pageMergeTopY);
          mergedContentDrawn = true;
        }

        // Borde superior de la fila SOLO en columnas centrales (1..4) para mantener Col 0 y Col 5 combinadas
        if (ry > pageMergeTopY) {
          doc.moveTo(colX[1], ry).lineTo(colX[5], ry).stroke('#cbd5e1');
        }

        // Col 1: Contenidos
        doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(7.4).text(bloque.titulo || '', colX[1] + 3, ry + 5, {
          width: colWidths[1] - 6,
        });
        doc.font('Helvetica').fontSize(7.2).text(subtemasText, colX[1] + 3, doc.y + 2, {
          width: colWidths[1] - 6,
        });

        // Col 2: Momentos
        let my = ry + 5;
        const mx = colX[2] + 3;
        const mw = colWidths[2] - 6;
        for (const [label, body] of [
          ['PRÁCTICA:', bloque.momentos.practica],
          ['TEORÍA:', bloque.momentos.teoria],
          ['VALORACIÓN:', bloque.momentos.valoracion],
          ['PRODUCCIÓN:', bloque.momentos.produccion],
        ]) {
          doc.font('Helvetica-Bold').fontSize(7.4).text(label, mx, my, { width: mw });
          doc.font('Helvetica').fontSize(7.3).text(body || '', mx, doc.y, { width: mw });
          my = doc.y + 3;
        }

        // Col 3 & 4: Recursos y Períodos
        doc.font('Helvetica').fontSize(7.3).text(bloque.recursos || '', colX[3] + 3, ry + 5, {
          width: colWidths[3] - 6,
        });
        doc.font('Helvetica').fontSize(7.3).text(bloque.periodos || '', colX[4] + 3, ry + 5, {
          width: colWidths[4] - 6,
        });

        doc.y = ry + rowH;
      }

      closeMergedPageBorders(pageMergeTopY, doc.y);

      // Fila final dentro de la tabla: Adaptaciones curriculares generales (Col 0 vacía, Col 1..4 combinadas, Col 5 vacía)
      if (docData.contenido.adaptaciones_generales) {
        const adaptTitulo =
          'Adaptaciones curriculares: (Estudiantes con: dificultades en el aprendizaje, o ritmos de aprendizaje distinto y otros)';
        const adaptSpanW = colWidths[1] + colWidths[2] + colWidths[3] + colWidths[4];
        doc.font('Helvetica-Bold').fontSize(7.4);
        const hAdaptTit = doc.heightOfString(adaptTitulo, { width: adaptSpanW - 6 });
        doc.font('Helvetica').fontSize(7.3);
        const hAdaptBody = doc.heightOfString(docData.contenido.adaptaciones_generales, { width: adaptSpanW - 6 });
        const adaptRowH = hAdaptTit + hAdaptBody + 12;

        if (doc.y + adaptRowH > bottomLimit) {
          doc.addPage();
          drawHeaderBanner();
          drawTableHeader();
        }

        const ay = doc.y;
        doc.rect(colX[0], ay, colWidths[0], adaptRowH).stroke('#cbd5e1');
        doc.rect(colX[1], ay, adaptSpanW, adaptRowH).stroke('#cbd5e1');
        doc.rect(colX[5], ay, colWidths[5], adaptRowH).stroke('#cbd5e1');

        doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(7.4).text(adaptTitulo, colX[1] + 3, ay + 4, {
          width: adaptSpanW - 6,
        });
        doc.font('Helvetica').fontSize(7.3).text(docData.contenido.adaptaciones_generales, colX[1] + 3, doc.y + 2, {
          width: adaptSpanW - 6,
        });
        doc.y = ay + adaptRowH;
      }

      doc.moveDown(0.5);

      if (docData.contenido.adaptaciones_significativas?.length) {
        if (doc.y + 55 > bottomLimit) {
          doc.addPage();
          drawHeaderBanner();
        }
        doc.moveDown(0.4);
        doc.font('Helvetica-Bold').fontSize(8.2).text('Adaptaciones curriculares significativas:', startX);
        for (const row of docData.contenido.adaptaciones_significativas) {
          doc.font('Helvetica').fontSize(8).text(
            `• ${row.contenido} | Necesidad: ${row.necesidad} | Adaptación: ${row.adaptacion} | Criterio: ${row.criterio}`,
            startX + 6,
            doc.y,
            { width: pageWidth - 6 }
          );
        }
      }

      // Firmas al final
      if (doc.y + 65 > bottomLimit) {
        doc.addPage();
        drawHeaderBanner();
      }
      doc.moveDown(2.2);
      const sigY = doc.y;
      const lineW = pageWidth * 0.34;
      const leftSigX = startX + pageWidth * 0.08;
      const rightSigX = startX + pageWidth * 0.58;

      doc.moveTo(leftSigX, sigY).lineTo(leftSigX + lineW, sigY).stroke('#334155');
      doc.moveTo(rightSigX, sigY).lineTo(rightSigX + lineW, sigY).stroke('#334155');

      doc.font('Helvetica').fontSize(8.2).text('Firma del Maestro(a)', leftSigX, sigY + 4, {
        width: lineW,
        align: 'center',
      });
      doc.font('Helvetica').fontSize(8.2).text('Firma del Director(a)', rightSigX, sigY + 4, {
        width: lineW,
        align: 'center',
      });

      // Numeración de páginas en pie de página
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        doc
          .font('Helvetica')
          .fontSize(7.5)
          .fillColor('#475569')
          .text(`Página ${i + 1} de ${range.count}`, startX, doc.page.height - 22, {
            width: pageWidth,
            align: 'right',
          });
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Genera el archivo Word (.docx) replicando exactamente pdc modelo_105322.docx.
 */
export async function exportarPdcDocx(pdc) {
  const docData = renderPDCDocumento(pdc);
  const headerBuf = getHeaderImageBuffer();

  const borders = {
    top: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
    bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
    left: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
    right: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
  };

  const noBorders = {
    top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  };

  const makeCell = (children, extra = {}) =>
    new TableCell({
      borders,
      children: Array.isArray(children) ? children : [children],
      ...extra,
    });

  const pText = (text, opts = {}) =>
    new Paragraph({
      spacing: { before: 20, after: 20 },
      children: [new TextRun({ text: String(text || ''), size: 17, ...opts })],
    });

  const labelShading = { fill: 'F3F4F6' };

  // Tabla 1: Datos referenciales (6 filas igual a pdc modelo2.docx)
  const tablaRef = new Table({
    width: { size: 11078, type: WidthType.DXA },
    columnWidths: [2320, 3043, 2755, 2960],
    rows: [
      new TableRow({
        children: [
          makeCell(pText('Distrito', { bold: true, size: 18 })),
          makeCell(pText(docData.referenciales.distrito)),
          makeCell(pText('Unidad Educativa', { bold: true, size: 18 })),
          makeCell(pText(docData.referenciales.unidadEducativa)),
        ],
      }),
      new TableRow({
        children: [
          makeCell(pText('Nivel', { bold: true, size: 18 })),
          makeCell(pText(docData.referenciales.nivelGestion)),
          makeCell(pText('Año de Escolaridad', { bold: true, size: 18 })),
          makeCell(pText(docData.referenciales.anioEscolaridad)),
        ],
      }),
      new TableRow({
        children: [
          makeCell(pText('Maestro', { bold: true, size: 18 })),
          makeCell(pText(docData.referenciales.maestro), { columnSpan: 3 }),
        ],
      }),
      new TableRow({
        children: [
          makeCell(pText('Área', { bold: true, size: 18 })),
          makeCell(pText(docData.referenciales.area), { columnSpan: 3 }),
        ],
      }),
      new TableRow({
        children: [
          makeCell(pText('Fechas', { bold: true, size: 18 })),
          makeCell(pText(docData.referenciales.periodoFechas), { columnSpan: 3 }),
        ],
      }),
      new TableRow({
        children: [
          makeCell(pText('Trimestre', { bold: true, size: 18 })),
          makeCell(pText(docData.referenciales.trimestre), { columnSpan: 3 }),
        ],
      }),
    ],
  });

  const criteriosParagraphs = ['SER', 'SABER', 'HACER'].flatMap((dim) => [
    pText(`${dim}:`, { bold: true, size: 17 }),
    ...docData.contenido.criterios[dim].map((item) => pText(`• ${item}`, { size: 17 })),
  ]);

  // Tabla 2: Desarrollo (anchos exactos: 1330, 1108, 4653, 1329, 886, 1772)
  const headerDesarrollo = new TableRow({
    tableHeader: true,
    children: [
      'Objetivo de aprendizaje',
      'Contenidos',
      'Momentos del proceso formativo',
      'Recursos',
      'Períodos',
      'Criterios de evaluación',
    ].map((h) => makeCell(pText(h, { bold: true, size: 18 }), { shading: labelShading })),
  });

  const totalBloques = docData.contenido.bloques.length;
  const bloquesRows = docData.contenido.bloques.map((bloque, idx) => {
    const isFirst = idx === 0;

    const contenidosChildren = [
      pText(bloque.titulo, { bold: true, size: 17 }),
      ...bloque.contenidos.map((s) => pText(`• ${s}`, { size: 17 })),
    ];

    const momentosChildren = [
      ['PRÁCTICA:', bloque.momentos.practica],
      ['TEORÍA:', bloque.momentos.teoria],
      ['VALORACIÓN:', bloque.momentos.valoracion],
      ['PRODUCCIÓN:', bloque.momentos.produccion],
    ].flatMap(([label, val]) => [
      new Paragraph({
        spacing: { before: 40, after: 10 },
        children: [new TextRun({ text: label, bold: true, size: 17 })],
      }),
      new Paragraph({
        spacing: { before: 0, after: 40 },
        children: [new TextRun({ text: val, size: 17 })],
      }),
    ]);

    return new TableRow({
      children: [
        ...(isFirst
          ? [
              makeCell([pText(docData.contenido.objetivo_aprendizaje)], {
                rowSpan: totalBloques,
              }),
            ]
          : []),
        makeCell(contenidosChildren),
        makeCell(momentosChildren),
        makeCell(pText(bloque.recursos)),
        makeCell(pText(bloque.periodos)),
        ...(isFirst
          ? [
              makeCell(criteriosParagraphs, {
                rowSpan: totalBloques,
              }),
            ]
          : []),
      ],
    });
  });

  const adaptacionesRow = docData.contenido.adaptaciones_generales
    ? [
        new TableRow({
          children: [
            makeCell([pText('')]),
            makeCell(
              [
                pText(
                  'Adaptaciones curriculares: (Estudiantes con: dificultades en el aprendizaje, o ritmos de aprendizaje distinto y otros)',
                  { bold: true, size: 17 }
                ),
                pText(docData.contenido.adaptaciones_generales, { size: 17 }),
              ],
              { columnSpan: 4 }
            ),
            makeCell([pText('')]),
          ],
        }),
      ]
    : [];

  const tablaDesarrollo = new Table({
    width: { size: 11078, type: WidthType.DXA },
    columnWidths: [1330, 1108, 4653, 1329, 886, 1772],
    rows: [headerDesarrollo, ...bloquesRows, ...adaptacionesRow],
  });

  const children = [
    pText('1. DATOS REFERENCIALES', { bold: true, size: 19 }),
    tablaRef,
    new Paragraph({ text: '', spacing: { before: 80, after: 40 } }),
    pText('2. DESARROLLO', { bold: true, size: 19 }),
    ...(docData.contenido.objetivo_holistico_nivel
      ? [
          pText('Objetivo holístico de nivel', { bold: true, size: 18 }),
          pText(docData.contenido.objetivo_holistico_nivel, { size: 17 }),
          new Paragraph({ text: '', spacing: { before: 40, after: 40 } }),
        ]
      : []),
    tablaDesarrollo,
  ];

  if (docData.contenido.adaptaciones_significativas?.length) {
    const tablaAdaptSig = new Table({
      width: { size: 11078, type: WidthType.DXA },
      columnWidths: [2000, 2600, 3678, 2800],
      rows: [
        new TableRow({
          tableHeader: true,
          children: [
            'Contenidos',
            'Discapacidad/TDH/TEA y otros',
            'Adaptaciones',
            'Criterio de evaluación',
          ].map((h) => makeCell(pText(h, { bold: true, size: 18 }), { shading: labelShading })),
        }),
        ...docData.contenido.adaptaciones_significativas.map(
          (row) =>
            new TableRow({
              children: [
                makeCell(pText(row.contenido)),
                makeCell(pText(row.necesidad)),
                makeCell(pText(row.adaptacion)),
                makeCell(pText(row.criterio)),
              ],
            })
        ),
      ],
    });
    children.push(
      new Paragraph({ text: '' }),
      pText('ADAPTACIONES CURRICULARES SIGNIFICATIVAS', { bold: true, size: 18 }),
      tablaAdaptSig
    );
  }

  // Tabla 3: Firmas (anchos exactos: 5544, 5544)
  children.push(
    new Paragraph({ text: '', spacing: { before: 420 } }),
    new Table({
      width: { size: 11088, type: WidthType.DXA },
      columnWidths: [5544, 5544],
      rows: [
        new TableRow({
          children: [
            new TableCell({
              borders: noBorders,
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [new TextRun({ text: '__________________________', size: 18 })],
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [new TextRun({ text: 'Firma del Maestro(a)', size: 18 })],
                }),
              ],
            }),
            new TableCell({
              borders: noBorders,
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [new TextRun({ text: '__________________________', size: 18 })],
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [new TextRun({ text: 'Firma del Director(a)', size: 18 })],
                }),
              ],
            }),
          ],
        }),
      ],
    })
  );

  const headerTitleParagraphs = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 40, after: 20 },
      children: [new TextRun({ text: docData.subtituloNivel, bold: true, size: 19 })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 0, after: 60 },
      children: [new TextRun({ text: docData.titulo, bold: true, size: 20 })],
    }),
  ];

  const headerChildren = [
    ...(headerBuf
      ? [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new ImageRun({
                data: headerBuf,
                type: 'png',
                transformation: {
                  width: 680,
                  height: 92,
                },
              }),
            ],
          }),
        ]
      : [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({
                text: `${docData.referenciales.unidadEducativa} · DISTRITO ${docData.referenciales.distrito}`,
                bold: true,
                size: 18,
              }),
            ],
          }),
        ]),
    ...headerTitleParagraphs,
  ];

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: { width: 12240, height: 15840 }, // Carta (Letter)
            margin: { top: 1850, right: 576, bottom: 576, left: 576, header: 280, footer: 360 },
          },
        },
        headers: {
          default: new Header({ children: headerChildren }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({ text: 'Página ', size: 16 }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 16 }),
                  new TextRun({ text: ' de ', size: 16 }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16 }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });

  return Packer.toBuffer(doc);
}
