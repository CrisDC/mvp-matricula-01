# Alineación del MVP con la arquitectura propuesta (C4)

El diseño de referencia está en [`arquitectura-c4/`](arquitectura-c4/README.md) (niveles 1 a 3: contexto, contenedores y componentes del módulo de reserva de cupos y registro de matrícula). Este MVP no es fiel al 100 %: reemplaza piezas caras o imposibles en la cuenta del curso (VPN a Lima, WAF, App Service con Azure SQL) por equivalentes baratos. Esta guía dice **qué cubre el MVP, qué se acercó en esta rama y qué sigue siendo una brecha**.

Estado: ✅ cubierto · 🟡 aproximado (simplificación documentada) · ⏳ brecha priorizada

## Iniciativa 5 · Matrícula y reserva de cupos

| Requisito | Estado | Dónde está |
| --- | --- | --- |
| RF: oferta con cupos casi en tiempo real (≤ 5 s) | ✅ | `cupos` → DynamoDB Streams → `proyector-oferta` → `vista-oferta` (CQRS) |
| RF: reserva atómica sin sobreventa | ✅ | `reserva-command`: `TransactWriteItems` con condición `disponibles > 0` |
| RF: reserva con vencimiento (15 min en producción, 3 en demo) | ✅ | Espera en la SAGA con `waitForTaskToken` y timeout; libera el cupo al vencer |
| RF: pago, confirmación y registro en el Sistema Académico | ✅ | SAGA Step Functions: reservar → boleta → esperar pago → registrar → publicar |
| RF: compensación si el Sistema Académico rechaza | ✅ | Devolución en Azure + liberar cupo |
| RF: hasta 6 secciones por reserva | ⏳ | El MVP reserva **una** sección por solicitud |
| RF: altas, cambios de sección y reasignación docente hacia el LMS | 🟡 | Solo altas (cola SQS FIFO + DLQ) |
| RNF1: disponibilidad en campaña | 🟡 | Serverless multi-AZ; concurrencia aprovisionada con `modo_campana` |
| RNF2: el Sistema Académico no se satura ni tumba la campaña | ✅ | Circuit breaker + fallback con cache; **nuevo:** tope de concurrencia `concurrencia_registro_sa` (C4: 20) sobre `registrar-matricula` |
| RNF2: apagar reservas sin afectar lo ya pagado | ✅ **nuevo** | **Interruptor de Reservas**: `PUT /admin/reservas`; `iniciar-matricula` responde 503 `RESERVAS_DESHABILITADAS` con `Retry-After`. Falla abierta: si no se puede leer el estado, se asume encendido |
| Cola de inscripciones hacia el Sistema Académico (SQS) | ⏳ | El MVP llama de forma síncrona al adaptador. Con el tope de concurrencia y reintentos de la SAGA se logra el mismo efecto de protección, pero sin desacople total |

## Iniciativa 6 · Pagos y trazabilidad

| Requisito | Estado | Dónde está |
| --- | --- | --- |
| RF: boleta, pago con tarjeta/Yape, confirmación | ✅ | Azure Functions (pasarela simulada) |
| RNF: no perder ni duplicar pagos | ✅ | Outbox transaccional en Table Storage → Service Bus → Puente de Eventos; consumidor idempotente en AWS |
| RNF2: alerta en ≤ 5 min si hay pagos sin matrícula (> 2 %) | ✅ | `alerta-pagos-sin-matricula` cada minuto + alarma |
| RF: línea de tiempo por estudiante y por correlación | ✅ | `GET /mesa/trazabilidad/{id}`, `GET /mesa/saga/{id}` |
| Trazabilidad extremo a extremo entre nubes | ✅ **mejorada** | Cada línea de log lleva `correlationId`, `trace_id` y `span_id`; `traceparent` (W3C) viaja en los CloudEvents |

## Iniciativa 9 · Integración y seguridad entre nubes

| Requisito | Estado | Dónde está |
| --- | --- | --- |
| Eventos entre nubes con contrato (CloudEvents) | ✅ | `contratos/` |
| RNF2: integraciones autenticadas y auditables | ✅ **mejorada** | **Firma HMAC-SHA256** del cuerpo (`x-signature: t=…,v1=…`, tolerancia 5 min contra repetición) además de la llave compartida; rechazos auditados como métrica `EventosRechazadosFirma` y alarma. `EXIGIR_FIRMA_EVENTOS=true` vuelve la firma obligatoria |
| OAuth 2.0 client credentials con Entra ID | 🟡 | Llave compartida + HMAC; JWT opcional en rutas de canal |
| Datos a analítica (bronze/silver/gold) | ✅ | Firehose → S3 → BigQuery vía Workload Identity Federation |
| Adaptador anticorrupción hacia el Sistema Académico | ✅ | `adaptador-sistema-academico` |

## Requisitos transversales de esta rama

| Requisito | Estado | Dónde está |
| --- | --- | --- |
| IaC con CI | ✅ **ampliada** | `.github/workflows/ci.yml` (pruebas, `terraform fmt/validate`, tflint, Checkov, gitleaks, Infracost opcional) y `terraform.yml` (plan en PR, apply en `main`) |
| Observabilidad: métricas, trazas, logs | ✅ **nueva** | [`observabilidad.md`](observabilidad.md) |
| FinOps: visibilidad del costo | ✅ **nueva** | [`finops.md`](finops.md) |

## Brechas que siguen abiertas (en orden de prioridad)

1. **Cola de inscripciones (SQS) hacia el Sistema Académico.** Es la pieza del C4 que más protege al sistema de Lima. Implica un consumidor con concurrencia máxima 20 y que la SAGA espere el resultado por callback.
2. **Reserva de varias secciones (≤ 6) en una sola transacción.** `TransactWriteItems` admite 100 elementos; hay que cambiar el contrato de `POST /movil/matriculas` y la compensación.
3. **Claim `student_id` de Cognito/Entra** en lugar del código en el cuerpo, para que un estudiante no pueda reservar por otro.
4. **LMS: cambios de sección y reasignación docente**, no solo altas.
5. **Barredor de reservas vencidas** como red de seguridad (hoy el vencimiento depende solo del timeout de la SAGA).
6. **Notificaciones reales** (hoy solo se registran en el log).
7. **X-Ray / OpenTelemetry**: en AWS Academy está denegado; la correlación por logs lo reemplaza (ver observabilidad).

## Qué cambió en esta rama

Código: `lib/observabilidad.mjs`, `lib/firma.mjs`, `lib/interruptor.mjs`, `lib/finops.mjs`, `handlers/finops.mjs`, `entradas.mjs` y ajustes en `matricula`, `integracion`, `operaciones`. Infraestructura: variables nuevas (`metricas_negocio`, `exigir_firma_eventos`, `concurrencia_registro_sa`, `retencion_logs_dias`, `umbral_latencia_p95_ms`, `finops_*`, `habilitar_anomalias_costo`), 7 alarmas nuevas, consultas de Logs Insights, tablero de negocio y costos, presupuestos y detección de anomalías. Consola: vista FinOps y Interruptor de Reservas.
