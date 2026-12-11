// OutboxRelay (Outbox -> Service Bus), PuenteEventos (Service Bus -> AWS) y reenvío
// manual de eventos para la prueba "mismo evento de pago dos veces" (I6-RNF1).
const { app } = require("@azure/functions");
const { ServiceBusClient } = require("@azure/service-bus");
const { tabla, json } = require("../lib/comun");
const { firmar } = require("../lib/firma");

const TOPICO = "pagos";
let emisor;
function obtenerEmisor() {
  if (!emisor) emisor = new ServiceBusClient(process.env.SERVICEBUS_CONEXION).createSender(TOPICO);
  return emisor;
}

// Cada 10 s publica las filas PENDIENTE del Outbox. Entrega "al menos una vez":
// si falla después de enviar y antes de marcar, el evento se repite y los consumidores lo descartan.
app.timer("outboxRelay", {
  schedule: "*/10 * * * * *",
  handler: async (_timer, ctx) => {
    const t = await tabla();
    const lote = Number(process.env.OUTBOX_LOTE || 50);
    const pendientes = [];
    for await (const fila of t.listEntities({ queryOptions: { filter: "tipo eq 'OUTBOX' and estado eq 'PENDIENTE'" } })) {
      pendientes.push(fila);
      if (pendientes.length >= lote) break;
    }
    pendientes.sort((a, b) => String(a.creadoEn).localeCompare(String(b.creadoEn)));
    for (const fila of pendientes) {
      const ce = JSON.parse(fila.evento);
      await obtenerEmisor().sendMessages({
        body: ce,
        contentType: "application/json",
        messageId: `${ce.id}-${(fila.intentos || 0) + 1}`, // el broker no deduplica (ADR D08)
        correlationId: ce.correlationid,
        subject: ce.type,
        applicationProperties: { cloudEventType: ce.type, cloudEventId: ce.id },
      });
      await t.updateEntity({
        partitionKey: fila.partitionKey, rowKey: fila.rowKey, estado: "ENVIADO",
        enviadoEn: new Date().toISOString(), intentos: (fila.intentos || 0) + 1,
      }, "Merge", { etag: fila.etag }).catch((e) => ctx.warn(`No se pudo marcar ${fila.rowKey}: ${e.message}`));
      ctx.log(JSON.stringify({ mensaje: "Evento publicado en Service Bus", tipo: ce.type, id: ce.id, correlationId: ce.correlationid }));
    }
  },
});

// Puente de Eventos entre nubes: Service Bus (Azure) -> API de Eventos entrantes (AWS).
// Si AWS no responde 2xx se lanza error: Service Bus reintenta hasta 10 veces y luego va a la DLQ.
app.serviceBusTopic("puenteEventos", {
  connection: "SERVICEBUS_CONEXION",
  topicName: TOPICO,
  subscriptionName: "puente-aws",
  handler: async (mensaje, ctx) => {
    const ce = typeof mensaje === "string" ? JSON.parse(mensaje) : Buffer.isBuffer(mensaje) ? JSON.parse(mensaje.toString("utf8")) : mensaje;
    const cuerpo = JSON.stringify(ce);
    const r = await fetch(process.env.AWS_EVENTOS_URL, {
      method: "POST",
      headers: {
        "content-type": "application/cloudevents+json",
        // Firma HMAC con marca de tiempo (preferida por AWS) y llave compartida (compatibilidad).
        "x-signature": firmar(process.env.AWS_EVENTOS_API_KEY, cuerpo),
        "x-api-key": process.env.AWS_EVENTOS_API_KEY,
        "x-correlation-id": ce.correlationid,
        ...(ce.traceparent ? { traceparent: ce.traceparent } : {}),
      },
      body: cuerpo,
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`AWS respondió ${r.status}: ${await r.text()}`);
    ctx.log(JSON.stringify({ mensaje: "Evento entregado a AWS", tipo: ce.type, id: ce.id, correlationId: ce.correlationid }));
  },
});

// POST /api/admin/boletas/{boletaId}/reenviar  -> vuelve a poner en PENDIENTE los eventos
// ya enviados de la boleta (mismo CloudEvent id). AWS debe ignorarlos por idempotencia.
app.http("reenviarEventos", {
  methods: ["POST"],
  route: "admin/boletas/{boletaId}/reenviar",
  authLevel: "function",
  handler: async (req) => {
    const t = await tabla();
    const boletaId = req.params.boletaId;
    const tipo = new URL(req.url).searchParams.get("tipo") || "PagoConfirmado";
    let n = 0;
    for await (const fila of t.listEntities({ queryOptions: { filter: `PartitionKey eq '${boletaId.replace(/'/g, "''")}' and tipo eq 'OUTBOX'` } })) {
      if (!String(fila.tipoEvento).includes(`.${tipo}.`)) continue;
      await t.updateEntity({ partitionKey: fila.partitionKey, rowKey: fila.rowKey, estado: "PENDIENTE", reenviadoEn: new Date().toISOString() }, "Merge");
      n++;
    }
    return json(n ? 202 : 404, { boletaId, tipo, eventosReenviados: n });
  },
});
