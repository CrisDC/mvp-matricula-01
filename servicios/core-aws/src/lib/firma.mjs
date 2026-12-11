// Firma HMAC-SHA256 de los eventos entrantes (I6-RNF2 / I9-RNF2, D11).
// Cabecera:  x-signature: t=<segundos epoch>,v1=<hex(HMAC-SHA256(secreto, t + "." + cuerpo))>
// La marca de tiempo evita que un cuerpo capturado se reenvíe más tarde (tolerancia de 5 min).
import { createHmac, timingSafeEqual } from "node:crypto";

export const TOLERANCIA_SEG = 300;

export function firmar(secreto, cuerpo, t = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac("sha256", secreto).update(`${t}.${cuerpo}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

/** @returns {{ ok: boolean, motivo?: string }} */
export function verificarFirma(secreto, cuerpo, cabecera, { toleranciaSeg = TOLERANCIA_SEG, ahora = Date.now() } = {}) {
  if (!cabecera) return { ok: false, motivo: "FIRMA_AUSENTE" };
  const partes = Object.fromEntries(String(cabecera).split(",").map((p) => p.trim().split("=")).filter((p) => p.length === 2));
  const t = Number(partes.t);
  if (!Number.isInteger(t) || !/^[0-9a-f]{64}$/.test(partes.v1 || "")) return { ok: false, motivo: "FIRMA_MAL_FORMADA" };
  if (Math.abs(ahora / 1000 - t) > toleranciaSeg) return { ok: false, motivo: "FIRMA_VENCIDA" };
  const esperada = createHmac("sha256", secreto).update(`${t}.${cuerpo}`).digest();
  const recibida = Buffer.from(partes.v1, "hex");
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida)
    ? { ok: true }
    : { ok: false, motivo: "FIRMA_INVALIDA" };
}
