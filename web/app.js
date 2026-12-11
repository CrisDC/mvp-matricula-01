// Consola v2 de la Matrícula Digital: ingreso por rol y enrutador.
// Estudiante -> App móvil + "detrás de escena" · Operaciones -> campaña, métricas, caos · Mesa de Ayuda -> trazabilidad y SAGA.
// Solo consume las APIs de Canal (AWS) y la pasarela simulada (Azure). ?demo=1 o sin config.js -> datos simulados.
import { montarEstudiante } from "./estudiante.js";
import { montarOperaciones } from "./operaciones.js";
import { montarMesa } from "./mesa.js";
import { montarFinops } from "./finops.js";
import { $, $$, DEMO, chipNube } from "./comun.js";

// ---------------------------------------------------------------- roles y rutas
const ROLES = {
  estudiante: { nombre: "Estudiante · App móvil", montar: montarEstudiante },
  operaciones: { nombre: "Operaciones TI", montar: montarOperaciones },
  mesa: { nombre: "Mesa de Ayuda", montar: montarMesa },
  finops: { nombre: "Operaciones TI · FinOps", montar: montarFinops },
};

let desmontar = null;

function inicio() {
  $("#rol-actual").classList.add("oculto");
  $("#app").innerHTML = `
    <section class="ingreso">
      <span class="chip info">Campaña de matrícula 2027-1 · MVP Alternativa A</span>
      <h1>¿Con qué rol ingresas?</h1>
      <p>Cada rol ve su propia pantalla sobre la misma plataforma multinube.</p>
      <div class="roles">
        <article class="rol" data-rol="estudiante" tabindex="0">
          <div class="icono" style="background:#e3f5f4">🎓</div>
          <h3>Estudiante</h3>
          <p>App móvil: elige cursos con cupos en tiempo real, reserva y paga.</p>
          <ul><li>Elegibilidad con el Sistema Académico</li><li>Reserva con vencimiento</li><li>Pago con tarjeta o Yape</li></ul>
          <span class="ir">Ingresar como estudiante →</span>
        </article>
        <article class="rol" data-rol="operaciones" tabindex="0">
          <div class="icono" style="background:#fff3e0">📊</div>
          <h3>Operaciones TI</h3>
          <p>Abre la campaña, mira las métricas en vivo y ejecuta pruebas de caos.</p>
          <ul><li>Embudo y tiempos vs. meta de 12 min</li><li>Ocupación por sección</li><li>Circuit breaker, colas y DLQ</li></ul>
          <span class="ir">Ingresar a Operaciones →</span>
        </article>
        <article class="rol" data-rol="mesa" tabindex="0">
          <div class="icono" style="background:#e5f1fb">🎧</div>
          <h3>Mesa de Ayuda</h3>
          <p>Atiende a un estudiante: sigue su matrícula de punta a punta.</p>
          <ul><li>Búsqueda por código o ID de correlación</li><li>Recorrido de la SAGA paso a paso</li><li>Eventos de AWS y Azure</li></ul>
          <span class="ir">Ingresar a Mesa de Ayuda →</span>
        </article>
      </div>
      <div class="arquitectura">
        <div class="nube aws"><strong>${chipNube("AWS")} Core de matrícula</strong><p>API Gateway, Lambda, Step Functions (SAGA), DynamoDB (CQRS), EventBridge, SQS FIFO + DLQ.</p></div>
        <div class="nube azure"><strong>${chipNube("Azure")} Pagos digitales</strong><p>Functions Flex, boletas con Outbox transaccional, pasarela bancaria simulada, Service Bus.</p></div>
        <div class="nube gcp"><strong>${chipNube("GCP")} Analítica</strong><p>BigQuery bronze, silver y gold; carga desde S3 con Workload Identity Federation, sin llaves.</p></div>
      </div>
    </section>`;
  $$(".rol").forEach((el) => {
    const ir = () => { location.hash = el.dataset.rol; };
    el.addEventListener("click", ir);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter") ir(); });
  });
}

function enrutar() {
  if (desmontar) { desmontar(); desmontar = null; }
  const [clave, arg] = location.hash.slice(1).split("/");
  const rol = ROLES[clave];
  if (!rol) return inicio();
  $("#rol-actual").classList.remove("oculto");
  $("#rol-nombre").textContent = rol.nombre;
  $("#app").innerHTML = "";
  desmontar = rol.montar($("#app"), arg ? decodeURIComponent(arg) : undefined) || null;
  window.scrollTo(0, 0);
}

if (DEMO) $("#demo-banda").classList.remove("oculto");
$("#btn-salir").addEventListener("click", () => { location.hash = ""; });
$("#ir-inicio").addEventListener("click", () => { location.hash = ""; });
window.addEventListener("hashchange", enrutar);
enrutar();
