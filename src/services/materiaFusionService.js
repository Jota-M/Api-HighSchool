// server/src/services/materiaFusionService.js
// Centraliza:
//  1) Malla curricular oficial SIE por nivel y grado
//  2) Reglas de fusión / ponderación de materias (tabla materia_fusion_sie)
//  3) Consolidación estricta de notas (no calcula si falta algún componente)

import { pool } from '../db/pool.js';

// ══════════════════════════════════════════════════════════
//  MALLA CURRICULAR OFICIAL POR NIVEL Y GRADO (SIE)
// ══════════════════════════════════════════════════════════

export function normalizarCodigoMateria(codigo = '') {
  return String(codigo || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toUpperCase();
}

export const MALLA_OFICIAL_PRIMARIA = [
  { codigo: 'COCOM', orden: 1, nombre: 'COMUNICACIÓN Y LENGUAJES (CASTELLANA, ORIGINARIA Y LENGUA EXTRANJERA)' },
  { codigo: 'COCIE', orden: 2, nombre: 'CIENCIAS SOCIALES' },
  { codigo: 'COEDU', orden: 3, nombre: 'EDUCACIÓN FÍSICA Y DEPORTES' },
  { codigo: 'COEDUM', orden: 4, nombre: 'EDUCACIÓN MUSICAL' },
  { codigo: 'COART', orden: 5, nombre: 'ARTES PLÁSTICAS Y VISUALES' },
  { codigo: 'CIMAT', orden: 6, nombre: 'MATEMÁTICA' },
  { codigo: 'CITEC', orden: 7, nombre: 'TÉCNICA TECNOLÓGICA' },
  { codigo: 'VICIE', orden: 8, nombre: 'CIENCIAS NATURALES' },
  { codigo: 'COVAL', orden: 9, nombre: 'VALORES, ESPIRITUALIDAD Y RELIGIONES' },
];

export const MALLA_OFICIAL_SECUNDARIA_1_2 = [
  { codigo: 'COCOM', orden: 1, nombre: 'COMUNICACIÓN Y LENGUAJES: LENGUA CASTELLANA Y ORIGINARIA' },
  { codigo: 'COLEN-E', orden: 2, nombre: 'LENGUA EXTRANJERA' },
  { codigo: 'COCIE', orden: 3, nombre: 'CIENCIAS SOCIALES' },
  { codigo: 'COEDU', orden: 4, nombre: 'EDUCACIÓN FÍSICA Y DEPORTES' },
  { codigo: 'COEDUM', orden: 5, nombre: 'EDUCACIÓN MUSICAL' },
  { codigo: 'COART', orden: 6, nombre: 'ARTES PLÁSTICAS Y VISUALES' },
  { codigo: 'CIMAT', orden: 7, nombre: 'MATEMÁTICA' },
  { codigo: 'CITEC-G', orden: 8, nombre: 'TÉCNICA TECNOLÓGICA GENERAL' },
  { codigo: 'VIBIO', orden: 9, nombre: 'CIENCIAS NATURALES: BIOLOGÍA - GEOGRAFÍA' },
  { codigo: 'COCOS', orden: 10, nombre: 'COSMOVISIONES, FILOSOFÍA Y SICOLOGÍA' },
  { codigo: 'COVAL', orden: 11, nombre: 'VALORES, ESPIRITUALIDAD Y RELIGIONES' },
];

export const MALLA_OFICIAL_SECUNDARIA_3_6 = [
  { codigo: 'COCOM', orden: 1, nombre: 'COMUNICACIÓN Y LENGUAJES: LENGUA CASTELLANA Y ORIGINARIA' },
  { codigo: 'COLEN-E', orden: 2, nombre: 'LENGUA EXTRANJERA' },
  { codigo: 'COCIE', orden: 3, nombre: 'CIENCIAS SOCIALES' },
  { codigo: 'COEDU', orden: 4, nombre: 'EDUCACIÓN FÍSICA Y DEPORTES' },
  { codigo: 'COEDUM', orden: 5, nombre: 'EDUCACIÓN MUSICAL' },
  { codigo: 'COART', orden: 6, nombre: 'ARTES PLÁSTICAS Y VISUALES' },
  { codigo: 'CIMAT', orden: 7, nombre: 'MATEMÁTICA' },
  { codigo: 'VIBIO', orden: 8, nombre: 'CIENCIAS NATURALES: BIOLOGÍA - GEOGRAFÍA' },
  { codigo: 'VIFIS', orden: 9, nombre: 'CIENCIAS NATURALES: FÍSICA' },
  { codigo: 'VIQUI', orden: 10, nombre: 'CIENCIAS NATURALES: QUÍMICA' },
  { codigo: 'COCOS', orden: 11, nombre: 'COSMOVISIONES, FILOSOFÍA Y SICOLOGÍA' },
  { codigo: 'COVAL', orden: 12, nombre: 'VALORES, ESPIRITUALIDAD Y RELIGIONES' },
];

export function determinarNivelTipo(nivelCodigo = '', nivelNombre = '', modalidadEvaluacion = '') {
  const cod = String(nivelCodigo || '').trim().toUpperCase();
  if (cod === 'EDU-INI') return 'inicial';
  if (cod === 'EDU-PRI') return 'primaria';
  if (cod === 'EDU-SEC') return 'secundaria';

  const mod = String(modalidadEvaluacion || '').toLowerCase();
  const nom = String(nivelNombre || '').toLowerCase();
  if (mod === 'cualitativa' || nom.includes('inicial')) return 'inicial';
  if (nom.includes('primaria')) return 'primaria';
  return 'secundaria';
}

export function obtenerMallaOficial(nivelTipo, gradoOrden) {
  if (nivelTipo === 'primaria') {
    return new Map(MALLA_OFICIAL_PRIMARIA.map((m) => [m.codigo, m]));
  }
  if (nivelTipo === 'secundaria') {
    const lista = Number(gradoOrden) <= 2 ? MALLA_OFICIAL_SECUNDARIA_1_2 : MALLA_OFICIAL_SECUNDARIA_3_6;
    return new Map(lista.map((m) => [m.codigo, m]));
  }
  return new Map();
}

// ══════════════════════════════════════════════════════════
//  CONSULTA DE REGLAS Y CONSOLIDACIÓN
// ══════════════════════════════════════════════════════════

/**
 * Obtiene las reglas activas de fusión para un período académico y grado.
 */
export async function obtenerReglasGrado(periodoAcademicoId, gradoId, client = pool) {
  const res = await client.query(`
    SELECT
      mf.id,
      mf.periodo_academico_id,
      mf.grado_id,
      mf.grado_materia_destino_id,
      mf.grado_materia_origen_id,
      CAST(mf.porcentaje AS FLOAT8) AS porcentaje,
      mf.activo,
      md.id                         AS destino_materia_id,
      md.codigo                     AS destino_codigo,
      md.nombre                     AS destino_nombre,
      mo.id                         AS origen_materia_id,
      mo.codigo                     AS origen_codigo,
      mo.nombre                     AS origen_nombre
    FROM public.materia_fusion_sie mf
    INNER JOIN public.grado_materia gmd ON gmd.id = mf.grado_materia_destino_id
    INNER JOIN public.materia md        ON md.id  = gmd.materia_id
    INNER JOIN public.grado_materia gmo ON gmo.id = mf.grado_materia_origen_id
    INNER JOIN public.materia mo        ON mo.id  = gmo.materia_id
    WHERE mf.periodo_academico_id = $1
      AND mf.grado_id = $2
      AND mf.activo = true
    ORDER BY mf.grado_materia_destino_id ASC, (mf.grado_materia_origen_id = mf.grado_materia_destino_id) DESC, mo.nombre ASC
  `, [periodoAcademicoId, gradoId]);

  const reglasPorDestino = new Map();
  const origenesExternos = new Set();
  const fusionesMap = new Map();

  for (const row of res.rows) {
    const destId = Number(row.grado_materia_destino_id);
    const origId = Number(row.grado_materia_origen_id);
    const porcentaje = Number(row.porcentaje);

    const comp = {
      id: row.id,
      origen_gm_id: origId,
      origen_materia_id: Number(row.origen_materia_id),
      origen_codigo: String(row.origen_codigo || '').trim(),
      origen_nombre: String(row.origen_nombre || '').trim(),
      porcentaje,
    };

    if (!reglasPorDestino.has(destId)) reglasPorDestino.set(destId, []);
    reglasPorDestino.get(destId).push(comp);

    if (origId !== destId) {
      origenesExternos.add(origId);
    }

    if (!fusionesMap.has(destId)) {
      fusionesMap.set(destId, {
        destino_gm_id: destId,
        destino_materia_id: Number(row.destino_materia_id),
        destino_codigo: String(row.destino_codigo || '').trim(),
        destino_nombre: String(row.destino_nombre || '').trim(),
        componentes: [],
        suma_porcentaje: 0,
      });
    }
    const f = fusionesMap.get(destId);
    f.componentes.push(comp);
    f.suma_porcentaje = Math.round((f.suma_porcentaje + porcentaje) * 100) / 100;
  }

  return {
    reglasPorDestino,
    origenesExternos,
    fusionesAgrupadas: Array.from(fusionesMap.values()),
  };
}

/**
 * Calcula la nota consolidada de una materia destino en un trimestre.
 * Regla estricta: si la materia está fusionada y falta la nota de algún componente,
 * NO se calcula (retorna tieneNota=false e incompleta=true si al menos uno ya tiene nota).
 *
 * @param {number} destinoGmId
 * @param {Map<number, number>} mapaNotasGm  Map<grado_materia_id, nota_redondeada>
 * @param {Map<number, Array>} reglasPorDestino
 */
export function calcularNotaConsolidadaTrimestre(destinoGmId, mapaNotasGm, reglasPorDestino) {
  const destId = Number(destinoGmId);
  const regla = reglasPorDestino?.get(destId);

  // Sin regla → comportamiento directo (100% propia nota)
  if (!regla || regla.length === 0) {
    const tiene = mapaNotasGm.has(destId);
    const nota = tiene ? Math.round(Number(mapaNotasGm.get(destId))) : 0;
    return {
      nota,
      tieneNota: tiene,
      esFusionada: false,
      incompleta: false,
      faltantes: [],
      desglose: [],
    };
  }

  // Con regla → cálculo estricto
  let suma = 0;
  let hayAlgunaNota = false;
  const faltantes = [];
  const desglose = [];

  for (const comp of regla) {
    const tiene = mapaNotasGm.has(comp.origen_gm_id);
    const notaComp = tiene ? Math.round(Number(mapaNotasGm.get(comp.origen_gm_id))) : null;

    if (tiene) {
      hayAlgunaNota = true;
      suma += (notaComp * comp.porcentaje) / 100;
    } else {
      faltantes.push(comp.origen_nombre);
    }

    desglose.push({
      origen_gm_id: comp.origen_gm_id,
      codigo: comp.origen_codigo,
      nombre: comp.origen_nombre,
      porcentaje: comp.porcentaje,
      nota: notaComp,
    });
  }

  if (faltantes.length > 0) {
    return {
      nota: 0,
      tieneNota: false,
      esFusionada: true,
      incompleta: hayAlgunaNota,
      faltantes,
      desglose,
    };
  }

  return {
    nota: Math.round(suma),
    tieneNota: true,
    esFusionada: true,
    incompleta: false,
    faltantes: [],
    desglose,
  };
}

// ══════════════════════════════════════════════════════════
//  MUTACIONES ADMIN (CON OPCIÓN DE APLICAR A TODO EL NIVEL)
// ══════════════════════════════════════════════════════════

function crearErrorValidacion(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * Guarda o reemplaza una regla de fusión para una materia destino.
 * Si `componentes` está vacío, elimina la regla.
 */
export async function guardarReglaFusion({
  periodoAcademicoId,
  gradoId,
  destinoGmId,
  componentes,
  aplicarANivel = false,
}) {
  const pId = Number(periodoAcademicoId);
  const gId = Number(gradoId);
  const dGmId = Number(destinoGmId);

  if (!Number.isInteger(pId) || pId <= 0 || !Number.isInteger(gId) || gId <= 0 || !Number.isInteger(dGmId) || dGmId <= 0) {
    throw crearErrorValidacion('periodo_academico_id, grado_id y grado_materia_destino_id son requeridos y válidos.');
  }

  if (!Array.isArray(componentes)) {
    throw crearErrorValidacion('componentes debe ser un arreglo.');
  }

  // Si envían lista vacía, equivale a eliminar la regla
  if (componentes.length === 0) {
    return eliminarReglaFusion({ periodoAcademicoId: pId, gradoId: gId, destinoGmId: dGmId, aplicarANivel });
  }

  if (componentes.length < 2) {
    throw crearErrorValidacion('Una regla de fusión debe tener al menos 2 materias componentes.');
  }

  const seen = new Set();
  let suma = 0;
  const compsNorm = componentes.map((c) => {
    const origGmId = Number(c.grado_materia_origen_id ?? c.origen_gm_id);
    const pct = Number(c.porcentaje);
    if (!Number.isInteger(origGmId) || origGmId <= 0) {
      throw crearErrorValidacion('Cada componente debe indicar una materia válida.');
    }
    if (seen.has(origGmId)) {
      throw crearErrorValidacion('No se puede repetir la misma materia componente en una regla.');
    }
    seen.add(origGmId);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
      throw crearErrorValidacion('Cada porcentaje debe ser mayor a 0 y menor o igual a 100.');
    }
    suma += pct;
    return { origenGmId: origGmId, porcentaje: Math.round(pct * 100) / 100 };
  });

  if (Math.abs(suma - 100) >= 0.01) {
    throw crearErrorValidacion(`La suma de porcentajes debe ser exactamente 100% (actual: ${Math.round(suma * 100) / 100}%).`);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Verificar que destino y todos los orígenes pertenezcan al grado indicado y obtener sus materia_id
    const allGmIds = [dGmId, ...compsNorm.map((c) => c.origenGmId)];
    const gmCheck = await client.query(`
      SELECT gm.id, gm.grado_id, gm.materia_id, m.nombre, m.codigo
      FROM public.grado_materia gm
      INNER JOIN public.materia m ON m.id = gm.materia_id
      WHERE gm.id = ANY($1::int[])
    `, [allGmIds]);

    const gmMap = new Map(gmCheck.rows.map((r) => [Number(r.id), r]));
    const destRow = gmMap.get(dGmId);
    if (!destRow || Number(destRow.grado_id) !== gId) {
      throw crearErrorValidacion('La materia destino no pertenece al grado seleccionado.', 404);
    }

    for (const c of compsNorm) {
      const origRow = gmMap.get(c.origenGmId);
      if (!origRow || Number(origRow.grado_id) !== gId) {
        throw crearErrorValidacion('Todas las materias componentes deben pertenecer al grado seleccionado.', 400);
      }
      c.materiaId = Number(origRow.materia_id);
      c.materiaNombre = origRow.nombre;
    }

    const destinoMateriaId = Number(destRow.materia_id);

    // Determinar grados objetivo
    let gradosObjetivo = [{ id: gId, nombre: null }];
    if (aplicarANivel) {
      const gRes = await client.query(`
        SELECT g2.id, g2.nombre
        FROM public.grado g1
        INNER JOIN public.grado g2
          ON g2.nivel_academico_id = g1.nivel_academico_id
         AND g2.deleted_at IS NULL
        WHERE g1.id = $1
        ORDER BY g2.orden ASC
      `, [gId]);
      gradosObjetivo = gRes.rows;
    } else {
      const gRes = await client.query(`SELECT id, nombre FROM public.grado WHERE id = $1`, [gId]);
      gradosObjetivo = gRes.rows;
    }

    const gradosAplicados = [];
    const gradosOmitidos = [];

    for (const gradoTarget of gradosObjetivo) {
      const neededMateriaIds = [destinoMateriaId, ...compsNorm.map((c) => c.materiaId)];
      const gmTargetRes = await client.query(`
        SELECT gm.id, gm.materia_id
        FROM public.grado_materia gm
        WHERE gm.grado_id = $1
          AND gm.materia_id = ANY($2::int[])
          AND gm.activo = true
      `, [gradoTarget.id, neededMateriaIds]);

      const byMateria = new Map(gmTargetRes.rows.map((r) => [Number(r.materia_id), Number(r.id)]));
      const targetDestGmId = byMateria.get(destinoMateriaId);
      const faltanMaterias = compsNorm.some((c) => !byMateria.has(c.materiaId));

      if (!targetDestGmId || faltanMaterias) {
        gradosOmitidos.push({
          grado_id: gradoTarget.id,
          grado_nombre: gradoTarget.nombre,
          motivo: 'El grado no tiene asignadas todas las materias de la regla.',
        });
        continue;
      }

      // Reemplazar regla del destino en este grado
      await client.query(`
        DELETE FROM public.materia_fusion_sie
        WHERE periodo_academico_id = $1
          AND grado_id = $2
          AND grado_materia_destino_id = $3
      `, [pId, gradoTarget.id, targetDestGmId]);

      for (const c of compsNorm) {
        const targetOrigGmId = byMateria.get(c.materiaId);
        await client.query(`
          INSERT INTO public.materia_fusion_sie (
            periodo_academico_id,
            grado_id,
            grado_materia_destino_id,
            grado_materia_origen_id,
            porcentaje,
            activo,
            updated_at
          )
          VALUES ($1, $2, $3, $4, $5, true, NOW())
        `, [pId, gradoTarget.id, targetDestGmId, targetOrigGmId, c.porcentaje]);
      }

      gradosAplicados.push({
        grado_id: gradoTarget.id,
        grado_nombre: gradoTarget.nombre,
      });
    }

    await client.query('COMMIT');
    return { gradosAplicados, gradosOmitidos };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Elimina la regla de fusión para una materia destino (opcionalmente en todo el nivel).
 */
export async function eliminarReglaFusion({
  periodoAcademicoId,
  gradoId,
  destinoGmId,
  aplicarANivel = false,
}) {
  const pId = Number(periodoAcademicoId);
  const gId = Number(gradoId);
  const dGmId = Number(destinoGmId);

  if (!Number.isInteger(pId) || pId <= 0 || !Number.isInteger(gId) || gId <= 0 || !Number.isInteger(dGmId) || dGmId <= 0) {
    throw crearErrorValidacion('periodo_academico_id, grado_id y grado_materia_destino_id son requeridos y válidos.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const destRes = await client.query(`
      SELECT gm.materia_id, g.nivel_academico_id
      FROM public.grado_materia gm
      INNER JOIN public.grado g ON g.id = gm.grado_id
      WHERE gm.id = $1 AND gm.grado_id = $2
    `, [dGmId, gId]);

    if (!destRes.rows[0]) {
      throw crearErrorValidacion('Materia destino no encontrada en el grado indicado.', 404);
    }

    const { materia_id: destinoMateriaId, nivel_academico_id: nivelId } = destRes.rows[0];
    let deletedCount = 0;

    if (aplicarANivel) {
      const del = await client.query(`
        DELETE FROM public.materia_fusion_sie mf
        USING public.grado_materia gm, public.grado g
        WHERE mf.grado_materia_destino_id = gm.id
          AND mf.grado_id = g.id
          AND mf.periodo_academico_id = $1
          AND g.nivel_academico_id = $2
          AND gm.materia_id = $3
      `, [pId, nivelId, destinoMateriaId]);
      deletedCount = del.rowCount;
    } else {
      const del = await client.query(`
        DELETE FROM public.materia_fusion_sie
        WHERE periodo_academico_id = $1
          AND grado_id = $2
          AND grado_materia_destino_id = $3
      `, [pId, gId, dGmId]);
      deletedCount = del.rowCount;
    }

    await client.query('COMMIT');
    return { deletedCount };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
