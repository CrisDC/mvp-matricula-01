// FinOps del MVP: costo ESTIMADO a partir del uso real (métricas de CloudWatch) y los precios públicos de
// us-east-1. Es una estimación para decidir y alertar a tiempo; la factura real la da AWS Billing / Cost
// Explorer (ver FINOPS_COST_EXPLORER). Los precios son referenciales (arm64, on-demand, sin capa gratuita):
// se pueden sobrescribir con FINOPS_PRECIOS (JSON) si AWS los cambia.
//
// Este módulo es puro (sin SDK): arma las consultas, interpreta los resultados y calcula costos.

export const PRECIOS = {
  lambdaSolicitud: 0.0000002,       // US$0.20 por millón de invocaciones
  lambdaGbSegundo: 0.0000133334,    // arm64
  apiHttpSolicitud: 0.000001,       // HTTP API: US$1.00 por millón
  dynamoLecturaUnidad: 0.00000025,  // on-demand: US$0.25 por millón de RRU
  dynamoEscrituraUnidad: 0.00000125, // on-demand: US$1.25 por millón de WRU
  sqsSolicitud: 0.0000005,          // FIFO: US$0.50 por millón
  stepFunctionsTransicion: 0.000025, // Standard: US$0.025 por mil transiciones
  firehoseGb: 0.029,                // ingesta
};

export const TRANSICIONES_POR_EJECUCION = 12; // camino feliz de la SAGA (ver asl/saga-matricula.asl.json)
export const SOLICITUDES_SQS_POR_MENSAJE = 3; // enviar + recibir + borrar
const HORAS_MES = 730;

export const ORDEN_SERVICIOS = ["lambda", "apiGateway", "dynamodb", "stepFunctions", "sqs", "firehose"];

/**
 * config = { prefijo, apiId, sagaArn, firehose, dominios: [..], funciones: { clave: [memoriaMb, idxDominio] },
 *            tablas: { sufijo: idxDominio }, colas: { nombreCompleto: idxDominio } }
 * Devuelve { consultas, meta }: consultas para GetMetricData y, por id, qué mide cada una.
 */
export function construirConsultas(config, periodoSeg) {
  const consultas = [];
  const meta = {};
  let n = 0;
  const agregar = (m, info, stat = "Sum") => {
    const id = `m${n++}`;
    consultas.push({
      Id: id,
      MetricStat: { Metric: { Namespace: m.ns, MetricName: m.nombre, Dimensions: m.dims }, Period: periodoSeg, Stat: stat },
      ReturnData: true,
    });
    meta[id] = info;
  };
  for (const [clave, [memoriaMb, idx]] of Object.entries(config.funciones)) {
    const FunctionName = `${config.prefijo}-${clave}`;
    const dims = [{ Name: "FunctionName", Value: FunctionName }];
    const dominio = config.dominios[idx];
    agregar({ ns: "AWS/Lambda", nombre: "Invocations", dims }, { tipo: "lambdaInvocaciones", clave, dominio, memoriaMb });
    agregar({ ns: "AWS/Lambda", nombre: "Duration", dims }, { tipo: "lambdaDuracionMs", clave, dominio, memoriaMb });
  }
  for (const [sufijo, idx] of Object.entries(config.tablas)) {
    const dims = [{ Name: "TableName", Value: `${config.prefijo}-${sufijo}` }];
    const dominio = config.dominios[idx];
    agregar({ ns: "AWS/DynamoDB", nombre: "ConsumedReadCapacityUnits", dims }, { tipo: "dynamoLecturas", clave: sufijo, dominio });
    agregar({ ns: "AWS/DynamoDB", nombre: "ConsumedWriteCapacityUnits", dims }, { tipo: "dynamoEscrituras", clave: sufijo, dominio });
  }
  for (const [cola, idx] of Object.entries(config.colas)) {
    agregar({ ns: "AWS/SQS", nombre: "NumberOfMessagesSent", dims: [{ Name: "QueueName", Value: cola }] },
      { tipo: "sqsMensajes", clave: cola, dominio: config.dominios[idx] });
  }
  if (config.apiId) {
    agregar({ ns: "AWS/ApiGateway", nombre: "Count", dims: [{ Name: "ApiId", Value: config.apiId }] },
      { tipo: "apiSolicitudes", clave: "api", dominio: "canales-api" });
  }
  if (config.sagaArn) {
    agregar({ ns: "AWS/States", nombre: "ExecutionsStarted", dims: [{ Name: "StateMachineArn", Value: config.sagaArn }] },
      { tipo: "sagaEjecuciones", clave: "saga", dominio: "reservas" });
  }
  if (config.firehose) {
    agregar({ ns: "AWS/Firehose", nombre: "IncomingBytes", dims: [{ Name: "DeliveryStreamName", Value: config.firehose }] },
      { tipo: "firehoseBytes", clave: "firehose", dominio: "analitica" });
  }
  agregar({ ns: process.env.NAMESPACE_METRICAS || "NexoGlobal/Matricula", nombre: "MatriculasConfirmadas", dims: [] },
    { tipo: "matriculas", clave: "matriculas", dominio: "reservas" });
  return { consultas, meta };
}

const suma = (valores) => (valores || []).reduce((a, b) => a + b, 0);

/** Suma los valores de cada consulta y los agrupa. resultados = MetricDataResults de GetMetricData. */
export function interpretarUso(resultados, meta) {
  const filas = [];
  for (const r of resultados || []) {
    const info = meta[r.Id];
    if (info) filas.push({ ...info, valor: suma(r.Values) });
  }
  return filas;
}

const redondear = (x, d = 6) => Math.round(x * 10 ** d) / 10 ** d;

/** Costo estimado del período a partir de las filas de uso. */
export function calcularCostos(filas, precios = PRECIOS, { transicionesPorEjecucion = TRANSICIONES_POR_EJECUCION } = {}) {
  const porServicio = Object.fromEntries(ORDEN_SERVICIOS.map((s) => [s, 0]));
  const porDominio = {};
  const detalleLambda = {};
  const sumar = (servicio, dominio, usd) => {
    porServicio[servicio] += usd;
    porDominio[dominio] = (porDominio[dominio] ?? 0) + usd;
  };
  const uso = { invocacionesLambda: 0, solicitudesApi: 0, ejecucionesSaga: 0, mensajesSqs: 0, unidadesLectura: 0, unidadesEscritura: 0, bytesFirehose: 0, matriculas: 0 };
  const lambdaPorFuncion = {};

  for (const f of filas) {
    switch (f.tipo) {
      case "lambdaInvocaciones": {
        uso.invocacionesLambda += f.valor;
        const x = (lambdaPorFuncion[f.clave] ??= { dominio: f.dominio, memoriaMb: f.memoriaMb, invocaciones: 0, duracionMs: 0 });
        x.invocaciones += f.valor;
        break;
      }
      case "lambdaDuracionMs": {
        const x = (lambdaPorFuncion[f.clave] ??= { dominio: f.dominio, memoriaMb: f.memoriaMb, invocaciones: 0, duracionMs: 0 });
        x.duracionMs += f.valor;
        break;
      }
      case "dynamoLecturas": uso.unidadesLectura += f.valor; sumar("dynamodb", f.dominio, f.valor * precios.dynamoLecturaUnidad); break;
      case "dynamoEscrituras": uso.unidadesEscritura += f.valor; sumar("dynamodb", f.dominio, f.valor * precios.dynamoEscrituraUnidad); break;
      case "sqsMensajes": uso.mensajesSqs += f.valor; sumar("sqs", f.dominio, f.valor * SOLICITUDES_SQS_POR_MENSAJE * precios.sqsSolicitud); break;
      case "apiSolicitudes": uso.solicitudesApi += f.valor; sumar("apiGateway", f.dominio, f.valor * precios.apiHttpSolicitud); break;
      case "sagaEjecuciones": uso.ejecucionesSaga += f.valor; sumar("stepFunctions", f.dominio, f.valor * transicionesPorEjecucion * precios.stepFunctionsTransicion); break;
      case "firehoseBytes": uso.bytesFirehose += f.valor; sumar("firehose", f.dominio, (f.valor / 2 ** 30) * precios.firehoseGb); break;
      case "matriculas": uso.matriculas += f.valor; break;
      default: break;
    }
  }
  for (const [clave, x] of Object.entries(lambdaPorFuncion)) {
    const usd = x.invocaciones * precios.lambdaSolicitud + (x.duracionMs / 1000) * (x.memoriaMb / 1024) * precios.lambdaGbSegundo;
    sumar("lambda", x.dominio, usd);
    detalleLambda[clave] = { dominio: x.dominio, invocaciones: x.invocaciones, usd: redondear(usd) };
  }

  const total = Object.values(porServicio).reduce((a, b) => a + b, 0);
  return {
    total: redondear(total),
    porServicio: Object.fromEntries(Object.entries(porServicio).map(([k, v]) => [k, redondear(v)])),
    porDominio: Object.fromEntries(Object.entries(porDominio).map(([k, v]) => [k, redondear(v)]).sort((a, b) => b[1] - a[1])),
    lambdaPorFuncion: detalleLambda,
    uso,
    costoPorMatricula: uso.matriculas > 0 ? redondear(total / uso.matriculas) : null,
  };
}

/** Proyección mensual = costo variable del período llevado a 730 h + costos fijos mensuales. */
export function proyectar(costoVariablePeriodo, horasPeriodo, fijosMensuales = 0) {
  const variable = horasPeriodo > 0 ? (costoVariablePeriodo / horasPeriodo) * HORAS_MES : 0;
  return { variableMensual: redondear(variable, 4), fijosMensuales: redondear(fijosMensuales, 4), total: redondear(variable + fijosMensuales, 4) };
}

/** Reglas simples y explicables: qué mirar cuando el costo sube. */
export function recomendar({ costos, proyeccion, presupuestoMensual, modoCampana, costoPorMatriculaMeta = 0.05 }) {
  const r = [];
  const pct = presupuestoMensual > 0 ? (proyeccion.total / presupuestoMensual) * 100 : null;
  if (pct !== null && pct >= 100) r.push({ nivel: "ALTA", texto: `La proyección mensual (US$${proyeccion.total.toFixed(2)}) supera el presupuesto (US$${presupuestoMensual}). Revisa el servicio más caro o baja el presupuesto de la demo.` });
  else if (pct !== null && pct >= 80) r.push({ nivel: "MEDIA", texto: `La proyección mensual está al ${pct.toFixed(0)}% del presupuesto.` });
  const [servicioTop, usdTop] = Object.entries(costos.porServicio).sort((a, b) => b[1] - a[1])[0] ?? [];
  if (usdTop > 0 && costos.total > 0 && usdTop / costos.total > 0.6) {
    r.push({ nivel: "INFO", texto: `${servicioTop} concentra el ${Math.round((usdTop / costos.total) * 100)}% del costo variable: es donde optimizar primero.` });
  }
  if (costos.costoPorMatricula !== null && costos.costoPorMatricula > costoPorMatriculaMeta) {
    r.push({ nivel: "MEDIA", texto: `El costo por matrícula (US$${costos.costoPorMatricula.toFixed(4)}) supera la meta de US$${costoPorMatriculaMeta}. Suele deberse a consultas de oferta repetidas o a funciones con memoria sobredimensionada.` });
  }
  if (modoCampana) r.push({ nivel: "INFO", texto: "modo_campana está activo: la concurrencia aprovisionada se cobra aunque no haya tráfico. Apágala al terminar la campaña." });
  const lambdaTop = Object.entries(costos.lambdaPorFuncion).sort((a, b) => b[1].usd - a[1].usd)[0];
  if (lambdaTop && costos.porServicio.lambda > 0 && lambdaTop[1].usd / costos.porServicio.lambda > 0.5) {
    r.push({ nivel: "INFO", texto: `La función ${lambdaTop[0]} concentra más de la mitad del costo de Lambda: revisa su memoria con AWS Lambda Power Tuning.` });
  }
  return r;
}

/** Ventana [desde, hasta) alineada al período de la métrica. */
export function ventana(horas, ahora = new Date()) {
  const hasta = new Date(Math.floor(ahora.getTime() / 3600000) * 3600000); // hora cerrada
  const desde = new Date(hasta.getTime() - horas * 3600000);
  return { desde, hasta };
}

export function leerPrecios(entorno = process.env.FINOPS_PRECIOS) {
  if (!entorno) return PRECIOS;
  try { return { ...PRECIOS, ...JSON.parse(entorno) }; } catch { return PRECIOS; }
}
