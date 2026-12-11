// Firma HMAC-SHA256 de los eventos que el Puente envía a AWS (mismo formato que core-aws/src/lib/firma.mjs).
// x-signature: t=<segundos epoch>,v1=<hex(HMAC-SHA256(secreto, t + "." + cuerpo))>
const { createHmac } = require("node:crypto");

function firmar(secreto, cuerpo, t = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac("sha256", secreto).update(`${t}.${cuerpo}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

module.exports = { firmar };
