// Adaptador anticorrupción del Sistema Académico (D09).
// - Traduce el modelo del legado (COD_SECCION, NUM_VACANTES...) al modelo del dominio.
// - Timeout de 3 s por llamada y circuit breaker (5 fallas -> abierto, prueba cada 60 s).
// - Nunca lanza excepción: responde { ok, data } o { ok:false, error, mensaje } al invocador.
import { env } from "../lib/aws.mjs";
import { conCircuito } from "../lib/circuito.mjs";
import { ErrorNombrado, fetchConTimeout, log } from "../lib/util.mjs";

const DEPENDENCIA = "sistema-academico";
const TIMEOUT_MS = Number(process.env.TIMEOUT_SA_MS || 3000);
const MODALIDAD = { P: "PRESENCIAL", V: "VIRTUAL", H: "HIBRIDA" };

async function llamar(metodo, ruta, cuerpo, idempotencyKey) {
  const r = await fetchConTimeout(`${env.mockSaUrl}${ruta}`, {
    method: metodo,
    headers: { "content-type": "application/json", ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  }, TIMEOUT_MS);
  const json = await r.json().catch(() => ({}));
  if (r.status >= 500) throw new ErrorNombrado("ErrorServidor", `Sistema Académico respondió ${r.status}`);
  if (!r.ok) throw new ErrorNombrado("RechazoSistemaAcademico", json.DES_MENSAJE ?? `HTTP ${r.status}`, json);
  return json;
}

// --- Traducciones legado -> dominio -----------------------------------------
const aSeccion = (s) => ({
  seccionId: s.COD_SECCION,
  cursoId: s.COD_CURSO,
  curso: s.DES_CURSO,
  docente: s.NOM_DOCENTE,
  horario: s.DES_HORARIO,
  modalidad: MODALIDAD[s.TIP_MODALIDAD] ?? s.TIP_MODALIDAD,
  capacidad: Number(s.NUM_VACANTES),
  creditos: Number(s.NUM_CREDITOS),
  precio: Number(s.IMP_CREDITO) * Number(s.NUM_CREDITOS),
  prerrequisitos: s.PRE_REQUISITOS ? s.PRE_REQUISITOS.split(";").filter(Boolean) : [],
});

const aEstudiante = (a) => ({
  codigoEstudiante: a.COD_ALUMNO,
  nombre: a.NOM_ALUMNO,
  activo: a.EST_ALUMNO === "A",
  deudaVencida: a.FLG_DEUDA_VENCIDA === "S",
  cursosAprobados: a.CURSOS_APROBADOS ? a.CURSOS_APROBADOS.split(";").filter(Boolean) : [],
});

const operaciones = {
  async oferta() {
    const r = await llamar("GET", "/oferta");
    return { secciones: r.SECCIONES.map(aSeccion) };
  },
  async estudiante({ codigoEstudiante }) {
    const r = await llamar("GET", `/alumnos/${encodeURIComponent(codigoEstudiante)}`);
    return aEstudiante(r);
  },
  async registrarMatricula({ reservaId, codigoEstudiante, seccionId, pagoId }) {
    const r = await llamar("POST", "/matriculas", {
      ID_RESERVA: reservaId, COD_ALUMNO: codigoEstudiante, COD_SECCION: seccionId, NUM_OPERACION_PAGO: pagoId,
    }, reservaId);
    return { matriculaId: r.NUM_MATRICULA, registradaEn: r.FEC_REGISTRO };
  },
};

export const handler = async (evento) => {
  const op = operaciones[evento.operacion];
  if (!op) return { ok: false, error: "OperacionDesconocida", mensaje: `Operación ${evento.operacion} no soportada` };
  try {
    const data = await conCircuito(DEPENDENCIA, () => op(evento));
    return { ok: true, fuente: DEPENDENCIA, data };
  } catch (e) {
    log("WARN", "Fallo en el Adaptador del Sistema Académico", { operacion: evento.operacion, error: e.name, mensaje: e.message });
    return { ok: false, error: e.name, mensaje: e.message, detalle: e.detalle };
  }
};
