// Utilidades compartidas por las pantallas de la consola v2.
import { apiDemo, pagarDemo } from "./demo.js";

export const CFG = window.CONFIG || {};
export const DEMO = new URLSearchParams(location.search).has("demo") || !CFG.apiUrl;

// ------------------------------------------------------------------ utilidades
export const $ = (sel, raiz = document) => raiz.querySelector(sel);
export const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const hora = (iso) => (iso ? new Date(iso).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }) : "—");
export const soles = (n) => `S/ ${Number(n || 0).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const duracion = (seg) => {
  if (seg == null || Number.isNaN(seg)) return "—";
  const s = Math.round(seg);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
};
export const haceCuanto = (iso) => {
  if (!iso) return "—";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `hace ${s} s` : `hace ${Math.floor(s / 60)} min`;
};

export function toast(texto, tipo = "") {
  const t = document.createElement("div");
  t.className = `toast ${tipo}`;
  t.textContent = texto;
  document.body.append(t);
  setTimeout(() => t.remove(), 4200);
}

// Nube de cada evento CloudEvents para los chips.
export const NUBE_EVENTO = {
  BoletaGenerada: "Azure", PagoConfirmado: "Azure", PagoRechazado: "Azure", DevolucionRealizada: "Azure",
};
export const chipNube = (nube) => `<span class="chip ${String(nube).toLowerCase()}">${esc(nube)}</span>`;

// ------------------------------------------------------------------------ APIs
export async function api(metodo, ruta, cuerpo, cabeceras = {}) {
  if (DEMO) return apiDemo(metodo, ruta, cuerpo, cabeceras);
  try {
    const r = await fetch(`${CFG.apiUrl}${ruta}`, {
      method: metodo,
      headers: { "content-type": "application/json", ...cabeceras },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
    const datos = await r.json().catch(() => ({}));
    return { status: r.status, datos };
  } catch (e) {
    return { status: 0, datos: { mensaje: `Sin conexión con el API: ${e.message}` } };
  }
}

/** Pasarela bancaria simulada en Azure Functions (otro origen: requiere CORS). */
export async function pagarBoleta(boletaId, cuerpo) {
  if (DEMO) return pagarDemo(boletaId, cuerpo);
  try {
    const r = await fetch(`${CFG.pasarelaUrl}/boletas/${encodeURIComponent(boletaId)}/pagar`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo),
    });
    return { status: r.status, datos: await r.json().catch(() => ({})) };
  } catch (e) {
    return { status: 0, datos: { mensaje: `La pasarela no respondió: ${e.message}` } };
  }
}

