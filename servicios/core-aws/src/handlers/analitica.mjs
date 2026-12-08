// Exportador por lotes S3 bronze -> BigQuery bronze (ADR D13, batch programado).
// Reemplaza a BigQuery Data Transfer Service desde S3, que necesita llaves de un usuario IAM
// (AWS Academy no permite crearlos). Se ejecuta cada hora con EventBridge Scheduler y también
// a pedido con POST /admin/analitica/exportar (para la demo).
// Entrega "al menos una vez": la vista silver deduplica por id del CloudEvent.
import { gunzipSync } from "node:zlib";
import { ListObjectsV2Command, GetObjectCommand } from "@aws-sdk/client-s3";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { s3, ddb, env } from "../lib/aws.mjs";
import { tokenGcp, insertarBigQuery } from "../lib/gcp.mjs";
import { log, respuesta } from "../lib/util.mjs";

const CLAVE_CHECKPOINT = "exportador-bigquery#checkpoint";
const SOLAPE_MS = 10 * 60 * 1000;   // vuelve a mirar 10 min hacia atrás: Firehose puede entregar tarde
const MAX_OBJETOS = Number(process.env.EXPORTADOR_MAX_OBJETOS || 200);
const LOTE = 500;
const DIAS_INICIALES = Number(process.env.EXPORTADOR_DIAS_INICIALES || 7); // primera ejecución sin checkpoint

const prefijoDia = (d) => `eventos/anio=${d.getUTCFullYear()}/mes=${String(d.getUTCMonth() + 1).padStart(2, "0")}/dia=${String(d.getUTCDate()).padStart(2, "0")}/`;

/** Convierte un registro de Firehose (JSON por línea) en una fila de BigQuery. */
export function aFila(linea) {
  const e = JSON.parse(linea);
  return {
    insertId: e.id,
    json: {
      id: e.id, tipo: e.tipo, fuente: e.fuente, tiempo: e.tiempo, correlationid: e.correlationid,
      data: JSON.stringify(e.data ?? null), // columna JSON: insertAll la recibe como texto
    },
  };
}

async function listarPendientes(desde) {
  const dias = [];
  for (let t = Math.min(desde, Date.now()) - 86400000; t <= Date.now() + 86400000; t += 86400000) dias.push(prefijoDia(new Date(t)));
  const objetos = new Map();
  for (const Prefix of [...new Set(dias)]) {
    let ContinuationToken;
    do {
      const r = await s3.send(new ListObjectsV2Command({ Bucket: env.bucketBronze, Prefix, ContinuationToken }));
      for (const o of r.Contents || []) if (o.LastModified.getTime() > desde) objetos.set(o.Key, o);
      ContinuationToken = r.NextContinuationToken;
    } while (ContinuationToken);
  }
  return [...objetos.values()].sort((a, b) => a.LastModified - b.LastModified).slice(0, MAX_OBJETOS);
}

export async function exportar() {
  const cp = (await ddb.send(new GetCommand({ TableName: env.tablaIdempotencia, Key: { clave: CLAVE_CHECKPOINT } }))).Item;
  const desde = cp?.hasta ? cp.hasta - SOLAPE_MS : Date.now() - DIAS_INICIALES * 86400000;
  const objetos = await listarPendientes(desde);
  if (!objetos.length) return { objetos: 0, filas: 0, errores: 0, mensaje: "sin eventos nuevos" };

  const token = await tokenGcp();
  let filas = 0, errores = 0, hasta = cp?.hasta ?? 0;
  for (const o of objetos) {
    const cuerpo = await s3.send(new GetObjectCommand({ Bucket: env.bucketBronze, Key: o.Key }));
    let texto = Buffer.from(await cuerpo.Body.transformToByteArray());
    if (texto[0] === 0x1f && texto[1] === 0x8b) texto = gunzipSync(texto);
    const lineas = texto.toString("utf8").split("\n").filter((l) => l.trim());
    const lote = [];
    for (const l of lineas) {
      try { lote.push(aFila(l)); } catch { errores++; }
    }
    for (let i = 0; i < lote.length; i += LOTE) {
      const r = await insertarBigQuery({ proyecto: env.gcpProyecto, dataset: env.bqDatasetBronze, tabla: "eventos_raw", filas: lote.slice(i, i + LOTE), token });
      errores += r.errores;
      if (r.errores) log("WARN", "Filas rechazadas por BigQuery", { objeto: o.Key, detalle: r.detalle });
    }
    filas += lote.length;
    hasta = Math.max(hasta, o.LastModified.getTime());
    await ddb.send(new PutCommand({ TableName: env.tablaIdempotencia, Item: { clave: CLAVE_CHECKPOINT, hasta, actualizadoEn: new Date().toISOString(), ultimoObjeto: o.Key } }));
  }
  const res = { objetos: objetos.length, filas, errores, hasta: new Date(hasta).toISOString() };
  log("INFO", "Exportación a BigQuery terminada", res);
  return res;
}

/** Programado (EventBridge Scheduler) o vía API (POST /admin/analitica/exportar). */
export const handler = async (evento) => {
  const r = await exportar();
  return evento?.requestContext ? respuesta(200, r) : r;
};
