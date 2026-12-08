import { pool } from '../src/db/pool.js';

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // =====================================================
    // 1. PAQUETE VACACIONAL (relacionado a periodo)
    // =====================================================
    await client.query(`
      ALTER TABLE paquete_vacacional
      ADD COLUMN IF NOT EXISTS periodo_vacacional_id INTEGER REFERENCES periodo_vacacional(id) ON DELETE CASCADE,
      ADD COLUMN IF NOT EXISTS descripcion TEXT,
      ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITHOUT TIME ZONE;
    `);

    await client.query(`
      UPDATE paquete_vacacional
      SET periodo_vacacional_id = (
        SELECT id
        FROM periodo_vacacional
        WHERE deleted_at IS NULL
        ORDER BY activo DESC, anio DESC, id DESC
        LIMIT 1
      )
      WHERE periodo_vacacional_id IS NULL;
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_paquete_vacacional_periodo
      ON paquete_vacacional (periodo_vacacional_id)
      WHERE deleted_at IS NULL;
    `);

    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'paquete_vacacional_cantidad_cursos_check'
        ) THEN
          ALTER TABLE paquete_vacacional
          ADD CONSTRAINT paquete_vacacional_cantidad_cursos_check CHECK (cantidad_cursos > 0);
        END IF;

        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'paquete_vacacional_precio_check'
        ) THEN
          ALTER TABLE paquete_vacacional
          ADD CONSTRAINT paquete_vacacional_precio_check CHECK (precio >= 0);
        END IF;
      END $$;
    `);

    // =====================================================
    // 2. CURSO VACACIONAL (check cupos e índice)
    // =====================================================
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'curso_vacacional_cupos_ocupados_check'
        ) THEN
          ALTER TABLE curso_vacacional
          ADD CONSTRAINT curso_vacacional_cupos_ocupados_check
          CHECK (cupos_ocupados >= 0 AND cupos_ocupados <= cupos_totales);
        END IF;
      END $$;
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_curso_vacacional_periodo_activo
      ON curso_vacacional (periodo_vacacional_id, activo)
      WHERE deleted_at IS NULL;
    `);

    // =====================================================
    // 3. INSCRIPCION VACACIONAL (limpieza y fecha_limite_pago)
    // =====================================================
    await client.query(`
      DROP TRIGGER IF EXISTS auto_centralizar_pago_vacacional ON inscripcion_vacacional;
    `);

    await client.query(`
      ALTER TABLE inscripcion_vacacional
      DROP COLUMN IF EXISTS monto_pagado,
      DROP COLUMN IF EXISTS metodo_pago,
      DROP COLUMN IF EXISTS numero_comprobante,
      DROP COLUMN IF EXISTS recibo_interno,
      DROP COLUMN IF EXISTS fecha_pago,
      DROP COLUMN IF EXISTS comprobante_pago_url,
      DROP COLUMN IF EXISTS observaciones_pago;
    `);

    await client.query(`
      ALTER TABLE inscripcion_vacacional
      ADD COLUMN IF NOT EXISTS fecha_limite_pago TIMESTAMP WITHOUT TIME ZONE;
    `);

    await client.query(`
      ALTER TABLE inscripcion_vacacional
      DROP CONSTRAINT IF EXISTS inscripcion_vacacional_estado_check;

      ALTER TABLE inscripcion_vacacional
      ADD CONSTRAINT inscripcion_vacacional_estado_check
      CHECK (estado IN ('pendiente', 'pago_verificado', 'activo', 'completado', 'retirado', 'rechazado', 'expirado'));
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_inscripcion_vacacional_curso
      ON inscripcion_vacacional (curso_vacacional_id);

      CREATE INDEX IF NOT EXISTS idx_inscripcion_vacacional_estado
      ON inscripcion_vacacional (estado);

      CREATE INDEX IF NOT EXISTS idx_inscripcion_vacacional_ci
      ON inscripcion_vacacional (ci);

      CREATE INDEX IF NOT EXISTS idx_inscripcion_vacacional_limite
      ON inscripcion_vacacional (fecha_limite_pago)
      WHERE estado = 'pendiente' AND deleted_at IS NULL;
    `);

    // =====================================================
    // 4. TABLA PAGO_VACACIONAL (SIP QR + EFECTIVO)
    // =====================================================
    await client.query(`
      CREATE SEQUENCE IF NOT EXISTS public.pago_vacacional_id_seq START 1 INCREMENT 1;

      CREATE TABLE IF NOT EXISTS public.pago_vacacional (
        id INTEGER DEFAULT nextval('pago_vacacional_id_seq'::regclass) PRIMARY KEY,
        codigo_pago VARCHAR(50) NOT NULL UNIQUE,
        codigo_grupo VARCHAR(50) NOT NULL,
        monto_pagado NUMERIC(10,2) NOT NULL CHECK (monto_pagado > 0),
        metodo_pago VARCHAR(20) NOT NULL CHECK (metodo_pago IN ('qr', 'efectivo')),
        recibo_interno VARCHAR(50),
        qr_data VARCHAR(150),
        qr_image_url TEXT,
        qr_expiracion TIMESTAMP WITHOUT TIME ZONE,
        qr_estado VARCHAR(20) CHECK (qr_estado IS NULL OR qr_estado IN ('generado', 'pagado', 'expirado', 'cancelado')),
        transaccion_id VARCHAR(100),
        banco_origen VARCHAR(100),
        numero_referencia VARCHAR(100),
        fecha_pago TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        registrado_por INTEGER REFERENCES usuarios(id),
        observaciones TEXT,
        anulado BOOLEAN DEFAULT false,
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_pago_vacacional_codigo_grupo
      ON pago_vacacional (codigo_grupo);

      CREATE INDEX IF NOT EXISTS idx_pago_vacacional_qr_data
      ON pago_vacacional (qr_data)
      WHERE qr_data IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_pago_vacacional_qr_estado
      ON pago_vacacional (qr_estado)
      WHERE qr_estado = 'generado';
    `);

    // =====================================================
    // 5. TIPO INGRESO ING-VACAT + CENTRALIZACIÓN A INGRESO
    // =====================================================
    await client.query(`
      INSERT INTO tipo_ingreso (codigo, nombre, descripcion, categoria, requiere_estudiante, color, orden)
      VALUES ('ING-VACAT', 'Curso Vacacional', 'Inscripción a cursos vacacionales', 'vacacional', false, '#8B5CF6', 4)
      ON CONFLICT (codigo) DO NOTHING;
    `);

    await client.query(`
      DROP FUNCTION IF EXISTS centralizar_pago_vacacional(integer);

      CREATE OR REPLACE FUNCTION public.centralizar_pago_vacacional(p_pago_vacacional_id integer)
      RETURNS integer
      LANGUAGE plpgsql
      AS $function$
      DECLARE
        v_ingreso_id INTEGER;
        v_tipo_ingreso_id INTEGER;
        v_codigo_ingreso VARCHAR;
        v_pago RECORD;
        v_registrado_por INTEGER;
      BEGIN
        SELECT id INTO v_tipo_ingreso_id
        FROM tipo_ingreso
        WHERE codigo = 'ING-VACAT';

        IF v_tipo_ingreso_id IS NULL THEN
          RAISE EXCEPTION 'Tipo de ingreso ING-VACAT no encontrado';
        END IF;

        -- Idempotencia
        SELECT id INTO v_ingreso_id
        FROM ingreso
        WHERE referencia_tipo = 'vacacional'
          AND referencia_id = p_pago_vacacional_id;

        IF v_ingreso_id IS NOT NULL THEN
          RETURN v_ingreso_id;
        END IF;

        SELECT * INTO v_pago
        FROM pago_vacacional
        WHERE id = p_pago_vacacional_id;

        IF NOT FOUND OR v_pago.anulado THEN
          RETURN NULL;
        END IF;

        v_registrado_por := COALESCE(
          v_pago.registrado_por,
          (SELECT id FROM usuarios ORDER BY id ASC LIMIT 1)
        );

        IF v_registrado_por IS NULL THEN
          RAISE EXCEPTION 'No existe un usuario válido para registrar el ingreso vacacional';
        END IF;

        v_codigo_ingreso := 'ING-' || TO_CHAR(COALESCE(v_pago.fecha_pago, CURRENT_TIMESTAMP), 'YYYYMMDD') ||
                            '-' || LPAD(nextval('ingreso_id_seq')::TEXT, 6, '0');

        INSERT INTO ingreso (
          codigo_ingreso, tipo_ingreso_id, fecha_ingreso,
          referencia_tipo, referencia_id, referencia_codigo,
          monto, descuento, recargo,
          metodo_pago, banco, numero_referencia,
          registrado_por, verificado_por, fecha_verificacion,
          observaciones, estado, verificado
        )
        VALUES (
          v_codigo_ingreso,
          v_tipo_ingreso_id,
          COALESCE(v_pago.fecha_pago, CURRENT_TIMESTAMP),
          'vacacional',
          p_pago_vacacional_id,
          v_pago.codigo_pago,
          v_pago.monto_pagado,
          0, 0,
          v_pago.metodo_pago,
          v_pago.banco_origen,
          v_pago.numero_referencia,
          v_registrado_por,
          v_pago.registrado_por,
          CURRENT_TIMESTAMP,
          'Inscripción vacacional - ' || v_pago.codigo_grupo,
          'registrado',
          true
        )
        RETURNING id INTO v_ingreso_id;

        RETURN v_ingreso_id;
      END;
      $function$;
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION public.trigger_centralizar_pago_vacacional()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $function$
      BEGIN
        IF NOT NEW.anulado AND (NEW.metodo_pago = 'efectivo' OR (NEW.metodo_pago = 'qr' AND NEW.qr_estado = 'pagado')) THEN
          PERFORM centralizar_pago_vacacional(NEW.id);
        END IF;
        RETURN NEW;
      END;
      $function$;

      DROP TRIGGER IF EXISTS auto_centralizar_pago_vacacional ON pago_vacacional;

      CREATE TRIGGER auto_centralizar_pago_vacacional
      AFTER INSERT OR UPDATE ON pago_vacacional
      FOR EACH ROW EXECUTE FUNCTION trigger_centralizar_pago_vacacional();
    `);

    await client.query('COMMIT');
    console.log('✅ Migración completa de Cursos Vacacionales (paquetes + pago_vacacional + SIP + centralización) ejecutada con éxito');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error en migración de Cursos Vacacionales:', error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

migrate();
