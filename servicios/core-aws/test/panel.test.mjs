// Pruebas del panel de monitoreo: recorrido de la SAGA y agregación de métricas.
import { test } from "node:test";
import assert from "node:assert/strict";

Object.assign(process.env, {
  TABLA_TRAZABILIDAD: "traza", TABLA_VISTA_OFERTA: "vista", AWS_REGION: "us-east-1",
  SAGA_ARN: "arn:aws:states:us-east-1:111111111111:stateMachine:saga",
});
const { recorrido, agregar } = await import("../src/handlers/panel.mjs");

const t = (s) => new Date(Date.UTC(2026, 11, 9, 10, 0, s));

test("recorrido: camino feliz con espera de callback", () => {
  const pasos = recorrido([
    { type: "ExecutionStarted", timestamp: t(0) },
    { type: "TaskStateEntered", timestamp: t(0), stateEnteredEventDetails: { name: "ReservarCupo" } },
    { type: "TaskStateExited", timestamp: t(1), stateExitedEventDetails: { name: "ReservarCupo" } },
    { type: "TaskStateEntered", timestamp: t(1), stateEnteredEventDetails: { name: "EsperarPago" } },
    { type: "TaskScheduled", timestamp: t(1), taskScheduledEventDetails: { resource: "invoke.waitForTaskToken" } },
  ]);
  assert.equal(pasos.length, 2);
  assert.equal(pasos[0].resultado, "OK");
  assert.equal(pasos[0].duracionMs, 1000);
  assert.equal(pasos[1].resultado, "EN_CURSO");
  assert.equal(pasos[1].esperandoCallback, true);
});

test("recorrido: compensación marcada y falla con causa", () => {
  const pasos = recorrido([
    { type: "TaskStateEntered", timestamp: t(0), stateEnteredEventDetails: { name: "RegistrarMatricula" } },
    { type: "TaskFailed", timestamp: t(2), taskFailedEventDetails: { error: "MatriculaRechazada", cause: "SA rechazó" } },
    { type: "TaskStateExited", timestamp: t(2), stateExitedEventDetails: { name: "RegistrarMatricula" } },
    { type: "TaskStateEntered", timestamp: t(2), stateEnteredEventDetails: { name: "SolicitarDevolucion" } },
    { type: "TaskStateExited", timestamp: t(3), stateExitedEventDetails: { name: "SolicitarDevolucion" } },
    { type: "FailStateEntered", timestamp: t(3), stateEnteredEventDetails: { name: "MatriculaRechazada" } },
    { type: "ExecutionFailed", timestamp: t(3), executionFailedEventDetails: { error: "MatriculaRechazada", cause: "x" } },
  ]);
  assert.equal(pasos[0].error, "MatriculaRechazada");
  assert.equal(pasos[1].compensacion, true);
  assert.match(pasos[1].descripcion, /Devuelve el pago/);
  assert.equal(pasos.at(-1).resultado, "FALLA");
});

test("agregar: embudo, tiempos, patrones y ocupación", () => {
  const base = "2026-12-09T10:00:00.000Z";
  const mas = (s) => new Date(Date.parse(base) + s * 1000).toISOString();
  const m = agregar([
    { correlationId: "a", estado: "COMPLETADA", solicitadaEn: base, reservadaEn: base, boletaId: "B1", pagadoEn: mas(60), matriculadoEn: mas(70), altaLmsEn: mas(100), actualizadoEn: mas(100) },
    { correlationId: "b", estado: "COMPLETADA", solicitadaEn: base, reservadaEn: base, boletaId: "B2", pagadoEn: mas(30), matriculadoEn: mas(40), altaLmsEn: mas(300), duplicadosIgnorados: 1, actualizadoEn: mas(300) },
    { correlationId: "c", estado: "VENCIDA", solicitadaEn: base, reservadaEn: base, boletaId: "B3", actualizadoEn: mas(5) },
    { correlationId: "d", estado: "DEVUELTA", solicitadaEn: base, reservadaEn: base, boletaId: "B4", pagadoEn: mas(20), devueltoEn: mas(40), actualizadoEn: mas(40) },
  ], [
    { seccionId: "MAT-150-A", curso: "Cálculo", capacidad: 30, cuposDisponibles: 10 },
    { seccionId: "BDD-201-A", curso: "Bases de datos", capacidad: 20, cuposDisponibles: 0 },
  ]);
  assert.equal(m.total, 4);
  assert.deepEqual(m.embudo.map((e) => e.valor), [4, 4, 4, 3, 2, 2]);
  assert.equal(m.tiempos.e2eSeg.promedio, 200);
  assert.equal(m.tiempos.e2eSeg.p95, 300);
  assert.equal(m.patrones.duplicadosIgnorados, 1);
  assert.equal(m.patrones.devoluciones, 1);
  assert.equal(m.patrones.reservasVencidas, 1);
  assert.equal(m.ocupacion.ocupados, 40);
  assert.equal(Math.round(m.ocupacion.pct), 80);
  assert.equal(m.recientes[0].correlationId, "b");
});
