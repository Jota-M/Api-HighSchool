// controllers/inscripcionVacacionalPDFController.js
import PDFDocument from 'pdfkit';
import { InscripcionVacacional } from '../models/CursoVacacional.js';
import ActividadLog from '../models/actividadLog.js';
import RequestInfo from '../utils/requestInfo.js';
import whatsappService from '../utils/whatsappService.js';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class InscripcionVacacionalPDFController {
  static _construirNombreArchivo(inscripcion) {
    const codigo = inscripcion.recibo_interno || inscripcion.codigo_pago || inscripcion.codigo_grupo || inscripcion.id;
    const nombres = (inscripcion.nombres || 'Estudiante').trim().replace(/\s+/g, '_');
    const apellido = (inscripcion.apellido_paterno || '').trim().replace(/\s+/g, '_');
    return `Comprobante_${codigo}_${nombres}${apellido ? '_' + apellido : ''}.pdf`;
  }

  /**
   * Genera el PDF en un Buffer en memoria a partir de datos ya cargados.
   */
  static async generarBufferDesdeDatos(inscripcion, inscripcionesGrupo) {
    const lista = inscripcionesGrupo && inscripcionesGrupo.length > 0
      ? inscripcionesGrupo
      : [inscripcion];

    const buffer = await new Promise((resolve, reject) => {
      const doc = new PDFDocument({
        size: 'LETTER',
        margins: { top: 30, bottom: 30, left: 40, right: 40 },
      });
      const chunks = [];

      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      InscripcionVacacionalPDFController.generatePDFContent(doc, inscripcion, lista)
        .then(() => doc.end())
        .catch(reject);
    });

    return {
      buffer,
      fileName: InscripcionVacacionalPDFController._construirNombreArchivo(inscripcion),
      inscripcion,
      inscripcionesGrupo: lista,
    };
  }

  /**
   * Genera Buffer de recibo PDF a partir del ID de una inscripción.
   */
  static async generarBufferPDF(inscripcionId) {
    const inscripcion = await InscripcionVacacional.findById(inscripcionId);
    if (!inscripcion) return null;

    const inscripcionesGrupo = await InscripcionVacacional.findByCodigoGrupo(inscripcion.codigo_grupo);
    return InscripcionVacacionalPDFController.generarBufferDesdeDatos(inscripcion, inscripcionesGrupo);
  }

  /**
   * Genera Buffer de recibo PDF a partir del código de grupo.
   */
  static async generarBufferPDFPorGrupo(codigo_grupo) {
    const inscripcionesGrupo = await InscripcionVacacional.findByCodigoGrupo(codigo_grupo);
    if (!inscripcionesGrupo || inscripcionesGrupo.length === 0) return null;

    return InscripcionVacacionalPDFController.generarBufferDesdeDatos(
      inscripcionesGrupo[0],
      inscripcionesGrupo
    );
  }

  /**
   * Construye el mensaje descriptivo para enviar el recibo por WhatsApp.
   */
  static construirCaptionWhatsApp(inscripcion, inscripcionesGrupo = []) {
    const lista = inscripcionesGrupo.length > 0 ? inscripcionesGrupo : [inscripcion];
    const estudiante = [inscripcion.nombres, inscripcion.apellido_paterno, inscripcion.apellido_materno]
      .filter(Boolean)
      .join(' ');
    const montoTotal = Number(inscripcion.monto_pagado || 0).toFixed(2);
    const metodoTexto = inscripcion.metodo_pago === 'efectivo'
      ? 'Efectivo'
      : inscripcion.metodo_pago === 'qr_estatico'
        ? 'QR (Comprobante)'
        : 'QR (SIP - Banco BISA)';

    const detalleCursos = lista.map((item) => {
      const horaIni = item.curso_hora_inicio ? item.curso_hora_inicio.toString().slice(0, 5) : '';
      const horaFin = item.curso_hora_fin ? item.curso_hora_fin.toString().slice(0, 5) : '';
      const horario = [item.curso_dias_semana, horaIni && horaFin ? `${horaIni}-${horaFin}` : '']
        .filter(Boolean)
        .join(' · ');
      return `• ${item.curso_nombre}${horario ? ` (${horario})` : ''}`;
    }).join('\n');

    return [
      '✅ *Inscripción Confirmada — Cursos Vacacionales*',
      '*U.E.P. La Voz de Cristo*',
      '',
      `👤 *Estudiante:* ${estudiante}`,
      `👨‍👩‍👧 *Tutor:* ${inscripcion.nombre_tutor || 'N/D'}`,
      inscripcion.periodo_nombre ? `📅 *Periodo:* ${inscripcion.periodo_nombre}` : null,
      inscripcion.paquete_nombre ? `🎁 *Paquete:* ${inscripcion.paquete_nombre}` : null,
      '',
      '*Cursos inscritos:*',
      detalleCursos,
      '',
      `💳 *Método:* ${metodoTexto}`,
      `💰 *Total pagado:* Bs. ${montoTotal}`,
      `🔖 *Código:* ${inscripcion.recibo_interno || inscripcion.codigo_grupo}`,
      '',
      'Adjuntamos su comprobante oficial en PDF.',
    ].filter((line) => line !== null).join('\n');
  }

  static async generarPDF(req, res) {
    try {
      const { id } = req.params;

      const inscripcion = await InscripcionVacacional.findById(id);

      if (!inscripcion) {
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada',
        });
      }

      const inscripcionesGrupo = await InscripcionVacacional.findByCodigoGrupo(
        inscripcion.codigo_grupo
      );

      const doc = new PDFDocument({
        size: 'LETTER',
        margins: { top: 30, bottom: 30, left: 40, right: 40 },
      });

      const fileName = InscripcionVacacionalPDFController._construirNombreArchivo(inscripcion);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

      doc.pipe(res);

      await InscripcionVacacionalPDFController.generatePDFContent(
        doc,
        inscripcion,
        inscripcionesGrupo
      );

      doc.end();

      if (req.user) {
        const reqInfo = RequestInfo.extract(req);
        await ActividadLog.create({
          usuario_id: req.user.id,
          accion: 'generar_pdf_inscripcion',
          modulo: 'curso_vacacional',
          tabla_afectada: 'inscripcion_vacacional',
          registro_id: parseInt(id, 10),
          ip_address: reqInfo.ip,
          user_agent: reqInfo.userAgent,
          resultado: 'exitoso',
          mensaje: `PDF generado para inscripción ${inscripcion.codigo_inscripcion}`,
        });
      }
    } catch (error) {
      console.error('Error al generar PDF:', error);

      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          message: 'Error al generar PDF: ' + error.message,
        });
      }
    }
  }

  static async verPDFPreview(req, res) {
    try {
      const { id } = req.params;

      const inscripcion = await InscripcionVacacional.findById(id);

      if (!inscripcion) {
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada',
        });
      }

      const inscripcionesGrupo = await InscripcionVacacional.findByCodigoGrupo(
        inscripcion.codigo_grupo
      );

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `inline; filename=Comprobante_${inscripcion.recibo_interno || inscripcion.codigo_grupo}.pdf`
      );

      const doc = new PDFDocument({
        size: 'LETTER',
        margins: { top: 30, bottom: 30, left: 40, right: 40 },
      });

      doc.pipe(res);

      await InscripcionVacacionalPDFController.generatePDFContent(
        doc,
        inscripcion,
        inscripcionesGrupo
      );

      doc.end();

      if (req.user) {
        const reqInfo = RequestInfo.extract(req);
        await ActividadLog.create({
          usuario_id: req.user.id,
          accion: 'ver_pdf_preview_inscripcion',
          modulo: 'curso_vacacional',
          tabla_afectada: 'inscripcion_vacacional',
          registro_id: parseInt(id, 10),
          ip_address: reqInfo.ip,
          user_agent: reqInfo.userAgent,
          resultado: 'exitoso',
          mensaje: `PDF preview visualizado para inscripción ${inscripcion.codigo_inscripcion}`,
        });
      }
    } catch (error) {
      console.error('Error al generar preview:', error);
      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          message: 'Error al generar preview: ' + error.message,
        });
      }
    }
  }

  /**
   * Envía el comprobante oficial de inscripción vacacional vía WhatsApp
   * POST /api/cursos-vacacionales/inscripciones/:id/enviar-whatsapp
   */
  static async enviarReciboWhatsApp(req, res) {
    try {
      const { id } = req.params;
      const { telefono } = req.body || {};

      const resultadoPdf = await InscripcionVacacionalPDFController.generarBufferPDF(id);
      if (!resultadoPdf) {
        return res.status(404).json({
          success: false,
          message: 'Inscripción no encontrada',
        });
      }

      const { buffer, fileName, inscripcion, inscripcionesGrupo } = resultadoPdf;
      const telefonoDestino = (telefono || inscripcion.telefono_tutor || '').toString().trim();

      if (!telefonoDestino) {
        return res.status(400).json({
          success: false,
          message: 'La inscripción no tiene un número de teléfono / WhatsApp del tutor registrado',
        });
      }

      const caption = InscripcionVacacionalPDFController.construirCaptionWhatsApp(
        inscripcion,
        inscripcionesGrupo
      );

      const resultado = await whatsappService.enviarDocumento({
        to: telefonoDestino,
        documentUrlOrBase64: buffer.toString('base64'),
        fileName,
        caption,
      });

      if (!resultado.success) {
        return res.status(500).json({
          success: false,
          message: resultado.error || 'No se pudo enviar el comprobante por WhatsApp',
        });
      }

      if (req.user) {
        const reqInfo = RequestInfo.extract(req);
        await ActividadLog.create({
          usuario_id: req.user.id,
          accion: 'enviar_recibo_vacacional_whatsapp',
          modulo: 'curso_vacacional',
          tabla_afectada: 'inscripcion_vacacional',
          registro_id: parseInt(id, 10),
          ip_address: reqInfo.ip,
          user_agent: reqInfo.userAgent,
          resultado: 'exitoso',
          mensaje: `Recibo vacacional enviado por WhatsApp a ${telefonoDestino} (${inscripcion.codigo_grupo})`,
        });
      }

      res.json({
        success: true,
        message: `Comprobante enviado exitosamente por WhatsApp (${telefonoDestino})`,
      });
    } catch (error) {
      console.error('Error al enviar recibo vacacional por WhatsApp:', error);
      res.status(500).json({
        success: false,
        message: 'Error al enviar recibo por WhatsApp: ' + error.message,
      });
    }
  }

  /**
   * Diseño minimalista estilo media hoja (consistente con PagoMensualidadPDFController)
   */
  static async generatePDFContent(doc, inscripcion, inscripcionesGrupo = []) {
    const darkBlue = '#1e3a8a';
    const yellowBorder = '#fbbf24';
    const darkGray = '#1f2937';
    const lightGray = '#6b7280';
    const green = '#10b981';
    const amber = '#f59e0b';

    const cursos = inscripcionesGrupo.length > 0 ? inscripcionesGrupo : [inscripcion];
    const montoTotal = Number(inscripcion.monto_pagado || 0);
    const pagoVerificado = Boolean(inscripcion.pago_verificado);

    // ═══════════════════════════════════════════════════
    // MARCA DE AGUA
    // ═══════════════════════════════════════════════════
    const logoPath = path.join(__dirname, '../public/logo.png');
    const logoExiste = fs.existsSync(logoPath);

    if (logoExiste) {
      try {
        doc.save();
        doc.opacity(0.04).image(logoPath, 200, 80, { width: 180, height: 180 });
        doc.restore();
      } catch (error) {
        console.log('Marca de agua no cargada:', error.message);
      }
    }

    // ═══════════════════════════════════════════════════
    // HEADER ULTRA COMPACTO
    // ═══════════════════════════════════════════════════
    doc.rect(40, 30, 532, 4).fill(darkBlue);
    doc.rect(40, 34, 532, 2).fill(yellowBorder);

    let logoX = 50;
    if (logoExiste) {
      try {
        doc.image(logoPath, 50, 42, { width: 28, height: 28 });
        logoX = 85;
      } catch (_) { }
    }

    doc.fontSize(8).font('Helvetica-Bold').fillColor(darkBlue)
      .text('U.E.P. La Voz de Cristo', logoX, 44);
    doc.fontSize(6).font('Helvetica').fillColor(lightGray)
      .text('Potosí - Bolivia | Cursos Vacacionales', logoX, 56);

    const numeroRecibo = inscripcion.recibo_interno || inscripcion.codigo_pago || inscripcion.codigo_grupo;
    doc.fontSize(7).font('Helvetica-Bold').fillColor('#ef4444')
      .text(`N° ${numeroRecibo}`, 372, 44, { width: 200, align: 'right' });

    // ═══════════════════════════════════════════════════
    // TÍTULO Y ESTADO COMPACTO
    // ═══════════════════════════════════════════════════
    let y = 76;

    doc.fontSize(11).font('Helvetica-Bold').fillColor(darkBlue)
      .text('COMPROBANTE DE INSCRIPCIÓN', 40, y, { align: 'center', width: 532 });

    y += 14;

    if (pagoVerificado) {
      const textoBadge = inscripcion.paquete_nombre
        ? `✓ PAGO VERIFICADO — ${inscripcion.paquete_nombre.toUpperCase()}`
        : '✓ PAGO VERIFICADO';
      doc.fontSize(7).font('Helvetica-Bold').fillColor(green)
        .text(textoBadge, 40, y, { align: 'center', width: 532 });
    } else {
      doc.fontSize(7).font('Helvetica-Bold').fillColor(amber)
        .text('PENDIENTE DE VERIFICACIÓN DE PAGO', 40, y, { align: 'center', width: 532 });
    }

    y += 12;
    doc.moveTo(180, y).lineTo(432, y).lineWidth(1).strokeColor(yellowBorder).stroke();
    y += 8;

    // ═══════════════════════════════════════════════════
    // FECHA Y MONTO EN UNA FILA
    // ═══════════════════════════════════════════════════
    const fechaBase = inscripcion.fecha_pago || inscripcion.created_at || new Date();
    const fechaFormateada = new Date(fechaBase).toLocaleDateString('es-BO', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });

    doc.fontSize(7).font('Helvetica').fillColor(lightGray).text('Fecha:', 50, y);
    doc.fontSize(8).font('Helvetica-Bold').fillColor(darkGray).text(fechaFormateada, 78, y);

    doc.fontSize(7).font('Helvetica').fillColor(lightGray).text('Monto:', 430, y);
    doc.fontSize(9).font('Helvetica-Bold').fillColor(darkBlue)
      .text(`Bs. ${montoTotal.toFixed(2)}`, 462, y);

    y += 16;

    // ═══════════════════════════════════════════════════
    // RECIBÍ DE (TUTOR) Y ESTUDIANTE EN 2 COLUMNAS
    // ═══════════════════════════════════════════════════
    const nombreEstudiante = [
      inscripcion.nombres,
      inscripcion.apellido_paterno,
      inscripcion.apellido_materno,
    ].filter(Boolean).join(' ');

    const ciTutor = inscripcion.ci_tutor || null;

    doc.fontSize(7).font('Helvetica').fillColor(lightGray).text('Recibí de (Tutor):', 50, y);
    doc.fontSize(7).font('Helvetica').fillColor(lightGray).text('Estudiante:', 315, y);

    y += 9;

    doc.fontSize(8).font('Helvetica-Bold').fillColor(darkGray)
      .text(inscripcion.nombre_tutor || 'N/D', 50, y, { width: 255, lineBreak: false, ellipsis: true });
    doc.fontSize(8).font('Helvetica-Bold').fillColor(darkGray)
      .text(nombreEstudiante || 'N/D', 315, y, { width: 257, lineBreak: false, ellipsis: true });

    y += 10;

    doc.fontSize(6.5).font('Helvetica').fillColor(lightGray)
      .text(`C.I.: ${ciTutor || 'N/A'} | Tel.: ${inscripcion.telefono_tutor || 'N/A'}`, 50, y, { width: 255, lineBreak: false, ellipsis: true });
    doc.fontSize(6.5).font('Helvetica').fillColor(lightGray)
      .text(`C.I.: ${inscripcion.ci || 'N/A'} | Grupo: ${inscripcion.codigo_grupo || 'N/A'}`, 315, y, { width: 257, lineBreak: false, ellipsis: true });

    y += 14;

    // ═══════════════════════════════════════════════════
    // LA SUMA DE
    // ═══════════════════════════════════════════════════
    doc.fontSize(7).font('Helvetica').fillColor(lightGray).text('La suma de:', 50, y);
    y += 9;
    doc.fontSize(8).font('Helvetica-Bold').fillColor(darkGray)
      .text(this.numeroATexto(montoTotal), 50, y, { width: 522, lineBreak: false, ellipsis: true });

    y += 14;

    // ═══════════════════════════════════════════════════
    // POR CONCEPTO DE + TABLA COMPACTA DE CURSOS
    // ═══════════════════════════════════════════════════
    doc.fontSize(7).font('Helvetica').fillColor(lightGray).text('Por concepto de:', 50, y);
    y += 9;

    const conceptoPartes = ['Inscripción Cursos Vacacionales'];
    if (inscripcion.periodo_nombre) conceptoPartes.push(inscripcion.periodo_nombre);
    const conceptoTexto = inscripcion.paquete_nombre
      ? `${conceptoPartes.join(' — ')} (${inscripcion.paquete_nombre})`
      : conceptoPartes.join(' — ');

    doc.fontSize(8).font('Helvetica-Bold').fillColor(darkGray)
      .text(conceptoTexto, 50, y, { width: 522, lineBreak: false, ellipsis: true });

    y += 13;

    doc.fontSize(7).font('Helvetica-Bold').fillColor(lightGray)
      .text('Curso', 55, y)
      .text('Horario', 285, y)
      .text('Código', 460, y);
    y += 10;
    doc.moveTo(50, y).lineTo(572, y).lineWidth(0.5).strokeColor('#e5e7eb').stroke();
    y += 5;

    cursos.forEach((item) => {
      const horaIni = item.curso_hora_inicio ? item.curso_hora_inicio.toString().slice(0, 5) : '';
      const horaFin = item.curso_hora_fin ? item.curso_hora_fin.toString().slice(0, 5) : '';
      const horario = [item.curso_dias_semana, horaIni && horaFin ? `${horaIni}-${horaFin}` : '']
        .filter(Boolean)
        .join(' · ') || '—';

      doc.fontSize(7).font('Helvetica-Bold').fillColor(darkGray)
        .text(`• ${item.curso_nombre || 'Curso'}`, 55, y, { width: 225, lineBreak: false, ellipsis: true });
      doc.fontSize(6.5).font('Helvetica').fillColor(darkGray)
        .text(horario, 285, y, { width: 170, lineBreak: false, ellipsis: true });
      doc.fontSize(6.5).font('Helvetica').fillColor(lightGray)
        .text(item.codigo_inscripcion || '', 460, y, { width: 112, lineBreak: false, ellipsis: true });

      y += 11;
    });

    y += 4;

    // ═══════════════════════════════════════════════════
    // MÉTODO DE PAGO
    // ═══════════════════════════════════════════════════
    const metodoPagoTexto = {
      efectivo: 'Efectivo',
      qr: 'QR (SIP - Banco BISA)',
      qr_estatico: 'QR (Comprobante)',
    };

    const detallesPago = [`Método: ${metodoPagoTexto[inscripcion.metodo_pago] || inscripcion.metodo_pago || 'N/A'}`];
    if (inscripcion.numero_referencia) {
      detallesPago.push(
        inscripcion.metodo_pago === 'qr_estatico'
          ? `N° Comprobante: ${inscripcion.numero_referencia}`
          : `N° Op. SIP: ${inscripcion.numero_referencia}`
      );
    } else if (inscripcion.recibo_interno) {
      detallesPago.push(`Recibo: ${inscripcion.recibo_interno}`);
    } else if (inscripcion.codigo_pago) {
      detallesPago.push(`Cód. Pago: ${inscripcion.codigo_pago}`);
    }

    doc.fontSize(6.5).font('Helvetica').fillColor(lightGray)
      .text(detallesPago.join('  |  '), 50, y, { width: 522, lineBreak: false, ellipsis: true });

    y += 12;

    // ═══════════════════════════════════════════════════
    // TOTALES EN CAJAS
    // ═══════════════════════════════════════════════════
    const boxWidth = 110;
    const boxHeight = 25;
    const boxY = y;
    const montoPagado = pagoVerificado ? montoTotal : 0;
    const saldoPendiente = Math.max(0, montoTotal - montoPagado);

    doc.rect(50, boxY, boxWidth, boxHeight).strokeColor(lightGray).lineWidth(0.5).stroke();
    doc.fontSize(7).font('Helvetica').fillColor(lightGray).text('Total', 60, boxY + 5);
    doc.fontSize(9).font('Helvetica-Bold').fillColor(darkBlue)
      .text(`Bs. ${montoTotal.toFixed(2)}`, 60, boxY + 14);

    doc.rect(175, boxY, boxWidth, boxHeight).strokeColor(lightGray).lineWidth(0.5).stroke();
    doc.fontSize(7).font('Helvetica').fillColor(lightGray).text('Pagado', 185, boxY + 5);
    doc.fontSize(9).font('Helvetica-Bold').fillColor(darkGray)
      .text(`Bs. ${montoPagado.toFixed(2)}`, 185, boxY + 14);

    doc.rect(300, boxY, boxWidth, boxHeight).strokeColor(lightGray).lineWidth(0.5).stroke();
    doc.fontSize(7).font('Helvetica').fillColor(lightGray).text('Saldo', 310, boxY + 5);
    doc.fontSize(9).font('Helvetica-Bold').fillColor(saldoPendiente === 0 ? green : amber)
      .text(`Bs. ${saldoPendiente.toFixed(2)}`, 310, boxY + 14);

    y = boxY + boxHeight + 12;

    // ═══════════════════════════════════════════════════
    // FIRMAS COMPACTAS
    // ═══════════════════════════════════════════════════
    const firmaY = y;

    // Lado izquierdo - Tutor
    doc.fontSize(6).font('Helvetica-Oblique').fillColor(lightGray)
      .text('ENTREGUÉ CONFORME', 70, firmaY);
    doc.moveTo(70, firmaY + 26).lineTo(200, firmaY + 26).lineWidth(0.5).strokeColor(darkGray).stroke();
    doc.fontSize(6).font('Helvetica').fillColor(lightGray).text('Tutor:', 70, firmaY + 31);
    doc.fontSize(7).font('Helvetica-Bold').fillColor(darkGray)
      .text(inscripcion.nombre_tutor || 'N/D', 92, firmaY + 31, { width: 120, lineBreak: false, ellipsis: true });
    doc.fontSize(6).font('Helvetica').fillColor(lightGray).text('C.I.:', 70, firmaY + 42);
    doc.fontSize(7).font('Helvetica-Bold').fillColor(darkGray)
      .text(ciTutor || 'N/A', 92, firmaY + 42, { width: 120, lineBreak: false, ellipsis: true });

    // Lado derecho - Institución / Verificación
    doc.fontSize(6).font('Helvetica-Oblique').fillColor(lightGray)
      .text('RECIBÍ CONFORME', 380, firmaY);
    doc.moveTo(380, firmaY + 26).lineTo(510, firmaY + 26).lineWidth(0.5).strokeColor(darkGray).stroke();

    if (inscripcion.metodo_pago === 'qr') {
      doc.fontSize(7).font('Helvetica-Bold').fillColor(darkBlue)
        .text('Pago Digital SIP (Banco BISA)', 380, firmaY + 31, { width: 150, lineBreak: false });
      doc.fontSize(6).font('Helvetica').fillColor(pagoVerificado ? green : amber)
        .text(pagoVerificado ? 'Verificación Automática' : 'Pendiente de confirmación', 380, firmaY + 42);
    } else if (inscripcion.metodo_pago === 'qr_estatico') {
      doc.fontSize(7).font('Helvetica-Bold').fillColor(darkBlue)
        .text('Pago por QR / Comprobante', 380, firmaY + 31, { width: 150, lineBreak: false });
      doc.fontSize(6).font('Helvetica').fillColor(pagoVerificado ? green : amber)
        .text(pagoVerificado ? 'Verificado por Administración' : 'Pendiente de verificación', 380, firmaY + 42);
    } else {
      doc.fontSize(7).font('Helvetica-Bold').fillColor(darkGray)
        .text('U.E.P. La Voz de Cristo', 380, firmaY + 31, { width: 150, lineBreak: false });
      doc.fontSize(6).font('Helvetica').fillColor(lightGray)
        .text('Administración / Caja', 380, firmaY + 42);
    }

    // ═══════════════════════════════════════════════════
    // PIE DE PÁGINA COMPACTO (MEDIA HOJA)
    // ═══════════════════════════════════════════════════
    const footerY = Math.max(380, firmaY + 58);

    doc.fontSize(5.5).font('Helvetica').fillColor(lightGray)
      .text(
        `Cursos Vacacionales | Generado: ${new Date().toLocaleDateString('es-BO')} ${new Date().toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' })}`,
        40,
        footerY,
        { align: 'center', width: 532 }
      );

    doc.rect(40, footerY + 12, 532, 2).fill(yellowBorder);
    doc.rect(40, footerY + 14, 532, 4).fill(darkBlue);
  }

  static enteroATexto(entero) {
    const unidades = ['', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE'];
    const especiales = ['DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE'];
    const decenas = ['', '', 'VEINTE', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
    const centenas = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];

    if (entero === 0) return 'CERO';
    if (entero === 100) return 'CIEN';
    if (entero < 10) return unidades[entero];
    if (entero < 20) return especiales[entero - 10];
    if (entero < 100) {
      const dec = Math.floor(entero / 10);
      const uni = entero % 10;
      if (uni === 0) return decenas[dec];
      if (entero > 20 && entero < 30) return `VEINTI${unidades[uni]}`;
      return `${decenas[dec]} Y ${unidades[uni]}`;
    }
    if (entero < 1000) {
      const cen = Math.floor(entero / 100);
      const resto = entero % 100;
      return resto > 0 ? `${centenas[cen]} ${this.enteroATexto(resto)}` : centenas[cen];
    }
    if (entero < 1000000) {
      const miles = Math.floor(entero / 1000);
      const resto = entero % 1000;
      const prefix = miles === 1 ? 'MIL' : `${this.enteroATexto(miles)} MIL`;
      return resto > 0 ? `${prefix} ${this.enteroATexto(resto)}` : prefix;
    }
    return String(entero);
  }

  // Función auxiliar para convertir números a texto
  static numeroATexto(numero) {
    const monto = Number(numero) || 0;
    const entero = Math.floor(monto);
    const decimal = Math.round((monto - entero) * 100);
    return `${this.enteroATexto(entero)} BOLIVIANOS ${decimal.toString().padStart(2, '0')}/100`;
  }
}

export default InscripcionVacacionalPDFController;
