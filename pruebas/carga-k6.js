// Prueba de carga I5-RNF1: p95 < 2 s y error < 1% con 9,000 usuarios concurrentes por 30 min.
//   k6 run -e API_URL=$(terraform -chdir=infra output -raw api_url) pruebas/carga-k6.js
// Para la cuenta de estudiante, empieza con VUS=300 y DURACION=5m: la prueba completa
// genera millones de invocaciones y puede requerir subir la cuota de concurrencia de Lambda.
import http from "k6/http";
import { check, sleep } from "k6";

const API = __ENV.API_URL;
const VUS = Number(__ENV.VUS || 9000);
const DURACION = __ENV.DURACION || "30m";
const SECCIONES = ["ISW-301-A", "BDD-201-A", "RED-210-N", "ADM-110-H"];

export const options = {
  scenarios: {
    pico_campana: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "2m", target: VUS },
        { duration: DURACION, target: VUS },
        { duration: "1m", target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_duration: ["p(95)<2000"],
    http_req_failed: ["rate<0.01"],
  },
};

export default function () {
  // El estudiante refresca la oferta varias veces (es el tráfico que saturaba al legado).
  for (let i = 0; i < 3; i++) {
    const r = http.get(`${API}/movil/oferta`, { tags: { ruta: "oferta" } });
    check(r, { "oferta 200": (x) => x.status === 200 });
    sleep(2 + Math.random() * 3);
  }
  // 1 de cada 10 intenta reservar.
  if (Math.random() < 0.1) {
    const codigo = `2${String(__VU).padStart(4, "0")}${String(__ITER % 1000).padStart(3, "0")}`;
    const r = http.post(`${API}/movil/matriculas`,
      JSON.stringify({ codigoEstudiante: codigo, seccionId: SECCIONES[__ITER % SECCIONES.length] }),
      { headers: { "content-type": "application/json", "idempotency-key": `${codigo}-${__ITER}-carga` }, tags: { ruta: "matricula" } });
    // 409 (sin cupo) y 422 son respuestas válidas de negocio.
    check(r, { "matrícula aceptada o rechazo de negocio": (x) => [202, 409, 422].includes(x.status) });
  }
  sleep(5);
}
