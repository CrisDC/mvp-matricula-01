// Dominio Matrícula: Reservas, pasos de la SAGA (D07) y confirmación de pago idempotente (D08).
import { randomUUID } from "node:crypto";
import { GetCommand, UpdateCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { StartExecutionCommand, SendTaskSuccessCommand, SendTaskFailureCommand } from "@aws-sdk/client-sfn";
import { ddb, sfn, env } from "../lib/aws.mjs";
import { publicar, traceparent as nuevoTrace } from "../lib/eventos.mjs";
import { unaSolaVez } from "../lib/idempotencia.mjs";
import { evaluarElegibilidad } from "../lib/elegibilidad.mjs";
import { reservasHabilitadas } from "../lib/interruptor.mjs";
import { metrica } from "../lib/observabilidad.mjs";
import { sistemaAcademico, pagos } from "../lib/clientes.mjs";
import { ErrorNombrado, log, respuesta, leerCuerpo, cabecera, ahoraIso } from "../lib/util.mjs";

const candado = (codigo, seccionId) => `CANDADO#${codigo}#${seccionId}`;
const leerReserva = async (id) => (await ddb.send(new GetCommand({ TableName: env.tablaReservas, Key: { pk: id } }))).Item;

// ---------------------------------------------------------------------------
// API de Canal Móvil: POST /movil/matriculas  -> inicia la SAGA
// ---------------------------------------------------------------------------
export const iniciarMatricula = async (evento) => {
  const { codigoEstudiante, seccionId } = leerCuerpo(evento);
  if (!codigoEstudiante || !seccionId) return respuesta(400, { mensaje: "codigoEstudiante y seccionId son obligatorios" });

  // Interruptor de Reservas (I5-RNF2): apagado, no se toca el inventario.
  if (!(await reservasHabilitadas())) {
    metrica("ReservasBloqueadasInterruptor");
    return respuesta(503, {
      codigo: "RESERVAS_DESHABILITADAS",
      mensaje: "La reserva no está disponible en este momento, inténtalo en unos minutos",
    }, { "retry-after": "60" });
  }

  // Idempotency-Key del cliente = ID de correlación. Un doble clic no crea otra matrícula.
  const clave = cabecera(evento, "idempotency-key");
  if (clave && !/^[A-Za-z0-9_-]{8,64}$/.test(clave)) return respuesta(400, { mensaje: "Idempotency-Key inválida" });
  const correlationId = clave || randomUUID();
  const trace = nuevoTrace(cabecera(evento, "traceparent"));

  metrica("SolicitudesMatricula");
  const eleg = await evaluarElegibilidad(codigoEstudiante, seccionId);
  if (eleg.seccionNoExiste) return respuesta(404, { mensaje: eleg.motivos[0] });
  if (!eleg.elegible) return respuesta(422, { mensaje: "No cumple los requisitos de la sección", motivos: eleg.motivos });
  if (eleg.seccion.cuposDisponibles <= 0) {
    return respuesta(409, { mensaje: "Sección sin cupos", actualizadoEn: eleg.seccion.actualizadoEn });
  }

  try {
    await sfn.send(new StartExecutionCommand({
      stateMachineArn: env.sagaArn,
      name: correlationId, // nombre único: Step Functions rechaza una segunda ejecución igual
      input: JSON.stringify({ correlationId, codigoEstudiante, seccionId, traceparent: trace, elegibilidadProvisional: !!eleg.provisional }),
    }));
  } catch (e) {
    if (e.name === "ExecutionAlreadyExists") {
      return respuesta(202, { correlationId, estado: "EN_PROCESO", duplicado: true, seguimiento: `/movil/matriculas/${correlationId}` });
    }
    throw e;
  }
  await publicar("MatriculaSolicitada", { codigoEstudiante, seccionId, elegibilidadProvisional: !!eleg.provisional }, { correlationId, trace, componente: "api-canal-movil" });
  return respuesta(202, {
    correlationId,
    estado: "EN_PROCESO",
    elegibilidad: { provisional: !!eleg.provisional, fuente: eleg.fuente },
    seguimiento: `/movil/matriculas/${correlationId}`,
  }, { "x-correlation-id": correlationId });
};

// ---------------------------------------------------------------------------
// SAGA: ReservarCupo / LiberarCupo (escritura condicional atómica, D06)
// ---------------------------------------------------------------------------
export const reservaCommand = async (entrada) => {
  return entrada.accion === "liberar" ? liberar(entrada) : reservar(entrada);
};

async function reservar({ correlationId, codigoEstudiante, seccionId, traceparent }) {
  const ahora = new Date();
  const venceEn = new Date(ahora.getTime() + env.minutosReserva * 60000).toISOString();
  try {
    await ddb.send(new TransactWriteCommand({
      TransactItems: [
        { Update: {
          TableName: env.tablaCupos, Key: { seccionId },
          UpdateExpression: "SET cuposDisponibles = cuposDisponibles - :uno, version = version + :uno, actualizadoEn = :t",
          ConditionExpression: "attribute_exists(seccionId) AND cuposDisponibles > :cero",
          ExpressionAttributeValues: { ":uno": 1, ":cero": 0, ":t": ahora.toISOString() },
        } },
        { Put: {
          TableName: env.tablaReservas,
          Item: { pk: correlationId, tipo: "RESERVA", correlationId, codigoEstudiante, seccionId, estado: "RESERVADA", creadaEn: ahora.toISOString(), venceEn },
          ConditionExpression: "attribute_not_exists(pk)",
        } },
        { Put: {
          TableName: env.tablaReservas,
          Item: { pk: candado(codigoEstudiante, seccionId), tipo: "CANDADO", correlationId, estado: "ACTIVA", creadoEn: ahora.toISOString() },
          ConditionExpression: "attribute_not_exists(pk) OR estado = :liberada",
          ExpressionAttributeValues: { ":liberada": "LIBERADA" },
        } },
      ],
    }));
  } catch (e) {
    if (e.name !== "TransactionCanceledException") throw e;
    const [cupo, reserva, lock] = (e.CancellationReasons || []).map((r) => r.Code);
    if (reserva === "ConditionalCheckFailed") {
      // Reintento del mismo paso: la reserva ya existe, se devuelve tal cual (idempotente).
      const existente = await leerReserva(correlationId);
      if (existente?.estado === "RESERVADA") return { ...(await datosSeccion(seccionId)), reservaId: correlationId, venceEn: existente.venceEn };
    }
    if (cupo === "ConditionalCheckFailed") metrica("ReservasSinCupo");
    if (cupo === "ConditionalCheckFailed") throw new ErrorNombrado("SinCupo", `La sección ${seccionId} no tiene cupos`);
    if (lock === "ConditionalCheckFailed") throw new ErrorNombrado("ReservaDuplicada", "El estudiante ya tiene una reserva o matrícula activa en la sección");
    throw new ErrorNombrado("ErrorTransitorio", `Transacción cancelada: ${e.message}`);
  }
  metrica("ReservasCreadas");
  const seccion = await datosSeccion(seccionId);
  await publicar("ReservaCreada", { reservaId: correlationId, codigoEstudiante, seccionId, venceEn, cuposRestantes: seccion.cuposRestantes },
    { correlationId, trace: traceparent, componente: "reservas" });
  return { ...seccion, reservaId: correlationId, venceEn };
}

async function datosSeccion(seccionId) {
  const { Item: c } = await ddb.send(new GetCommand({ TableName: env.tablaCupos, Key: { seccionId } }));
  return { curso: c.curso, docente: c.docente, horario: c.horario, precio: c.precio, cuposRestantes: c.cuposDisponibles };
}

async function liberar({ correlationId, motivo = "ERROR_TECNICO", traceparent }) {
  const reserva = await leerReserva(correlationId);
  if (!reserva) return { liberada: false, motivo: "Reserva inexistente" };
  const estadoFinal = motivo === "PAGO_NO_RECIBIDO" ? "VENCIDA" : "LIBERADA";
  const t = ahoraIso();
  try {
    await ddb.send(new TransactWriteCommand({
      TransactItems: [
        { Update: {
          TableName: env.tablaReservas, Key: { pk: correlationId },
          UpdateExpression: "SET estado = :f, motivoLiberacion = :m, liberadaEn = :t REMOVE taskToken",
          ConditionExpression: "estado IN (:r, :p)",
          ExpressionAttributeValues: { ":f": estadoFinal, ":m": motivo, ":t": t, ":r": "RESERVADA", ":p": "PAGADA" },
        } },
        { Update: {
          TableName: env.tablaCupos, Key: { seccionId: reserva.seccionId },
          UpdateExpression: "SET cuposDisponibles = cuposDisponibles + :uno, version = version + :uno, actualizadoEn = :t",
          ExpressionAttributeValues: { ":uno": 1, ":t": t },
        } },
        { Update: {
          TableName: env.tablaReservas, Key: { pk: candado(reserva.codigoEstudiante, reserva.seccionId) },
          UpdateExpression: "SET estado = :l",
          ConditionExpression: "correlationId = :c",
          ExpressionAttributeValues: { ":l": "LIBERADA", ":c": correlationId },
        } },
      ],
    }));
  } catch (e) {
    if (e.name === "TransactionCanceledException") return { liberada: false, idempotente: true, estado: reserva.estado };
    throw e;
  }
  metrica(estadoFinal === "VENCIDA" ? "ReservasVencidas" : "ReservasLiberadas");
  await publicar("ReservaLiberada", { reservaId: correlationId, codigoEstudiante: reserva.codigoEstudiante, seccionId: reserva.seccionId, motivo },
    { correlationId, trace: traceparent, componente: "reservas" });
  return { liberada: true, estado: estadoFinal };
}

// ---------------------------------------------------------------------------
// SAGA: SolicitarBoleta (comando a Pagos en Azure) y EsperarPago (callback)
// ---------------------------------------------------------------------------
export const solicitarBoleta = async ({ correlationId, codigoEstudiante, seccionId, reserva, traceparent }) => {
  const boleta = await pagos("/api/boletas", {
    reservaId: correlationId, codigoEstudiante, seccionId, concepto: `Matrícula ${reserva.curso} (${seccionId})`,
    monto: reserva.precio, moneda: "PEN", correlationId, venceEn: reserva.venceEn,
  }, { idempotencyKey: correlationId, correlationId, traceparent });
  await ddb.send(new UpdateCommand({
    TableName: env.tablaReservas, Key: { pk: correlationId },
    UpdateExpression: "SET boletaId = :b, monto = :m",
    ExpressionAttributeValues: { ":b": boleta.boletaId, ":m": boleta.monto },
  }));
  return { boletaId: boleta.boletaId, monto: boleta.monto, moneda: boleta.moneda };
};

export const registrarEsperaPago = async ({ taskToken, correlationId, boletaId }) => {
  await ddb.send(new UpdateCommand({
    TableName: env.tablaReservas, Key: { pk: correlationId },
    UpdateExpression: "SET taskToken = :t, esperandoPagoDesde = :a",
    ConditionExpression: "estado = :r",
    ExpressionAttributeValues: { ":t": taskToken, ":a": ahoraIso(), ":r": "RESERVADA" },
  }));
  log("INFO", "SAGA esperando el evento de pago", { correlationId, boletaId });
  return { esperando: true };
};

// ---------------------------------------------------------------------------
// ConfirmarPago: consume PagoConfirmado / PagoRechazado (vienen de Azure por el Puente)
// ---------------------------------------------------------------------------
async function devolver(datosPago, motivo, correlationId, trace) {
  const r = await pagos("/api/devoluciones", { ...datosPago, motivo }, {
    idempotencyKey: `dev-${datosPago.pagoId}`, correlationId, traceparent: trace,
  });
  metrica("DevolucionesSolicitadas");
  await publicar("DevolucionSolicitada", { pagoId: datosPago.pagoId, boletaId: datosPago.boletaId, monto: datosPago.monto, motivo },
    { correlationId, trace, componente: "orquestador" });
  return r;
}

export const confirmarPago = async (eventoEb) => {
  const ce = eventoEb.detail;
  const tipo = eventoEb["detail-type"];
  const correlationId = ce.correlationid;
  const r = await unaSolaVez(`confirmarPago#${ce.id}`, () => procesarPago(tipo, ce));
  if (r.duplicado) {
    metrica("EventosDuplicadosIgnorados");
    log("WARN", "Evento de pago repetido: se ignora (consumidor idempotente)", { eventoId: ce.id, tipo, correlationId });
    await publicar("EventoDuplicadoIgnorado", { eventoId: ce.id, tipoOriginal: tipo, consumidor: "ConfirmarPago" },
      { correlationId, trace: ce.traceparent, componente: "confirmar-pago" });
  }
  return r;
};

async function procesarPago(tipo, ce) {
  const d = ce.data;
  const correlationId = ce.correlationid;
  const reserva = await leerReserva(d.reservaId);

  if (tipo === "PagoRechazado") {
    if (reserva?.taskToken && reserva.estado === "RESERVADA") {
      await sfn.send(new SendTaskFailureCommand({ taskToken: reserva.taskToken, error: "PagoRechazado", cause: d.motivo ?? "Rechazado por la pasarela" }));
    }
    return { accion: "saga-notificada-rechazo" };
  }

  if (!reserva) {
    await devolver(d, "RESERVA_INEXISTENTE", correlationId, ce.traceparent);
    return { accion: "devolucion" };
  }

  try {
    await ddb.send(new UpdateCommand({
      TableName: env.tablaReservas, Key: { pk: d.reservaId },
      UpdateExpression: "SET estado = :p, pagoId = :id, pagadaEn = :t",
      ConditionExpression: "estado = :r AND attribute_exists(taskToken)",
      ExpressionAttributeValues: { ":p": "PAGADA", ":id": d.pagoId, ":t": ahoraIso(), ":r": "RESERVADA" },
    }));
  } catch (e) {
    if (e.name !== "ConditionalCheckFailedException") throw e;
    const actual = await leerReserva(d.reservaId);
    if (actual.estado === "RESERVADA" && !actual.taskToken) {
      // El evento llegó antes de que la SAGA guardara su token: se reintenta.
      throw new ErrorNombrado("ErrorTransitorio", "La SAGA aún no registra la espera del pago");
    }
    if (actual.pagoId === d.pagoId) return { accion: "ya-aplicado" };
    // Otro pago para la misma reserva, o un pago que llegó con la reserva vencida.
    const motivo = ["VENCIDA", "LIBERADA"].includes(actual.estado) ? "PAGO_FUERA_DE_PLAZO" : "PAGO_DUPLICADO";
    await devolver(d, motivo, correlationId, ce.traceparent);
    return { accion: "devolucion", motivo };
  }

  try {
    await sfn.send(new SendTaskSuccessCommand({
      taskToken: reserva.taskToken,
      output: JSON.stringify({ pagoId: d.pagoId, boletaId: d.boletaId, monto: d.monto, moneda: d.moneda }),
    }));
  } catch (e) {
    if (["TaskTimedOut", "TaskDoesNotExist", "InvalidToken"].includes(e.name)) {
      await devolver(d, "PAGO_FUERA_DE_PLAZO", correlationId, ce.traceparent);
      return { accion: "devolucion", motivo: "PAGO_FUERA_DE_PLAZO" };
    }
    throw e;
  }
  return { accion: "saga-reanudada" };
}

// ---------------------------------------------------------------------------
// SAGA: RegistrarMatricula (Sistema Académico) y compensación SolicitarDevolucion
// ---------------------------------------------------------------------------
export const registrarMatricula = async ({ correlationId, codigoEstudiante, seccionId, pago }) => {
  let r;
  try {
    r = await sistemaAcademico("registrarMatricula", { reservaId: correlationId, codigoEstudiante, seccionId, pagoId: pago.pagoId });
  } catch (e) {
    if (e.name === "RechazoSistemaAcademico") {
      metrica("MatriculasRechazadas");
      throw new ErrorNombrado("MatriculaRechazada", e.message);
    }
    throw new ErrorNombrado("ErrorTransitorio", `Sistema Académico no disponible: ${e.message}`);
  }
  const actualizada = await ddb.send(new UpdateCommand({
    TableName: env.tablaReservas, Key: { pk: correlationId },
    UpdateExpression: "SET estado = :m, matriculaId = :id, matriculadaEn = :t REMOVE taskToken",
    ExpressionAttributeValues: { ":m": "MATRICULADA", ":id": r.data.matriculaId, ":t": ahoraIso() },
    ReturnValues: "ALL_NEW",
  }));
  metrica("MatriculasConfirmadas");
  // Tiempo de punta a punta (reserva -> matrícula): meta del caso, menos de 12 minutos.
  const creada = Date.parse(actualizada?.Attributes?.creadaEn ?? "");
  if (Number.isFinite(creada)) metrica("TiempoMatriculaSeg", Math.round((Date.now() - creada) / 1000), "Seconds");
  return { matriculaId: r.data.matriculaId };
};

export const solicitarDevolucion = async ({ correlationId, pago, traceparent, error }) => {
  const causa = error?.Cause ? safeJson(error.Cause)?.errorMessage ?? error.Cause : "Matrícula no registrada";
  await devolver({ ...pago, reservaId: correlationId }, "MATRICULA_RECHAZADA", correlationId, traceparent);
  return { devolucionSolicitada: true, causa };
};

function safeJson(t) {
  try { return JSON.parse(t); } catch { return null; }
}
