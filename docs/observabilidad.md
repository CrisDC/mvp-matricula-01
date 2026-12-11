# Observabilidad: métricas, trazas y logs

Diseñada para la cuenta del curso (AWS Academy): **X-Ray está denegado**, así que las trazas se reconstruyen con logs correlacionados. Cuando X-Ray esté permitido, `habilitar_xray = true` lo activa sin cambiar el código.

## Logs
- Cada línea de log de las funciones es JSON y trae `servicio`, `correlationId`, `trace_id` y `span_id` (la instrumentación los toma del contexto de la invocación).
- El formato de log de Lambda sigue en **Text** (más barato y compatible); las consultas usan `parse @message` sobre el JSON.
- Retención configurable con `retencion_logs_dias` (14 por defecto).

## Trazas
- `entradas.mjs` envuelve cada función con `instrumentar(...)`. Extrae la correlación de API Gateway, EventBridge, SQS o de la entrada directa de Step Functions.
- Escribe **un span por invocación** (`tipo:"span"`): `trace_id`, `span_id`, `parent_span_id`, `duracion_ms`, `estado` (`OK`, `EXCEPCION`, `HTTP_5xx`), `arranque_frio` y `error`.
- El contexto W3C `traceparent` viaja en los CloudEvents; el trace continúa de AWS a Azure y de vuelta.
- Para seguir una matrícula: Logs Insights → consulta guardada **`<prefijo>/traza-por-correlacion`** (reemplaza `CORRELACION` por el ID que devuelve `POST /movil/matriculas`). En la consola, la Mesa de Ayuda ya muestra la línea de tiempo y la SAGA.

Consultas guardadas (se crean con Terraform): `traza-por-correlacion`, `spans-lentos`, `errores-por-servicio`, `arranques-en-frio`, `rechazos-seguridad`.

## Métricas
Gratuitas (nativas): invocaciones, errores, duración y *throttles* de Lambda, API Gateway, Step Functions, SQS, DynamoDB.

De negocio (EMF, sin dimensiones, ~US$0.30 por métrica al mes; se apagan con `metricas_negocio = false`):

| Métrica | Significado |
| --- | --- |
| `SolicitudesMatricula` | Solicitudes aceptadas |
| `ReservasCreadas` / `ReservasSinCupo` | Reservas logradas / rechazadas por falta de cupo |
| `ReservasLiberadas` / `ReservasVencidas` | Compensaciones y vencimientos |
| `ReservasBloqueadasInterruptor` | Solicitudes frenadas por el Interruptor de Reservas |
| `MatriculasConfirmadas` / `MatriculasRechazadas` | Resultado en el Sistema Académico |
| `TiempoMatriculaSeg` | Segundos desde la solicitud hasta la matrícula (meta < 12 min) |
| `DevolucionesSolicitadas` | Compensaciones de pago |
| `EventosDuplicadosIgnorados` | Idempotencia en acción |
| `EventosRechazadosFirma` | Firmas inválidas o vencidas (I9) |

No se emite una métrica por invocación a propósito: costaría más que la propia aplicación.

## Alarmas (SNS)
`pagos-sin-matricula` (> 2 %), `dlq-alta-lms`, `dlq-eventos`, `circuito-sistema-academico`, `rechazos-auth`, y nuevas: `api-5xx`, `api-latencia-p95`, `saga-fallida`, `registro-sa-throttling`, `firma-eventos-rechazada`, `reservas-bloqueadas`, `costo-proyectado`. Con `email_alertas` llegan por correo (confirmar la suscripción).

## Tableros
- `<prefijo>-campana-matricula`: latencia, SAGA, colas y circuit breaker (existente).
- `<prefijo>-negocio-y-costos` (nuevo): embudo, tiempo de matrícula, latencia por etapa, seguridad, costo, estado de alarmas y servicios más lentos.
