// scripts/migration_materia_fusion_sie.js
// Migración idempotente: tabla de reglas de fusión y ponderación de materias para SIE y Libreta Escolar.
// Uso: node --env-file=.env.dev scripts/migration_materia_fusion_sie.js

import { pool } from '../src/db/pool.js';

async function migrate() {
  const client = await pool.connect();
  try {
    console.log('🚀 Iniciando migración: materia_fusion_sie...');
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.materia_fusion_sie (
        id                       SERIAL PRIMARY KEY,
        periodo_academico_id     INTEGER NOT NULL REFERENCES public.periodo_academico(id) ON DELETE CASCADE,
        grado_id                 INTEGER NOT NULL REFERENCES public.grado(id) ON DELETE CASCADE,
        grado_materia_destino_id INTEGER NOT NULL REFERENCES public.grado_materia(id) ON DELETE CASCADE,
        grado_materia_origen_id  INTEGER NOT NULL REFERENCES public.grado_materia(id) ON DELETE CASCADE,
        porcentaje               NUMERIC(5,2) NOT NULL CHECK (porcentaje > 0 AND porcentaje <= 100),
        activo                   BOOLEAN NOT NULL DEFAULT true,
        created_at               TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at               TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_materia_fusion_sie
          UNIQUE (periodo_academico_id, grado_id, grado_materia_destino_id, grado_materia_origen_id)
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_materia_fusion_periodo_grado
        ON public.materia_fusion_sie (periodo_academico_id, grado_id)
        WHERE activo = true;
    `);

    await client.query('COMMIT');
    console.log('✅ Tabla materia_fusion_sie creada/verificada exitosamente.');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error en migración materia_fusion_sie:', error);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

migrate();
