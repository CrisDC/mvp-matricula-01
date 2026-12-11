// Pruebas unitarias de la lógica crítica con el SDK simulado (aws-sdk-client-mock).
// Ejecutar: npm install && npm test
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mockClient } from "aws-sdk-client-mock";
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand, TransactWriteCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { SFNClient, SendTaskSuccessCommand } from "@aws-sdk/client-sfn";
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";

Object.assign(process.env, {
  TABLA_CUPOS: "cupos", TABLA_RESERVAS: "reservas", TABLA_VISTA_OFERTA: "vista", TABLA_IDEMPOTENCIA: "idem",
  TABLA_TRAZABILIDAD: "traza", TABLA_ESTADO_CIRCUITO: "circuito", TABLA_MOCKS: "mocks", BUS_EVENTOS: "bus",
  SAGA_ARN: "arn:aws:states:us-east-1:111111111111:stateMachine:saga", PAGOS_URL: "https://pagos.test",
  SECRETO_PAGOS_ARN: "sec-pagos", SECRETO_EVENTOS_ARN: "sec-eventos", AWS_REGION: "us-east-1",
});

const ddb = mockClient(DynamoDBDocumentClient);
const eb = mockClient(EventBridgeClient);
const sfn = mockClient(SFNClient);
const sm = mockClient(SecretsManagerClient);

const { reservaCommand, confirmarPago } = await import("../src/handlers/matricula.mjs");
const { conCircuito } = await import("../src/lib/circuito.mjs");
const { recibirEvento } = await import("../src/handlers/integracion.mjs");

const eventosPublicados = () => eb.commandCalls(PutEventsCommand).flatMap((c) => c.args[0].input.Entries.map((e) => e.DetailType));

beforeEach(() => {
  ddb.reset(); eb.reset(); sfn.reset(); sm.reset();
  eb.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [] });
  sm.on(GetSecretValueCommand).resolves({ SecretString: "llave-secreta" });
  globalThis.fetch = async () => new Response(JSON.stringify({ devolucionId: "DEV-1" }), { status: 200 });
});

function cancelada(codigos) {
  const e = new Error("cancelada");
  e.name = "TransactionCanceledException";
  e.CancellationReasons = codigos.map((Code) => ({ Code }));
  return e;
}

test("ReservarCupo descuenta con escritura condicional y publica ReservaCreada", async () => {
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(GetCommand).resolves({ Item: { curso: "Arquitectura", precio: 840, cuposDisponibles: 1 } });
  const r = await reservaCommand({ accion: "reservar", correlationId: "c-1", codigoEstudiante: "20231001", seccionId: "ISW-301-B" });
  assert.equal(r.reservaId, "c-1");
  const tx = ddb.commandCalls(TransactWriteCommand)[0].args[0].input.TransactItems;
  assert.match(tx[0].Update.ConditionExpression, /cuposDisponibles > :cero/);
  assert.deepEqual(eventosPublicados(), ["ReservaCreada"]);
});

test("El último cupo nunca queda negativo: sin cupo lanza SinCupo", async () => {
  ddb.on(TransactWriteCommand).rejects(cancelada(["ConditionalCheckFailed", "None", "None"]));
  await assert.rejects(
    reservaCommand({ accion: "reservar", correlationId: "c-2", codigoEstudiante: "20231001", seccionId: "MAT-150-A" }),
    (e) => e.name === "SinCupo",
  );
  assert.deepEqual(eventosPublicados(), []);
});

test("Un estudiante no puede reservar dos veces la misma sección", async () => {
  ddb.on(TransactWriteCommand).rejects(cancelada(["None", "None", "ConditionalCheckFailed"]));
  await assert.rejects(
    reservaCommand({ accion: "reservar", correlationId: "c-3", codigoEstudiante: "20231001", seccionId: "BDD-201-A" }),
    (e) => e.name === "ReservaDuplicada",
  );
});

const pagoConfirmado = (id = "ev-1", pagoId = "PAG-1") => ({
  "detail-type": "PagoConfirmado",
  detail: { id, correlationid: "c-9", traceparent: "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01",
    data: { reservaId: "c-9", pagoId, boletaId: "BOL-1", monto: 840, moneda: "PEN" } },
});

test("PagoConfirmado reanuda la SAGA con SendTaskSuccess", async () => {
  ddb.on(PutCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(GetCommand).resolves({ Item: { pk: "c-9", estado: "RESERVADA", taskToken: "tok" } });
  sfn.on(SendTaskSuccessCommand).resolves({});
  const r = await confirmarPago(pagoConfirmado());
  assert.equal(r.duplicado, false);
  assert.equal(sfn.commandCalls(SendTaskSuccessCommand).length, 1);
});

test("El mismo evento de pago dos veces no genera otra matrícula (I6-RNF1)", async () => {
  const yaProcesado = new Error("existe"); yaProcesado.name = "ConditionalCheckFailedException";
  ddb.on(PutCommand, { TableName: "idem" }).rejects(yaProcesado);
  const r = await confirmarPago(pagoConfirmado());
  assert.equal(r.duplicado, true);
  assert.equal(sfn.commandCalls(SendTaskSuccessCommand).length, 0);
  assert.deepEqual(eventosPublicados(), ["EventoDuplicadoIgnorado"]);
});

test("Un segundo pago distinto para la misma reserva se devuelve", async () => {
  const llamadas = [];
  globalThis.fetch = async (url, op) => { llamadas.push({ url, op }); return new Response("{}", { status: 200 }); };
  const ccf = new Error("x"); ccf.name = "ConditionalCheckFailedException";
  ddb.on(PutCommand).resolves({});
  ddb.on(UpdateCommand, { TableName: "reservas" }).rejects(ccf);
  ddb.on(UpdateCommand, { TableName: "idem" }).resolves({});
  ddb.on(GetCommand).resolves({ Item: { pk: "c-9", estado: "PAGADA", pagoId: "PAG-1" } });
  const r = await confirmarPago(pagoConfirmado("ev-2", "PAG-2"));
  assert.equal(r.resultado.motivo, "PAGO_DUPLICADO");
  assert.equal(llamadas.length, 1);
  assert.match(llamadas[0].url, /\/api\/devoluciones$/);
  assert.equal(llamadas[0].op.headers["idempotency-key"], "dev-PAG-2");
  assert.equal(sfn.commandCalls(SendTaskSuccessCommand).length, 0);
});

test("El circuit breaker abre tras 5 fallas y luego responde sin llamar", async () => {
  let estado = { nombre: "sa", estado: "CERRADO", fallas: 0 };
  ddb.on(GetCommand, { TableName: "circuito" }).callsFake(() => ({ Item: { ...estado } }));
  ddb.on(UpdateCommand, { TableName: "circuito" }).callsFake((input) => {
    const v = input.ExpressionAttributeValues;
    if (input.UpdateExpression.includes("fallas = if_not_exists")) estado = { ...estado, fallas: estado.fallas + 1 };
    else if (v[":a"] === "ABIERTO" && !input.ConditionExpression) estado = { ...estado, estado: "ABIERTO", abiertoEn: v[":t"] };
    else if (v[":c"] === "CERRADO") estado = { ...estado, estado: "CERRADO", fallas: 0 };
    return { Attributes: { ...estado } };
  });
  let llamadas = 0;
  const falla = async () => { llamadas++; const e = new Error("timeout"); e.name = "Timeout"; throw e; };
  for (let i = 0; i < 5; i++) await assert.rejects(conCircuito("sa", falla), (e) => e.name === "Timeout");
  assert.equal(estado.estado, "ABIERTO");
  await assert.rejects(conCircuito("sa", falla), (e) => e.name === "CircuitoAbierto");
  assert.equal(llamadas, 5);
});

test("La API de eventos entrantes rechaza credenciales inválidas y acepta CloudEvents de Pagos", async () => {
  const ce = { specversion: "1.0", id: "e1", source: "/nexoglobal/pagos/outbox", type: "pe.nexoglobal.pagos.PagoConfirmado.v1", correlationid: "c-1", data: {} };
  const malo = await recibirEvento({ headers: { "x-api-key": "otra" }, body: JSON.stringify(ce) });
  assert.equal(malo.statusCode, 401);
  const bueno = await recibirEvento({ headers: { "x-api-key": "llave-secreta" }, body: JSON.stringify(ce) });
  assert.equal(bueno.statusCode, 202);
  const entrada = eb.commandCalls(PutEventsCommand)[0].args[0].input.Entries[0];
  assert.equal(entrada.Source, "nexo.pagos");
  assert.equal(entrada.DetailType, "PagoConfirmado");
  const ajeno = await recibirEvento({ headers: { "x-api-key": "llave-secreta" }, body: JSON.stringify({ ...ce, type: "pe.nexoglobal.matricula.MatriculaConfirmada.v1" }) });
  assert.equal(ajeno.statusCode, 403);
});

test("La API de eventos entrantes acepta la firma HMAC y rechaza cuerpos alterados o firmas vencidas", async () => {
  const { firmar } = await import("../src/lib/firma.mjs");
  const ce = { specversion: "1.0", id: "e2", source: "/nexoglobal/pagos/outbox", type: "pe.nexoglobal.pagos.PagoConfirmado.v1", correlationid: "c-2", data: {} };
  const cuerpo = JSON.stringify(ce);
  const ok = await recibirEvento({ headers: { "x-signature": firmar("llave-secreta", cuerpo) }, body: cuerpo });
  assert.equal(ok.statusCode, 202);
  const alterado = await recibirEvento({ headers: { "x-signature": firmar("llave-secreta", cuerpo) }, body: cuerpo.replace("c-2", "c-3") });
  assert.equal(alterado.statusCode, 401);
  const vieja = await recibirEvento({ headers: { "x-signature": firmar("llave-secreta", cuerpo, Math.floor(Date.now() / 1000) - 3600) }, body: cuerpo });
  assert.equal(vieja.statusCode, 401);
  const otraLlave = await recibirEvento({ headers: { "x-signature": firmar("otra", cuerpo) }, body: cuerpo });
  assert.equal(otraLlave.statusCode, 401);
});
