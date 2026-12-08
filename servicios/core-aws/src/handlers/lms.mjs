// Servicio Integración LMS (D10): cola FIFO por estudiante, 5 intentos con espera
// incremental, cola de errores (DLQ) y reproceso.
import { SendMessageCommand, ChangeMessageVisibilityCommand } from "@aws-sdk/client-sqs";
import { sqs, env } from "../lib/aws.mjs";
import { publicar, FUENTE_LMS } from "../lib/eventos.mjs";
import { unaSolaVez } from "../lib/idempotencia.mjs";
import { ErrorNombrado, fetchConTimeout, log } from "../lib/util.mjs";

const MAX_INTENTOS = 5;
const ESPERA_BASE_SEG = Number(process.env.LMS_ESPERA_BASE_SEG || 5);

/** MatriculaConfirmada -> SQS FIFO; el grupo es el estudiante para conservar el orden. */
export const encolarAltaLms = async (eventoEb) => {
  const ce = eventoEb.detail;
  await sqs.send(new SendMessageCommand({
    QueueUrl: env.colaLmsUrl,
    MessageBody: JSON.stringify(ce),
    MessageGroupId: ce.data.codigoEstudiante,
    MessageDeduplicationId: ce.id,
  }));
  log("INFO", "Alta al LMS encolada", { correlationId: ce.correlationid, estudiante: ce.data.codigoEstudiante });
};

async function inscribirEnLms(ce) {
  // En producción: OAuth 2.0 client credentials contra el LMS SaaS (SU5). En el MVP, API mock.
  const d = ce.data;
  const r = await fetchConTimeout(`${env.mockLmsUrl}/inscripciones`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": d.reservaId, "x-correlation-id": ce.correlationid },
    body: JSON.stringify({ codigoEstudiante: d.codigoEstudiante, seccionId: d.seccionId, rol: "ESTUDIANTE", referencia: d.matriculaId }),
  }, 5000);
  if (!r.ok) throw new ErrorNombrado("ErrorTransitorio", `LMS respondió ${r.status}`);
  const json = await r.json();
  await publicar("AltaLmsRealizada", {
    reservaId: d.reservaId, codigoEstudiante: d.codigoEstudiante, seccionId: d.seccionId, inscripcionLmsId: json.inscripcionLmsId,
  }, { correlationId: ce.correlationid, trace: ce.traceparent, fuente: FUENTE_LMS, componente: "integracion-lms" });
}

export const consumidorLms = async (evento) => {
  const fallidos = [];
  for (const rec of evento.Records) {
    const ce = JSON.parse(rec.body);
    const intento = Number(rec.attributes?.ApproximateReceiveCount || 1);
    try {
      await unaSolaVez(`lms#${ce.id}`, () => inscribirEnLms(ce));
    } catch (e) {
      const espera = Math.min(ESPERA_BASE_SEG * 2 ** (intento - 1), 300);
      log("WARN", "Alta al LMS falló", { correlationId: ce.correlationid, intento, error: e.message });
      const ultimo = intento >= MAX_INTENTOS;
      await publicar(ultimo ? "AltaLmsFallida" : "AltaLmsReintento",
        { codigoEstudiante: ce.data.codigoEstudiante, seccionId: ce.data.seccionId, intento, ...(ultimo ? { destino: "DLQ" } : { proximoIntentoSeg: espera }), error: e.message },
        { correlationId: ce.correlationid, trace: ce.traceparent, fuente: FUENTE_LMS, componente: "integracion-lms" }).catch(() => {});
      // Espera incremental entre intentos; tras el último, visibilidad mínima para que SQS lo mueva a la DLQ pronto.
      await sqs.send(new ChangeMessageVisibilityCommand({
        QueueUrl: env.colaLmsUrl, ReceiptHandle: rec.receiptHandle, VisibilityTimeout: ultimo ? 1 : espera,
      })).catch(() => {});
      fallidos.push({ itemIdentifier: rec.messageId });
    }
  }
  return { batchItemFailures: fallidos };
};
