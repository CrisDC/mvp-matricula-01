// Consola del MVP: App Móvil Estudiante (simulada), Mesa de Ayuda y Operaciones.
// Solo consume APIs de Canal (restricción del caso); la pasarela es el mock de Azure.
const CFG = window.CONFIG || {};
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hora = (iso) => (iso ? new Date(iso).toLocaleTimeString("es-PE") : "—");

const PASOS = [
  ["MatriculaSolicitada", "Solicitud recibida"],
  ["ReservaCreada", "Cupo reservado"],
  ["BoletaGenerada", "Boleta generada (Azure)"],
  ["PagoConfirmado", "Pago confirmado (Azure → AWS)"],
  ["MatriculaConfirmada", "Matrícula registrada en el Sistema Académico"],
  ["AltaLmsRealizada", "Alta en el LMS"],
];
const TERMINALES = new Set(["COMPLETADA", "VENCIDA", "LIBERADA", "RECHAZADA", "DEVUELTA", "PAGO_RECHAZADO"]);

if (CFG.jwtHabilitado) $("token-panel").classList.remove("oculto");

async function api(metodo, ruta, cuerpo, cabeceras = {}) {
  const token = $("token").value.trim();
  const r = await fetch(`${CFG.apiUrl}${ruta}`, {
    method: metodo,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...cabeceras },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const datos = await r.json().catch(() => ({}));
  return { status: r.status, datos };
}

// ---------------------------------------------------------------- pestañas
document.querySelectorAll(".pestana").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".pestana").forEach((x) => x.classList.toggle("activa", x === b));
    document.querySelectorAll(".vista").forEach((v) => v.classList.toggle("oculto", v.id !== `vista-${b.dataset.vista}`));
    if (b.dataset.vista === "ops") cargarSalud();
  }),
);

// ------------------------------------------------------- oferta y reserva
async function cargarOferta() {
  const { status, datos } = await api("GET", "/movil/oferta");
  const banner = $("banner-oferta");
  banner.classList.remove("oculto");
  if (status !== 200) {
    banner.className = "banner error";
    banner.textContent = `Error ${status}: ${datos.mensaje || datos.message || "no se pudo leer la oferta"}`;
    return;
  }
  banner.className = `banner ${datos.modoContingencia ? "alerta" : "ok"}`;
  banner.textContent = `${datos.mensaje} Última actualización: ${hora(datos.actualizadoEn)} · fuente: ${datos.fuente}`;
  if (!datos.secciones.length) {
    $("oferta").innerHTML = `<p class="meta">No hay oferta cargada. Abre la campaña en la pestaña Operaciones.</p>`;
    return;
  }
  $("oferta").innerHTML = datos.secciones.map((s) => `
    <article class="tarjeta ${s.cuposDisponibles > 0 ? "" : "agotada"}">
      <header><strong>${esc(s.curso)}</strong><span class="chip">${esc(s.seccionId)}</span></header>
      <p>${esc(s.docente)} · ${esc(s.horario)} · ${esc(s.modalidad)}</p>
      <p>Prerrequisitos: ${s.prerrequisitos?.length ? esc(s.prerrequisitos.join(", ")) : "ninguno"} · S/ ${esc(s.precio)}</p>
      <p class="cupos"><strong>${s.cuposDisponibles}</strong> / ${s.capacidad} cupos <span class="meta">(${hora(s.actualizadoEn)})</span></p>
      <button data-seccion="${esc(s.seccionId)}" ${s.cuposDisponibles > 0 ? "" : "disabled"}>Matricularme</button>
    </article>`).join("");
  document.querySelectorAll("[data-seccion]").forEach((b) => b.addEventListener("click", () => matricular(b.dataset.seccion)));
}

let seguimiento = { id: null, inicio: null, timer: null, boletaId: null };

async function matricular(seccionId) {
  const codigoEstudiante = $("codigo").value;
  const clave = crypto.randomUUID(); // Idempotency-Key: si el estudiante reintenta, se reutiliza
  const { status, datos } = await api("POST", "/movil/matriculas", { codigoEstudiante, seccionId }, { "idempotency-key": clave });
  if (status !== 202) {
    alert(`No se pudo iniciar la matrícula (${status}): ${datos.mensaje}${datos.motivos ? "\n- " + datos.motivos.join("\n- ") : ""}`);
    return;
  }
  seguimiento = { id: datos.correlationId, inicio: Date.now(), timer: null, boletaId: null };
  $("panel-matricula").classList.remove("oculto");
  $("m-pago").classList.add("oculto");
  $("m-pago-resp").classList.add("oculto");
  $("m-id").textContent = datos.correlationId;
  if (datos.elegibilidad?.provisional) $("m-estado").textContent = "Elegibilidad provisional";
  clearInterval(seguimiento.timer);
  seguimiento.timer = setInterval(actualizarMatricula, 2000);
  actualizarMatricula();
}

async function actualizarMatricula() {
  const { status, datos } = await api("GET", `/movil/matriculas/${seguimiento.id}`);
  const seg = Math.round((Date.now() - seguimiento.inicio) / 1000);
  $("m-reloj").textContent = `tiempo transcurrido ${Math.floor(seg / 60)} min ${seg % 60} s (meta < 12 min)`;
  if (status !== 200) return;
  const estado = datos.estado || "SOLICITADA";
  $("m-estado").textContent = estado;
  $("m-estado").className = `chip ${TERMINALES.has(estado) ? (estado === "COMPLETADA" ? "ok" : "error") : ""}`;
  const vistos = new Set(datos.lineaDeTiempo.map((e) => e.tipo));
  $("m-pasos").innerHTML = PASOS.map(([tipo, texto]) => {
    return `<li class="${vistos.has(tipo) ? "hecho" : ""}">${texto}</li>`;
  }).join("") + datos.lineaDeTiempo
    .filter((e) => ["ReservaLiberada", "DevolucionSolicitada", "DevolucionRealizada", "EventoDuplicadoIgnorado", "AltaLmsReintento", "ReservaRechazada"].includes(e.tipo))
    .map((e) => `<li class="evento">${esc(e.tipo)} · ${hora(e.time)}</li>`).join("");

  if (datos.boletaId && !seguimiento.boletaId) {
    seguimiento.boletaId = datos.boletaId;
    $("m-boleta").textContent = datos.boletaId;
    $("m-monto").textContent = `S/ ${datos.monto}`;
    $("m-vence").textContent = hora(datos.venceEn);
    $("m-pago").classList.remove("oculto");
  }
  if (TERMINALES.has(estado) && estado !== "PAGADA") {
    clearInterval(seguimiento.timer);
    if (estado === "COMPLETADA") $("m-reloj").textContent += " · ¡matrícula completa!";
    cargarOferta();
  }
}

async function pagar(resultado = "APROBADO") {
  const r = await fetch(`${CFG.pasarelaUrl}/boletas/${seguimiento.boletaId}/pagar`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resultado }),
  });
  return { status: r.status, datos: await r.json().catch(() => ({})) };
}

function mostrarPago(respuestas) {
  const salida = $("m-pago-resp");
  salida.classList.remove("oculto");
  salida.textContent = respuestas.map((r, i) => `Intento ${i + 1} → HTTP ${r.status}\n${JSON.stringify(r.datos, null, 2)}`).join("\n\n");
}

$("btn-pagar").addEventListener("click", async () => mostrarPago([await pagar()]));
$("btn-pagar-doble").addEventListener("click", async () => mostrarPago(await Promise.all([pagar(), pagar()])));
$("btn-rechazo").addEventListener("click", async () => mostrarPago([await pagar("RECHAZADO")]));
$("btn-oferta").addEventListener("click", cargarOferta);

// ------------------------------------------------------------ Mesa de Ayuda
$("btn-buscar").addEventListener("click", async () => {
  const q = $("buscar").value.trim();
  if (!q) return;
  const caja = $("mesa-resultado");
  if (/^\d{8}$/.test(q)) {
    const { datos } = await api("GET", `/mesa/estudiantes/${q}`);
    caja.innerHTML = `<table><thead><tr><th>ID de correlación</th><th>Sección</th><th>Estado</th><th>Actualizado</th></tr></thead><tbody>${
      (datos.matriculas || []).map((m) => `<tr><td><a href="#" data-corr="${esc(m.correlationId)}">${esc(m.correlationId)}</a></td><td>${esc(m.seccionId)}</td><td>${esc(m.estado)}</td><td>${hora(m.actualizadoEn)}</td></tr>`).join("")
    }</tbody></table>`;
    caja.querySelectorAll("[data-corr]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); $("buscar").value = a.dataset.corr; $("btn-buscar").click(); }));
    return;
  }
  const { status, datos } = await api("GET", `/mesa/trazabilidad/${encodeURIComponent(q)}`);
  if (status !== 200) { caja.innerHTML = `<p class="banner error">${esc(datos.mensaje)}</p>`; return; }
  const r = datos.resumen;
  caja.innerHTML = `
    <div class="panel">
      <h2>${esc(r.codigoEstudiante)} · ${esc(r.seccionId)} <span class="chip">${esc(r.estado)}</span></h2>
      <p class="meta">Boleta ${esc(r.boletaId || "—")} · Pago ${esc(r.pagoId || "—")} · Matrícula ${esc(r.matriculaId || "—")}
      ${r.duplicadosIgnorados ? ` · <strong>${r.duplicadosIgnorados} evento(s) duplicado(s) ignorado(s)</strong>` : ""}</p>
      <p><a href="${esc(datos.saga.consola)}" target="_blank" rel="noopener">Ver la ejecución de la SAGA en Step Functions</a></p>
    </div>
    <table><thead><tr><th>Hora</th><th>Nube</th><th>Evento</th><th>Detalle</th></tr></thead><tbody>${
      datos.eventos.map((e) => `<tr><td>${hora(e.time)}</td><td><span class="chip ${e.nube === "Azure" ? "azure" : "aws"}">${e.nube}</span></td><td>${esc(e.tipo)}</td><td><code>${esc(JSON.stringify(e.data))}</code></td></tr>`).join("")
    }</tbody></table>`;
});

// --------------------------------------------------------------- Operaciones
async function cargarSalud() {
  const { status, datos } = await api("GET", "/mesa/salud");
  $("salud").textContent = status === 200 ? JSON.stringify(datos, null, 2) : `Error ${status}`;
  if (status === 200) for (const k of ["saCaido", "saRechazarMatricula", "lmsCaido"]) $(k).checked = !!datos.mocks[k];
}

for (const k of ["saCaido", "saRechazarMatricula", "lmsCaido"]) {
  $(k).addEventListener("change", async (e) => { await api("PUT", "/admin/mocks", { [k]: e.target.checked }); cargarSalud(); });
}
$("btn-salud").addEventListener("click", cargarSalud);
$("btn-abrir").addEventListener("click", async () => {
  const { status, datos } = await api("POST", "/admin/campana/abrir");
  alert(`${status}: ${datos.mensaje || JSON.stringify(datos)}`);
});
$("btn-reprocesar").addEventListener("click", async () => {
  const { datos } = await api("POST", "/admin/lms/reprocesar");
  alert(`Mensajes devueltos a la cola del LMS: ${datos.movidos}`);
  cargarSalud();
});
