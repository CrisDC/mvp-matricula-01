// FinOps (visibilidad del costo). Un solo handler con dos entradas:
//   GET /mesa/finops?horas=24  -> costo estimado por servicio y dominio, por matrícula, proyección mensual y recomendaciones
//   programado (cada hora)     -> publica CostoEstimadoUSD por dominio, CostoProyectadoMensualUSD y CostoPorMatriculaUSD
//                                 (EMF) para el tablero y la alarma de presupuesto.
// La estimación sale del uso real en CloudWatch (ver lib/finops.mjs). Con FINOPS_COST_EXPLORER=true se agrega
// el gasto real del mes en curso (Cost Explorer: cada consulta cuesta US$0.01).
import { GetMetricDataCommand } from "@aws-sdk/client-cloudwatch";
import { cloudwatch } from "../lib/aws.mjs";
import { construirConsultas, interpretarUso, calcularCostos, proyectar, recomendar, ventana, leerPrecios } from "../lib/finops.mjs";
import { formatoEmf, metrica } from "../lib/observabilidad.mjs";
import { log, respuesta, ahoraIso } from "../lib/util.mjs";

const config = () => JSON.parse(process.env.FINOPS_CONFIG || "{}");
const numero = (v, def) => (Number.isFinite(Number(v)) ? Number(v) : def);

async function leerMetricas(consultas, desde, hasta) {
  const resultados = [];
  for (let i = 0; i < consultas.length; i += 400) {
    let NextToken;
    do {
      const r = await cloudwatch.send(new GetMetricDataCommand({
        MetricDataQueries: consultas.slice(i, i + 400), StartTime: desde, EndTime: hasta, NextToken,
      }));
      resultados.push(...(r.MetricDataResults ?? []));
      NextToken = r.NextToken;
    } while (NextToken);
  }
  // Una consulta paginada llega en varios bloques con el mismo Id: se unen sus valores.
  const porId = new Map();
  for (const r of resultados) {
    const previo = porId.get(r.Id);
    if (previo) previo.Values = [...previo.Values, ...(r.Values ?? [])];
    else porId.set(r.Id, { Id: r.Id, Values: [...(r.Values ?? [])] });
  }
  return [...porId.values()];
}

/** Costo estimado de las últimas `horas` horas cerradas. */
export async function estimar(horas) {
  const cfg = config();
  const { desde, hasta } = ventana(horas);
  const { consultas, meta } = construirConsultas(cfg, 3600);
  const filas = interpretarUso(await leerMetricas(consultas, desde, hasta), meta);
  const costos = calcularCostos(filas, leerPrecios());
  return { desde, hasta, horas, costos };
}

async function gastoReal() {
  if (process.env.FINOPS_COST_EXPLORER !== "true") return null;
  try {
    const { CostExplorerClient, GetCostAndUsageCommand } = await import("@aws-sdk/client-cost-explorer");
    const hoy = new Date();
    const inicio = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), 1));
    const fin = new Date(hoy.getTime() + 86400000);
    const dia = (d) => d.toISOString().slice(0, 10);
    const r = await new CostExplorerClient({ region: "us-east-1" }).send(new GetCostAndUsageCommand({
      TimePeriod: { Start: dia(inicio), End: dia(fin) }, Granularity: "MONTHLY", Metrics: ["UnblendedCost"],
      GroupBy: [{ Type: "DIMENSION", Key: "SERVICE" }],
    }));
    const porServicio = {};
    for (const g of r.ResultsByTime?.[0]?.Groups ?? []) porServicio[g.Keys[0]] = Math.round(Number(g.Metrics.UnblendedCost.Amount) * 10000) / 10000;
    const total = Object.values(porServicio).reduce((a, b) => a + b, 0);
    return { alcance: "cuenta completa, mes en curso", total: Math.round(total * 10000) / 10000, porServicio };
  } catch (e) {
    return { error: e.name, detalle: "Cost Explorer no disponible (permiso o cuenta); se muestra solo la estimación" };
  }
}

const cache = new Map();

async function consulta(evento) {
  const horas = Math.min(168, Math.max(1, Math.round(numero(evento.queryStringParameters?.horas, 24))));
  const previo = cache.get(horas);
  if (previo && previo.hasta > Date.now()) return respuesta(200, previo.cuerpo, { "cache-control": "max-age=60" });

  const cfg = config();
  const e = await estimar(horas);
  const presupuestoMensual = numero(process.env.PRESUPUESTO_MENSUAL_USD, 0);
  const proyeccion = proyectar(e.costos.total, horas, numero(process.env.FINOPS_FIJOS_USD, 0));
  const cuerpo = {
    estimado: true,
    moneda: "USD",
    nota: "Estimación a partir del uso en CloudWatch, antes de capa gratuita. La factura real está en AWS Billing.",
    periodo: { desde: e.desde.toISOString(), hasta: e.hasta.toISOString(), horas },
    ...e.costos,
    proyeccionMensual: proyeccion,
    presupuestoMensual,
    porcentajePresupuesto: presupuestoMensual > 0 ? Math.round((proyeccion.total / presupuestoMensual) * 1000) / 10 : null,
    recomendaciones: recomendar({ costos: e.costos, proyeccion, presupuestoMensual, modoCampana: process.env.MODO_CAMPANA === "true" }),
    gastoReal: await gastoReal(),
    etiquetas: { Proyecto: "matricula-digital", dominios: cfg.dominios },
    consultadoEn: ahoraIso(),
  };
  cache.set(horas, { hasta: Date.now() + 5 * 60 * 1000, cuerpo });
  return respuesta(200, cuerpo, { "cache-control": "max-age=60" });
}

async function programado() {
  const [hora, dia] = await Promise.all([estimar(1), estimar(24)]);
  const proyeccion = proyectar(dia.costos.total, 24, numero(process.env.FINOPS_FIJOS_USD, 0));
  // El total siempre (1 métrica). Por dominio es opcional: cada dominio es una métrica personalizada (~US$0.30/mes).
  const filas = { total: hora.costos.total };
  if (process.env.FINOPS_METRICAS_POR_DOMINIO === "true") Object.assign(filas, hora.costos.porDominio);
  for (const [dominio, usd] of Object.entries(filas)) {
    console.log(JSON.stringify(formatoEmf({ CostoEstimadoUSD: { valor: usd, unidad: "None" } }, { Dominio: dominio })));
  }
  metrica("CostoProyectadoMensualUSD", proyeccion.total, "None");
  if (dia.costos.costoPorMatricula !== null) metrica("CostoPorMatriculaUSD", dia.costos.costoPorMatricula, "None");
  log("INFO", "FinOps: costo estimado publicado", {
    ultimaHoraUsd: hora.costos.total, ultimas24hUsd: dia.costos.total, proyeccionMensualUsd: proyeccion.total,
    costoPorMatriculaUsd: dia.costos.costoPorMatricula,
  });
  return { ultimaHoraUsd: hora.costos.total, proyeccionMensualUsd: proyeccion.total };
}

export const handler = async (evento) => (evento?.routeKey ? consulta(evento) : programado());
