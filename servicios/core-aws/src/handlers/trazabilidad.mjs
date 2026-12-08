// Servicio Trazabilidad (D12): una consulta por ID de correlación muestra reserva, pago,
// matrícula y LMS; alerta si más del 2% de pagos no tiene matrícula.
import { PutCommand, UpdateCommand, QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { PutMetricDataCommand } from "@aws-sdk/client-cloudwatch";
import { ddb, cloudwatch, env } from "../lib/aws.mjs";
import { log, respuesta, ahoraIso } from "../lib/util.mjs";

// Rango del estado: un evento que llega fuera de orden no hace retroceder el resumen.
const ESTADOS = {
  MatriculaSolicitada: ["SOLICITADA", 1],
  ReservaCreada: ["RESERVADA", 2],
  BoletaGenerada: ["BOLETA_GENERADA", 3],
  PagoRechazado: ["PAGO_RECHAZADO", 4],
  PagoConfirmado: ["PAGADA", 4],
  MatriculaConfirmada: ["MATRICULADA", 5],
  AltaLmsRealizada: ["COMPLETADA", 6],
  ReservaRechazada: ["RECHAZADA", 7],
  ReservaLiberada: [null, 7], // VENCIDA o LIBERADA según el motivo
  DevolucionRealizada: ["DEVUELTA", 8],
};

const CAMPOS = {
  MatriculaSolicitada: (d) => ({ solicitadaEn: true }),
  ReservaCreada: (d) => ({ reservadaEn: true, venceEn: d.venceEn }),
  BoletaGenerada: (d) => ({ boletaId: d.boletaId, monto: d.monto }),
  PagoConfirmado: (d) => ({ pagadoEn: true, pagoId: d.pagoId }),
  MatriculaConfirmada: (d) => ({ matriculadoEn: true, matriculaId: d.matriculaId }),
  AltaLmsRealizada: (d) => ({ altaLmsEn: true }),
  AltaLmsFallida: (d) => ({ altaLmsFallidaEn: true }),
  ReservaLiberada: (d) => ({ liberadaEn: true, motivoLiberacion: d.motivo }),
  DevolucionSolicitada: (d) => ({ devolucionSolicitadaEn: true }),
  DevolucionRealizada: (d) => ({ devueltoEn: true }),
};

async function proyectar(sobre) {
  const ce = sobre.detail;
  const tipo = sobre["detail-type"];
  const correlationId = ce?.correlationid;
  if (!correlationId) return;
  const d = ce.data || {};
  const nube = String(ce.source).includes("/pagos/") ? "Azure" : "AWS";

  await ddb.send(new PutCommand({
    TableName: env.tablaTrazabilidad,
    Item: {
      correlationId, sk: `EV#${ce.time}#${ce.id}`, tipoItem: "EVENTO", tipo, nube,
      fuente: ce.source, cloudEventId: ce.id, time: ce.time, traceparent: ce.traceparent, data: d,
    },
  }));

  const sets = ["actualizadoEn = :ahora", "ultimoEvento = :tipo", "tipoItem = :res"];
  const valores = { ":ahora": ahoraIso(), ":tipo": tipo, ":res": "RESUMEN" };
  const nombres = {};
  if (d.codigoEstudiante) { sets.push("codigoEstudiante = :cod"); valores[":cod"] = d.codigoEstudiante; }
  if (d.seccionId) { sets.push("seccionId = :sec"); valores[":sec"] = d.seccionId; }
  for (const [campo, valor] of Object.entries(CAMPOS[tipo]?.(d) ?? {})) {
    if (valor === undefined) continue;
    nombres[`#${campo}`] = campo;
    valores[`:${campo}`] = valor === true ? ce.time : valor;
    sets.push(`#${campo} = :${campo}`);
  }
  let expr = `SET ${sets.join(", ")}`;
  if (tipo === "EventoDuplicadoIgnorado") { expr += " ADD duplicadosIgnorados :uno"; valores[":uno"] = 1; }
  await ddb.send(new UpdateCommand({
    TableName: env.tablaTrazabilidad, Key: { correlationId, sk: "RESUMEN" },
    UpdateExpression: expr, ExpressionAttributeValues: valores,
    ...(Object.keys(nombres).length ? { ExpressionAttributeNames: nombres } : {}),
  }));

  const def = ESTADOS[tipo];
  if (!def) return;
  const estado = def[0] ?? (d.motivo === "PAGO_NO_RECIBIDO" ? "VENCIDA" : "LIBERADA");
  try {
    await ddb.send(new UpdateCommand({
      TableName: env.tablaTrazabilidad, Key: { correlationId, sk: "RESUMEN" },
      UpdateExpression: "SET estado = :e, rango = :r",
      ConditionExpression: "attribute_not_exists(rango) OR rango < :r",
      ExpressionAttributeValues: { ":e": estado, ":r": def[1] },
    }));
  } catch (e) {
    if (e.name !== "ConditionalCheckFailedException") throw e;
  }
}

export const proyectorTrazabilidad = async (evento) => {
  const fallidos = [];
  for (const rec of evento.Records) {
    try {
      await proyectar(JSON.parse(rec.body));
    } catch (e) {
      log("ERROR", "Proyector de trazabilidad falló", { error: e.message });
      fallidos.push({ itemIdentifier: rec.messageId });
    }
  }
  return { batchItemFailures: fallidos };
};

async function porCorrelacion(correlationId) {
  const r = await ddb.send(new QueryCommand({
    TableName: env.tablaTrazabilidad,
    KeyConditionExpression: "correlationId = :c",
    ExpressionAttributeValues: { ":c": correlationId },
  }));
  const resumen = r.Items.find((i) => i.sk === "RESUMEN");
  const eventos = r.Items.filter((i) => i.sk !== "RESUMEN").sort((a, b) => a.sk.localeCompare(b.sk));
  return { resumen, eventos };
}

export const consultaTrazabilidad = async (evento) => {
  const ruta = evento.routeKey;
  const p = evento.pathParameters || {};

  if (ruta === "GET /mesa/estudiantes/{codigo}") {
    const r = await ddb.send(new QueryCommand({
      TableName: env.tablaTrazabilidad, IndexName: "porEstudiante",
      KeyConditionExpression: "codigoEstudiante = :c", ExpressionAttributeValues: { ":c": p.codigo },
      ScanIndexForward: false,
    }));
    return respuesta(200, { codigoEstudiante: p.codigo, matriculas: r.Items });
  }

  const { resumen, eventos } = await porCorrelacion(p.correlationId);
  if (!resumen) return respuesta(404, { mensaje: "No hay eventos para ese ID de correlación (aún)" });

  if (ruta === "GET /movil/matriculas/{correlationId}") {
    // Vista del estudiante: estado y línea de tiempo resumida.
    return respuesta(200, {
      correlationId: p.correlationId, estado: resumen.estado, seccionId: resumen.seccionId,
      boletaId: resumen.boletaId, monto: resumen.monto, venceEn: resumen.venceEn, matriculaId: resumen.matriculaId,
      lineaDeTiempo: eventos.map((e) => ({ tipo: e.tipo, time: e.time })),
    }, { "cache-control": "no-store" });
  }

  const region = process.env.AWS_REGION;
  const ejecucion = `${env.sagaArn.replace(":stateMachine:", ":execution:")}:${p.correlationId}`;
  return respuesta(200, {
    resumen,
    eventos,
    saga: {
      executionArn: ejecucion,
      consola: `https://${region}.console.aws.amazon.com/states/home?region=${region}#/v2/executions/details/${ejecucion}`,
    },
  }, { "cache-control": "no-store" });
};

/** Programado cada minuto: % de pagos confirmados sin matrícula ni devolución. */
export const alertaPagosSinMatricula = async () => {
  const umbralSeg = Number(process.env.SEGUNDOS_GRACIA_MATRICULA || 120);
  let pagados = 0;
  const sinMatricula = [];
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new ScanCommand({
      TableName: env.tablaTrazabilidad,
      FilterExpression: "sk = :r AND attribute_exists(pagadoEn)",
      ExpressionAttributeValues: { ":r": "RESUMEN" },
      ExclusiveStartKey,
    }));
    for (const i of r.Items) {
      pagados++;
      const edad = (Date.now() - Date.parse(i.pagadoEn)) / 1000;
      if (!i.matriculadoEn && !i.devueltoEn && !i.devolucionSolicitadaEn && edad > umbralSeg) sinMatricula.push(i.correlationId);
    }
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);

  const pct = pagados ? (sinMatricula.length / pagados) * 100 : 0;
  await cloudwatch.send(new PutMetricDataCommand({
    Namespace: env.namespaceMetricas,
    MetricData: [
      { MetricName: "PagosSinMatriculaPct", Value: pct, Unit: "Percent" },
      { MetricName: "PagosSinMatricula", Value: sinMatricula.length, Unit: "Count" },
      { MetricName: "PagosConfirmados", Value: pagados, Unit: "Count" },
    ],
  }));
  log(pct > 2 ? "WARN" : "INFO", "Control de pagos sin matrícula", { pagados, sinMatricula: sinMatricula.length, pct, ids: sinMatricula.slice(0, 20) });
  return { pagados, sinMatricula: sinMatricula.length, pct };
};
