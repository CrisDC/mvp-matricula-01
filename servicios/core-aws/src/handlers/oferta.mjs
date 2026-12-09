// Servicio Oferta y Cupos (CQRS, D05).
// - cargaOferta: al abrir la campaña copia la oferta del Sistema Académico al modelo de escritura (Cupos).
// - proyectorOferta: DynamoDB Streams de Cupos -> VistaOferta (modelo de lectura).
// - consultaOferta: lee solo VistaOferta; ninguna consulta de campaña llega al Sistema Académico.
// - elegibilidad: prerrequisitos y deuda vía Adaptador, con fallback si el circuito está abierto.
import { PutCommand, ScanCommand, DeleteCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import { unmarshall } from "@aws-sdk/util-dynamodb";
import { ddb, env } from "../lib/aws.mjs";
import { leerEstado } from "../lib/circuito.mjs";
import { evaluarElegibilidad } from "../lib/elegibilidad.mjs";
import { sistemaAcademico } from "../lib/clientes.mjs";
import { log, respuesta, ahoraIso } from "../lib/util.mjs";

export const cargaOferta = async () => {
  const { data } = await sistemaAcademico("oferta", {});
  const version = Date.now(); // una recarga siempre gana a versiones anteriores en la vista
  for (const s of data.secciones) {
    await ddb.send(new PutCommand({
      TableName: env.tablaCupos,
      Item: { ...s, cuposDisponibles: s.capacidad, version, actualizadoEn: ahoraIso() },
    }));
  }
  log("INFO", "Oferta cargada desde el Sistema Académico", { secciones: data.secciones.length });
  return respuesta(200, { mensaje: "Campaña abierta: oferta y cupos cargados", secciones: data.secciones.length });
};

export const proyectorOferta = async (evento) => {
  const fallidos = [];
  for (const r of evento.Records) {
    try {
      if (r.eventName === "REMOVE") {
        const { seccionId } = unmarshall(r.dynamodb.Keys);
        await ddb.send(new DeleteCommand({ TableName: env.tablaVista, Key: { seccionId } }));
        continue;
      }
      const c = unmarshall(r.dynamodb.NewImage);
      await ddb.send(new PutCommand({
        TableName: env.tablaVista,
        Item: {
          seccionId: c.seccionId, cursoId: c.cursoId, curso: c.curso, docente: c.docente, horario: c.horario,
          modalidad: c.modalidad, creditos: c.creditos, precio: c.precio, prerrequisitos: c.prerrequisitos,
          capacidad: c.capacidad, cuposDisponibles: c.cuposDisponibles,
          estado: c.cuposDisponibles > 0 ? "DISPONIBLE" : "AGOTADO",
          version: c.version, actualizadoEn: c.actualizadoEn, proyectadoEn: ahoraIso(),
        },
        // Un registro viejo o repetido del stream no pisa una versión más nueva.
        ConditionExpression: "attribute_not_exists(seccionId) OR version < :v",
        ExpressionAttributeValues: { ":v": c.version },
      }));
    } catch (e) {
      if (e.name === "ConditionalCheckFailedException") continue;
      log("ERROR", "Proyector de oferta falló", { error: e.message });
      fallidos.push({ itemIdentifier: r.dynamodb.SequenceNumber });
    }
  }
  return { batchItemFailures: fallidos };
};

// Envoltura: cualquier error queda en el log con su causa (antes un 500 no dejaba rastro).
export const consultaOferta = async (evento) => {
  try {
    return await leerOferta(evento);
  } catch (e) {
    log("ERROR", "Consulta de oferta falló", { error: e.name, detalle: e.message, ruta: evento?.routeKey });
    return respuesta(500, { mensaje: "No se pudo leer la oferta", error: e.name, detalle: e.message });
  }
};

async function leerOferta(evento) {
  const seccionId = evento.pathParameters?.seccionId;
  const circuito = await leerEstado("sistema-academico").catch((e) => {
    log("WARN", "No se pudo leer el circuito; se asume CERRADO", { error: e.name });
    return { estado: "CERRADO" };
  });
  const contingencia = circuito.estado !== "CERRADO";
  if (seccionId) {
    const r = await ddb.send(new GetCommand({ TableName: env.tablaVista, Key: { seccionId } }));
    if (!r.Item) return respuesta(404, { mensaje: `Sección ${seccionId} no encontrada` });
    return respuesta(200, { seccion: r.Item, fuente: "vista-oferta", modoContingencia: contingencia });
  }
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new ScanCommand({ TableName: env.tablaVista, ExclusiveStartKey }));
    items.push(...r.Items);
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  items.sort((a, b) => String(a.seccionId).localeCompare(String(b.seccionId)));
  const actualizadoEn = items.reduce((m, i) => (i.actualizadoEn > m ? i.actualizadoEn : m), "");
  return respuesta(200, {
    secciones: items,
    actualizadoEn,
    fuente: "vista-oferta",
    modoContingencia: contingencia,
    sistemaAcademico: { circuito: circuito.estado, desde: circuito.abiertoEn },
    mensaje: contingencia
      ? "El Sistema Académico no responde: se muestran los cupos con su hora de actualización."
      : "Cupos actualizados por eventos (5 s o menos).",
  }, { "cache-control": "no-store" });
}

export const elegibilidad = async (evento) => {
  const codigo = evento.pathParameters?.codigo;
  const seccionId = evento.queryStringParameters?.seccionId;
  if (!seccionId) return respuesta(400, { mensaje: "Falta el parámetro seccionId" });
  const r = await evaluarElegibilidad(codigo, seccionId);
  return respuesta(r.seccionNoExiste ? 404 : 200, r);
};
