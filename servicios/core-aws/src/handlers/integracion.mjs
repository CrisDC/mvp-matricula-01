// API de Eventos entrantes (lado AWS del Puente de Eventos entre nubes) y Notificador.
import { timingSafeEqual } from "node:crypto";
import { env, leerSecreto } from "../lib/aws.mjs";
import { publicarCloudEvents, validarCloudEvent, FUENTE_PAGOS, nombreCorto } from "../lib/eventos.mjs";
import { log, respuesta, leerCuerpo, cabecera } from "../lib/util.mjs";

const TIPOS_PERMITIDOS = new Set(["BoletaGenerada", "PagoConfirmado", "PagoRechazado", "DevolucionRealizada"]);

function mismaLlave(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** POST /eventos: recibe CloudEvents de Pagos (Azure) y los publica en EventBridge. */
export const recibirEvento = async (evento) => {
  // En producción se valida un token OAuth 2.0 de Entra ID (D11). En el MVP, llave compartida
  // guardada en Secrets Manager (AWS) y Key Vault (Azure), siempre sobre TLS.
  const llave = await leerSecreto(env.secretoEventosArn);
  if (!mismaLlave(cabecera(evento, "x-api-key"), llave)) {
    log("WARN", "Evento entrante rechazado: credencial inválida", { ip: evento.requestContext?.http?.sourceIp });
    return respuesta(401, { mensaje: "No autorizado" });
  }
  const cuerpo = leerCuerpo(evento);
  const lote = Array.isArray(cuerpo) ? cuerpo : [cuerpo];
  for (const ce of lote) {
    const error = validarCloudEvent(ce);
    if (error) return respuesta(400, { mensaje: error, id: ce?.id });
    if (!String(ce.source).startsWith("/nexoglobal/pagos") || !TIPOS_PERMITIDOS.has(nombreCorto(ce.type))) {
      return respuesta(403, { mensaje: `Tipo o fuente no permitidos: ${ce.type} / ${ce.source}` });
    }
  }
  await publicarCloudEvents(lote, FUENTE_PAGOS);
  log("INFO", "Eventos de Pagos recibidos desde Azure", { cantidad: lote.length, ids: lote.map((c) => c.id), correlationIds: lote.map((c) => c.correlationid) });
  return respuesta(202, { aceptados: lote.length });
};

/** Notificador: en el MVP registra la constancia en el log (en producción: SES / push). */
export const notificador = async (eventoEb) => {
  const ce = eventoEb.detail;
  const plantillas = {
    MatriculaConfirmada: (d) => `Constancia: matrícula ${d.matriculaId} en ${d.seccionId} confirmada.`,
    ReservaLiberada: (d) => `Aviso: tu reserva en ${d.seccionId} se liberó (${d.motivo}).`,
    DevolucionSolicitada: (d) => `Aviso: solicitamos la devolución de S/ ${d.monto} (${d.motivo}).`,
    DevolucionRealizada: (d) => `Aviso: devolución ${d.devolucionId} realizada por S/ ${d.monto}.`,
  };
  const texto = plantillas[eventoEb["detail-type"]]?.(ce.data) ?? `Evento ${eventoEb["detail-type"]}`;
  log("INFO", "Notificación enviada (simulada)", { correlationId: ce.correlationid, para: ce.data.codigoEstudiante, texto });
};
