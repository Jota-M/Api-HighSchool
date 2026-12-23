// schemas/pdcSchemas.js
import { z } from 'zod';

const MAX_TEXT = 2000;
const MAX_PAYLOAD_BYTES = 100 * 1024; // 100 KB

/** Rechaza etiquetas HTML simples para garantizar texto plano */
const plainText = (max = MAX_TEXT, min = 1) =>
  z
    .string()
    .trim()
    .min(min, `Debe tener al menos ${min} carácter(es)`)
    .max(max, `No puede superar ${max} caracteres`)
    .refine((val) => !/<[a-zA-Z!/][^>]*>/.test(val), {
      message: 'No se permite HTML; usa solo texto plano',
    });

export const momentosSchema = z
  .object({
    practica: plainText(),
    teoria: plainText(),
    valoracion: plainText(),
    produccion: plainText(),
  })
  .strict();

export const bloqueSchema = z
  .object({
    titulo: plainText(300),
    contenidos: z.array(plainText(500)).min(1).max(20),
    momentos: momentosSchema,
    recursos: plainText(1000),
    periodos: plainText(100),
  })
  .strict();

export const criteriosSchema = z
  .object({
    SER: z.array(plainText(500)).min(1).max(8),
    SABER: z.array(plainText(500)).min(1).max(8),
    HACER: z.array(plainText(500)).min(1).max(8),
  })
  .strict();

export const adaptacionSignificativaSchema = z
  .object({
    contenido: plainText(500, 0),
    necesidad: plainText(500, 0),
    adaptacion: plainText(1000, 0),
    criterio: plainText(500, 0),
  })
  .strict();

export const pdcContenidoSchema = z
  .object({
    objetivo_holistico_nivel: plainText(2000, 0).optional().nullable(),
    objetivo_aprendizaje: plainText(),
    bloques: z.array(bloqueSchema).min(1).max(12),
    criterios: criteriosSchema,
    adaptaciones_generales: plainText().nullable(),
    adaptaciones_significativas: z.array(adaptacionSignificativaSchema).max(20).nullable(),
  })
  .strict()
  .refine(
    (data) => Buffer.byteLength(JSON.stringify(data), 'utf8') < MAX_PAYLOAD_BYTES,
    { message: 'El contenido supera el límite de 100 KB' }
  );

export const crearPdcSchema = z
  .object({
    numero: z.coerce.number().int().min(1).max(999),
    trimestre: z.coerce.number().int().min(1).max(3),
    periodo_academico_id: z.coerce.number().int().positive(),
    grado_materia_id: z.coerce.number().int().positive(),
    fecha_inicio: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha de inicio inválida (YYYY-MM-DD)'),
    fecha_fin: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha de fin inválida (YYYY-MM-DD)'),
    semanas: z.coerce.number().int().min(1).max(8).default(4),
    contenidos: plainText(2000, 3),
    prompt_adicional: plainText(500, 0).optional().nullable(),
    adaptaciones_generales: z.boolean().default(true),
    adaptaciones_significativas: z.boolean().default(false),
    estudiantes_adaptaciones: z
      .array(
        z.object({
          estudiante: plainText(100, 1),
          dificultad: plainText(300, 2),
          nivel: plainText(100, 0).optional().default('Nivel 1 Básico'),
        })
      )
      .max(15)
      .optional(),
  })
  .refine((data) => data.fecha_fin >= data.fecha_inicio, {
    message: 'La fecha de fin no puede ser menor que la fecha de inicio',
    path: ['fecha_fin'],
  });

export const actualizarContenidoSchema = z.object({
  contenido: pdcContenidoSchema,
  version: z.coerce.number().int().min(1),
});

export const actualizarMetaSchema = z
  .object({
    numero: z.coerce.number().int().min(1).max(999).optional(),
    trimestre: z.coerce.number().int().min(1).max(3).optional(),
    fecha_inicio: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    fecha_fin: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .refine(
    (data) => {
      if (data.fecha_inicio && data.fecha_fin) {
        return data.fecha_fin >= data.fecha_inicio;
      }
      return true;
    },
    { message: 'La fecha de fin no puede ser menor que la fecha de inicio', path: ['fecha_fin'] }
  );

export const regenerarPdcSchema = z
  .object({
    alcance: z.enum(['TODO', 'CRITERIOS', 'SEMANA']),
    indice_semana: z.coerce.number().int().min(0).max(11).optional(),
    restriccion: plainText(300, 0).optional().nullable(),
  })
  .refine(
    (data) => data.alcance !== 'SEMANA' || typeof data.indice_semana === 'number',
    { message: 'indice_semana es obligatorio cuando el alcance es SEMANA', path: ['indice_semana'] }
  );

export const estadoPdcSchema = z.object({
  estado: z.enum(['BORRADOR', 'FINALIZADO']),
});
