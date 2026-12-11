// Operaciones TI y Soporte: salud de dependencias, interruptores de caos de los mocks
// y reproceso de la cola de errores del LMS.
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { GetQueueAttributesCommand, ReceiveMessageCommand, SendMessageCommand, DeleteMessageCommand } from "@aws-sdk/client-sqs";
import { ddb, sqs, env } from "../lib/aws.mjs";
import { leerEstado } from "../lib/circuito.mjs";
import { leerInterruptor, fijarInterruptor } from "../lib/interruptor.mjs";
import { respuesta, leerCuerpo, log, ahoraIso } from "../lib/util.mjs";

const CONFIG_DEFECTO = { saCaido: false, saLatenciaMs: 4000, saRechazarMatricula: false, lmsCaido: false };

export async function leerConfigMocks() {
  const r = await ddb.send(new GetCommand({ TableName: env.tablaMocks, Key: { pk: "config" } }));
  return { ...CONFIG_DEFECTO, ...(r.Item ?? {}) };
}

async function profundidad(url) {
  const r = await sqs.send(new GetQueueAttributesCommand({
    QueueUrl: url, AttributeNames: ["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"],
  }));
  return { visibles: Number(r.Attributes.ApproximateNumberOfMessages), enVuelo: Number(r.Attributes.ApproximateNumberOfMessagesNotVisible) };
}

async function reprocesarDlq(maximo = 100) {
  let movidos = 0;
  while (movidos < maximo) {
    const r = await sqs.send(new ReceiveMessageCommand({
      QueueUrl: env.dlqLmsUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 1, AttributeNames: ["All"],
    }));
    if (!r.Messages?.length) break;
    for (const m of r.Messages) {
      await sqs.send(new SendMessageCommand({
        QueueUrl: env.colaLmsUrl, MessageBody: m.Body,
        MessageGroupId: m.Attributes?.MessageGroupId ?? "reproceso",
        MessageDeduplicationId: `${m.MessageId}-r${Date.now()}`,
      }));
      await sqs.send(new DeleteMessageCommand({ QueueUrl: env.dlqLmsUrl, ReceiptHandle: m.ReceiptHandle }));
      movidos++;
    }
  }
  log("INFO", "Reproceso de la DLQ del LMS", { movidos });
  return movidos;
}

export const handler = async (evento) => {
  switch (evento.routeKey) {
    case "GET /mesa/salud": {
      const [circuito, colaLms, dlqLms, mocks, reservas] = await Promise.all([
        leerEstado("sistema-academico"), profundidad(env.colaLmsUrl), profundidad(env.dlqLmsUrl), leerConfigMocks(), leerInterruptor(),
      ]);
      return respuesta(200, { sistemaAcademico: circuito, colaLms, dlqLms, mocks, reservas, consultadoEn: ahoraIso() }, { "cache-control": "no-store" });
    }
    case "GET /admin/reservas":
      return respuesta(200, await leerInterruptor(), { "cache-control": "no-store" });
    case "PUT /admin/reservas": {
      const { habilitadas, motivo } = leerCuerpo(evento);
      if (typeof habilitadas !== "boolean") return respuesta(400, { mensaje: "El cuerpo debe ser { habilitadas: true|false, motivo }" });
      return respuesta(200, await fijarInterruptor(habilitadas, motivo));
    }
    case "GET /admin/mocks":
      return respuesta(200, await leerConfigMocks());
    case "PUT /admin/mocks": {
      const cambios = leerCuerpo(evento);
      const nueva = { ...(await leerConfigMocks()) };
      for (const k of Object.keys(CONFIG_DEFECTO)) if (k in cambios) nueva[k] = cambios[k];
      await ddb.send(new PutCommand({ TableName: env.tablaMocks, Item: { ...nueva, pk: "config", cambiadoEn: ahoraIso() } }));
      log("WARN", "Configuración de mocks cambiada (prueba de caos)", nueva);
      return respuesta(200, nueva);
    }
    case "POST /admin/lms/reprocesar":
      return respuesta(200, { movidos: await reprocesarDlq() });
    default:
      return respuesta(404, { mensaje: `Ruta no soportada: ${evento.routeKey}` });
  }
};
