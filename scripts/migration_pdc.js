// scripts/migration_pdc.js
// Ejecutar: node --env-file .env scripts/migration_pdc.js
import { pool } from '../src/db/pool.js';

async function crearModuloPdc() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    console.log('\n📘 CREANDO MÓDULO: GENERADOR DE PDC INTELIGENTE\n');

    await client.query(`
      CREATE TABLE IF NOT EXISTS pdc (
        id SERIAL PRIMARY KEY,
        docente_id INTEGER NOT NULL REFERENCES docente(id) ON DELETE CASCADE,
        periodo_academico_id INTEGER NOT NULL REFERENCES periodo_academico(id) ON DELETE RESTRICT,
        grado_materia_id INTEGER NOT NULL REFERENCES grado_materia(id) ON DELETE RESTRICT,
        nivel VARCHAR(20) NOT NULL DEFAULT 'SECUNDARIA',
        numero INT NOT NULL,
        trimestre SMALLINT NOT NULL CHECK (trimestre BETWEEN 1 AND 3),
        fecha_inicio DATE NOT NULL,
        fecha_fin DATE NOT NULL CHECK (fecha_fin >= fecha_inicio),
        semanas SMALLINT NOT NULL DEFAULT 4 CHECK (semanas BETWEEN 1 AND 8),
        contenidos_input TEXT NOT NULL,
        prompt_adicional TEXT,
        con_adaptaciones_generales BOOLEAN NOT NULL DEFAULT TRUE,
        con_adaptaciones_significativas BOOLEAN NOT NULL DEFAULT FALSE,
        contenido JSONB NOT NULL,
        schema_version SMALLINT NOT NULL DEFAULT 1,
        contenido_anterior JSONB,
        estado VARCHAR(12) NOT NULL DEFAULT 'BORRADOR' CHECK (estado IN ('BORRADOR','FINALIZADO')),
        version INT NOT NULL DEFAULT 1,
        eliminado_en TIMESTAMPTZ,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS idx_pdc_docente
        ON pdc(docente_id, periodo_academico_id, trimestre)
        WHERE eliminado_en IS NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS uq_pdc_numero_activo
        ON pdc(docente_id, periodo_academico_id, grado_materia_id, trimestre, numero)
        WHERE eliminado_en IS NULL;

      CREATE TABLE IF NOT EXISTS pdc_uso_ia (
        id SERIAL PRIMARY KEY,
        docente_id INTEGER NOT NULL REFERENCES docente(id) ON DELETE CASCADE,
        pdc_id INTEGER REFERENCES pdc(id) ON DELETE SET NULL,
        tipo VARCHAR(12) NOT NULL CHECK (tipo IN ('GENERAR','REGENERAR')),
        alcance VARCHAR(12),
        restriccion TEXT,
        tokens_entrada INT,
        tokens_salida INT,
        exitoso BOOLEAN NOT NULL,
        error TEXT,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS idx_pdc_uso_docente_mes
        ON pdc_uso_ia(docente_id, creado_en);
    `);

    await client.query('COMMIT');
    console.log('✅ Tablas pdc y pdc_uso_ia creadas/verificadas correctamente.\n');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('❌ Error en migración PDC:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

crearModuloPdc();
