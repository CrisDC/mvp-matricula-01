// Interruptor de Reservas (decisión 1.4 del diseño C4; criterio I5-RNF2).
// Si se apaga, POST /movil/matriculas responde 503 sin tocar el inventario, mientras la consulta de cupos
// sigue mostrando la hora de actualización. Por defecto está ENCENDIDO; apagarlo es una decisión de
// negocio (en el diseño C4 lo hace una prueba sintética; en el MVP lo mueve Operaciones desde la consola).
// El estado vive en la tabla del circuit breaker; la lectura se guarda 10 s en memoria (como AppConfig).
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, env } from "./aws.mjs";
import { log, ahoraIso } from "./util.mjs";

const CLAVE = "config-reservas";
const SEGUNDOS_CACHE = 10;
let cache = { hasta: 0, valor: true };

/** Lectura con caché de 10 s. Si falla la lectura se deja reservar (falla abierta): no se corta el servicio por un error de config. */
export async function reservasHabilitadas(ahora = Date.now()) {
  if (cache.hasta > ahora) return cache.valor;
  let valor = true;
  try {
    const r = await ddb.send(new GetCommand({ TableName: env.tablaCircuito, Key: { nombre: CLAVE } }));
    valor = r.Item?.habilitadas !== false;
  } catch (e) {
    log("WARN", "No se pudo leer el interruptor de reservas; se asume ENCENDIDO", { error: e.name });
  }
  cache = { hasta: ahora + SEGUNDOS_CACHE * 1000, valor };
  return valor;
}

export async function leerInterruptor() {
  const r = await ddb.send(new GetCommand({ TableName: env.tablaCircuito, Key: { nombre: CLAVE } }));
  return { habilitadas: r.Item?.habilitadas !== false, motivo: r.Item?.motivo, cambiadoEn: r.Item?.cambiadoEn };
}

export async function fijarInterruptor(habilitadas, motivo = "") {
  const cambiadoEn = ahoraIso();
  await ddb.send(new UpdateCommand({
    TableName: env.tablaCircuito,
    Key: { nombre: CLAVE },
    UpdateExpression: "SET habilitadas = :h, motivo = :m, cambiadoEn = :t",
    ExpressionAttributeValues: { ":h": !!habilitadas, ":m": String(motivo).slice(0, 200), ":t": cambiadoEn },
  }));
  cache = { hasta: 0, valor: !!habilitadas };
  log("WARN", habilitadas ? "Reservas ENCENDIDAS" : "Reservas APAGADAS", { motivo });
  return { habilitadas: !!habilitadas, motivo, cambiadoEn };
}

export const _reiniciarCache = () => { cache = { hasta: 0, valor: true }; };
