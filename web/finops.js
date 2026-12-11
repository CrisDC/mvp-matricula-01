// Vista FinOps: costo estimado por servicio y dominio, costo por matrícula y proyección mensual vs. presupuesto.
// Lee GET /mesa/finops (estimación a partir del uso en CloudWatch; la factura real está en AWS Billing).
import { $, esc, hora, api } from "./comun.js";

const NOMBRE_SERVICIO = {
  lambda: "AWS Lambda", apiGateway: "API Gateway", dynamodb: "DynamoDB", stepFunctions: "Step Functions", sqs: "SQS", firehose: "Firehose",
};
const NIVEL = { ALTA: "error", MEDIA: "alerta", INFO: "info" };
const usd = (n, d = 2) => `US$ ${Number(n ?? 0).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;

function filasTabla(obj, nombres = {}) {
  const total = Object.values(obj).reduce((a, b) => a + b, 0) || 1;
  return Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => `
    <div class="fo-fila"><span>${esc(nombres[k] || k)}</span>
      <div class="fo-barra"><i style="width:${Math.max(2, (v / total) * 100).toFixed(1)}%"></i></div>
      <strong>${usd(v, 4)}</strong></div>`).join("") || "<p>Sin consumo en el período.</p>";
}

export function montarFinops(raiz) {
  raiz.innerHTML = `
    <div class="titulo-vista">
      <div><h1>FinOps · Costo de la plataforma</h1><p>Estimación a partir del uso real (CloudWatch) y precios públicos de AWS. No incluye capa gratuita; la factura real está en AWS Billing.</p></div>
      <div class="fila">
        <select id="f-horas" class="btn"><option value="24">Últimas 24 h</option><option value="6">Últimas 6 h</option><option value="72">Últimos 3 días</option><option value="168">Últimos 7 días</option></select>
        <button class="btn" id="f-volver">← Operaciones</button>
      </div>
    </div>
    <div class="grilla g-kpi" id="f-kpis"><div class="kpi"><span>Cargando…</span></div></div>
    <div id="f-recom" style="margin-top:16px"></div>
    <div class="grilla g-3" style="margin-top:16px">
      <div class="panel"><h2>Por servicio <small>costo del período</small></h2><div id="f-servicio"></div></div>
      <div class="panel"><h2>Por dominio <small>asignación por etiqueta Dominio</small></h2><div id="f-dominio"></div></div>
      <div class="panel"><h2>Gasto real del mes <small>Cost Explorer</small></h2><div id="f-real"></div></div>
    </div>`;

  async function cargar() {
    const horas = $("#f-horas", raiz).value;
    const { status, datos } = await api("GET", `/mesa/finops?horas=${horas}`);
    if (status !== 200) {
      $("#f-kpis", raiz).innerHTML = `<div class="aviso error" style="grid-column:1/-1">No se pudo leer el costo (${status}): ${esc(datos.mensaje || "")}</div>`;
      return;
    }
    const kpi = (t, v, p, c = "") => `<div class="kpi ${c}"><span>${t}</span><strong>${v}</strong><small>${p}</small></div>`;
    const pct = datos.porcentajePresupuesto;
    $("#f-kpis", raiz).innerHTML = [
      kpi("Costo del período", usd(datos.total, 4), `${datos.periodo.horas} h hasta ${hora(datos.periodo.hasta)}`),
      kpi("Proyección mensual", usd(datos.proyeccionMensual.total), `variable ${usd(datos.proyeccionMensual.variableMensual)} + fijos ${usd(datos.proyeccionMensual.fijosMensuales)}`, pct == null ? "" : pct >= 100 ? "mal" : pct >= 80 ? "" : "bien"),
      kpi("Presupuesto", datos.presupuestoMensual ? usd(datos.presupuestoMensual, 0) : "—", pct == null ? "sin presupuesto" : `${pct}% usado por la proyección`),
      kpi("Costo por matrícula", datos.costoPorMatricula == null ? "—" : usd(datos.costoPorMatricula, 4), `${datos.uso.matriculas} matrículas confirmadas`),
      kpi("Solicitudes API", datos.uso.solicitudesApi.toLocaleString("es-PE"), `${datos.uso.invocacionesLambda.toLocaleString("es-PE")} invocaciones Lambda`),
      kpi("Ejecuciones SAGA", datos.uso.ejecucionesSaga.toLocaleString("es-PE"), `${datos.uso.mensajesSqs} mensajes SQS`),
    ].join("");
    $("#f-recom", raiz).innerHTML = datos.recomendaciones.length
      ? `<div class="panel"><h2>Qué mirar</h2>${datos.recomendaciones.map((r) => `<div class="dependencia"><span>${esc(r.texto)}</span><span class="chip ${NIVEL[r.nivel] || ""}">${esc(r.nivel)}</span></div>`).join("")}</div>`
      : `<div class="aviso">Sin alertas de costo en este período.</div>`;
    $("#f-servicio", raiz).innerHTML = filasTabla(datos.porServicio, NOMBRE_SERVICIO);
    $("#f-dominio", raiz).innerHTML = filasTabla(datos.porDominio);
    const real = datos.gastoReal;
    $("#f-real", raiz).innerHTML = !real
      ? "<p>Desactivado (FINOPS_COST_EXPLORER=false). Actívalo para comparar la estimación con la factura; cada consulta cuesta US$ 0.01.</p>"
      : real.error ? `<p>${esc(real.detalle)}</p>`
        : `<p><strong>${usd(real.total, 4)}</strong> · ${esc(real.alcance)}</p>${filasTabla(real.porServicio)}`;
  }

  $("#f-horas", raiz).addEventListener("change", cargar);
  $("#f-volver", raiz).addEventListener("click", () => { location.hash = "operaciones"; });
  cargar();
  const t = setInterval(cargar, 60000);
  return () => clearInterval(t);
}
