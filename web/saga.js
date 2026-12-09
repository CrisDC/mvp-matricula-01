// Dibujo del recorrido real de la SAGA (Step Functions) a partir de GET /mesa/saga/{id}.
import { esc, hora, duracion } from "./comun.js";

const PASOS = {
  ReservarCupo: { texto: "Reservar cupo", nube: "AWS", detalle: "DynamoDB · escritura condicional" },
  SolicitarBoleta: { texto: "Solicitar boleta", nube: "Azure", detalle: "Pagos · Idempotency-Key" },
  EsperarPago: { texto: "Esperar pago", nube: "Azure", detalle: "Callback con task token" },
  RegistrarMatricula: { texto: "Registrar matrícula", nube: "AWS", detalle: "Adaptador + circuit breaker" },
  PublicarMatriculaConfirmada: { texto: "Publicar confirmación", nube: "AWS", detalle: "EventBridge → LMS" },
  MatriculaCompletada: { texto: "Matrícula completada", nube: "AWS", detalle: "Fin de la SAGA" },
};
const FINALES_FALLA = {
  MatriculaRechazada: "El Sistema Académico rechazó la matrícula",
  ReservaVencida: "La reserva venció sin pago",
  PagoRechazado: "El banco rechazó el pago",
  ReservaRechazada: "No había cupo al reservar",
  CompensacionFallida: "La compensación falló: requiere revisión manual",
  ErrorTecnico: "Error técnico no recuperable",
};
const ESTADO_EJEC = { RUNNING: ["En curso", "info"], SUCCEEDED: ["Exitosa", "ok"], FAILED: ["Falló", "error"], TIMED_OUT: ["Tiempo agotado", "error"], ABORTED: ["Abortada", "error"] };

function caja(nombre, paso, compensa = false) {
  const def = PASOS[nombre] || { texto: nombre, nube: "AWS", detalle: "" };
  let clase = "pendiente";
  let pie = def.detalle;
  if (paso) {
    if (paso.resultado === "OK") { clase = compensa ? "compensa" : "ok"; pie = paso.duracionMs != null ? `${duracion(paso.duracionMs / 1000)} · ${hora(paso.inicio)}` : hora(paso.inicio); }
    else if (paso.resultado === "EN_CURSO") { clase = "encurso"; pie = paso.esperandoCallback ? "Esperando el pago en Azure…" : `Desde ${hora(paso.inicio)}`; }
    else { clase = "error"; pie = paso.error ? esc(paso.error) : "Error"; }
  }
  return `<div class="estado-saga ${clase}" title="${esc(paso?.causa || def.detalle)}">
      <span class="chip ${def.nube.toLowerCase()} nube-tag">${def.nube}</span>
      <strong>${esc(compensa ? (paso?.descripcion || def.texto) : def.texto)}</strong>
      <small>${pie}</small>
    </div>`;
}

/** Devuelve el HTML del recorrido. `saga` = respuesta del API o null si aún no hay ejecución. */
export function dibujarSaga(saga) {
  if (!saga) return `<p class="vacio">La SAGA aparecerá aquí cuando se inicie una matrícula.</p>`;
  const porEstado = new Map();
  for (const p of saga.pasos || []) porEstado.set(p.estado, p);
  const feliz = (saga.caminoFeliz || Object.keys(PASOS))
    .map((n, i, arr) => caja(n, porEstado.get(n)) + (i < arr.length - 1 ? `<span class="flecha">→</span>` : ""))
    .join("");
  const compensaciones = (saga.pasos || []).filter((p) => p.compensacion);
  const final = (saga.pasos || []).find((p) => p.estado in FINALES_FALLA);
  const [txtEstado, claseEstado] = ESTADO_EJEC[saga.estado] || [saga.estado, ""];
  return `
    <div class="saga">
      <div class="fila" style="justify-content:space-between">
        <span class="chip ${claseEstado}"><span class="punto"></span> SAGA ${esc(txtEstado)}</span>
        <span class="meta">Duración ${duracion((saga.duracionMs || 0) / 1000)} · inicio ${hora(saga.inicio)}</span>
      </div>
      <div class="saga-fila">${feliz}</div>
      ${compensaciones.length || final ? `
        <div class="compensaciones">
          <h4>Compensaciones ejecutadas</h4>
          <div class="saga-fila">${compensaciones.map((p, i) => caja(p.estado, p, true) + (i < compensaciones.length - 1 || final ? `<span class="flecha">→</span>` : "")).join("")}
          ${final ? `<div class="estado-saga error"><strong>${esc(FINALES_FALLA[final.estado])}</strong><small>${esc(final.estado)} · ${hora(final.inicio)}</small></div>` : ""}</div>
        </div>` : ""}
      ${saga.consola ? `<a class="meta" href="${esc(saga.consola)}" target="_blank" rel="noopener">Abrir la ejecución en la consola de Step Functions ↗</a>` : ""}
    </div>`;
}

