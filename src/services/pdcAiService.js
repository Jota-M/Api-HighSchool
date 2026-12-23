// services/pdcAiService.js
import { GoogleGenerativeAI, SchemaType } from '@google/generative-ai';
import {
  pdcContenidoSchema,
  criteriosSchema,
  bloqueSchema,
} from '../schemas/pdcSchemas.js';
import {
  OBJETIVO_HOLISTICO_NIVEL_DEFAULT,
  PDC_SYSTEM_PROMPT,
  buildGeneracionPrompt,
  buildRegeneracionPrompt,
} from './pdcPrompts.js';

const MODEL = 'gemini-2.5-flash';
const TIMEOUT_MS = 60_000;

let _genAI = null;
function getGenAI() {
  if (!_genAI) {
    _genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');
  }
  return _genAI;
}

/** Detecta si el verbo inicial de algún criterio está en primera persona del plural (-amos, -emos, -imos) */
function tienePrimeraPersonaPlural(criterios) {
  const regex = /^[a-záéíóúñ]{3,}(amos|emos|imos)$/i;
  for (const dim of ['SER', 'SABER', 'HACER']) {
    const lista = criterios?.[dim] || [];
    for (const item of lista) {
      const primeraPalabra = String(item || '').trim().split(/\s+/)[0] || '';
      if (regex.test(primeraPalabra)) return true;
    }
  }
  return false;
}

function stripMarkdownFences(text) {
  return String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function parseTemasInput(contenidosInput, semanas) {
  const raw = String(contenidosInput || '')
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (raw.length === 0) {
    return Array.from({ length: semanas }, (_, i) => `Contenido ${i + 1}`);
  }
  return raw;
}

/**
 * Stub determinístico (activo si PDC_USE_STUB=true o si no hay GEMINI_API_KEY en desarrollo).
 */
function buildStubContenido({
  contenidos,
  semanas,
  adaptaciones_generales,
  adaptaciones_significativas,
  estudiantes_adaptaciones,
  restriccion,
}) {
  const temas = parseTemasInput(contenidos, semanas);
  const sufijo = restriccion ? ` (Variante: ${restriccion})` : '';

  const bloques = Array.from({ length: semanas }, (_, i) => {
    const tema = temas[i % temas.length];
    return {
      titulo: `Semana ${i + 1}: ${tema.toUpperCase()}`,
      contenidos: [`Introducción a ${tema}`, `Aplicación práctica de ${tema}`],
      momentos: {
        practica: `Diálogo inicial sobre experiencias cotidianas vinculadas a ${tema}${sufijo}. Observación de ejemplos concretos en el aula y planteamiento de preguntas problematizadoras.`,
        teoria: `Conceptualización guiada de ${tema} mediante esquemas en pizarra y análisis de conceptos clave. Comparación de propiedades y resolución de ejercicios modelo.`,
        valoracion: `Reflexión grupal sobre la importancia de ${tema} para la comprensión del entorno comunitario y el trabajo colaborativo respetuoso.`,
        produccion: `Elaboración de un organizador gráfico y resolución de una guía práctica individual sobre ${tema} para el portafolio de aula.`,
      },
      recursos: 'Pizarra, marcadores, cuadernos, guía de ejercicios impresos.',
      periodos: '4 periodos',
    };
  });

  return {
    objetivo_holistico_nivel: OBJETIVO_HOLISTICO_NIVEL_DEFAULT,
    objetivo_aprendizaje: `Fortalecer en las y los estudiantes la comprensión crítica y práctica de ${temas[0]} para resolver situaciones de su vida cotidiana y convivencia armónica.`,
    bloques,
    criterios: {
      SER: [
        'Demuestra respeto y responsabilidad durante las actividades grupales en aula.',
        'Manifiesta actitud reflexiva y solidaria frente a sus compañeros.',
      ],
      SABER: [
        `Identifica los fundamentos y conceptos esenciales relacionados con ${temas[0]}.`,
        'Explica relaciones y procedimientos adecuados en situaciones planteadas.',
      ],
      HACER: [
        `Elabora producciones escritas y esquemas claros sobre ${temas[0]}.`,
        'Aplica los conocimientos adquiridos en la resolución ordenada de ejercicios prácticos.',
      ],
    },
    adaptaciones_generales: adaptaciones_generales
      ? 'Apoyo visual en pizarra, consignas breves y verificación continua de comprensión.'
      : null,
    adaptaciones_significativas: adaptaciones_significativas
      ? Array.isArray(estudiantes_adaptaciones) && estudiantes_adaptaciones.length > 0
        ? estudiantes_adaptaciones.map((e) => ({
            contenido: temas[0],
            necesidad: `${e.estudiante}\n${e.dificultad}`,
            adaptacion: `${e.nivel || 'Nivel 1 Básico'}:\nPresentación de temas sintetizados y o resumidos, conceptos claros y apoyo guiado.`,
            criterio: `${(e.nivel || 'Nivel 1').split(' ').slice(0, 2).join(' ')}: Participa con apoyo del docente y demuestra comprensión básica de ${temas[0]}.`,
          }))
        : [
            {
              contenido: temas[0],
              necesidad: 'Estudiante 1\nRitmo de aprendizaje pausado y apoyo en lectura comprensiva.',
              adaptacion: 'Nivel 1 Básico:\nPresentación de temas sintetizados, fichas guiadas y tiempo adicional.',
              criterio: 'Nivel 1: Reconoce ideas principales con apoyo del docente y material gráfico.',
            },
          ]
      : null,
  };
}

const PDC_RESPONSE_SCHEMA = {
  type: SchemaType.OBJECT,
  properties: {
    objetivo_holistico_nivel: { type: SchemaType.STRING },
    objetivo_aprendizaje: { type: SchemaType.STRING },
    bloques: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          titulo: { type: SchemaType.STRING },
          contenidos: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
          momentos: {
            type: SchemaType.OBJECT,
            properties: {
              practica: { type: SchemaType.STRING },
              teoria: { type: SchemaType.STRING },
              valoracion: { type: SchemaType.STRING },
              produccion: { type: SchemaType.STRING },
            },
            required: ['practica', 'teoria', 'valoracion', 'produccion'],
          },
          recursos: { type: SchemaType.STRING },
          periodos: { type: SchemaType.STRING },
        },
        required: ['titulo', 'contenidos', 'momentos', 'recursos', 'periodos'],
      },
    },
    criterios: {
      type: SchemaType.OBJECT,
      properties: {
        SER: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
        SABER: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
        HACER: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
      },
      required: ['SER', 'SABER', 'HACER'],
    },
    adaptaciones_generales: { type: SchemaType.STRING, nullable: true },
    adaptaciones_significativas: {
      type: SchemaType.ARRAY,
      nullable: true,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          contenido: { type: SchemaType.STRING },
          necesidad: { type: SchemaType.STRING },
          adaptacion: { type: SchemaType.STRING },
          criterio: { type: SchemaType.STRING },
        },
        required: ['contenido', 'necesidad', 'adaptacion', 'criterio'],
      },
    },
  },
  required: ['objetivo_aprendizaje', 'bloques', 'criterios'],
};

function normalizarContenido(raw, { semanas, adaptaciones_generales, adaptaciones_significativas }) {
  const srcBloques = Array.isArray(raw?.bloques) ? [...raw.bloques] : [];

  if (srcBloques.length > semanas) {
    srcBloques.length = semanas;
  }
  while (srcBloques.length < semanas && srcBloques.length > 0) {
    const ultimo = srcBloques[srcBloques.length - 1];
    srcBloques.push({
      ...ultimo,
      titulo: `Semana ${srcBloques.length + 1}: CONTINUACIÓN`,
    });
  }

  const bloques = srcBloques.map((b, idx) => {
    const tituloLimpio = String(b?.titulo || `TEMA ${idx + 1}`).replace(/^Semana\s*\d+\s*:\s*/i, '').trim();
    const m = b?.momentos || {};
    return {
      titulo: `Semana ${idx + 1}: ${tituloLimpio.toUpperCase()}`.slice(0, 300),
      contenidos:
        Array.isArray(b?.contenidos) && b.contenidos.length > 0
          ? b.contenidos.slice(0, 20).map((s) => String(s || '').trim().slice(0, 500)).filter(Boolean)
          : [tituloLimpio.slice(0, 500)],
      momentos: {
        practica: String(m.practica ?? m['práctica'] ?? '').trim().slice(0, 2000),
        teoria: String(m.teoria ?? m['teoría'] ?? '').trim().slice(0, 2000),
        valoracion: String(m.valoracion ?? m['valoración'] ?? '').trim().slice(0, 2000),
        produccion: String(m.produccion ?? m['producción'] ?? '').trim().slice(0, 2000),
      },
      recursos: String(b?.recursos || 'Pizarra, marcadores, cuadernos.').trim().slice(0, 1000),
      periodos: String(b?.periodos || '4 periodos').trim().slice(0, 100),
    };
  });

  const cRaw = raw?.criterios || {};
  const mapDim = (arr) =>
    (Array.isArray(arr) ? arr : [])
      .map((s) => String(s || '').trim().slice(0, 500))
      .filter(Boolean)
      .slice(0, 8);

  const criterios = {
    SER: mapDim(cRaw.SER ?? cRaw.ser),
    SABER: mapDim(cRaw.SABER ?? cRaw.saber),
    HACER: mapDim(cRaw.HACER ?? cRaw.hacer),
  };

  let adaptGen = null;
  if (adaptaciones_generales) {
    adaptGen = String(
      raw?.adaptaciones_generales || 'Consignas claras, apoyo visual y seguimiento personalizado.'
    )
      .trim()
      .slice(0, 2000);
  }

  let adaptSig = null;
  if (adaptaciones_significativas) {
    adaptSig = Array.isArray(raw?.adaptaciones_significativas)
      ? raw.adaptaciones_significativas.slice(0, 20).map((r) => ({
          contenido: String(r?.contenido || '').trim().slice(0, 500),
          necesidad: String(r?.necesidad || '').trim().slice(0, 500),
          adaptacion: String(r?.adaptacion || '').trim().slice(0, 1000),
          criterio: String(r?.criterio || '').trim().slice(0, 500),
        }))
      : [];
  }

  return {
    objetivo_holistico_nivel: String(
      raw?.objetivo_holistico_nivel || OBJETIVO_HOLISTICO_NIVEL_DEFAULT
    )
      .trim()
      .slice(0, 2000),
    objetivo_aprendizaje: String(raw?.objetivo_aprendizaje || '').trim().slice(0, 2000),
    bloques,
    criterios,
    adaptaciones_generales: adaptGen,
    adaptaciones_significativas: adaptSig,
  };
}

async function callGeminiJson(prompt, responseSchema = null) {
  const generationConfig = {
    responseMimeType: 'application/json',
    temperature: 0.4,
    ...(responseSchema ? { responseSchema } : {}),
  };

  const model = getGenAI().getGenerativeModel({
    model: MODEL,
    systemInstruction: PDC_SYSTEM_PROMPT,
    generationConfig,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const result = await model.generateContent(prompt, { signal: controller.signal });
    const text = result?.response?.text?.() || '';
    const usage = result?.response?.usageMetadata || {};
    const cleaned = stripMarkdownFences(text);
    const parsed = JSON.parse(cleaned);

    return {
      data: parsed,
      tokens_entrada: usage.promptTokenCount ?? null,
      tokens_salida: usage.candidatesTokenCount ?? null,
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error('Tiempo de espera agotado al generar el PDC (60s)');
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function generarPDC(input) {
  const useStub = process.env.PDC_USE_STUB === 'true' || !process.env.GEMINI_API_KEY;
  if (useStub) {
    const contenido = buildStubContenido(input);
    return {
      contenido: pdcContenidoSchema.parse(contenido),
      tokens_entrada: 0,
      tokens_salida: 0,
      stub: true,
    };
  }

  const promptBase = buildGeneracionPrompt(input);
  let lastError = null;
  let totalIn = 0;
  let totalOut = 0;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const prompt =
        attempt === 0
          ? promptBase
          : `${promptBase}\n\nCORRECCIÓN IMPORTANTE: Asegúrate de devolver exactamente ${input.semanas} bloques y de redactar TODOS los criterios (SER, SABER, HACER) en tercera persona del singular (ej. Demuestra, Identifica, Aplica), nunca en primera persona (-amos/-emos/-imos).`;

      const res = await callGeminiJson(prompt, PDC_RESPONSE_SCHEMA);
      totalIn += res.tokens_entrada || 0;
      totalOut += res.tokens_salida || 0;

      const normalizado = normalizarContenido(res.data, input);
      const validado = pdcContenidoSchema.parse(normalizado);

      if (validado.bloques.length !== input.semanas) {
        throw new Error(`Cantidad de bloques inválida: ${validado.bloques.length} != ${input.semanas}`);
      }
      if (tienePrimeraPersonaPlural(validado.criterios)) {
        throw new Error('Los criterios contienen verbos en primera persona del plural');
      }

      return {
        contenido: validado,
        tokens_entrada: totalIn || null,
        tokens_salida: totalOut || null,
        stub: false,
      };
    } catch (err) {
      console.warn(`[PDC IA] Intento ${attempt + 1}/2 fallido:`, err.message);
      lastError = err;
      if (err.status === 504) throw err;
    }
  }

  const fail = new Error(`No se pudo generar un PDC válido tras reintento: ${lastError?.message}`);
  fail.status = 502;
  throw fail;
}

export async function regenerarPDC(pdc, alcance, indiceSemana, restriccion) {
  const useStub = process.env.PDC_USE_STUB === 'true' || !process.env.GEMINI_API_KEY;
  const contenidoActual = pdc.contenido;

  if (useStub) {
    const stub = buildStubContenido({
      contenidos: pdc.contenidos_input,
      semanas: contenidoActual.bloques.length,
      adaptaciones_generales: pdc.con_adaptaciones_generales,
      adaptaciones_significativas: pdc.con_adaptaciones_significativas,
      restriccion,
    });

    if (alcance === 'TODO') {
      return { contenido: pdcContenidoSchema.parse(stub), tokens_entrada: 0, tokens_salida: 0 };
    }
    if (alcance === 'CRITERIOS') {
      const merged = { ...contenidoActual, criterios: stub.criterios };
      return { contenido: pdcContenidoSchema.parse(merged), tokens_entrada: 0, tokens_salida: 0 };
    }
    const idx = Number(indiceSemana);
    const nuevosBloques = [...contenidoActual.bloques];
    nuevosBloques[idx] = {
      ...stub.bloques[idx % stub.bloques.length],
      titulo: `Semana ${idx + 1}: ${(nuevosBloques[idx]?.titulo || 'TEMA').replace(/^Semana\s*\d+\s*:\s*/i, '')}`,
    };
    const merged = { ...contenidoActual, bloques: nuevosBloques };
    return { contenido: pdcContenidoSchema.parse(merged), tokens_entrada: 0, tokens_salida: 0 };
  }

  const promptBase = buildRegeneracionPrompt({
    alcance,
    indice_semana: indiceSemana,
    restriccion,
    contenidoActual,
  });

  let lastError = null;
  let totalIn = 0;
  let totalOut = 0;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const prompt =
        attempt === 0
          ? promptBase
          : `${promptBase}\n\nCORRECCIÓN: Respeta estrictamente el esquema JSON y usa tercera persona del singular en criterios.`;

      const res = await callGeminiJson(prompt);
      totalIn += res.tokens_entrada || 0;
      totalOut += res.tokens_salida || 0;

      let merged;
      if (alcance === 'CRITERIOS') {
        const criterios = criteriosSchema.parse(res.data?.criterios ?? res.data);
        if (tienePrimeraPersonaPlural(criterios)) {
          throw new Error('Criterios en primera persona del plural');
        }
        merged = { ...contenidoActual, criterios };
      } else if (alcance === 'SEMANA') {
        const idx = Number(indiceSemana);
        if (idx < 0 || idx >= contenidoActual.bloques.length) {
          throw new Error('Índice de semana fuera de rango');
        }
        const rawBloque = res.data?.bloque ?? res.data;
        const tituloSinPrefijo = String(rawBloque?.titulo || `TEMA ${idx + 1}`)
          .replace(/^Semana\s*\d+\s*:\s*/i, '')
          .trim();
        const bloque = bloqueSchema.parse({
          ...rawBloque,
          titulo: `Semana ${idx + 1}: ${tituloSinPrefijo.toUpperCase()}`,
        });
        const bloques = [...contenidoActual.bloques];
        bloques[idx] = bloque;
        merged = { ...contenidoActual, bloques };
      } else {
        const normalizado = normalizarContenido(res.data, {
          semanas: contenidoActual.bloques.length,
          adaptaciones_generales: pdc.con_adaptaciones_generales,
          adaptaciones_significativas: pdc.con_adaptaciones_significativas,
        });
        if (tienePrimeraPersonaPlural(normalizado.criterios)) {
          throw new Error('Criterios en primera persona del plural');
        }
        merged = normalizado;
      }

      return {
        contenido: pdcContenidoSchema.parse(merged),
        tokens_entrada: totalIn || null,
        tokens_salida: totalOut || null,
      };
    } catch (err) {
      lastError = err;
      if (err.status === 504) throw err;
    }
  }

  const fail = new Error(`No se pudo regenerar el PDC tras reintento: ${lastError?.message}`);
  fail.status = 502;
  throw fail;
}
