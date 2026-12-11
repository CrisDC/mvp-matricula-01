// Pruebas del módulo de observabilidad (sin SDK de AWS: se ejecutan con node --test directamente).
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.NAMESPACE_METRICAS = "NexoGlobal/Matricula";
const obs = await import("../src/lib/observabilidad.mjs");
const { log } = await import("../src/lib/util.mjs");

function capturar(fn) {
  const lineas = [];
  const original = console.log;
  console.log = (l) => lineas.push(l);
  return Promise.resolve().then(fn).finally(() => { console.log = original; }).then((r) => ({ r, lineas: lineas.map((l) => JSON.parse(l)) }));
}

const TP = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

test("extrae la correlación de API Gateway, EventBridge, SQS y entrada directa", () => {
  assert.deepEqual(
    obs.extraerCorrelacion({ routeKey: "POST /movil/matriculas", headers: { "X-Correlation-Id": "c-1", TraceParent: TP } }),
    { correlationId: "c-1", traceparent: TP });
  assert.equal(obs.extraerCorrelacion({ routeKey: "GET /movil/matriculas/{correlationId}", headers: {}, pathParameters: { correlationId: "c-2" } }).correlationId, "c-2");
  assert.deepEqual(obs.extraerCorrelacion({ "detail-type": "PagoConfirmado", detail: { correlationid: "c-3", traceparent: TP } }), { correlationId: "c-3", traceparent: TP });
  assert.equal(obs.extraerCorrelacion({ Records: [{ body: JSON.stringify({ correlationid: "c-4" }) }] }).correlationId, "c-4");
  assert.deepEqual(obs.extraerCorrelacion({ correlationId: "c-5", traceparent: TP }), { correlationId: "c-5", traceparent: TP });
  assert.deepEqual(obs.extraerCorrelacion(undefined), {});
  assert.deepEqual(obs.extraerCorrelacion({ Records: [{ body: "no es json" }] }), { correlationId: undefined, traceparent: undefined });
});

test("traceparent: se reconoce uno válido y se rechaza uno inválido", () => {
  assert.deepEqual(obs.leerTraceparent(TP), { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331" });
  assert.equal(obs.leerTraceparent("00-xyz"), null);
  assert.equal(obs.leerTraceparent(undefined), null);
});

test("instrumentar hereda el trace_id, crea un span propio y lo registra", async () => {
  const h = obs.instrumentar("consulta-oferta", async () => { log("INFO", "dentro"); return { statusCode: 200 }; }, { dominio: "oferta-cupos" });
  const { r, lineas } = await capturar(() => h({ routeKey: "GET /movil/oferta", headers: { "x-correlation-id": "c-9", traceparent: TP } }));
  assert.equal(r.statusCode, 200);
  const [interno, span] = lineas;
  assert.equal(interno.correlationId, "c-9");
  assert.equal(interno.trace_id, "0af7651916cd43dd8448eb211c80319c");
  assert.equal(interno.servicio, "consulta-oferta");
  assert.equal(span.tipo, "span");
  assert.equal(span.estado, "OK");
  assert.equal(span.trace_id, interno.trace_id);
  assert.equal(span.parent_span_id, "b7ad6b7169203331");
  assert.equal(span.span_id, interno.span_id);
  assert.notEqual(span.span_id, span.parent_span_id);
  assert.equal(span.dominio, "oferta-cupos");
  assert.equal(span.arranque_frio, true);
  assert.ok(span.duracion_ms >= 0);
});

test("el arranque en frío solo se marca en la primera invocación", async () => {
  const h = obs.instrumentar("x", async () => ({}));
  const a = await capturar(() => h({}));
  const b = await capturar(() => h({}));
  assert.equal(a.lineas.at(-1).arranque_frio, true);
  assert.equal(b.lineas.at(-1).arranque_frio, undefined);
});

test("un error se relanza intacto (Step Functions usa su nombre) y el span queda en EXCEPCION", async () => {
  const falla = Object.assign(new Error("sin cupos"), { name: "SinCupo" });
  const h = obs.instrumentar("reserva-command", async () => { throw falla; }, { dominio: "reservas" });
  let capturado;
  const { lineas } = await capturar(async () => { try { await h({ correlationId: "c-7" }); } catch (e) { capturado = e; } });
  assert.equal(capturado, falla);
  const span = lineas.at(-1);
  assert.equal(span.estado, "EXCEPCION");
  assert.equal(span.error, "SinCupo");
  assert.equal(span.nivel, "ERROR");
  assert.equal(span.correlationId, "c-7");
});

test("una respuesta HTTP 5xx cuenta como error del span", async () => {
  const h = obs.instrumentar("x", async () => ({ statusCode: 503 }));
  const { lineas } = await capturar(() => h({}));
  assert.equal(lineas.at(-1).estado, "HTTP_503");
});

test("log fuera de una invocación no agrega contexto; con campos explícitos prevalecen", async () => {
  const { lineas } = await capturar(() => log("INFO", "suelto", { correlationId: "x" }));
  assert.equal(lineas[0].trace_id, undefined);
  assert.equal(lineas[0].correlationId, "x");
  const h = obs.instrumentar("s", async () => log("INFO", "con campo", { correlationId: "explicito" }));
  const r = await capturar(() => h({ correlationId: "del-evento" }));
  assert.equal(r.lineas[0].correlationId, "explicito");
});

test("formato EMF válido para CloudWatch", () => {
  const e = obs.formatoEmf({ ReservasCreadas: { valor: 1 }, DuracionSeg: { valor: 42.5, unidad: "Seconds" } }, { Dominio: "reservas" }, { correlationId: "c-1" }, 1700000000000);
  assert.deepEqual(e._aws.CloudWatchMetrics[0].Dimensions, [["Dominio"]]);
  assert.deepEqual(e._aws.CloudWatchMetrics[0].Metrics, [{ Name: "ReservasCreadas", Unit: "Count" }, { Name: "DuracionSeg", Unit: "Seconds" }]);
  assert.equal(e.ReservasCreadas, 1);
  assert.equal(e.DuracionSeg, 42.5);
  assert.equal(e.Dominio, "reservas");
  assert.equal(e._aws.Timestamp, 1700000000000);
  assert.deepEqual(obs.formatoEmf({ A: 1 })._aws.CloudWatchMetrics[0].Dimensions, [[]]);
});

test("metrica() emite una línea EMF y se apaga con METRICAS_NEGOCIO=false", async () => {
  const a = await capturar(() => obs.metrica("ReservasCreadas"));
  assert.equal(a.lineas[0].ReservasCreadas, 1);
  process.env.METRICAS_NEGOCIO = "false";
  const b = await capturar(() => obs.metrica("ReservasCreadas"));
  delete process.env.METRICAS_NEGOCIO;
  assert.equal(b.lineas.length, 0);
});

test("traceparentSaliente propaga el trace con el span actual como padre", async () => {
  const h = obs.instrumentar("s", async () => obs.traceparentSaliente());
  const { r, lineas } = await capturar(() => h({ traceparent: TP }));
  assert.match(r, /^00-0af7651916cd43dd8448eb211c80319c-[0-9a-f]{16}-01$/);
  assert.equal(r.split("-")[2], lineas.at(-1).span_id);
  assert.equal(obs.traceparentSaliente(), undefined);
});
