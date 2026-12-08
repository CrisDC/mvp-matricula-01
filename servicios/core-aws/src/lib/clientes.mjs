// Clientes hacia otros contenedores: Adaptador del Sistema Académico (Lambda) y
// Pagos Digitales en Azure (HTTPS + llave de función guardada en Secrets Manager).
import { InvokeCommand } from "@aws-sdk/client-lambda";
import { lambda, env, leerSecreto } from "./aws.mjs";
import { ErrorNombrado, fetchConTimeout, log } from "./util.mjs";

/** Invoca al Adaptador anticorrupción y convierte su respuesta de error en excepción. */
export async function sistemaAcademico(operacion, datos) {
  const r = await lambda.send(new InvokeCommand({
    FunctionName: env.adaptadorFn,
    Payload: Buffer.from(JSON.stringify({ operacion, ...datos })),
  }));
  const cuerpo = JSON.parse(Buffer.from(r.Payload).toString("utf8") || "{}");
  if (r.FunctionError) throw new ErrorNombrado("ErrorTransitorio", `Adaptador falló: ${cuerpo.errorMessage}`);
  if (!cuerpo.ok) throw new ErrorNombrado(cuerpo.error, cuerpo.mensaje, cuerpo.detalle);
  return cuerpo;
}

/** Llama a la API de Pagos Digitales (Azure). Idempotency-Key evita boletas o devoluciones dobles. */
export async function pagos(ruta, cuerpo, { idempotencyKey, correlationId, traceparent }) {
  const llave = await leerSecreto(env.secretoPagosArn);
  const resp = await fetchConTimeout(`${env.pagosUrl}${ruta}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-functions-key": llave,
      "idempotency-key": idempotencyKey,
      "x-correlation-id": correlationId,
      ...(traceparent ? { traceparent } : {}),
    },
    body: JSON.stringify(cuerpo),
  }, 8000);
  const texto = await resp.text();
  let json = {};
  try { json = texto ? JSON.parse(texto) : {}; } catch { json = { texto }; }
  log("INFO", "Respuesta de Pagos Digitales", { ruta, status: resp.status, correlationId });
  if (resp.status >= 500 || resp.status === 429) throw new ErrorNombrado("ErrorTransitorio", `Pagos respondió ${resp.status}`, json);
  if (!resp.ok) throw new ErrorNombrado("PagosRechazo", `Pagos respondió ${resp.status}: ${json.mensaje ?? texto}`, json);
  return json;
}
