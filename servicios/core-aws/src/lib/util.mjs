// Utilidades HTTP, errores de negocio y logs estructurados.

/** Error con nombre propio: Step Functions lo usa como errorType en Retry/Catch. */
export class ErrorNombrado extends Error {
  constructor(nombre, mensaje, detalle) {
    super(mensaje);
    this.name = nombre;
    if (detalle !== undefined) this.detalle = detalle;
  }
}

export function log(nivel, mensaje, campos = {}) {
  console.log(JSON.stringify({ nivel, mensaje, ts: new Date().toISOString(), ...campos }));
}

/** Respuesta para API Gateway HTTP API (payload 2.0). */
export function respuesta(status, cuerpo, cabeceras = {}) {
  return {
    statusCode: status,
    headers: { "content-type": "application/json; charset=utf-8", ...cabeceras },
    body: JSON.stringify(cuerpo),
  };
}

export function leerCuerpo(evento) {
  if (!evento?.body) return {};
  const texto = evento.isBase64Encoded ? Buffer.from(evento.body, "base64").toString("utf8") : evento.body;
  try {
    return JSON.parse(texto);
  } catch {
    throw new ErrorNombrado("CuerpoInvalido", "El cuerpo no es JSON válido");
  }
}

export function cabecera(evento, nombre) {
  const h = evento?.headers || {};
  return h[nombre] ?? h[nombre.toLowerCase()];
}

/** fetch con timeout; los errores de red o timeout se marcan como transitorios. */
export async function fetchConTimeout(url, opciones = {}, ms = 3000) {
  try {
    return await fetch(url, { ...opciones, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    throw new ErrorNombrado(timeout ? "Timeout" : "ErrorTransitorio", `${timeout ? "Timeout" : "Error de red"} llamando a ${url}: ${e.message}`);
  }
}

export const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
export const ahoraIso = () => new Date().toISOString();
