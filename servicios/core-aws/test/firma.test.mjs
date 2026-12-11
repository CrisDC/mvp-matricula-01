import { test } from "node:test";
import assert from "node:assert/strict";
import { firmar, verificarFirma } from "../src/lib/firma.mjs";

const cuerpo = '{"id":"e-1","type":"pe.nexoglobal.pagos.PagoConfirmado.v1"}';
const t0 = 1_700_000_000;
const ahora = t0 * 1000;

test("una firma válida se acepta", () => {
  assert.deepEqual(verificarFirma("llave", cuerpo, firmar("llave", cuerpo, t0), { ahora }), { ok: true });
});

test("un cuerpo alterado se rechaza (FIRMA_INVALIDA)", () => {
  const r = verificarFirma("llave", cuerpo.replace("e-1", "e-2"), firmar("llave", cuerpo, t0), { ahora });
  assert.deepEqual(r, { ok: false, motivo: "FIRMA_INVALIDA" });
});

test("otra llave se rechaza", () => {
  assert.equal(verificarFirma("otra", cuerpo, firmar("llave", cuerpo, t0), { ahora }).motivo, "FIRMA_INVALIDA");
});

test("una firma vieja se rechaza aunque sea correcta (reenvío)", () => {
  const r = verificarFirma("llave", cuerpo, firmar("llave", cuerpo, t0), { ahora: ahora + 301_000 });
  assert.equal(r.motivo, "FIRMA_VENCIDA");
  assert.equal(verificarFirma("llave", cuerpo, firmar("llave", cuerpo, t0), { ahora: ahora + 299_000 }).ok, true);
});

test("cabecera ausente o mal formada", () => {
  assert.equal(verificarFirma("llave", cuerpo, undefined, { ahora }).motivo, "FIRMA_AUSENTE");
  assert.equal(verificarFirma("llave", cuerpo, "basura", { ahora }).motivo, "FIRMA_MAL_FORMADA");
  assert.equal(verificarFirma("llave", cuerpo, "t=abc,v1=00", { ahora }).motivo, "FIRMA_MAL_FORMADA");
});
