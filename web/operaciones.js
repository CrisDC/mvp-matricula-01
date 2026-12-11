// Rol Operaciones TI: campaña, métricas en vivo (embudo, tiempos, ocupación), dependencias y pruebas de caos.
import { $, $$, esc, hora, duracion, toast, api } from "./comun.js";

const ESTADO_CHIP = {
  COMPLETADA: "ok", MATRICULADA: "ok", PAGADA: "info", BOLETA_GENERADA: "info", RESERVADA: "info", SOLICITADA: "",
  VENCIDA: "alerta", LIBERADA: "alerta", PAGO_RECHAZADO: "error", RECHAZADA: "error", DEVUELTA: "alerta",
};
const CIRCUITO = { CERRADO: ["ok", "Cerrado · responde normal"], ABIERTO: ["error", "Abierto · se usa el fallback"], SEMIABIERTO: ["alerta", "Semiabierto · probando"] };

export function montarOperaciones(raiz) {
  raiz.innerHTML = `
    <div class="titulo-vista">
      <div><h1>Operaciones TI · Campaña 2027-1</h1><p>Métricas en vivo del core en AWS, la pasarela en Azure y la exportación a GCP. Se actualiza cada 5 s.</p></div>
      <div class="fila">
        <span class="chip ok vivo" id="o-vivo"><span class="punto"></span> En vivo</span>
        <button class="btn" id="o-finops">Costos (FinOps)</button>
        <button class="btn" id="o-exportar">Exportar eventos a BigQuery</button>
        <button class="btn primario" id="o-abrir">Abrir campaña</button>
      </div>
    </div>
    <div class="grilla g-kpi" id="o-kpis"></div>
    <div class="grilla g-3" style="margin-top:16px">
      <div class="panel"><h2>Embudo de matrícula <small>por ID de correlación</small></h2><div class="barras" id="o-embudo"></div></div>
      <div class="panel"><h2>Ocupación por sección <small>cupos tomados / capacidad</small></h2><div class="barras" id="o-ocupacion"></div></div>
      <div class="panel"><h2>Patrones en acción</h2><div id="o-patrones"></div></div>
    </div>
    <div class="grilla g-3" style="margin-top:16px">
      <div class="panel"><h2>Dependencias</h2><div id="o-deps"></div></div>
      <div class="panel"><h2>Control de campaña <small>Interruptor de Reservas</small></h2>
        <div class="caos"><span>Reservas habilitadas<small>Apágalo para frenar nuevas reservas sin afectar pagos ni matrículas en curso</small></span><label class="interruptor"><input type="checkbox" id="o-reservas" checked><span></span></label></div>
        <p id="o-reservas-info" style="font-size:12px;color:var(--texto-2)"></p>
      </div>
      <div class="panel"><h2>Pruebas de caos <small>mocks controlados</small></h2>
        <div class="caos"><span>Sistema Académico caído<small>Responde en 4 s → timeout 3 s → circuit breaker</small></span><label class="interruptor"><input type="checkbox" data-caos="saCaido"><span></span></label></div>
        <div class="caos"><span>Sistema Académico rechaza la matrícula<small>Compensación: devolución + liberar cupo</small></span><label class="interruptor"><input type="checkbox" data-caos="saRechazarMatricula"><span></span></label></div>
        <div class="caos"><span>LMS caído<small>Reintentos con backoff → DLQ → reproceso</small></span><label class="interruptor"><input type="checkbox" data-caos="lmsCaido"><span></span></label></div>
      </div>
      <div class="panel"><h2>Ejecuciones de la SAGA <small>Step Functions</small></h2><div id="o-saga"></div><h2 style="margin-top:16px">Matrículas por estado</h2><div class="fila" id="o-estados"></div></div>
    </div>
    <div class="panel" style="margin-top:16px">
      <h2>Matrículas recientes <small>clic para ver el detalle en Mesa de Ayuda</small></h2>
      <div id="o-recientes"></div>
    </div>`;

  let ultimaSalud = null;

  async function refrescar() {
    const [m, s] = await Promise.all([api("GET", "/mesa/metricas"), api("GET", "/mesa/salud")]);
    const vivo = $("#o-vivo", raiz);
    if (!vivo) return;
    const ok = m.status === 200 && s.status === 200;
    vivo.className = `chip ${ok ? "ok vivo" : "error"}`;
    vivo.innerHTML = ok ? `<span class="punto"></span> En vivo · ${hora(new Date().toISOString())}` : `Error ${m.status !== 200 ? `métricas ${m.status}` : `salud ${s.status}`}`;
    if (s.status === 200) { ultimaSalud = s.datos; pintarSalud(s.datos); }
    if (m.status === 200) pintarMetricas(m.datos, s.status === 200 ? s.datos : ultimaSalud);
    else $("#o-kpis", raiz).innerHTML = `<div class="aviso error span-2" style="grid-column:1/-1">No se pudieron leer las métricas: ${esc(m.datos.mensaje || m.status)} ${esc(m.datos.detalle || "")}</div>`;
  }

  function kpi(titulo, valor, pie, clase = "") {
    return `<div class="kpi ${clase}"><span>${titulo}</span><strong>${valor}</strong><small>${pie}</small></div>`;
  }

  function pintarMetricas(d, salud) {
    const o = d.ocupacion;
    const p95 = d.tiempos.e2eSeg.p95;
    const completadas = d.porEstado.COMPLETADA || 0;
    const psm = d.patrones.pagosSinMatricula;
    const pagadas = d.embudo.find((e) => e.etapa === "Pagadas")?.valor || 0;
    $("#o-kpis", raiz).innerHTML = [
      kpi("Ocupación", `${o.pct.toFixed(0)}%`, `${o.ocupados} de ${o.capacidad} cupos`),
      kpi("Matrículas completas", completadas, `${d.total} iniciadas`),
      kpi("Tiempo E2E p95", duracion(p95), `meta < 12 min · ${d.tiempos.e2eSeg.muestras} muestras`, p95 == null ? "" : p95 <= d.tiempos.metaSeg ? "bien" : "mal"),
      kpi("Pagos sin matrícula", pagadas ? `${((psm / pagadas) * 100).toFixed(1)}%` : "0%", `${psm} casos · alerta si > 2%`, psm && psm / pagadas > 0.02 ? "mal" : "bien"),
      kpi("Duplicados evitados", d.patrones.duplicadosIgnorados, "eventos repetidos ignorados"),
      kpi("DLQ del LMS", salud?.dlqLms?.visibles ?? "—", `${salud?.colaLms?.visibles ?? 0} en cola · ${salud?.colaLms?.enVuelo ?? 0} en vuelo`, salud?.dlqLms?.visibles ? "mal" : ""),
    ].join("");

    const max = Math.max(1, ...d.embudo.map((e) => e.valor));
    $("#o-embudo", raiz).innerHTML = d.embudo.map((e) => `<div class="barra-h"><span>${esc(e.etapa)}</span><span class="pista"><i style="width:${(e.valor / max) * 100}%"></i></span><b>${e.valor}</b></div>`).join("");

    $("#o-ocupacion", raiz).innerHTML = o.secciones.length
      ? o.secciones.map((s) => { const usados = s.capacidad - s.disponibles; return `<div class="barra-h acento" title="${esc(s.curso)}"><span>${esc(s.seccionId)}</span><span class="pista"><i style="width:${s.capacidad ? (usados / s.capacidad) * 100 : 0}%"></i></span><b>${usados}/${s.capacidad}</b></div>`; }).join("")
      : `<p class="vacio">Sin oferta: abre la campaña.</p>`;

    const pt = d.patrones;
    $("#o-patrones", raiz).innerHTML = [
      ["Idempotencia", `${pt.duplicadosIgnorados} eventos duplicados ignorados`],
      ["SAGA · compensaciones", `${pt.devoluciones} devoluciones · ${pt.reservasVencidas} reservas vencidas · ${pt.pagosRechazados} pagos rechazados`],
      ["Retry + DLQ", `${pt.altasLmsReintentadas} altas al LMS con reintento`],
      ["Pago → matrícula", `promedio ${duracion(d.tiempos.pagoAMatriculaSeg.promedio)} · p95 ${duracion(d.tiempos.pagoAMatriculaSeg.p95)}`],
      ["Tiempo de punta a punta", `promedio ${duracion(d.tiempos.e2eSeg.promedio)} · máximo ${duracion(d.tiempos.e2eSeg.max)}`],
    ].map(([t, v]) => `<div class="dependencia"><span><strong>${t}</strong><small>${esc(v)}</small></span></div>`).join("");

    const sg = d.saga || {};
    $("#o-saga", raiz).innerHTML = sg.error
      ? `<div class="aviso alerta">No se pudo listar las ejecuciones (${esc(sg.error)})</div>`
      : `<div class="fila"><span class="chip info">En curso ${sg.RUNNING ?? 0}</span><span class="chip ok">Exitosas ${sg.SUCCEEDED ?? 0}</span><span class="chip error">Fallidas ${sg.FAILED ?? 0}</span>${Number(sg.TIMED_OUT) ? `<span class="chip error">Tiempo agotado ${sg.TIMED_OUT}</span>` : ""}</div><p class="meta">Las fallidas incluyen las compensaciones correctas (reserva vencida, pago rechazado, devolución).</p>`;
    $("#o-estados", raiz).innerHTML = Object.entries(d.porEstado).sort((a, b) => b[1] - a[1]).map(([e, n]) => `<span class="chip ${ESTADO_CHIP[e] ?? ""}">${esc(e)} ${n}</span>`).join("") || `<span class="meta">Sin matrículas todavía</span>`;

    $("#o-recientes", raiz).innerHTML = d.recientes.length ? `
      <table><thead><tr><th>Actualizado</th><th>Estudiante</th><th>Sección</th><th>Estado</th><th>Último evento</th><th>ID de correlación</th></tr></thead><tbody>
      ${d.recientes.map((r) => `<tr class="click" data-id="${esc(r.correlationId)}"><td>${hora(r.actualizadoEn)}</td><td>${esc(r.codigoEstudiante)}</td><td>${esc(r.seccionId)}</td><td><span class="chip ${ESTADO_CHIP[r.estado] ?? ""}">${esc(r.estado)}</span></td><td>${esc(r.ultimoEvento)}</td><td class="mono">${esc(r.correlationId)}</td></tr>`).join("")}
      </tbody></table>` : `<p class="vacio">Aún no hay matrículas. Ingresa como estudiante y reserva un curso.</p>`;
    $$("tr.click", raiz).forEach((tr) => tr.addEventListener("click", () => { location.hash = `mesa/${tr.dataset.id}`; }));
  }

  function pintarSalud(s) {
    const [cls, txt] = CIRCUITO[s.sistemaAcademico?.estado] || ["", s.sistemaAcademico?.estado || "?"];
    $("#o-deps", raiz).innerHTML = `
      <div class="dependencia"><span><strong>Sistema Académico</strong><small>Circuit breaker · ${s.sistemaAcademico?.fallas ?? 0} fallas${s.sistemaAcademico?.abiertoEn ? ` · abierto ${hora(s.sistemaAcademico.abiertoEn)}` : ""}</small></span><span class="chip ${cls}">${txt}</span></div>
      <div class="dependencia"><span><strong>Cola de altas al LMS</strong><small>SQS FIFO · ${s.colaLms.visibles} visibles · ${s.colaLms.enVuelo} en vuelo</small></span><span class="chip ${s.colaLms.visibles ? "alerta" : "ok"}">${s.colaLms.visibles ? "Con pendientes" : "Al día"}</span></div>
      <div class="dependencia"><span><strong>DLQ del LMS</strong><small>${s.dlqLms.visibles} mensajes para reprocesar</small></span><button class="btn chico" id="o-repro" ${s.dlqLms.visibles ? "" : "disabled"}>Reprocesar</button></div>
      <div class="dependencia"><span><strong>Pasarela de pagos</strong><small>Azure Functions Flex · Outbox → Service Bus → AWS</small></span><span class="chip azure">Azure</span></div>`;
    $("#o-repro", raiz)?.addEventListener("click", async () => {
      const { datos } = await api("POST", "/admin/lms/reprocesar");
      toast(`Mensajes devueltos a la cola del LMS: ${datos.movidos ?? 0}`);
      refrescar();
    });
    const sw = $("#o-reservas", raiz);
    if (sw && document.activeElement !== sw && s.reservas) sw.checked = s.reservas.habilitadas !== false;
    const info = $("#o-reservas-info", raiz);
    if (info && s.reservas) info.textContent = s.reservas.habilitadas === false ? `Apagado${s.reservas.motivo ? ` · ${s.reservas.motivo}` : ""}${s.reservas.cambiadoEn ? ` · desde ${hora(s.reservas.cambiadoEn)}` : ""}` : "";
    for (const k of ["saCaido", "saRechazarMatricula", "lmsCaido"]) {
      const el = $(`[data-caos="${k}"]`, raiz);
      if (el && document.activeElement !== el) el.checked = !!s.mocks?.[k];
    }
  }

  $$("[data-caos]", raiz).forEach((el) => el.addEventListener("change", async () => {
    const { status } = await api("PUT", "/admin/mocks", { [el.dataset.caos]: el.checked });
    toast(status === 200 ? `${el.checked ? "Activado" : "Desactivado"}: ${el.closest(".caos").querySelector("span").firstChild.textContent.trim()}` : `No se pudo cambiar (${status})`, status === 200 ? "" : "error");
    refrescar();
  }));

  $("#o-reservas", raiz).addEventListener("change", async (e) => {
    const habilitadas = e.target.checked;
    const { status } = await api("PUT", "/admin/reservas", { habilitadas, motivo: habilitadas ? "" : "Pausa manual desde Operaciones TI" });
    toast(status === 200 ? (habilitadas ? "Reservas habilitadas" : "Reservas pausadas: las nuevas solicitudes reciben 503") : `No se pudo cambiar (${status})`, status === 200 ? "" : "error");
    refrescar();
  });
  $("#o-finops", raiz).addEventListener("click", () => { location.hash = "finops"; });

  $("#o-abrir", raiz).addEventListener("click", async (e) => {
    e.target.disabled = true;
    const { status, datos } = await api("POST", "/admin/campana/abrir");
    e.target.disabled = false;
    toast(status === 200 ? `${datos.mensaje} (${datos.secciones} secciones)` : `No se pudo abrir (${status}): ${datos.mensaje || ""}`, status === 200 ? "" : "error");
    refrescar();
  });

  $("#o-exportar", raiz).addEventListener("click", async (e) => {
    e.target.disabled = true;
    e.target.textContent = "Exportando…";
    const { status, datos } = await api("POST", "/admin/analitica/exportar");
    e.target.disabled = false;
    e.target.textContent = "Exportar eventos a BigQuery";
    toast(status === 200 ? `BigQuery: ${datos.filas ?? 0} filas cargadas en bronze (${datos.objetos ?? 0} archivos de S3, ${datos.errores ?? 0} errores)` : `La exportación falló (${status}): ${datos.mensaje || ""}`, status === 200 ? "" : "error");
  });

  refrescar();
  const t = setInterval(refrescar, 5000);
  return () => clearInterval(t);
}
