// src/utils/pushService.js
// Envío de notificaciones push via Firebase Cloud Messaging (FCM)

import dotenv from 'dotenv';
import { initializeApp, cert, getApps, getApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { pool } from '../db/pool.js';

dotenv.config();

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

const BATCH_SIZE = 500;
const MAX_TITLE_LENGTH = 120;
const MAX_BODY_LENGTH = 240;

class PushService {
  constructor() {
    this.messaging = null;
    this._inicializado = false;
    this._inicializar();
  }

  _inicializar() {
    this._inicializado = true;
    const b64 = process.env.FIREBASE_SERVICE_ACCOUNT_B64?.trim();
    if (!b64) {
      console.warn('⚠️ FIREBASE_SERVICE_ACCOUNT_B64 no configurada — push desactivado');
      return;
    }

    try {
      const jsonStr = Buffer.from(b64, 'base64').toString('utf8');
      const serviceAccount = JSON.parse(jsonStr);

      const app = getApps().length
        ? getApp()
        : initializeApp({ credential: cert(serviceAccount) });

      this.messaging = getMessaging(app);
      console.log('✅ Firebase Admin (FCM) inicializado');
    } catch (error) {
      console.error('❌ Error al inicializar Firebase Admin (push desactivado):', error.message);
      this.messaging = null;
    }
  }

  /**
   * Envía una notificación push a los dispositivos registrados de los usuarios indicados.
   * Nunca lanza excepciones para no afectar WhatsApp, correo ni la bandeja interna.
   */
  async enviarPush(usuarioIds, notif) {
    try {
      if (!this.messaging && !this._inicializado) {
        this._inicializar();
      }
      if (!this.messaging) {
        return { skipped: true, enviados: 0, fallidos: 0 };
      }

      if (!Array.isArray(usuarioIds) || usuarioIds.length === 0) {
        return { skipped: true, enviados: 0, fallidos: 0 };
      }

      const idsUnicos = [...new Set(usuarioIds.map(Number).filter(Number.isInteger))];
      if (idsUnicos.length === 0) {
        return { skipped: true, enviados: 0, fallidos: 0 };
      }

      const { rows } = await pool.query(
        'SELECT DISTINCT token FROM dispositivo_push WHERE usuario_id = ANY($1::int[])',
        [idsUnicos]
      );

      const tokens = rows.map(r => r.token).filter(Boolean);
      if (tokens.length === 0) {
        return { enviados: 0, fallidos: 0 };
      }

      const titulo = String(notif?.titulo || 'Nuevo aviso').slice(0, MAX_TITLE_LENGTH);
      const cuerpoCrudo = String(notif?.mensaje || '').trim();
      const cuerpo =
        cuerpoCrudo.length > MAX_BODY_LENGTH
          ? `${cuerpoCrudo.slice(0, MAX_BODY_LENGTH - 1)}…`
          : cuerpoCrudo;

      let enviados = 0;
      let fallidos = 0;
      const tokensInvalidos = [];

      for (let i = 0; i < tokens.length; i += BATCH_SIZE) {
        const lote = tokens.slice(i, i + BATCH_SIZE);

        const respuesta = await this.messaging.sendEachForMulticast({
          tokens: lote,
          notification: {
            title: titulo,
            body: cuerpo,
          },
          android: {
            priority: 'high',
            notification: {
              priority: 'high',
              defaultSound: true,
            },
          },
          data: {
            notificacion_id: String(notif?.id ?? ''),
            tipo: String(notif?.tipo ?? ''),
          },
        });

        enviados += respuesta.successCount;
        fallidos += respuesta.failureCount;

        respuesta.responses.forEach((r, idx) => {
          if (!r.success && INVALID_TOKEN_CODES.has(r.error?.code)) {
            tokensInvalidos.push(lote[idx]);
          }
        });
      }

      if (tokensInvalidos.length > 0) {
        try {
          await pool.query(
            'DELETE FROM dispositivo_push WHERE token = ANY($1::text[])',
            [tokensInvalidos]
          );
          console.log(`🧹 ${tokensInvalidos.length} tokens FCM inválidos eliminados`);
        } catch (delError) {
          console.error('❌ Error al limpiar tokens FCM inválidos:', delError.message);
        }
      }

      console.log(`🔔 Push enviado: ${enviados} ok, ${fallidos} fallidos`);
      return { enviados, fallidos };
    } catch (error) {
      console.error('❌ Error en pushService.enviarPush:', error.message);
      return { enviados: 0, fallidos: 0, error: error.message };
    }
  }
}

export default new PushService();
