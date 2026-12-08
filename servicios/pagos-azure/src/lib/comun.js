// Utilidades del dominio Pagos: Table Storage, CloudEvents y filas de Outbox.
const { TableClient } = require("@azure/data-tables");
const { randomUUID, randomBytes, createHash } = require("node:crypto");

let cliente;
let tablaLista;

function obtenerCliente() {
  if (!cliente) cliente = TableClient.fromConnectionString(process.env.AzureWebJobsStorage, process.env.TABLA_PAGOS || "pagos");
  return cliente;
}

/** Devuelve el cliente de la tabla, creándola la primera vez. */
async function tabla() {
  obtenerCliente();
  if (!tablaLista) {
    tablaLista = cliente.createTable().catch((e) => {
      if (e.statusCode !== 409) { tablaLista = undefined; throw e; }
    });
  }
  await tablaLista;
  return cliente;
}

async function leer(pk, rk) {
  try {
    return await (await tabla()).getEntity(pk, rk);
  } catch (e) {
    if (e.statusCode === 404) return null;
    throw e;
  }
}

function traceparent(recibido) {
  if (recibido && /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/.test(recibido)) return recibido;
  return `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
}

function crearCloudEvent(nombre, data, { correlationId, trace, componente }) {
  return {
    specversion: "1.0",
    id: randomUUID(),
    source: `/nexoglobal/pagos/${componente}`,
    type: `pe.nexoglobal.pagos.${nombre}.v1`,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    dataschema: `contratos/${nombre}.v1.schema.json`,
    correlationid: correlationId,
    traceparent: traceparent(trace),
    data,
  };
}

/** Fila de Outbox en la misma partición que la boleta: se guarda en la misma transacción. */
function filaOutbox(boletaId, ce) {
  return {
    partitionKey: boletaId,
    rowKey: `OUTBOX-${ce.id}`,
    tipo: "OUTBOX",
    estado: "PENDIENTE",
    tipoEvento: ce.type,
    evento: JSON.stringify(ce),
    creadoEn: new Date().toISOString(),
    intentos: 0,
  };
}

const idBoleta = (clave) => `BOL-${createHash("sha256").update(String(clave)).digest("hex").slice(0, 12).toUpperCase()}`;

function vistaBoleta(b) {
  return {
    boletaId: b.partitionKey, reservaId: b.reservaId, codigoEstudiante: b.codigoEstudiante, concepto: b.concepto,
    monto: b.monto, moneda: b.moneda, estado: b.estado, pagoId: b.pagoId || null, creadaEn: b.creadaEn, pagadaEn: b.pagadaEn || null,
  };
}

const json = (status, cuerpo, headers = {}) => ({ status, jsonBody: cuerpo, headers });

module.exports = { tabla, leer, crearCloudEvent, filaOutbox, idBoleta, vistaBoleta, json, traceparent };
