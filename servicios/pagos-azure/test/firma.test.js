// La firma del Puente debe coincidir byte a byte con la que verifica AWS.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { firmar } = require("../src/lib/firma");

test("firma con el formato t=<epoch>,v1=<hex HMAC-SHA256 de t.cuerpo>", () => {
  const cuerpo = JSON.stringify({ id: "e-1", type: "pe.nexoglobal.pagos.PagoConfirmado.v1" });
  const esperado = createHmac("sha256", "llave").update(`1700000000.${cuerpo}`).digest("hex");
  assert.equal(firmar("llave", cuerpo, 1700000000), `t=1700000000,v1=${esperado}`);
});

test("cambiar un byte del cuerpo cambia la firma", () => {
  assert.notEqual(firmar("llave", '{"a":1}', 10), firmar("llave", '{"a":2}', 10));
});
