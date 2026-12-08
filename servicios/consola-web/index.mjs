// Consola web servida por API Gateway + Lambda (cuando CloudFront no está disponible,
// p. ej. en AWS Academy Learner Lab). Mismo origen que las APIs: no requiere CORS.
//   GET /                      -> 302 a /consola/index.html
//   GET /consola/{archivo}     -> index.html, app.js, styles.css, config.js
import { readFileSync } from "node:fs";

const TIPOS = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8" };
const cache = new Map();

export const handler = async (evento) => {
  if (evento.rawPath === "/") {
    return { statusCode: 302, headers: { location: "/consola/index.html" } };
  }
  const archivo = String(evento.pathParameters?.archivo || "index.html").replace(/[^A-Za-z0-9._-]/g, "");
  const tipo = TIPOS[archivo.split(".").pop()];
  if (!tipo) return { statusCode: 404, body: "No encontrado" };
  try {
    if (!cache.has(archivo)) cache.set(archivo, readFileSync(new URL(`./sitio/${archivo}`, import.meta.url), "utf8"));
    return { statusCode: 200, headers: { "content-type": tipo, "cache-control": "no-store" }, body: cache.get(archivo) };
  } catch {
    return { statusCode: 404, body: "No encontrado" };
  }
};
