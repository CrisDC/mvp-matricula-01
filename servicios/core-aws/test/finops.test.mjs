// Pruebas del cálculo de costos (módulo puro: no requiere el SDK de AWS).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PRECIOS, construirConsultas, interpretarUso, calcularCostos, proyectar, recomendar, ventana, leerPrecios } from "../src/lib/finops.mjs";

const config = {
  prefijo: "mat-x",
  apiId: "abc123",
  sagaArn: "arn:aws:states:us-east-1:1:stateMachine:mat-x-saga",
  firehose: "mat-x-bronze",
  dominios: ["oferta-cupos", "reservas", "trazabilidad"],
  funciones: { "consulta-oferta": [512, 0], "reserva-command": [256, 1] },
  tablas: { cupos: 0, reservas: 1, trazabilidad: 2 },
  colas: { "mat-x-alta-lms.fifo": 1 },
};

test("construye consultas para Lambda, DynamoDB, SQS, API, SAGA, Firehose y matrículas", () => {
  const { consultas, meta } = construirConsultas(config, 3600);
  const tipos = Object.values(meta).map((m) => m.tipo);
  assert.equal(consultas.length, tipos.length);
  assert.equal(new Set(consultas.map((c) => c.Id)).size, consultas.length, "los Id son únicos");
  for (const c of consultas) assert.match(c.Id, /^[a-z][a-zA-Z0-9_]*$/);
  assert.equal(tipos.filter((t) => t === "lambdaInvocaciones").length, 2);
  assert.equal(tipos.filter((t) => t === "dynamoEscrituras").length, 3);
  for (const t of ["sqsMensajes", "apiSolicitudes", "sagaEjecuciones", "firehoseBytes", "matriculas"]) assert.ok(tipos.includes(t), t);
  const lam = consultas.find((c) => c.MetricStat.Metric.MetricName === "Invocations");
  assert.deepEqual(lam.MetricStat.Metric.Dimensions, [{ Name: "FunctionName", Value: "mat-x-consulta-oferta" }]);
});

function usoDe(valores) {
  const { consultas, meta } = construirConsultas(config, 3600);
  const resultados = consultas.map((c) => {
    const m = meta[c.Id];
    return { Id: c.Id, Values: valores(m) };
  });
  return interpretarUso(resultados, meta);
}

test("el costo de Lambda suma solicitudes y GB-segundo según la memoria de cada función", () => {
  const filas = usoDe((m) => {
    if (m.tipo === "lambdaInvocaciones" && m.clave === "consulta-oferta") return [600_000, 400_000]; // 1 M
    if (m.tipo === "lambdaDuracionMs" && m.clave === "consulta-oferta") return [2_000_000, 3_000_000]; // 5,000 s
    return [];
  });
  const c = calcularCostos(filas);
  const esperado = 1_000_000 * PRECIOS.lambdaSolicitud + 5000 * (512 / 1024) * PRECIOS.lambdaGbSegundo;
  assert.ok(Math.abs(c.porServicio.lambda - esperado) < 1e-6, `${c.porServicio.lambda} vs ${esperado}`);
  assert.equal(c.porDominio["oferta-cupos"], c.porServicio.lambda);
  assert.equal(c.lambdaPorFuncion["consulta-oferta"].invocaciones, 1_000_000);
});

test("DynamoDB, SQS, API, SAGA y Firehose se cobran con su precio unitario y se asignan al dominio", () => {
  const filas = usoDe((m) => ({
    dynamoLecturas: m.clave === "cupos" ? [4_000_000] : [],
    dynamoEscrituras: m.clave === "reservas" ? [1_000_000] : [],
    sqsMensajes: [10_000],
    apiSolicitudes: [2_000_000],
    sagaEjecuciones: [1_000],
    firehoseBytes: [2 ** 30],
  }[m.tipo] ?? []));
  const c = calcularCostos(filas);
  assert.ok(Math.abs(c.porServicio.dynamodb - (4_000_000 * PRECIOS.dynamoLecturaUnidad + 1_000_000 * PRECIOS.dynamoEscrituraUnidad)) < 1e-9);
  assert.ok(Math.abs(c.porServicio.sqs - 10_000 * 3 * PRECIOS.sqsSolicitud) < 1e-9);
  assert.ok(Math.abs(c.porServicio.apiGateway - 2) < 1e-9, "2 M de solicitudes = US$2");
  assert.ok(Math.abs(c.porServicio.stepFunctions - 1_000 * 12 * PRECIOS.stepFunctionsTransicion) < 1e-9);
  assert.ok(Math.abs(c.porServicio.firehose - PRECIOS.firehoseGb) < 1e-9, "1 GiB");
  assert.equal(c.porDominio["canales-api"], c.porServicio.apiGateway);
  assert.equal(c.porDominio.analitica, c.porServicio.firehose);
  const sumaDominios = Object.values(c.porDominio).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumaDominios - c.total) < 1e-5, "los dominios suman el total");
});

test("costo por matrícula: total entre matrículas; null si no hubo", () => {
  const sin = calcularCostos(usoDe((m) => (m.tipo === "apiSolicitudes" ? [1_000_000] : [])));
  assert.equal(sin.costoPorMatricula, null);
  const con = calcularCostos(usoDe((m) => (m.tipo === "apiSolicitudes" ? [1_000_000] : m.tipo === "matriculas" ? [500, 500] : [])));
  assert.equal(con.uso.matriculas, 1000);
  assert.equal(con.costoPorMatricula, 0.001);
});

test("proyección mensual: variable llevado a 730 h más fijos", () => {
  assert.deepEqual(proyectar(1, 24, 5), { variableMensual: 30.4167, fijosMensuales: 5, total: 35.4167 });
  assert.equal(proyectar(1, 0, 5).variableMensual, 0);
});

test("recomendaciones: presupuesto, concentración, costo por matrícula y modo campaña", () => {
  const costos = { total: 10, porServicio: { lambda: 8, dynamodb: 2 }, lambdaPorFuncion: { "consulta-oferta": { usd: 6 } }, costoPorMatricula: 0.2 };
  const r = recomendar({ costos, proyeccion: { total: 45 }, presupuestoMensual: 40, modoCampana: true });
  const textos = r.map((x) => x.texto).join("\n");
  assert.equal(r[0].nivel, "ALTA");
  assert.match(textos, /supera el presupuesto/);
  assert.match(textos, /lambda concentra el 80%/);
  assert.match(textos, /costo por matrícula/);
  assert.match(textos, /modo_campana/);
  assert.match(textos, /consulta-oferta/);
  assert.deepEqual(recomendar({ costos: { total: 0, porServicio: { lambda: 0 }, lambdaPorFuncion: {}, costoPorMatricula: null }, proyeccion: { total: 1 }, presupuestoMensual: 20, modoCampana: false }), []);
});

test("la ventana usa horas cerradas", () => {
  const { desde, hasta } = ventana(24, new Date("2026-12-10T22:47:10Z"));
  assert.equal(hasta.toISOString(), "2026-12-10T22:00:00.000Z");
  assert.equal(desde.toISOString(), "2026-12-09T22:00:00.000Z");
});

test("los precios se pueden sobrescribir y un JSON inválido se ignora", () => {
  assert.equal(leerPrecios('{"apiHttpSolicitud":0.000002}').apiHttpSolicitud, 0.000002);
  assert.equal(leerPrecios("no es json").apiHttpSolicitud, PRECIOS.apiHttpSolicitud);
  assert.equal(leerPrecios(undefined).lambdaSolicitud, PRECIOS.lambdaSolicitud);
});
