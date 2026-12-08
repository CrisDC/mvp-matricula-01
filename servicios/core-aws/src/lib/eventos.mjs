// Contratos CloudEvents 1.0 (D04). Cada evento viaja en el campo "detail" de
// EventBridge; detail-type es el nombre corto (ReservaCreada, PagoConfirmado...).
import { randomUUID, randomBytes } from "node:crypto";
import { PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { eventBridge, env } from "./aws.mjs";

export const FUENTE_MATRICULA = "nexo.matricula";
export const FUENTE_LMS = "nexo.lms";
export const FUENTE_PAGOS = "nexo.pagos";

const DOMINIO_POR_FUENTE = {
  [FUENTE_MATRICULA]: "matricula",
  [FUENTE_LMS]: "lms",
  [FUENTE_PAGOS]: "pagos",
};

/** W3C traceparent nuevo, o el recibido si viene uno válido (D12). */
export function traceparent(recibido) {
  if (recibido && /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/.test(recibido)) return recibido;
  return `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
}

export function crearCloudEvent(nombre, data, { correlationId, fuente = FUENTE_MATRICULA, componente, trace } = {}) {
  if (!correlationId) throw new Error(`El evento ${nombre} necesita correlationId`);
  const dominio = DOMINIO_POR_FUENTE[fuente] ?? "matricula";
  return {
    specversion: "1.0",
    id: randomUUID(),
    source: `/nexoglobal/${dominio}/${componente ?? "core-aws"}`,
    type: `pe.nexoglobal.${dominio}.${nombre}.v1`,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    dataschema: `contratos/${nombre}.v1.schema.json`,
    correlationid: correlationId,
    traceparent: traceparent(trace),
    data,
  };
}

/** Nombre corto a partir del type: pe.nexoglobal.pagos.PagoConfirmado.v1 -> PagoConfirmado */
export function nombreCorto(type) {
  const partes = String(type || "").split(".");
  return partes.length >= 2 ? partes[partes.length - 2] : type;
}

/** Publica uno o más CloudEvents en el bus de EventBridge. */
export async function publicarCloudEvents(cloudEvents, fuente = FUENTE_MATRICULA) {
  const entradas = cloudEvents.map((ce) => ({
    EventBusName: env.bus,
    Source: fuente,
    DetailType: nombreCorto(ce.type),
    Detail: JSON.stringify(ce),
  }));
  for (let i = 0; i < entradas.length; i += 10) {
    const r = await eventBridge.send(new PutEventsCommand({ Entries: entradas.slice(i, i + 10) }));
    if (r.FailedEntryCount) {
      const err = new Error(`EventBridge rechazó ${r.FailedEntryCount} evento(s): ${JSON.stringify(r.Entries)}`);
      err.name = "ErrorTransitorio";
      throw err;
    }
  }
  return cloudEvents;
}

export async function publicar(nombre, data, opciones = {}) {
  const ce = crearCloudEvent(nombre, data, opciones);
  await publicarCloudEvents([ce], opciones.fuente ?? FUENTE_MATRICULA);
  return ce;
}

/** Valida la envoltura mínima de un CloudEvent 1.0 recibido de otra nube. */
export function validarCloudEvent(ce) {
  const faltan = ["specversion", "id", "source", "type", "correlationid", "data"].filter((k) => ce?.[k] === undefined || ce?.[k] === "");
  if (faltan.length) return `Faltan campos del CloudEvent: ${faltan.join(", ")}`;
  if (ce.specversion !== "1.0") return "specversion debe ser 1.0";
  if (!/^pe\.nexoglobal\.[a-z]+\.[A-Za-z]+\.v\d+$/.test(ce.type)) return `type inválido: ${ce.type}`;
  return null;
}
