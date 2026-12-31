import { pool } from '../src/db/pool.js';

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Columnas para comprobante de pago (QR estático)
    await client.query(`
      ALTER TABLE pago_vacacional
      ADD COLUMN IF NOT EXISTS comprobante_pago_url TEXT,
      ADD COLUMN IF NOT EXISTS comprobante_public_id VARCHAR(255);
    `);

    // 2. Actualizar CHECK constraints de metodo_pago y qr_estado en pago_vacacional
    await client.query(`
      DO $$
      DECLARE
        r RECORD;
      BEGIN
        FOR r IN (
          SELECT c.conname
          FROM pg_constraint c
          JOIN pg_class t ON c.conrelid = t.oid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = 'public'
            AND t.relname = 'pago_vacacional'
            AND c.contype = 'c'
            AND (
              pg_get_constraintdef(c.oid) ILIKE '%metodo_pago%'
              OR pg_get_constraintdef(c.oid) ILIKE '%qr_estado%'
            )
        ) LOOP
          EXECUTE format('ALTER TABLE public.pago_vacacional DROP CONSTRAINT IF EXISTS %I', r.conname);
        END LOOP;
      END $$;
    `);

    await client.query(`
      ALTER TABLE public.pago_vacacional
      ADD CONSTRAINT pago_vacacional_metodo_pago_check
      CHECK (metodo_pago IN ('qr', 'qr_estatico', 'efectivo'));

      ALTER TABLE public.pago_vacacional
      ADD CONSTRAINT pago_vacacional_qr_estado_check
      CHECK (qr_estado IS NULL OR qr_estado IN ('generado', 'pendiente', 'pagado', 'expirado', 'cancelado'));
    `);

    // 3. Actualizar trigger para centralizar pagos QR estáticos cuando son aprobados
    await client.query(`
      CREATE OR REPLACE FUNCTION public.trigger_centralizar_pago_vacacional()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $function$
      BEGIN
        IF NOT NEW.anulado AND (
          NEW.metodo_pago = 'efectivo'
          OR (NEW.metodo_pago IN ('qr', 'qr_estatico') AND NEW.qr_estado = 'pagado')
        ) THEN
          PERFORM centralizar_pago_vacacional(NEW.id);
        END IF;
        RETURN NEW;
      END;
      $function$;

      DROP TRIGGER IF EXISTS auto_centralizar_pago_vacacional ON public.pago_vacacional;

      CREATE TRIGGER auto_centralizar_pago_vacacional
      AFTER INSERT OR UPDATE ON public.pago_vacacional
      FOR EACH ROW EXECUTE FUNCTION public.trigger_centralizar_pago_vacacional();
    `);

    await client.query('COMMIT');
    console.log('✅ Migración QR estático + comprobante en pago_vacacional ejecutada con éxito');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error en migración QR estático:', error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

migrate();
