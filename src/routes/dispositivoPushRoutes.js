// src/routes/dispositivoPushRoutes.js
import express from 'express';
import { pool } from '../db/pool.js';
import { authenticate } from '../Middlewares/auth.js';

const router = express.Router();

router.use(authenticate);

function validarToken(rawToken) {
  if (typeof rawToken !== 'string') return null;
  const token = rawToken.trim();
  if (token.length === 0 || token.length > 512) return null;
  return token;
}

/**
 * POST /dispositivos
 * Registra o actualiza el token FCM para el usuario autenticado.
 */
router.post('/', async (req, res) => {
  try {
    const token = validarToken(req.body?.token);
    if (!token) {
      return res.status(400).json({
        success: false,
        message: 'Token de dispositivo inválido',
      });
    }

    await pool.query(
      `INSERT INTO dispositivo_push (token, usuario_id, updated_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)
       ON CONFLICT (token) DO UPDATE
       SET usuario_id = EXCLUDED.usuario_id, updated_at = CURRENT_TIMESTAMP`,
      [token, req.user.id]
    );

    res.json({ success: true, message: 'Dispositivo registrado' });
  } catch (error) {
    console.error('❌ Error registrando dispositivo push:', error.message);
    res.status(500).json({ success: false, message: 'Error al registrar dispositivo' });
  }
});

/**
 * DELETE /dispositivos
 * Elimina el token FCM solo si pertenece al usuario autenticado.
 */
router.delete('/', async (req, res) => {
  try {
    const token = validarToken(req.body?.token ?? req.query?.token);
    if (!token) {
      return res.status(400).json({
        success: false,
        message: 'Token de dispositivo inválido',
      });
    }

    await pool.query(
      'DELETE FROM dispositivo_push WHERE token = $1 AND usuario_id = $2',
      [token, req.user.id]
    );

    res.json({ success: true, message: 'Dispositivo eliminado' });
  } catch (error) {
    console.error('❌ Error eliminando dispositivo push:', error.message);
    res.status(500).json({ success: false, message: 'Error al eliminar dispositivo' });
  }
});

export default router;
