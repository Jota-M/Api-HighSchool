// controllers/sipCallbackVacacionalController.js
// Webhook que recibe la confirmación de pago desde el banco Bisa - SIP
// para inscripciones a cursos vacacionales.

import { validarCallbackAuth } from '../services/sipService.js';
import CursoVacacionalService from '../services/cursoVacacionalService.js';

class SipCallbackVacacionalController {
  /**
   * POST /api/sip/callback-vacacional
   * Alias esperado: "vac-{codigo_grupo}-{timestamp}"
   */
  static async confirmarPago(req, res) {
    const authHeader = req.headers['authorization'];
    if (!validarCallbackAuth(authHeader)) {
      console.warn('[SIP Callback Vacacional] Request rechazado: credenciales inválidas');
      return res.status(401).json({ codigo: '9999', mensaje: 'No autorizado' });
    }

    const { alias, monto, moneda } = req.body;

    if (!alias) {
      console.error('[SIP Callback Vacacional] Body sin alias:', req.body);
      return res.status(400).json({ codigo: '9999', mensaje: 'Alias requerido' });
    }

    console.log(`[SIP Callback Vacacional] Pago recibido. Alias: ${alias} | Monto: ${monto} ${moneda}`);

    try {
      const resultado = await CursoVacacionalService.confirmarPagoQrVacacional(req.body);

      if (!resultado.encontrado) {
        console.error(`[SIP Callback Vacacional] No se encontró pago con alias: ${alias}`);
        return res.json({ codigo: '0000', mensaje: 'Recibido - alias no encontrado en sistema' });
      }

      if (resultado.yaProcesado) {
        console.warn(`[SIP Callback Vacacional] Pago ya procesado para alias: ${alias}`);
        return res.json({ codigo: '0000', mensaje: 'Pago ya procesado anteriormente' });
      }

      if (resultado.valido === false) {
        console.warn(`[SIP Callback Vacacional] Callback NO procesado: ${resultado.motivo} | Alias: ${alias}`);
        return res.json({ codigo: '0000', mensaje: `Recibido - ${resultado.motivo}, pago no procesado` });
      }

      console.log(`[SIP Callback Vacacional] ✅ Grupo ${resultado.codigo_grupo} marcado como PAGADO`);
      return res.json({ codigo: '0000', mensaje: 'Pago confirmado exitosamente' });
    } catch (error) {
      console.error('[SIP Callback Vacacional] Error al procesar pago:', error.message);
      return res.status(500).json({ codigo: '9999', mensaje: 'Error interno al procesar el pago' });
    }
  }
}

export default SipCallbackVacacionalController;
