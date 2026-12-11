// Consistencia entre Terraform (locals.tf) y src/entradas.mjs, leyendo ambos como texto
// (no importa los handlers, así que no requiere el SDK de AWS).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const locals = readFileSync(new URL("../../../infra/modulos/aws/locals.tf", import.meta.url), "utf8");
const entradas = readFileSync(new URL("../src/entradas.mjs", import.meta.url), "utf8");

const enTerraform = [...locals.matchAll(/^\s*"([a-z0-9-]+)"\s*=\s*\{ handler = "entradas\.([A-Za-z]+)"/gm)].map((m) => ({ clave: m[1], nombre: m[2] }));
const exportadas = new Map([...entradas.matchAll(/export const ([A-Za-z]+) = instrumentar\("([a-z0-9-]+)"/g)].map((m) => [m[1], m[2]]));

test("Terraform no conserva handlers sin instrumentar", () => {
  assert.doesNotMatch(locals, /handler = "handlers\//);
  assert.ok(enTerraform.length >= 24, `funciones encontradas: ${enTerraform.length}`);
});

test("cada función de Terraform tiene su entrada instrumentada con la misma clave", () => {
  for (const { clave, nombre } of enTerraform) {
    assert.ok(exportadas.has(nombre), `falta export ${nombre} en entradas.mjs`);
    assert.equal(exportadas.get(nombre), clave, `${nombre} se instrumenta con otro nombre de servicio`);
  }
});

test("entradas.mjs no exporta funciones que Terraform no use", () => {
  const usados = new Set(enTerraform.map((e) => e.nombre));
  for (const nombre of exportadas.keys()) assert.ok(usados.has(nombre), `${nombre} sin función en Terraform`);
});
