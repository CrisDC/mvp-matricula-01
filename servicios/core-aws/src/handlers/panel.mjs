// Panel de monitoreo para Operaciones y Mesa de Ayuda (consola v2).
//   GET /mesa/saga/{correlationId} -> recorrido real de la SAGA en Step Functions (estados, tiempos, errores)
//   GET /mesa/metricas             -> embudo, tiempos de punta a punta, ocupación, ejecuciones de la SAGA, feed reciente
// Solo lee: Trazabilidad (DynamoDB), VistaOferta (DynamoDB) y el historial de Step Functions.
import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import { DescribeExecutionCommand, GetExecutionHistoryCommand, ListExecutionsCommand } from "@aws-sdk/client-sfn";
import { ddb, sfn, env } from "../lib/aws.mjs";
import { log, respuesta, ahoraIso } from "../lib/util.mjs";

// Camino feliz y compensaciones de saga-matricula.asl.json, en orden de lectura.
export const CAMINO_FELIZ = ["ReservarCupo", "SolicitarBoleta", "EsperarPago", "RegistrarMatricula", "PublicarMatriculaConfirmada", "MatriculaCompletada"];
export const COMPENSACIONES = {
  LiberarPorVencimiento: "Libera el cupo: la boleta venció sin pago",
  LiberarPorRechazo: "Libera el cupo: el banco rechazó el pago",
  SolicitarDevolucion: "Devuelve el pago: el Sistema Académico rechazó la matrícula",
  LiberarPorMatriculaRechazada: "Libera el cupo tras la devolución",
  LiberarPorError: "Libera el cupo por un error técnico",
  PublicarReservaRechazada: "Informa que no hubo cupo",
};

const ejecucionArn = (correlationId) => `${env.sagaArn.replace(":stateMachine:", ":execution:")}:${correlationId}`;
const ms = (a, b) => (a && b ? Math.max(0, Date.parse(b) - Date.parse(a)) : null);

/** Convierte el historial de Step Functions en una lista de estados con inicio, fin, resultado y error. */
export function recorrido(eventos) {
  const pasos = [];
  const abiertos = new Map();
  for (const e of eventos) {
    const t = e.timestamp instanceof Date ? e.timestamp.toISOString() : String(e.timestamp);
    if (e.stateEnteredEventDetails) {
      const paso = { estado: e.stateEnteredEventDetails.name, inicio: t, fin: null, resultado: "EN_CURSO" };
      pasos.push(paso);
      abiertos.set(paso.estado, paso);
    } else if (e.stateExitedEventDetails) {
      const paso = abiertos.get(e.stateExitedEventDetails.name);
      if (paso) { paso.fin = t; paso.resultado = "OK"; paso.duracionMs = ms(paso.inicio, t); abiertos.delete(paso.estado); }
    } else if (e.type === "TaskFailed" || e.type === "LambdaFunctionFailed" || e.type === "TaskTimedOut") {
      const d = e.taskFailedEventDetails || e.lambdaFunctionFailedEventDetails || e.taskTimedOutEventDetails || {};
      const paso = pasos.at(-1);
      if (paso) { paso.resultado = "ERROR"; paso.error = d.error; paso.causa = String(d.cause || "").slice(0, 300); }
    } else if (e.type === "TaskSubmitted" || e.type === "TaskScheduled") {
      const paso = pasos.at(-1);
      if (paso && /waitForTaskToken/.test(e.taskScheduledEventDetails?.resource || "")) paso.esperandoCallback = true;
    } else if (e.type === "ExecutionFailed") {
      const d = e.executionFailedEventDetails || {};
      const paso = pasos.at(-1);
      if (paso) { paso.resultado = "FALLA"; paso.error = paso.error || d.error; paso.causa = paso.causa || String(d.cause || "").slice(0, 300); }
    }
  }
  for (const p of pasos) {
    if (p.estado in COMPENSACIONES) { p.compensacion = true; p.descripcion = COMPENSACIONES[p.estado]; }
  }
  return pasos;
}

async function saga(correlationId) {
  const executionArn = ejecucionArn(correlationId);
  let desc;
  try {
    desc = await sfn.send(new DescribeExecutionCommand({ executionArn }));
  } catch (e) {
    if (e.name === "ExecutionDoesNotExist") return respuesta(404, { mensaje: `No existe una ejecución de la SAGA para ${correlationId}` });
    throw e;
  }
  const eventos = [];
  let nextToken;
  do {
    const r = await sfn.send(new GetExecutionHistoryCommand({ executionArn, nextToken, maxResults: 1000, includeExecutionData: false }));
    eventos.push(...r.events);
    nextToken = r.nextToken;
  } while (nextToken);
  const pasos = recorrido(eventos);
  const region = process.env.AWS_REGION;
  const inicio = new Date(desc.startDate).toISOString();
  const fin = desc.stopDate ? new Date(desc.stopDate).toISOString() : null;
  return respuesta(200, {
    correlationId,
    estado: desc.status,
    inicio,
    fin,
    duracionMs: ms(inicio, fin ?? ahoraIso()),
    error: desc.error ?? null,
    pasos,
    caminoFeliz: CAMINO_FELIZ,
    consola: `https://${region}.console.aws.amazon.com/states/home?region=${region}#/v2/executions/details/${executionArn}`,
  }, { "cache-control": "no-store" });
}

async function escanear(TableName, extra = {}) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new ScanCommand({ TableName, ExclusiveStartKey, ...extra }));
    items.push(...r.Items);
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey && items.length < 5000);
  return items;
}

const percentil = (xs, p) => {
  if (!xs.length) return null;
  const o = [...xs].sort((a, b) => a - b);
  return o[Math.min(o.length - 1, Math.ceil((p / 100) * o.length) - 1)];
};

/** Agrega los resúmenes de Trazabilidad: embudo, estados y tiempos. Pura, para poder probarla. */
export function agregar(resumenes, secciones) {
  const porEstado = {};
  for (const r of resumenes) porEstado[r.estado || "SOLICITADA"] = (porEstado[r.estado || "SOLICITADA"] || 0) + 1;
  const cuenta = (campo) => resumenes.filter((r) => r[campo]).length;
  const e2e = resumenes.filter((r) => r.solicitadaEn && r.altaLmsEn).map((r) => ms(r.solicitadaEn, r.altaLmsEn) / 1000);
  const pagoAMatricula = resumenes.filter((r) => r.pagadoEn && r.matriculadoEn).map((r) => ms(r.pagadoEn, r.matriculadoEn) / 1000);
  const capacidad = secciones.reduce((s, x) => s + Number(x.capacidad || 0), 0);
  const disponibles = secciones.reduce((s, x) => s + Number(x.cuposDisponibles || 0), 0);
  return {
    total: resumenes.length,
    porEstado,
    embudo: [
      { etapa: "Solicitadas", valor: cuenta("solicitadaEn") || resumenes.length },
      { etapa: "Cupo reservado", valor: cuenta("reservadaEn") },
      { etapa: "Boleta generada", valor: cuenta("boletaId") },
      { etapa: "Pagadas", valor: cuenta("pagadoEn") },
      { etapa: "Matriculadas", valor: cuenta("matriculadoEn") },
      { etapa: "Alta en LMS", valor: cuenta("altaLmsEn") },
    ],
    tiempos: {
      e2eSeg: { promedio: e2e.length ? e2e.reduce((a, b) => a + b, 0) / e2e.length : null, p50: percentil(e2e, 50), p95: percentil(e2e, 95), max: e2e.length ? Math.max(...e2e) : null, muestras: e2e.length },
      pagoAMatriculaSeg: { promedio: pagoAMatricula.length ? pagoAMatricula.reduce((a, b) => a + b, 0) / pagoAMatricula.length : null, p95: percentil(pagoAMatricula, 95) },
      metaSeg: 12 * 60,
    },
    patrones: {
      duplicadosIgnorados: resumenes.reduce((s, r) => s + Number(r.duplicadosIgnorados || 0), 0),
      devoluciones: cuenta("devueltoEn"),
      reservasVencidas: porEstado.VENCIDA || 0,
      pagosRechazados: porEstado.PAGO_RECHAZADO || 0,
      altasLmsReintentadas: cuenta("altaLmsFallidaEn"),
      pagosSinMatricula: resumenes.filter((r) => r.pagadoEn && !r.matriculadoEn && !r.devueltoEn && !r.devolucionSolicitadaEn && ms(r.pagadoEn, ahoraIso()) > 120000).length,
    },
    ocupacion: {
      capacidad, disponibles, ocupados: capacidad - disponibles,
      pct: capacidad ? ((capacidad - disponibles) / capacidad) * 100 : 0,
      secciones: secciones
        .map((s) => ({ seccionId: s.seccionId, curso: s.curso, capacidad: Number(s.capacidad), disponibles: Number(s.cuposDisponibles) }))
        .sort((a, b) => a.seccionId.localeCompare(b.seccionId)),
    },
    recientes: [...resumenes]
      .sort((a, b) => String(b.actualizadoEn).localeCompare(String(a.actualizadoEn)))
      .slice(0, 15)
      .map((r) => ({ correlationId: r.correlationId, codigoEstudiante: r.codigoEstudiante, seccionId: r.seccionId, estado: r.estado, ultimoEvento: r.ultimoEvento, actualizadoEn: r.actualizadoEn })),
  };
}

async function ejecucionesSaga() {
  const conteo = {};
  await Promise.all(["RUNNING", "SUCCEEDED", "FAILED", "TIMED_OUT", "ABORTED"].map(async (statusFilter) => {
    const r = await sfn.send(new ListExecutionsCommand({ stateMachineArn: env.sagaArn, statusFilter, maxResults: 100 }));
    conteo[statusFilter] = r.executions.length + (r.nextToken ? "+" : "");
  }));
  return conteo;
}

async function metricas() {
  const [resumenes, secciones, sagaConteo] = await Promise.all([
    escanear(env.tablaTrazabilidad, { FilterExpression: "sk = :r", ExpressionAttributeValues: { ":r": "RESUMEN" } }),
    escanear(env.tablaVista),
    ejecucionesSaga().catch((e) => ({ error: e.name })),
  ]);
  return respuesta(200, { ...agregar(resumenes, secciones), saga: sagaConteo, consultadoEn: ahoraIso() }, { "cache-control": "no-store" });
}

export const handler = async (evento) => {
  try {
    switch (evento.routeKey) {
      case "GET /mesa/saga/{correlationId}":
        return await saga(evento.pathParameters.correlationId);
      case "GET /mesa/metricas":
        return await metricas();
      default:
        return respuesta(404, { mensaje: `Ruta no soportada: ${evento.routeKey}` });
    }
  } catch (e) {
    log("ERROR", "Panel falló", { ruta: evento.routeKey, error: e.name, detalle: e.message });
    return respuesta(500, { mensaje: "No se pudo leer el panel", error: e.name, detalle: e.message });
  }
};
