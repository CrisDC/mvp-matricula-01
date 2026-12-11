// Observabilidad de punta a punta (D12) sin dependencias: contexto de correlación,
// spans como logs estructurados y métricas de negocio en formato EMF.
//
//   Logs     -> cada línea JSON lleva servicio, correlationId, trace_id y span_id (ver util.log).
//   Trazas   -> un span por invocación (tipo "span") con el trace_id del traceparent W3C que viaja en
//               cada CloudEvent. Con X-Ray activo se suman los segmentos automáticos de Lambda y Step
//               Functions; sin X-Ray (Learner Lab) la traza se reconstruye con Logs Insights
//               (ver infra/modulos/aws/observabilidad.tf, consultas "traza-*").
//   Métricas -> métricas de negocio con EMF (CloudWatch las extrae del log sin llamadas a la API).
//               Las técnicas por función (Invocations, Errors, Duration) ya son gratuitas en AWS/Lambda;
//               por eso aquí no se duplican (cada métrica personalizada cuesta US$0.30 al mes, FinOps).
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

const almacen = new AsyncLocalStorage();

export const NAMESPACE = process.env.NAMESPACE_METRICAS || "NexoGlobal/Matricula";
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-0[01]$/;

/** Contexto de la invocación en curso (undefined fuera de una invocación instrumentada). */
export const contextoActual = () => almacen.getStore();

export const nuevoSpanId = () => randomBytes(8).toString("hex");
export const nuevoTraceId = () => randomBytes(16).toString("hex");

/** Descompone un traceparent W3C. Devuelve null si no es válido. */
export function leerTraceparent(valor) {
  const m = TRACEPARENT.exec(String(valor || ""));
  return m ? { traceId: m[1], spanId: m[2] } : null;
}

/** traceparent para llamadas salientes: mismo trace, el span actual como padre. */
export function traceparentSaliente(ctx = contextoActual()) {
  return ctx ? `00-${ctx.traceId}-${ctx.spanId}-01` : undefined;
}

const minuscula = (obj) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [k.toLowerCase(), v]));

function intentarJson(texto) {
  try { return JSON.parse(texto); } catch { return null; }
}

/**
 * Obtiene correlationId y traceparent de cualquiera de las formas de evento del MVP:
 * API Gateway (cabeceras o ruta), EventBridge (CloudEvent en detail), SQS (CloudEvent en body)
 * y entrada directa de Step Functions.
 */
export function extraerCorrelacion(evento) {
  if (!evento || typeof evento !== "object") return {};
  const h = minuscula(evento.headers);
  if (evento.requestContext?.http || evento.routeKey) {
    return {
      correlationId: h["x-correlation-id"] || evento.pathParameters?.correlationId || h["idempotency-key"],
      traceparent: h.traceparent,
    };
  }
  const ce = evento.detail && typeof evento.detail === "object" ? evento.detail
    : Array.isArray(evento.Records) && evento.Records[0]?.body ? intentarJson(evento.Records[0].body) : null;
  if (ce?.correlationid || ce?.traceparent) return { correlationId: ce.correlationid, traceparent: ce.traceparent };
  return { correlationId: evento.correlationId, traceparent: evento.traceparent };
}

export function crearContexto({ servicio, dominio }, evento) {
  const { correlationId, traceparent } = extraerCorrelacion(evento);
  const padre = leerTraceparent(traceparent);
  return {
    servicio,
    dominio,
    correlationId: correlationId || undefined,
    traceId: padre?.traceId ?? nuevoTraceId(),
    parentSpanId: padre?.spanId,
    spanId: nuevoSpanId(),
  };
}

/** Línea EMF (Embedded Metric Format). metricas: { Nombre: { valor, unidad } | número }. */
export function formatoEmf(metricas, dimensiones = {}, propiedades = {}, ahora = Date.now()) {
  const nombres = Object.keys(metricas);
  const llavesDim = Object.keys(dimensiones);
  const salida = {
    _aws: {
      Timestamp: ahora,
      CloudWatchMetrics: [{
        Namespace: NAMESPACE,
        Dimensions: llavesDim.length ? [llavesDim] : [[]],
        Metrics: nombres.map((n) => ({ Name: n, Unit: metricas[n]?.unidad ?? "Count" })),
      }],
    },
    ...propiedades,
    ...dimensiones,
  };
  for (const n of nombres) salida[n] = typeof metricas[n] === "number" ? metricas[n] : metricas[n].valor;
  return salida;
}

const METRICAS_ACTIVAS = () => process.env.METRICAS_NEGOCIO !== "false";

/** Emite una o varias métricas de negocio. metrica("ReservasCreadas") suma 1. */
export function metrica(nombre, valor = 1, unidad = "Count", dimensiones = {}) {
  if (!METRICAS_ACTIVAS()) return;
  const ctx = contextoActual();
  console.log(JSON.stringify(formatoEmf({ [nombre]: { valor, unidad } }, dimensiones, ctx?.correlationId ? { correlationId: ctx.correlationId } : {})));
}

/** Registro de un span: una línea JSON por invocación. */
export function lineaSpan(ctx, { duracionMs, estado, error, frio }) {
  return {
    nivel: estado === "OK" ? "INFO" : "ERROR",
    mensaje: "span",
    tipo: "span",
    ts: new Date().toISOString(),
    servicio: ctx.servicio,
    dominio: ctx.dominio,
    trace_id: ctx.traceId,
    span_id: ctx.spanId,
    ...(ctx.parentSpanId ? { parent_span_id: ctx.parentSpanId } : {}),
    ...(ctx.correlationId ? { correlationId: ctx.correlationId } : {}),
    duracion_ms: Math.round(duracionMs * 10) / 10,
    estado,
    ...(frio ? { arranque_frio: true } : {}),
    ...(error ? { error: error.name, detalle: String(error.message).slice(0, 300) } : {}),
  };
}

/**
 * Envuelve un handler de Lambda: abre el contexto de correlación, registra el span y relanza
 * el error original (Step Functions necesita el nombre del error para Retry y Catch).
 * Una respuesta HTTP 5xx cuenta como error del span aunque no lance excepción.
 */
export function instrumentar(servicio, manejador, { dominio = "general" } = {}) {
  let frio = true;
  return async function instrumentado(evento, contextoLambda) {
    const ctx = crearContexto({ servicio, dominio }, evento);
    const eraFrio = frio;
    frio = false;
    const t0 = performance.now();
    let estado = "OK";
    let fallo;
    return almacen.run(ctx, async () => {
      try {
        const r = await manejador(evento, contextoLambda);
        if (typeof r?.statusCode === "number" && r.statusCode >= 500) estado = `HTTP_${r.statusCode}`;
        return r;
      } catch (e) {
        estado = "EXCEPCION";
        fallo = e;
        throw e;
      } finally {
        console.log(JSON.stringify(lineaSpan(ctx, { duracionMs: performance.now() - t0, estado, error: fallo, frio: eraFrio })));
      }
    });
  };
}

/** Ejecuta fn dentro de un contexto nuevo (pruebas y procesos fuera de Lambda). */
export const conContexto = (ctx, fn) => almacen.run(ctx, fn);
