// server/src/services/reportes/libretaEscolarPdf.js
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.join(__dirname, '../../assets');
const HEADER_LOGO_PATH = path.join(ASSETS_DIR, 'escudo-bolivia-header.jpg');
const WATERMARK_PATH = path.join(ASSETS_DIR, 'escudo-bolivia-watermark.jpg');

// ══════════════════════════════════════════════════════════
//  CONSTANTES INSTITUCIONALES OFICIALES (SIE)
// ══════════════════════════════════════════════════════════
export const UE_INFO = {
  sie: '81480256',
  nombre: 'LA VOZ DE CRISTO',
  unidadEducativaLabel: '81480256 - LA VOZ DE CRISTO',
  distrito: 'POTOSI',
  departamento: 'POTOSI',
  dependencia: 'PRIVADA',
  idioma: 'CASTELLANO',
};

const SUBTITULOS_NIVEL = {
  inicial: 'Educación Inicial en Familia Comunitaria',
  primaria: 'Educación Primaria Comunitaria Vocacional',
  secundaria: 'Educación Secundaria Comunitaria Productiva',
};

// Catálogo canónico de los 4 Campos de Saberes y Conocimientos (orden oficial)
const CAMPOS_OFICIALES = [
  {
    key: 'COMUNIDAD_SOCIEDAD',
    orden: 1,
    titulo: 'COMUNIDAD Y SOCIEDAD',
    descripcionInicial:
      'DESARROLLO DE LA COMUNICACIÓN, LENGUAJES Y ARTES (MÚSICA, ARTES PLÁSTICAS Y VISUALES, CIENCIAS SOCIALES-RECREACIÓN).',
  },
  {
    key: 'CIENCIA_TECNOLOGIA',
    orden: 2,
    titulo: 'CIENCIA TECNOLOGÍA Y PRODUCCIÓN',
    descripcionInicial:
      'DESARROLLO DEL CONOCIMIENTO Y DE LA PRODUCCIÓN (MATEMÁTICA-TÉCNICA TECNOLÓGICA).',
  },
  {
    key: 'VIDA_TIERRA',
    orden: 3,
    titulo: 'VIDA TIERRA TERRITORIO',
    descripcionInicial:
      'DESARROLLO BIO SICOMOTRIZ (CIENCIAS NATURALES).',
  },
  {
    key: 'COSMOS_PENSAMIENTO',
    orden: 4,
    titulo: 'COSMOS Y PENSAMIENTO',
    descripcionInicial:
      'DESARROLLO SOCIO CULTURAL, AFECTIVO Y ESPIRITUAL.',
  },
];

// ══════════════════════════════════════════════════════════
//  UTILIDADES DE TEXTO Y NORMALIZACIÓN
// ══════════════════════════════════════════════════════════

function limpiarTextoComparacion(txt = '') {
  return String(txt)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[,.;:\-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * Normaliza el nombre de un area_conocimiento de BD al Campo oficial.
 */
export function normalizarCampo(nombreArea = '') {
  const clean = limpiarTextoComparacion(nombreArea);

  if (clean.includes('COMUNIDAD') && clean.includes('SOCIEDAD')) {
    return CAMPOS_OFICIALES[0];
  }
  if (clean.includes('CIENCIA') && (clean.includes('TECNOLOG') || clean.includes('PRODUCC'))) {
    return CAMPOS_OFICIALES[1];
  }
  if (clean.includes('VIDA') || clean.includes('TIERRA') || clean.includes('TERRITORIO')) {
    return CAMPOS_OFICIALES[2];
  }
  if (clean.includes('COSMOS') || clean.includes('PENSAMIENTO')) {
    return CAMPOS_OFICIALES[3];
  }

  const fallback = String(nombreArea || 'OTROS CAMPOS').trim().toUpperCase();
  return {
    key: `OTRO_${limpiarTextoComparacion(fallback)}`,
    orden: 5,
    titulo: fallback,
    descripcionInicial: '',
  };
}

/**
 * Convierte un entero 0..100 a su representación literal en español (MAYÚSCULAS).
 */
export function numeroALiteralES(num) {
  const n = Math.round(Number(num));
  if (!Number.isFinite(n) || n < 0 || n > 100) return '—';

  const especiales = {
    0: 'CERO',
    1: 'UNO',
    2: 'DOS',
    3: 'TRES',
    4: 'CUATRO',
    5: 'CINCO',
    6: 'SEIS',
    7: 'SIETE',
    8: 'OCHO',
    9: 'NUEVE',
    10: 'DIEZ',
    11: 'ONCE',
    12: 'DOCE',
    13: 'TRECE',
    14: 'CATORCE',
    15: 'QUINCE',
    16: 'DIECISÉIS',
    17: 'DIECISIETE',
    18: 'DIECIOCHO',
    19: 'DIECINUEVE',
    20: 'VEINTE',
    21: 'VEINTIUNO',
    22: 'VEINTIDÓS',
    23: 'VEINTITRÉS',
    24: 'VEINTICUATRO',
    25: 'VEINTICINCO',
    26: 'VEINTISÉIS',
    27: 'VEINTISIETE',
    28: 'VEINTIOCHO',
    29: 'VEINTINUEVE',
    100: 'CIEN',
  };

  if (Object.prototype.hasOwnProperty.call(especiales, n)) {
    return especiales[n];
  }

  const decenas = {
    30: 'TREINTA',
    40: 'CUARENTA',
    50: 'CINCUENTA',
    60: 'SESENTA',
    70: 'SETENTA',
    80: 'OCHENTA',
    90: 'NOVENTA',
  };

  const d = Math.floor(n / 10) * 10;
  const u = n % 10;
  if (u === 0) return decenas[d];
  return `${decenas[d]} Y ${especiales[u]}`;
}

/**
 * Formatea fecha/hora en zona horaria America/La_Paz como DD/MM/YYYY HH:mm:ss
 */
export function formatearFechaImpresion(date = new Date()) {
  const parts = new Intl.DateTimeFormat('es-BO', {
    timeZone: 'America/La_Paz',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.day}/${map.month}/${map.year} ${hour}:${map.minute}:${map.second}`;
}

// ══════════════════════════════════════════════════════════
//  CÓDIGO DE BARRAS VECTORIAL (estilo EAN-13 determinístico)
// ══════════════════════════════════════════════════════════

const EAN_L = [
  '0001101', '0011001', '0010011', '0111101', '0100011',
  '0110001', '0101111', '0111011', '0110111', '0001011',
];
const EAN_G = [
  '0100111', '0110011', '0011011', '0100001', '0011101',
  '0111001', '0000101', '0010001', '0001001', '0010111',
];
const EAN_R = [
  '1110010', '1100110', '1101100', '1000010', '1011100',
  '1001110', '1010000', '1000100', '1001000', '1110100',
];
const EAN_PARITY = [
  'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
  'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL',
];

function calcularDigitoVerificadorEAN13(digits12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const d = parseInt(digits12[i], 10);
    sum += i % 2 === 0 ? d : d * 3;
  }
  return String((10 - (sum % 10)) % 10);
}

function normalizarCodigoEAN13(raw) {
  const soloDigitos = String(raw || '').replace(/\D/g, '');
  const base12 = (soloDigitos.length >= 12
    ? soloDigitos.slice(-12)
    : `000503${soloDigitos.padStart(6, '0')}`
  ).slice(0, 12);
  return base12 + calcularDigitoVerificadorEAN13(base12);
}

function dibujarCodigoBarras(doc, codigoRaw, x, y, width, height) {
  const ean = normalizarCodigoEAN13(codigoRaw);
  const first = parseInt(ean[0], 10);
  const parity = EAN_PARITY[first];

  // Construir patrón binario (95 módulos)
  let bits = '101'; // guard inicial
  for (let i = 1; i <= 6; i++) {
    const d = parseInt(ean[i], 10);
    bits += parity[i - 1] === 'L' ? EAN_L[d] : EAN_G[d];
  }
  bits += '01010'; // guard central
  for (let i = 7; i <= 12; i++) {
    bits += EAN_R[parseInt(ean[i], 10)];
  }
  bits += '101'; // guard final

  const modW = width / bits.length;
  const guardExtra = 4;

  doc.save();
  doc.fillColor('#000000');

  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === '1') {
      const esGuard = i < 3 || (i >= 45 && i < 50) || i >= 92;
      doc.rect(x + i * modW, y, modW + 0.05, height + (esGuard ? guardExtra : 0)).fill();
    }
  }

  // Etiquetas numéricas bajo el código de barras
  const labelY = y + height + 1;
  doc.font('Times-Roman').fontSize(5.5);
  doc.text(ean[0], x - 5, labelY, { width: 5, align: 'center', lineBreak: false });
  doc.text(ean.slice(1, 7), x + 3 * modW, labelY, { width: 42 * modW, align: 'center', lineBreak: false });
  doc.text(ean.slice(7, 13), x + 50 * modW, labelY, { width: 42 * modW, align: 'center', lineBreak: false });
  doc.restore();
}

// ══════════════════════════════════════════════════════════
//  HELPERS DE DIBUJO DE TABLA
// ══════════════════════════════════════════════════════════

function textoCentradoVertical(doc, texto, x, y, w, h, options = {}) {
  const {
    font = 'Times-Roman',
    fontSize = 8,
    align = 'center',
    color = '#000000',
    padX = 3,
    lineGap = 0,
  } = options;

  doc.font(font).fontSize(fontSize).fillColor(color);
  const availW = Math.max(w - padX * 2, 10);
  const textH = doc.heightOfString(texto, { width: availW, align, lineGap });
  const ty = y + Math.max((h - textH) / 2, 1);
  doc.text(texto, x + padX, ty, { width: availW, align, lineGap });
}

function dibujarEncabezado(doc, { nivelTipo, turno, gestion, qrBuffer, leftM, usableW }) {
  const rightX = leftM + usableW;
  const subtitulo = SUBTITULOS_NIVEL[nivelTipo] || SUBTITULOS_NIVEL.secundaria;

  // ── Columna Izquierda: Escudo de Bolivia + Ministerio ──
  const escudoBoxX = leftM;
  const escudoBoxW = 112;
  if (fs.existsSync(HEADER_LOGO_PATH)) {
    try {
      const logoW = 68;
      const logoX = escudoBoxX + (escudoBoxW - logoW) / 2;
      doc.image(HEADER_LOGO_PATH, logoX, 24, { width: logoW });
    } catch {
      // ignorar si falla carga de imagen
    }
  }
  doc.font('Times-Roman').fontSize(6.8).fillColor('#000000');
  doc.text('Estado Plurinacional de Bolivia', escudoBoxX - 4, 83, {
    width: escudoBoxW + 8,
    align: 'center',
    lineBreak: false,
  });
  doc.text('Ministerio de Educación', escudoBoxX - 4, 91, {
    width: escudoBoxW + 8,
    align: 'center',
    lineBreak: false,
  });

  // ── Columna Central: Título + Subtítulo + Metadatos UE ──
  const centerX = leftM + 120;
  const centerW = 400;

  doc.font('Times-Bold').fontSize(13.5).fillColor('#000000');
  doc.text('Libreta Escolar Electrónica', centerX, 34, {
    width: centerW,
    align: 'center',
    lineBreak: false,
  });

  doc.font('Times-Bold').fontSize(10.5).fillColor('#000000');
  doc.text(subtitulo, centerX, 52, {
    width: centerW,
    align: 'center',
    lineBreak: false,
  });

  // Metadatos UE en 2 columnas
  const metaY = 72;
  const metaStep = 13;
  const col1X = leftM + 132;
  const col2X = leftM + 402;
  const labelW1 = 80;
  const labelW2 = 64;

  const drawMetaPair = (x, y, label, value, labelW) => {
    doc.font('Times-Bold').fontSize(8.3).fillColor('#000000')
      .text(label, x, y, { width: labelW, lineBreak: false });
    doc.font('Times-Roman').fontSize(8.3).fillColor('#000000')
      .text(String(value ?? ''), x + labelW, y, { width: 195, lineBreak: false });
  };

  drawMetaPair(col1X, metaY, 'Unidad Educativa:', UE_INFO.unidadEducativaLabel, labelW1);
  drawMetaPair(col1X, metaY + metaStep, 'Distrito Educativo:', UE_INFO.distrito, labelW1);
  drawMetaPair(col1X, metaY + metaStep * 2, 'Turno:', String(turno || 'MAÑANA').toUpperCase(), labelW1);

  drawMetaPair(col2X, metaY, 'Departamento:', UE_INFO.departamento, labelW2);
  drawMetaPair(col2X, metaY + metaStep, 'Dependencia:', UE_INFO.dependencia, labelW2);
  drawMetaPair(col2X, metaY + metaStep * 2, 'Gestión:', String(gestion || new Date().getFullYear()), labelW2);

  // ── Columna Derecha: Tabla Rango de Valoración + QR + Idioma ──
  const qrSize = 72;
  const qrX = rightX - qrSize;
  const qrY = 30;

  if (qrBuffer) {
    try {
      doc.image(qrBuffer, qrX, qrY, { width: qrSize, height: qrSize });
    } catch {
      // ignorar si falla imagen QR
    }
  }

  doc.font('Times-Bold').fontSize(7.2).fillColor('#000000')
    .text(UE_INFO.idioma, qrX - 10, qrY + qrSize + 5, {
      width: qrSize + 10,
      align: 'right',
      lineBreak: false,
    });

  // Mini tabla "Rango de Valoración de las Dimensiones"
  const esInicial = nivelTipo === 'inicial';
  const rvW = esInicial ? 84 : 96;
  const rvX = qrX - rvW - 10;
  const rvTitleY = 38;

  doc.font('Times-Roman').fontSize(6.6).fillColor('#000000')
    .text('Rango de Valoración de las', rvX - 4, rvTitleY, {
      width: rvW + 8,
      align: 'center',
      lineBreak: false,
    });
  doc.text('Dimensiones', rvX - 4, rvTitleY + 7.5, {
    width: rvW + 8,
    align: 'center',
    lineBreak: false,
  });

  const rvY = 55;
  const rvRowH = 10.5;
  const rvRows = esInicial
    ? [
        ['En desarrollo', 'ED'],
        ['Desarrollo aceptable', 'DA'],
        ['Desarrollo óptimo', 'DO'],
        ['Desarrollo pleno', 'DP'],
      ]
    : [
        ['En desarrollo', 'ED', 'Hasta 50'],
        ['Desarrollo aceptable', 'DA', '51 - 68'],
        ['Desarrollo óptimo', 'DO', '69 - 84'],
        ['Desarrollo pleno', 'DP', '85 - 100'],
      ];

  const rvCols = esInicial ? [64, 20] : [56, 15, 25];

  doc.lineWidth(0.5).strokeColor('#000000');
  rvRows.forEach((row, idx) => {
    const ry = rvY + idx * rvRowH;
    let cx = rvX;
    row.forEach((cell, ci) => {
      const cw = rvCols[ci];
      doc.rect(cx, ry, cw, rvRowH).stroke();
      doc.font('Times-Roman').fontSize(5.7).fillColor('#000000')
        .text(cell, cx + (ci === 0 ? 2 : 0), ry + 2.5, {
          width: cw - (ci === 0 ? 2 : 0),
          align: ci === 0 ? 'left' : 'center',
          lineBreak: false,
        });
      cx += cw;
    });
  });
}

function dibujarMarcoSuperiorEstudiante(doc, { leftM, topY, usableW, codigoRude, nombreCompleto, anioEscolaridad }) {
  const row1H = 22;
  const row2H = 18;

  // Borde fila 1 (datos del estudiante)
  doc.lineWidth(0.8).strokeColor('#000000');
  doc.rect(leftM, topY, usableW, row1H).stroke();

  const ty1 = topY + 7;
  doc.font('Times-Bold').fontSize(8.2).fillColor('#000000')
    .text('Código Rude:', leftM + 6, ty1, { lineBreak: false });
  doc.font('Times-Roman').fontSize(8.2)
    .text(String(codigoRude || '—'), leftM + 64, ty1, { width: 105, lineBreak: false });

  doc.font('Times-Bold').fontSize(8.2)
    .text('Apellidos y Nombres:', leftM + 172, ty1, { lineBreak: false });
  doc.font('Times-Roman').fontSize(8.2)
    .text(String(nombreCompleto || '').toUpperCase(), leftM + 258, ty1, { width: 270, lineBreak: false, ellipsis: true });

  const anioLabel = 'Año de Escolaridad:';
  doc.font('Times-Bold').fontSize(8.2)
    .text(anioLabel, leftM + 530, ty1, { width: 82, align: 'right', lineBreak: false });
  doc.font('Times-Roman').fontSize(8.2)
    .text(String(anioEscolaridad || '').toUpperCase(), leftM + 616, ty1, { width: 86, align: 'left', lineBreak: false });

  // Fila 2: Título "Evaluación (Ser, Saber, Hacer y Decidir)"
  const row2Y = topY + row1H;
  doc.rect(leftM, row2Y, usableW, row2H).stroke();
  textoCentradoVertical(doc, 'Evaluación (Ser, Saber, Hacer y Decidir)', leftM, row2Y, usableW, row2H, {
    font: 'Times-Bold',
    fontSize: 8.5,
    align: 'center',
  });

  return row2Y + row2H;
}

function dibujarMarcaDeAgua(doc, x, y, w, h) {
  if (!fs.existsSync(WATERMARK_PATH)) return;
  try {
    doc.save();
    doc.rect(x, y, w, h).clip();
    // La imagen tiene márgenes blancos amplios; la escalamos centrada sobre el área de la tabla
    const imgW = w * 0.62;
    const imgH = imgW * (1219 / 1587);
    const imgX = x + (w - imgW) / 2;
    const imgY = y + (h - imgH) / 2;
    doc.image(WATERMARK_PATH, imgX, imgY, { width: imgW });
    doc.restore();
  } catch {
    // ignorar si falla marca de agua
  }
}

function dibujarCuerpoInicial(doc, { leftM, startY, usableW, informes, informeAnual }) {
  const hdrH1 = 17;
  const hdrH2 = 17;
  const hdrTotal = hdrH1 + hdrH2;
  const bodyH = 264;

  const colCampoW = 160;
  const colTriW = (usableW - colCampoW) / 3;

  // Dibujar marca de agua primero (detrás de bordes y texto)
  dibujarMarcaDeAgua(doc, leftM, startY + hdrTotal, usableW, bodyH);

  // Encabezados de tabla
  doc.lineWidth(0.8).strokeColor('#000000');
  doc.rect(leftM, startY, colCampoW, hdrTotal).stroke();
  textoCentradoVertical(doc, 'Campos de Saberes y Conocimientos', leftM, startY, colCampoW, hdrTotal, {
    font: 'Times-Bold',
    fontSize: 8.2,
  });

  doc.rect(leftM + colCampoW, startY, usableW - colCampoW, hdrH1).stroke();
  textoCentradoVertical(doc, 'Valoración Cualitativa', leftM + colCampoW, startY, usableW - colCampoW, hdrH1, {
    font: 'Times-Bold',
    fontSize: 8.2,
  });

  const triLabels = ['1er. Trimestre', '2do. Trimestre', '3er. Trimestre'];
  triLabels.forEach((lbl, idx) => {
    const tx = leftM + colCampoW + idx * colTriW;
    doc.rect(tx, startY + hdrH1, colTriW, hdrH2).stroke();
    textoCentradoVertical(doc, lbl, tx, startY + hdrH1, colTriW, hdrH2, {
      font: 'Times-Bold',
      fontSize: 8.0,
    });
  });

  // Cuerpo de la tabla
  const bodyY = startY + hdrTotal;
  doc.rect(leftM, bodyY, colCampoW, bodyH).stroke();

  // Columna izquierda: 4 campos fijos con descripción oficial
  const padCampoX = 5;
  let cy = bodyY + 8;
  const campoBlockH = (bodyH - 12) / CAMPOS_OFICIALES.length;
  CAMPOS_OFICIALES.forEach((campo, idx) => {
    const blockY = bodyY + 6 + idx * campoBlockH;
    doc.font('Times-Bold').fontSize(7.4).fillColor('#000000')
      .text(campo.titulo, leftM + padCampoX, blockY, {
        width: colCampoW - padCampoX * 2,
        align: 'left',
      });
    const descY = doc.y + 4;
    doc.font('Times-Roman').fontSize(7.0).fillColor('#000000')
      .text(campo.descripcionInicial, leftM + padCampoX, descY, {
        width: colCampoW - padCampoX * 2,
        align: 'justify',
        lineGap: 0.6,
      });
    cy = doc.y;
  });
  void cy;

  // Columnas 2, 3 y 4: informes cualitativos (o vacío si no está publicado)
  const trimestresTextos = [
    informes?.[1] ? String(informes[1]).trim().toUpperCase() : '',
    informes?.[2] ? String(informes[2]).trim().toUpperCase() : '',
    informes?.[3] ? String(informes[3]).trim().toUpperCase() : '',
  ];

  trimestresTextos.forEach((texto, idx) => {
    const tx = leftM + colCampoW + idx * colTriW;
    doc.rect(tx, bodyY, colTriW, bodyH).stroke();

    if (!texto) return;

    const padX = 6;
    const padY = 8;
    const availW = colTriW - padX * 2;
    const availH = bodyH - padY * 2;

    // Auto-ajustar fuente si el texto es muy largo para evitar desbordes
    let fontSize = 7.8;
    let lineGap = 1.0;
    doc.font('Times-Roman').fontSize(fontSize);
    while (fontSize > 5.4 && doc.heightOfString(texto, { width: availW, align: 'justify', lineGap }) > availH) {
      fontSize -= 0.3;
      lineGap = Math.max(0.2, lineGap - 0.1);
      doc.font('Times-Roman').fontSize(fontSize);
    }

    const textH = doc.heightOfString(texto, { width: availW, align: 'justify', lineGap });
    const ty = bodyY + Math.max((bodyH - textH) / 2, padY);
    doc.fillColor('#000000').text(texto, tx + padX, ty, {
      width: availW,
      height: availH,
      align: 'justify',
      lineGap,
    });
  });

  // Informe anual debajo del cuadro
  const infY = bodyY + bodyH + 6;
  doc.font('Times-Bold').fontSize(8.0).fillColor('#000000')
    .text('Informe anual del proceso educativo:', leftM, infY, { continued: Boolean(informeAnual), lineBreak: false });
  if (informeAnual) {
    doc.font('Times-Bold').fontSize(8.0).fillColor('#000000')
      .text(` ${informeAnual}`, { lineBreak: false });
  }
}

function dibujarCuerpoCuantitativo(doc, { leftM, startY, usableW, camposAgrupados, informePromocion }) {
  const hdrH1 = 15;
  const hdrH2 = 14;
  const hdrH3 = 14;
  const hdrTotal = hdrH1 + hdrH2 + hdrH3; // 43

  // Anchos de columna exactos (suma = 708)
  const wCampo = 158;
  const wArea = 188;
  const wT1 = 48;
  const wT2 = 48;
  const wT3 = 48;
  const wNum = 58;
  const wLit = usableW - (wCampo + wArea + wT1 + wT2 + wT3 + wNum); // 160

  const xCampo = leftM;
  const xArea = xCampo + wCampo;
  const xT1 = xArea + wArea;
  const xT2 = xT1 + wT1;
  const xT3 = xT2 + wT2;
  const xNum = xT3 + wT3;
  const xLit = xNum + wNum;

  // Calcular total de filas y espacio vertical disponible en 1 hoja
  const totalFilas = camposAgrupados.reduce((acc, g) => acc + g.materias.length, 0);
  const maxBodyH = 266; // deja aire suficiente para Informe de Promoción y firmas
  const minBodyH = 220;

  let bodyFontSize = totalFilas >= 13 ? 7.0 : totalFilas >= 11 ? 7.4 : 7.8;
  let numFontSize = totalFilas >= 13 ? 7.6 : 8.1;

  // Estimar altura necesaria por materia (considerando nombres largos de 2 líneas)
  const calcRowHeights = (fSize) => {
    doc.font('Times-Roman').fontSize(fSize);
    return camposAgrupados.flatMap((g) =>
      g.materias.map((mat) => {
        const textH = doc.heightOfString(String(mat.nombre || '').toUpperCase(), { width: wArea - 8 });
        return Math.max(20, Math.ceil(textH) + 8);
      })
    );
  };

  let rowHeights = calcRowHeights(bodyFontSize);
  let sumH = rowHeights.reduce((a, b) => a + b, 0);

  // Si excede maxBodyH, reducir ligeramente fuente y padding
  if (sumH > maxBodyH) {
    const scale = maxBodyH / sumH;
    bodyFontSize = Math.max(6.2, bodyFontSize * Math.max(scale, 0.85));
    numFontSize = Math.max(6.8, numFontSize * Math.max(scale, 0.88));
    rowHeights = rowHeights.map((h) => Math.max(15.5, h * scale));
    sumH = rowHeights.reduce((a, b) => a + b, 0);
  } else if (sumH < minBodyH && totalFilas > 0) {
    // Distribuir espacio extra proporcionalmente para mantener el diseño equilibrado
    const extraPorFila = (Math.min(maxBodyH, 250) - sumH) / totalFilas;
    rowHeights = rowHeights.map((h) => h + extraPorFila);
    sumH = rowHeights.reduce((a, b) => a + b, 0);
  }

  const bodyH = Math.max(sumH, totalFilas === 0 ? 180 : sumH);
  const bodyY = startY + hdrTotal;

  // Dibujar marca de agua primero (detrás de bordes y texto)
  dibujarMarcaDeAgua(doc, leftM, bodyY, usableW, bodyH);

  // Encabezados de tabla
  doc.lineWidth(0.8).strokeColor('#000000');

  doc.rect(xCampo, startY, wCampo, hdrTotal).stroke();
  textoCentradoVertical(doc, 'Campos de Saberes y Conocimientos', xCampo, startY, wCampo, hdrTotal, {
    font: 'Times-Bold',
    fontSize: 8.1,
  });

  doc.rect(xArea, startY, wArea, hdrTotal).stroke();
  textoCentradoVertical(doc, 'Áreas Curriculares', xArea, startY, wArea, hdrTotal, {
    font: 'Times-Bold',
    fontSize: 8.1,
  });

  doc.rect(xT1, startY, usableW - wCampo - wArea, hdrH1).stroke();
  textoCentradoVertical(doc, 'Valoración Cuantitativa', xT1, startY, usableW - wCampo - wArea, hdrH1, {
    font: 'Times-Bold',
    fontSize: 8.1,
  });

  doc.rect(xT1, startY + hdrH1, wT1, hdrH2 + hdrH3).stroke();
  textoCentradoVertical(doc, '1er. Trimestre', xT1, startY + hdrH1, wT1, hdrH2 + hdrH3, {
    font: 'Times-Bold',
    fontSize: 7.4,
  });

  doc.rect(xT2, startY + hdrH1, wT2, hdrH2 + hdrH3).stroke();
  textoCentradoVertical(doc, '2do. Trimestre', xT2, startY + hdrH1, wT2, hdrH2 + hdrH3, {
    font: 'Times-Bold',
    fontSize: 7.4,
  });

  doc.rect(xT3, startY + hdrH1, wT3, hdrH2 + hdrH3).stroke();
  textoCentradoVertical(doc, '3er. Trimestre', xT3, startY + hdrH1, wT3, hdrH2 + hdrH3, {
    font: 'Times-Bold',
    fontSize: 7.4,
  });

  doc.rect(xNum, startY + hdrH1, wNum + wLit, hdrH2).stroke();
  textoCentradoVertical(doc, 'Promedio Anual', xNum, startY + hdrH1, wNum + wLit, hdrH2, {
    font: 'Times-Bold',
    fontSize: 7.5,
  });

  doc.rect(xNum, startY + hdrH1 + hdrH2, wNum, hdrH3).stroke();
  textoCentradoVertical(doc, 'Numeral', xNum, startY + hdrH1 + hdrH2, wNum, hdrH3, {
    font: 'Times-Bold',
    fontSize: 7.5,
  });

  doc.rect(xLit, startY + hdrH1 + hdrH2, wLit, hdrH3).stroke();
  textoCentradoVertical(doc, 'Literal', xLit, startY + hdrH1 + hdrH2, wLit, hdrH3, {
    font: 'Times-Bold',
    fontSize: 7.5,
  });

  // Filas agrupadas por Campo (con celda combinada verticalmente en Columna 1)
  if (totalFilas === 0) {
    doc.rect(leftM, bodyY, usableW, bodyH).stroke();
    textoCentradoVertical(doc, 'No se encontraron áreas curriculares registradas para este grado.', leftM, bodyY, usableW, bodyH, {
      font: 'Times-Roman',
      fontSize: 8.5,
      color: '#555555',
    });
  } else {
    let currY = bodyY;
    let globalIdx = 0;

    for (const grupo of camposAgrupados) {
      const groupStartY = currY;
      let groupH = 0;

      for (const mat of grupo.materias) {
        const rh = rowHeights[globalIdx++];
        groupH += rh;

        // Dibujar celdas de materia y notas (sin tocar Col 1, que va combinada)
        doc.rect(xArea, currY, wArea, rh).stroke();
        doc.rect(xT1, currY, wT1, rh).stroke();
        doc.rect(xT2, currY, wT2, rh).stroke();
        doc.rect(xT3, currY, wT3, rh).stroke();
        doc.rect(xNum, currY, wNum, rh).stroke();
        doc.rect(xLit, currY, wLit, rh).stroke();

        textoCentradoVertical(doc, String(mat.nombre || '').toUpperCase(), xArea, currY, wArea, rh, {
          font: 'Times-Roman',
          fontSize: bodyFontSize,
          align: 'left',
          padX: 4,
        });

        textoCentradoVertical(doc, String(mat.t1), xT1, currY, wT1, rh, {
          font: 'Times-Roman',
          fontSize: numFontSize,
          align: 'center',
        });

        textoCentradoVertical(doc, String(mat.t2), xT2, currY, wT2, rh, {
          font: 'Times-Roman',
          fontSize: numFontSize,
          align: 'center',
        });

        textoCentradoVertical(doc, String(mat.t3), xT3, currY, wT3, rh, {
          font: 'Times-Roman',
          fontSize: numFontSize,
          align: 'center',
        });

        textoCentradoVertical(doc, String(mat.promedioNumeral), xNum, currY, wNum, rh, {
          font: 'Times-Roman',
          fontSize: numFontSize,
          align: 'center',
        });

        textoCentradoVertical(doc, String(mat.promedioLiteral), xLit, currY, wLit, rh, {
          font: 'Times-Roman',
          fontSize: bodyFontSize,
          align: 'center',
          padX: 4,
        });

        currY += rh;
      }

      // Celda combinada para el Campo
      doc.rect(xCampo, groupStartY, wCampo, groupH).stroke();
      textoCentradoVertical(doc, grupo.titulo, xCampo, groupStartY, wCampo, groupH, {
        font: 'Times-Roman',
        fontSize: bodyFontSize,
        align: 'left',
        padX: 5,
      });
    }
  }

  // Informe de Promoción debajo del cuadro
  const infY = bodyY + bodyH + 6;
  doc.font('Times-Bold').fontSize(8.0).fillColor('#000000')
    .text('Informe de Promoción:', leftM, infY, { continued: Boolean(informePromocion), lineBreak: false });
  if (informePromocion) {
    doc.font('Times-Bold').fontSize(8.0).fillColor('#000000')
      .text(` ${informePromocion}`, { lineBreak: false });
  }
}

function dibujarPieDePagina(doc, { leftM, usableW, codigoBarras, fechaImpresion }) {
  // 3 bloques de firma / sello
  const sigY = 516;
  const colW = usableW / 3;

  const firmas = [
    { l1: 'Maestra/Maestro', l2: 'Firma' },
    { l1: 'Unidad Educativa', l2: 'Sello' },
    { l1: 'Directora/Director Unidad Educativa', l2: 'Firma' },
  ];

  firmas.forEach((f, idx) => {
    const fx = leftM + idx * colW;
    doc.font('Times-Bold').fontSize(7.5).fillColor('#000000')
      .text(f.l1, fx, sigY, { width: colW, align: 'center', lineBreak: false });
    doc.text(f.l2, fx, sigY + 9, { width: colW, align: 'center', lineBreak: false });
  });

  // Nota legal
  doc.font('Times-Roman').fontSize(7.0).fillColor('#000000')
    .text(
      'Nota: Para trámites administrativos, la Directora o el Director Distrital de Educación y la Directora o el Director Departamental de Educación deberán firmar y sellar al reverso del presente documento.',
      leftM,
      542,
      { width: usableW, align: 'left', lineBreak: false }
    );

  // Código de barras abajo a la izquierda
  dibujarCodigoBarras(doc, codigoBarras, leftM + 22, 553, 66, 22);

  doc.font('Times-Roman').fontSize(7.0).fillColor('#000000')
    .text('Educación Regular', leftM + 22, 583, { width: 66, align: 'center', lineBreak: false });

  // Fecha de impresión abajo a la derecha
  doc.font('Times-Roman').fontSize(7.0).fillColor('#000000')
    .text(`Fecha de Impresión: ${fechaImpresion}`, leftM, 583, {
      width: usableW,
      align: 'right',
      lineBreak: false,
    });
}

// ══════════════════════════════════════════════════════════
//  FUNCIÓN PRINCIPAL EXPORTADA
// ══════════════════════════════════════════════════════════

/**
 * Genera el PDF oficial de la Libreta Escolar Electrónica (Letter Landscape, 1 página)
 * y lo escribe en `outputStream`.
 *
 * @param {Object} datos
 * @param {'inicial'|'primaria'|'secundaria'} datos.nivelTipo
 * @param {string} datos.gestion
 * @param {string} datos.turno
 * @param {string} datos.codigoRude
 * @param {string} datos.nombreCompleto
 * @param {string} datos.anioEscolaridad
 * @param {string|number} [datos.codigoBarras]
 * @param {Object} [datos.informes]         Para Inicial: { 1: '...', 2: '...', 3: '...' }
 * @param {string} [datos.informeAnual]     Para Inicial: texto de promoción anual o ''
 * @param {Array}  [datos.camposAgrupados]  Para Primaria/Secundaria: [{ titulo, orden, materias: [{ nombre, t1, t2, t3, promedioNumeral, promedioLiteral }] }]
 * @param {string} [datos.informePromocion] Para Primaria/Secundaria: texto de promoción o ''
 * @param {import('stream').Writable} outputStream
 */
export async function generarLibretaEscolarPDF(datos, outputStream) {
  const {
    nivelTipo = 'secundaria',
    gestion = String(new Date().getFullYear()),
    turno = 'MAÑANA',
    codigoRude = '—',
    nombreCompleto = '',
    anioEscolaridad = '',
    codigoBarras = codigoRude,
    informes = {},
    informeAnual = '',
    camposAgrupados = [],
    informePromocion = '',
  } = datos;

  const nivelNormalizado = ['inicial', 'primaria', 'secundaria'].includes(nivelTipo)
    ? nivelTipo
    : 'secundaria';

  // Generar QR antes de iniciar el stream PDF
  const qrPayload = [
    `SIE:${UE_INFO.sie}`,
    `RUDE:${codigoRude}`,
    `EST:${nombreCompleto.toUpperCase()}`,
    `NIVEL:${nivelNormalizado.toUpperCase()}`,
    `GRADO:${anioEscolaridad.toUpperCase()}`,
    `GESTION:${gestion}`,
  ].join('|');

  const qrBuffer = await QRCode.toBuffer(qrPayload, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 180,
    color: { dark: '#000000', light: '#FFFFFF' },
  });

  const fechaImpresion = formatearFechaImpresion(new Date());

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'letter',
      layout: 'landscape',
      margins: { top: 20, bottom: 16, left: 42, right: 42 },
      autoFirstPage: true,
      info: {
        Title: `Libreta Escolar Electrónica - ${nombreCompleto}`,
        Author: `U.E.P. ${UE_INFO.nombre}`,
        Subject: SUBTITULOS_NIVEL[nivelNormalizado],
      },
    });

    outputStream.on('finish', resolve);
    outputStream.on('error', reject);
    doc.on('error', reject);

    doc.pipe(outputStream);

    const leftM = 42;
    const usableW = 792 - leftM * 2; // 708

    // 1. Encabezado oficial
    dibujarEncabezado(doc, {
      nivelTipo: nivelNormalizado,
      turno,
      gestion,
      qrBuffer,
      leftM,
      usableW,
    });

    // 2. Fila del estudiante + subtítulo "Evaluación (Ser, Saber, Hacer y Decidir)"
    const bodyStartY = dibujarMarcoSuperiorEstudiante(doc, {
      leftM,
      topY: 126,
      usableW,
      codigoRude,
      nombreCompleto,
      anioEscolaridad,
    });

    // 3. Cuerpo según nivel
    if (nivelNormalizado === 'inicial') {
      dibujarCuerpoInicial(doc, {
        leftM,
        startY: bodyStartY,
        usableW,
        informes,
        informeAnual,
      });
    } else {
      dibujarCuerpoCuantitativo(doc, {
        leftM,
        startY: bodyStartY,
        usableW,
        camposAgrupados,
        informePromocion,
      });
    }

    // 4. Pie de página fijo (firmas, nota legal, código de barras, fecha de impresión)
    dibujarPieDePagina(doc, {
      leftM,
      usableW,
      codigoBarras,
      fechaImpresion,
    });

    doc.end();
  });
}

export default generarLibretaEscolarPDF;
