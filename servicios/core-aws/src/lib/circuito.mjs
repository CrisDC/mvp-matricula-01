// Circuit breaker con estado compartido en DynamoDB (D09).
// CERRADO -> (5 fallas) -> ABIERTO -> (60 s) -> SEMIABIERTO -> (1 prueba) -> CERRADO | ABIERTO
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, env } from "./aws.mjs";
import { ErrorNombrado, log } from "./util.mjs";

export const UMBRAL_FALLAS = Number(process.env.CB_UMBRAL_FALLAS || 5);
export const SEGUNDOS_ABIERTO = Number(process.env.CB_SEGUNDOS_ABIERTO || 60);

export async function leerEstado(nombre) {
  const r = await ddb.send(new GetCommand({ TableName: env.tablaCircuito, Key: { nombre } }));
  return r.Item ?? { nombre, estado: "CERRADO", fallas: 0 };
}

/** Métrica en formato EMF: CloudWatch la extrae del log sin llamadas extra. */
function metricaCircuito(nombre, abierto) {
  console.log(JSON.stringify({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{ Namespace: env.namespaceMetricas, Dimensions: [["Dependencia"]], Metrics: [{ Name: "CircuitoAbierto", Unit: "Count" }] }],
    },
    Dependencia: nombre,
    CircuitoAbierto: abierto ? 1 : 0,
  }));
}

/** Decide si se permite la llamada. Solo una ejecución gana la prueba del estado SEMIABIERTO. */
async function permitirLlamada(nombre) {
  const e = await leerEstado(nombre);
  if (e.estado === "CERRADO") return;
  const segundos = (Date.now() - Date.parse(e.abiertoEn || 0)) / 1000;
  if (e.estado === "ABIERTO" && segundos >= SEGUNDOS_ABIERTO) {
    try {
      await ddb.send(new UpdateCommand({
        TableName: env.tablaCircuito,
        Key: { nombre },
        UpdateExpression: "SET estado = :s, pruebaEn = :t",
        ConditionExpression: "estado = :a",
        ExpressionAttributeValues: { ":s": "SEMIABIERTO", ":a": "ABIERTO", ":t": new Date().toISOString() },
      }));
      log("INFO", "Circuito SEMIABIERTO: se envía una llamada de prueba", { dependencia: nombre });
      return;
    } catch (err) {
      if (err.name !== "ConditionalCheckFailedException") throw err;
    }
  }
  throw new ErrorNombrado("CircuitoAbierto", `El circuito de ${nombre} está ${e.estado}; se usa el fallback`, { abiertoEn: e.abiertoEn });
}

async function registrarExito(nombre) {
  const r = await ddb.send(new UpdateCommand({
    TableName: env.tablaCircuito,
    Key: { nombre },
    UpdateExpression: "SET estado = :c, fallas = :z, cerradoEn = :t",
    ExpressionAttributeValues: { ":c": "CERRADO", ":z": 0, ":t": new Date().toISOString() },
    ReturnValues: "UPDATED_OLD",
  }));
  if (r.Attributes?.estado && r.Attributes.estado !== "CERRADO") {
    log("INFO", "Circuito CERRADO: la dependencia se recuperó", { dependencia: nombre });
    metricaCircuito(nombre, false);
  }
}

async function registrarFalla(nombre, motivo) {
  const r = await ddb.send(new UpdateCommand({
    TableName: env.tablaCircuito,
    Key: { nombre },
    UpdateExpression: "SET fallas = if_not_exists(fallas, :z) + :uno, ultimaFalla = :m, ultimaFallaEn = :t, estado = if_not_exists(estado, :c)",
    ExpressionAttributeValues: { ":z": 0, ":uno": 1, ":m": motivo, ":t": new Date().toISOString(), ":c": "CERRADO" },
    ReturnValues: "ALL_NEW",
  }));
  const e = r.Attributes;
  if (e.estado === "SEMIABIERTO" || (e.estado === "CERRADO" && e.fallas >= UMBRAL_FALLAS)) {
    await ddb.send(new UpdateCommand({
      TableName: env.tablaCircuito,
      Key: { nombre },
      UpdateExpression: "SET estado = :a, abiertoEn = :t",
      ExpressionAttributeValues: { ":a": "ABIERTO", ":t": new Date().toISOString() },
    }));
    log("WARN", "Circuito ABIERTO", { dependencia: nombre, fallas: e.fallas, motivo });
    metricaCircuito(nombre, true);
  }
}

/**
 * Ejecuta llamada() protegida. Solo los errores técnicos (Timeout, ErrorTransitorio,
 * 5xx) cuentan como falla; un rechazo de negocio no abre el circuito.
 */
export async function conCircuito(nombre, llamada) {
  await permitirLlamada(nombre);
  try {
    const r = await llamada();
    await registrarExito(nombre);
    return r;
  } catch (e) {
    if (["Timeout", "ErrorTransitorio", "ErrorServidor"].includes(e.name)) await registrarFalla(nombre, e.message);
    else await registrarExito(nombre);
    throw e;
  }
}
