# Trazabilidad ADR → MVP

Cada decisión del ADR (D01 a D14) y cada driver (DR1 a DR11) con el lugar del código o de la infraestructura donde se implementa y la prueba que lo demuestra.

## Decisiones

| ID | Decisión | Implementación en el MVP | Dónde |
| --- | --- | --- | --- |
| D01 | Microservicios por bounded context | 22 funciones Lambda agrupadas por dominio (etiqueta `Dominio`): oferta-cupos, reservas, matrícula, integración-académica, integración-lms, trazabilidad; Pagos como contexto aparte en Azure | `infra/modulos/aws/locals.tf` (`funciones_def`), `servicios/pagos-azure` |
| D02 | Ubicación de los sistemas | Core en AWS, Pagos en Azure, analítica en BigQuery, Sistema Académico como sistema de registro (mock) | `infra/main.tf` |
| D03 | Capas de APIs | API de Canal Móvil `/movil/*`, API de Canal Mesa de Ayuda `/mesa/*`, API de Eventos entrantes `/eventos`; la consola solo usa APIs de Canal | `infra/modulos/aws/api.tf`, `web/app.js` |
| D04 | Integración por eventos | EventBridge con contratos CloudEvents 1.0 versionados y Schema Registry; Service Bus en Azure; Puente entre nubes por HTTPS | `contratos/`, `modulos/aws/mensajeria.tf`, `src/lib/eventos.mjs`, `pagos-azure/src/functions/outbox.js` |
| D05 | CQRS para consultar cupos | Escritura en `cupos`; DynamoDB Streams → `proyector-oferta` → `vista-oferta`; `consulta-oferta` solo lee la vista | `handlers/oferta.mjs`, `modulos/aws/datos.tf` |
| D06 | Concurrencia y vencimiento | `TransactWriteItems` con `cuposDisponibles > 0` + candado por estudiante y sección; vencimiento con `TimeoutSeconds` del orquestador (no TTL) | `handlers/matricula.mjs` (`reservar`), `asl/saga-matricula.asl.json` (`EsperarPago`) |
| D07 | SAGA orquestada | Step Functions Standard: ReservarCupo → SolicitarBoleta → EsperarPago (callback) → RegistrarMatricula → PublicarMatriculaConfirmada; compensaciones LiberarCupo y SolicitarDevolucion | `infra/modulos/aws/asl/saga-matricula.asl.json`, `saga.tf` |
| D08 | Pagos sin duplicados | Idempotency-Key en boletas y devoluciones; ETag al pagar; Outbox en la misma transacción que el pago; consumidor idempotente por CloudEvent id; deduplicación del broker apagada a propósito | `pagos-azure/src/functions/boletas.js`, `src/lib/idempotencia.mjs`, `handlers/matricula.mjs` (`confirmarPago`) |
| D09 | Resiliencia ante el Sistema Académico | Adaptador anticorrupción (traduce `COD_SECCION`, `NUM_VACANTES`…), timeout 3 s, circuit breaker 5 fallas / prueba cada 60 s con estado en DynamoDB, fallback con hora de actualización | `handlers/adaptadorSistemaAcademico.mjs`, `src/lib/circuito.mjs`, `src/lib/elegibilidad.mjs` |
| D10 | Entrega al LMS | SQS FIFO con grupo por estudiante, 5 intentos con espera incremental (5, 10, 20, 40 s), DLQ y reproceso `POST /admin/lms/reprocesar` | `handlers/lms.mjs`, `handlers/operaciones.mjs`, `modulos/aws/mensajeria.tf` |
| D11 | Identidad y seguridad | Rol IAM por función con mínimo privilegio (en Learner Lab, LabRole compartido); federación AWS → GCP sin llaves; JWT de Entra ID opcional; secretos en Secrets Manager y Key Vault; identidad administrada en Azure; TLS 1.2+; cifrado en reposo (DynamoDB, SQS, S3, Table Storage) | `modulos/aws/computo.tf`, `api.tf`, `seguridad.tf`, `modulos/azure/main.tf` |
| D12 | Observabilidad de punta a punta | `correlationid` y `traceparent` en cada CloudEvent; X-Ray en Lambda y Step Functions (opcional; denegado en Learner Lab); Application Insights en Azure; servicio Trazabilidad con línea de tiempo AWS + Azure; alarma de pagos sin matrícula > 2% (control cada minuto) | `handlers/trazabilidad.mjs`, `modulos/aws/observabilidad.tf` |
| D13 | Analítica batch | Firehose → S3 bronze → exportador por lotes cada hora (Lambda con Workload Identity Federation, sin llaves) → BigQuery bronze; vistas silver y gold; consulta programada diaria. Con usuarios IAM disponibles: BigQuery Data Transfer Service | `handlers/analitica.mjs`, `lib/gcp.mjs`, `modulos/aws/analitica.tf`, `modulos/gcp/main.tf`, `infra/bootstrap` |
| D14 | Cómputo e IaC | Lambda y Functions serverless; concurrencia aprovisionada solo con `modo_campana`; Terraform con un proveedor por nube en una sola raíz | `infra/` |

## Drivers y pruebas

| Driver | Medida | Cómo se demuestra |
| --- | --- | --- |
| DR1 Rendimiento en pico | p95 < 2 s, error < 1% | `pruebas/carga-k6.js` (umbrales en `thresholds`) y tablero de CloudWatch |
| DR2 Escalado automático | Sin consultar la base del Sistema Académico | Lambda y DynamoDB on-demand; `consulta-oferta` no tiene permiso para invocar al Adaptador |
| DR3 Continuidad | Fallback tras 5 fallas de 3 s; recuperación en 1 min | prueba `caos-sa` (workflow pruebas.yml), alarma `circuito-sistema-academico` |
| DR4 Consistencia del cupo | Vista ≤ 5 s; nunca negativo | Actions → Pruebas de confirmación → `ultimo-cupo`; prueba unitaria "El último cupo nunca queda negativo" |
| DR5 Cero duplicados | Un evento repetido no cobra ni matricula | pruebas `doble-pago` y `evento-repetido` (workflow pruebas.yml); pruebas unitarias de idempotencia |
| DR6 Trazabilidad | Una consulta por ID; alerta ≤ 5 min | Pestaña Mesa de Ayuda; alarma `pagos-sin-matricula` (métrica cada minuto) |
| DR7 Entrega al LMS | 5 reintentos, DLQ, reproceso | prueba `caos-lms` (workflow pruebas.yml) |
| DR8 Seguridad | OAuth/TLS/auditoría 401-403 | Filtro de métricas `RechazosAutenticacion` y alarma `rechazos-auth`; API de eventos devuelve 401 sin llave |
| DR9 Disponibilidad | 99.9% | Servicios administrados multi-AZ; un dominio caído no detiene a los demás (pruebas de caos) |
| DR10 Costo | Capacidad extra solo en campaña | `modo_campana`, etiquetas por dominio, presupuesto de AWS |
| DR11 Viabilidad del MVP | IaC, 2+ nubes, 3+ patrones | 3 nubes con Terraform; 8 patrones |
