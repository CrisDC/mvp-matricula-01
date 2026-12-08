// Outbox transaccional contra Azurite (emulador de Azure Storage).
// Local:  npx azurite-table --tablePort 10002 &   y luego   npm test
// CI:     Azurite corre como contenedor de servicio (.github/workflows/ci.yml).
process.env.AzureWebJobsStorage ||= "UseDevelopmentStorage=true";
process.env.TABLA_PAGOS = `pagostest${Date.now()}`;

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { tabla, leer, crearCloudEvent, filaOutbox, idBoleta } = require("../src/lib/comun");

const ce = (nombre, data = {}) => crearCloudEvent(nombre, data, { correlationId: "c-test", componente: "test" });

async function pendientes(t, pk) {
  const filas = [];
  for await (const f of t.listEntities({ queryOptions: { filter: `PartitionKey eq '${pk}' and tipo eq 'OUTBOX' and estado eq 'PENDIENTE'` } })) filas.push(f);
  return filas;
}

test("La misma reserva produce siempre la misma boleta (idempotencia)", () => {
  assert.equal(idBoleta("reserva-1"), idBoleta("reserva-1"));
  assert.notEqual(idBoleta("reserva-1"), idBoleta("reserva-2"));
});

test("Boleta y evento BoletaGenerada se guardan en una sola transacción", async () => {
  const t = await tabla();
  const id = idBoleta(`r-${Date.now()}`);
  await t.submitTransaction([
    ["create", { partitionKey: id, rowKey: "BOLETA", tipo: "BOLETA", estado: "PENDIENTE", monto: 840 }],
    ["create", filaOutbox(id, ce("BoletaGenerada", { boletaId: id }))],
  ]);
  assert.equal((await leer(id, "BOLETA")).estado, "PENDIENTE");
  assert.equal((await pendientes(t, id)).length, 1);

  // Crear la misma boleta otra vez falla con 409 y no deja un segundo evento.
  await assert.rejects(
    t.submitTransaction([
      ["create", { partitionKey: id, rowKey: "BOLETA", tipo: "BOLETA" }],
      ["create", filaOutbox(id, ce("BoletaGenerada"))],
    ]),
    (e) => e.statusCode === 409,
  );
  assert.equal((await pendientes(t, id)).length, 1);
});

test("Dos pagos concurrentes de la misma boleta: solo uno cobra (ETag)", async () => {
  const t = await tabla();
  const id = idBoleta(`r2-${Date.now()}`);
  await t.createEntity({ partitionKey: id, rowKey: "BOLETA", tipo: "BOLETA", estado: "PENDIENTE", monto: 840 });
  const leida = await leer(id, "BOLETA"); // ambos clics leen la misma versión

  const pagar = (pagoId) => t.submitTransaction([
    ["update", { partitionKey: id, rowKey: "BOLETA", estado: "PAGADA", pagoId }, "Merge", { etag: leida.etag }],
    ["create", { partitionKey: id, rowKey: `PAGO-${pagoId}`, tipo: "PAGO", estado: "CONFIRMADO" }],
    ["create", filaOutbox(id, ce("PagoConfirmado", { pagoId }))],
  ]);
  await pagar("PAG-1");
  await assert.rejects(pagar("PAG-2"), (e) => e.statusCode === 412);

  assert.equal((await leer(id, "BOLETA")).pagoId, "PAG-1");
  assert.equal(await leer(id, "PAGO-PAG-2"), null, "el segundo pago no quedó a medias");
  assert.equal((await pendientes(t, id)).length, 1, "un solo PagoConfirmado en el Outbox");
});

test("Los CloudEvents del dominio Pagos cumplen el contrato", () => {
  const e = ce("PagoConfirmado", { pagoId: "P" });
  assert.equal(e.specversion, "1.0");
  assert.match(e.type, /^pe\.nexoglobal\.pagos\.PagoConfirmado\.v1$/);
  assert.match(e.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  assert.equal(e.correlationid, "c-test");
});
