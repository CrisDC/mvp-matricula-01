// Rol Mesa de Ayuda: buscar a un estudiante o un ID de correlación y ver su matrícula de punta a punta
// (resumen, recorrido de la SAGA y eventos de AWS y Azure en orden).
import { $, $$, esc, hora, toast, api, chipNube, NUBE_EVENTO } from "./comun.js";
import { dibujarSaga } from "./saga.js";

const ESTADO_CHIP = {
  COMPLETADA: "ok", MATRICULADA: "ok", PAGADA: "info", BOLETA_GENERADA: "info", RESERVADA: "info", SOLICITADA: "",
  VENCIDA: "alerta", LIBERADA: "alerta", PAGO_RECHAZADO: "error", RECHAZADA: "error", DEVUELTA: "alerta",
};
const DIAGNOSTICO = {
  COMPLETADA: "Matrícula completa: registrada en el Sistema Académico y con acceso al LMS.",
  MATRICULADA: "Matrícula registrada; falta el alta en el LMS (revisar la cola y la DLQ en Operaciones).",
  PAGADA: "Pago recibido; la matrícula se está registrando. Si pasan más de 2 minutos, se dispara la alerta de pagos sin matrícula.",
  BOLETA_GENERADA: "El estudiante tiene una boleta pendiente de pago; la reserva vence automáticamente.",
  RESERVADA: "Cupo reservado; se está generando la boleta en Azure.",
  SOLICITADA: "Solicitud recibida; la SAGA está reservando el cupo.",
  VENCIDA: "La reserva venció sin pago; el cupo se liberó. El estudiante puede volver a reservar.",
  LIBERADA: "El pago no se completó y el cupo se liberó.",
  PAGO_RECHAZADO: "El banco rechazó el pago; el cupo se libera.",
  RECHAZADA: "No había cupo al reservar; no hubo cobro.",
  DEVUELTA: "El Sistema Académico rechazó la matrícula; la SAGA devolvió el pago y liberó el cupo.",
};

export function montarMesa(raiz, inicial) {
  raiz.innerHTML = `
    <div class="titulo-vista">
      <div><h1>Mesa de Ayuda</h1><p>Busca por código de estudiante (8 dígitos) o por ID de correlación. Una sola consulta muestra reserva, pago, matrícula y LMS.</p></div>
    </div>
    <div class="panel">
      <div class="busqueda"><input id="m-q" placeholder="p. ej. 20231001 o el ID de seguimiento que ve el estudiante" autocomplete="off"><button class="btn primario" id="m-buscar">Buscar</button></div>
    </div>
    <div id="m-res" style="margin-top:16px"></div>`;

  const q = $("#m-q", raiz);
  const res = $("#m-res", raiz);
  let actual = null;
  let timer = null;

  async function recientes() {
    const { status, datos } = await api("GET", "/mesa/metricas");
    if (status !== 200) { res.innerHTML = `<div class="aviso error">No se pudo leer la actividad reciente (${status}).</div>`; return; }
    res.innerHTML = `<div class="panel"><h2>Atenciones recientes <small>últimas matrículas con actividad</small></h2>${tablaMatriculas(datos.recientes)}</div>`;
    enlazarFilas();
  }

  function tablaMatriculas(filas) {
    if (!filas?.length) return `<p class="vacio">No hay matrículas registradas.</p>`;
    return `<table><thead><tr><th>Actualizado</th><th>Estudiante</th><th>Sección</th><th>Estado</th><th>Último evento</th><th>ID de correlación</th></tr></thead><tbody>
      ${filas.map((m) => `<tr class="click" data-id="${esc(m.correlationId)}"><td>${hora(m.actualizadoEn)}</td><td>${esc(m.codigoEstudiante)}</td><td>${esc(m.seccionId)}</td><td><span class="chip ${ESTADO_CHIP[m.estado] ?? ""}">${esc(m.estado)}</span></td><td>${esc(m.ultimoEvento || "")}</td><td class="mono">${esc(m.correlationId)}</td></tr>`).join("")}
      </tbody></table>`;
  }

  function enlazarFilas() {
    $$("tr.click", res).forEach((tr) => tr.addEventListener("click", () => { q.value = tr.dataset.id; buscar(); }));
  }

  async function buscar() {
    clearInterval(timer);
    const v = q.value.trim();
    if (!v) return recientes();
    if (/^\d{8}$/.test(v)) {
      const { status, datos } = await api("GET", `/mesa/estudiantes/${v}`);
      res.innerHTML = status === 200
        ? `<div class="panel"><h2>Matrículas del estudiante ${esc(v)} <small>${datos.matriculas.length} registro(s)</small></h2>${tablaMatriculas(datos.matriculas)}</div>`
        : `<div class="aviso error">${esc(datos.mensaje || `Error ${status}`)}</div>`;
      enlazarFilas();
      return;
    }
    actual = v;
    await detalle(v);
    timer = setInterval(() => detalle(v), 4000);
  }

  async function detalle(id) {
    const [t, s] = await Promise.all([api("GET", `/mesa/trazabilidad/${encodeURIComponent(id)}`), api("GET", `/mesa/saga/${encodeURIComponent(id)}`)]);
    if (actual !== id) return;
    if (t.status !== 200) { res.innerHTML = `<div class="aviso error">${esc(t.datos.mensaje || `Error ${t.status}`)}</div>`; clearInterval(timer); return; }
    const r = t.datos.resumen;
    const abiertos = new Set($$("details[open]", res).map((d) => d.dataset.k));
    res.innerHTML = `
      <div class="panel">
        <h2><span>Estudiante ${esc(r.codigoEstudiante)} · sección ${esc(r.seccionId)}</span><span class="chip ${ESTADO_CHIP[r.estado] ?? ""}">${esc(r.estado)}</span></h2>
        <div class="aviso ${ESTADO_CHIP[r.estado] === "error" ? "error" : ESTADO_CHIP[r.estado] === "alerta" ? "alerta" : ESTADO_CHIP[r.estado] === "ok" ? "ok" : "info"}">${esc(DIAGNOSTICO[r.estado] || "")}</div>
        <div class="resumen">
          <div><span>ID de correlación</span><strong class="mono">${esc(r.correlationId)}</strong></div>
          <div><span>Boleta (Azure)</span><strong class="mono">${esc(r.boletaId || "—")}</strong></div>
          <div><span>Pago</span><strong class="mono">${esc(r.pagoId || "—")}</strong></div>
          <div><span>Matrícula (Sistema Académico)</span><strong class="mono">${esc(r.matriculaId || "—")}</strong></div>
        </div>
        ${r.duplicadosIgnorados ? `<div class="aviso ok">Se ignoraron ${r.duplicadosIgnorados} evento(s) duplicado(s): no hubo doble matrícula ni doble cobro.</div>` : ""}
        <div class="fila" style="margin-top:10px"><button class="btn chico" id="m-copiar">Copiar ID</button><span class="meta">Actualiza cada 4 s</span></div>
      </div>
      <div class="panel" style="margin-top:16px"><h2>Recorrido de la SAGA <small>Step Functions</small></h2>
        ${s.status === 200 ? dibujarSaga(s.datos) : `<div class="aviso alerta">No se pudo leer la ejecución (${esc(s.datos.mensaje || s.status)}). <a href="${esc(t.datos.saga?.consola || "#")}" target="_blank" rel="noopener">Abrir en la consola</a></div>`}
      </div>
      <div class="panel" style="margin-top:16px"><h2>Eventos entre nubes <small>${t.datos.eventos.length} eventos · CloudEvents con traceparent</small></h2>
        <table><thead><tr><th>Hora</th><th>Nube</th><th>Evento</th><th>Fuente</th><th>Datos</th></tr></thead><tbody>
        ${t.datos.eventos.map((e, i) => `<tr><td>${hora(e.time)}</td><td>${chipNube(e.nube || NUBE_EVENTO[e.tipo] || "AWS")}</td><td><strong>${esc(e.tipo)}</strong></td><td class="meta">${esc(e.fuente || "")}</td>
          <td><details data-k="${i}" ${abiertos.has(String(i)) ? "open" : ""}><summary>ver datos</summary><pre>${esc(JSON.stringify({ ...e.data, traceparent: e.traceparent }, null, 2))}</pre></details></td></tr>`).join("")}
        </tbody></table>
      </div>`;
    $("#m-copiar", res).addEventListener("click", () => navigator.clipboard?.writeText(r.correlationId).then(() => toast("ID copiado")));
  }

  $("#m-buscar", raiz).addEventListener("click", buscar);
  q.addEventListener("keydown", (e) => { if (e.key === "Enter") buscar(); });
  if (inicial) { q.value = inicial; buscar(); } else recientes();
  return () => clearInterval(timer);
}
