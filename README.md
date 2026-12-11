# MVP · Plataforma de Matrícula Digital (Alternativa A)

Universidad Nexo Global · Grupo 5 · Curso Arquitectura Multinube (UTEC)

MVP desplegable de la **Alternativa A** del TO BE (puntaje 4.15 frente a 3.40): microservicios serverless con el core de matrícula en **AWS**, el dominio Pagos en **Azure** y la analítica en **GCP**. Implementa el flujo de punta a punta **reserva → pago → matrícula → alta en el LMS** con el Sistema Académico, la pasarela bancaria y el LMS reemplazados por APIs mock (SU3, SU5).

| Nube | Qué corre | Servicios |
| --- | --- | --- |
| AWS (core) | APIs de Canal, Oferta y Cupos (CQRS), Reservas, SAGA, Matrícula, Adaptador del Sistema Académico, Integración LMS, Trazabilidad, consola web, exportador a BigQuery | API Gateway, Lambda Node.js 22, Step Functions, DynamoDB, EventBridge, SQS FIFO + DLQ, Data Firehose, S3, Secrets Manager, CloudWatch (Schema Registry, CloudFront y X-Ray opcionales) |
| Azure (Pagos) | Pagos Digitales (boletas, pasarela simulada, devoluciones), Outbox, Puente de Eventos hacia AWS | Azure Functions (Flex Consumption por defecto, Node.js 22), Table Storage, Service Bus (tópico `pagos`), Key Vault, identidad administrada, Application Insights |
| GCP (analítica) | Capas bronze, silver y gold; conciliación diaria; embudo de campaña | BigQuery (carga por lotes desde AWS con Workload Identity Federation, sin llaves), consulta programada |

Patrones implementados: **SAGA orquestada**, **CQRS**, **consumidor idempotente**, **Outbox transaccional**, **circuit breaker + timeout + fallback**, **retry con espera incremental + DLQ + reproceso**, **anticorrupción**, **contratos CloudEvents versionados**, **ID de correlación + W3C traceparent**.

## Flujo principal

```
App Móvil ─HTTPS─> API de Canal Móvil ─> iniciar-matricula ─> Step Functions (SAGA)
                                                          │
  ReservarCupo (DynamoDB: escritura condicional cupos > 0)│──> ReservaCreada ──> EventBridge
  SolicitarBoleta ──HTTPS + Idempotency-Key──> Azure Functions (Boleta + Outbox en 1 transacción)
  EsperarPago (callback, timeout 15 min) <── ConfirmarPago <── /eventos <── Puente <── Service Bus <── OutboxRelay
  RegistrarMatricula ──> Adaptador (timeout 3 s, circuit breaker) ──> Sistema Académico (mock)
  PublicarMatriculaConfirmada ──> EventBridge ──> SQS FIFO (grupo = estudiante) ──> ConsumidorLMS ──> LMS (mock)
  Compensaciones: LiberarCupo · SolicitarDevolucion
Todos los eventos ──> Trazabilidad (DynamoDB) y ──> Firehose ──> S3 bronze ──> BigQuery (bronze/silver/gold)
```

## Estructura

```
contratos/                 JSON Schema de los CloudEvents (se publican en EventBridge Schema Registry)
servicios/core-aws/        Microservicios Lambda (Node.js 22, ESM, sin dependencias en runtime)
  src/handlers/            oferta, matricula (SAGA), lms, trazabilidad, integracion, operaciones, mocks
  src/lib/                 eventos CloudEvents, idempotencia, circuit breaker, clientes
  test/                    pruebas unitarias con el SDK simulado (npm test)
servicios/pagos-azure/     Azure Functions v4: boletas, pasarela, devoluciones, OutboxRelay, PuenteEventos
web/                       Consola: App Móvil Estudiante (simulada), Mesa de Ayuda, Operaciones y caos
infra/                     Terraform: una raíz con tres proveedores y un módulo por nube
  modulos/aws | azure | gcp
pruebas/                   Pruebas de confirmación del ADR y prueba de carga k6
.github/workflows/         ci, terraform (plan/apply/destroy), pruebas
.github/actions/           login-nubes: OIDC o secretos de respaldo para AWS, Azure y GCP
infra/bootstrap/           estado remoto e identidades OIDC del pipeline (se aplica una vez)
infra/entornos/            mvp.tfvars (versionado) y ejemplo de backend
.devcontainer/             Codespaces con Terraform, Node 22, AWS CLI, Azure CLI, gcloud y gh
docs/                      Trazabilidad ADR → implementación y guion de la demo
```

## Despliegue con GitHub Actions

El proyecto se despliega con un pipeline; la guía completa está en [docs/github-actions.md](docs/github-actions.md).

1. **Preflight** (paquete aparte, `preflight-multinube`): scripts para AWS CloudShell, Azure Cloud Shell y Google Cloud Shell que revisan permisos, cuotas, políticas y APIs (con sondas opcionales y validación ARM). Sus resultados se vuelcan en `infra/entornos/mvp.tfvars`.
2. **Bootstrap** (una vez): `infra/bootstrap` crea el bucket del estado remoto y las identidades OIDC del pipeline (rol de AWS, app de Entra ID con credencial federada, Workload Identity Federation en GCP).
3. **Variables del repositorio**: `terraform output -raw comandos_gh | bash` y, si alguna nube no admite OIDC, los secretos de respaldo.
4. **Pipeline**: PR → `plan` comentado; merge a `main` → `apply` del plan revisado → publicación de Azure Functions → prueba de humo. `destroy` es manual.

| Workflow | Qué hace |
| --- | --- |
| `ci.yml` | pruebas unitarias, Outbox contra Azurite, `terraform validate` y Checkov (sin credenciales) |
| `terraform.yml` | plan / apply / destroy con estado en S3 y bloqueo nativo |
| `pruebas.yml` | pruebas de confirmación del ADR y carga k6 |

Las variables no secretas del entorno están versionadas en `infra/entornos/mvp.tfvars`.

### Perfil actual: AWS Academy Learner Lab (crédito de US$50)

`infra/entornos/mvp.tfvars` ya está ajustado al preflight de las tres nubes (detalle en [docs/decisiones-preflight.md](docs/decisiones-preflight.md)):

- **AWS:** rol `LabRole`, consola servida desde API Gateway, sin X-Ray ni registro de esquemas y sin PITR.
- **Azure:** plan Flex Consumption, porque la validación rechazó Y1 Linux.
- **GCP:** carga a BigQuery con un exportador en Lambda que usa Workload Identity Federation, porque no hay usuarios IAM en AWS ni llaves en GCP.

El pipeline entra a AWS con las credenciales temporales del laboratorio (ver [docs/github-actions.md](docs/github-actions.md)).

### Ajustes según la cuenta (en `infra/entornos/mvp.tfvars`)

| Situación | Variable |
| --- | --- |
| La cuenta AWS no permite crear roles IAM (AWS Academy) | `aws_rol_existente_nombre = "LabRole"` (o `aws_rol_existente_arn`) |
| CloudFront denegado (Learner Lab) | `habilitar_cloudfront = false`: la consola se sirve en `<api>/consola/index.html` |
| X-Ray o el registro de esquemas denegados | `habilitar_xray = false`, `habilitar_registro_esquemas = false` |
| El plan Y1 Linux de Azure Functions no se puede crear en el RG | `azure_plan_funciones = "flex"` (o `consumo-windows`, según el preflight) |
| Sin usuarios IAM en AWS ni llaves en GCP | `habilitar_transfer_s3 = false`, `habilitar_exportador_bigquery = true` (federación creada por `infra/bootstrap`) |
| No se pueden crear usuarios IAM | `habilitar_transfer_s3 = false` |
| Permisos solo sobre el Resource Group de Azure | `azure_registrar_proveedores = "none"` (por defecto) |
| Sin permiso para habilitar APIs en GCP | `habilitar_apis_gcp = false` (por defecto) |
| La consulta programada de BigQuery falla por permisos | `habilitar_consulta_programada = false` |
| Reserva corta para la demo | `minutos_reserva = 3` (por defecto en mvp.tfvars; 15 en campaña real) |
| JWT de Microsoft Entra ID en /movil, /mesa y /admin | `entra_tenant_id` y `entra_audiencia` |
| Campaña real con concurrencia aprovisionada | `modo_campana = true` |

## Demo y pruebas de confirmación

La consola web (`terraform output consola_web`) tiene tres pestañas: la App Móvil simulada (oferta, matrícula, pago con la pasarela de Azure y avance en tiempo real), la Mesa de Ayuda (búsqueda por ID de correlación o código, con la línea de tiempo de AWS y Azure) y Operaciones (abrir campaña, interruptores de caos y reproceso de la DLQ). El guion paso a paso está en [docs/guion-demo.md](docs/guion-demo.md).

Las pruebas de la sección "Confirmación" del ADR se lanzan desde Actions → **Pruebas de confirmación**:

| Prueba | Qué demuestra |
| --- | --- |
| `feliz` | flujo completo y tiempo total (meta < 12 min) |
| `doble-pago` | dos clics en Pagar → un solo cobro |
| `evento-repetido` | el mismo PagoConfirmado dos veces → una sola matrícula (I6-RNF1) |
| `ultimo-cupo` | 5 estudiantes por 1 cupo → 1 reserva, cupo nunca negativo |
| `compensacion` | el Sistema Académico rechaza → devolución + cupo liberado |
| `caos-lms` | LMS caído → 5 reintentos → DLQ → reproceso (I9-RNF1) |
| `caos-sa` | Sistema Académico caído → circuito abierto, fallback y recuperación (I5-RNF2) |
| `carga-k6` | p95 y tasa de error (I5-RNF1). Empieza con 300 usuarios: 9,000 por 30 min exige subir la cuota de concurrencia de Lambda |

Pruebas sin nube (también corren en `ci.yml`): `cd servicios/core-aws && npm ci && npm test`; para Pagos, levanta Azurite (`npx azurite-table --tablePort 10002 &`) y `cd servicios/pagos-azure && npm ci && npm test`.

## Analítica en BigQuery

Los eventos de ambas nubes llegan a S3 (bronze) por Data Firehose. Cada hora, la Lambda `exportador-bigquery` los carga en `<prefijo>_bronze.eventos_raw`; para la demo también se ejecuta a pedido con `POST /admin/analitica/exportar` o con la prueba `analitica`.

El exportador no usa llaves. Firma `sts:GetCallerIdentity` con las credenciales temporales de LabRole, Google STS la valida contra AWS, entrega un token federado y con él suplanta la cuenta `exp-matcsant92`, que solo puede escribir en el dataset bronze. En una cuenta que permita usuarios IAM, `habilitar_transfer_s3 = true` vuelve a BigQuery Data Transfer Service. Vistas disponibles:

- `<prefijo>_silver.eventos`: eventos únicos y campos tipados
- `<prefijo>_gold.conciliacion_diaria`: pagos, matrículas, devoluciones y % de pagos sin matrícula (para Tesorería)
- `<prefijo>_gold.embudo_campana`: solicitudes → reservas → pagos → matrículas → altas, y minutos promedio de matrícula por sección
- `<prefijo>_gold.calidad_eventos`: repetidos en bronze, duplicados neutralizados por idempotencia, reintentos y DLQ del LMS
- `<prefijo>_gold.conciliacion_historica`: snapshot diario de la consulta programada

Para el tablero de Tesorería, conecta Looker Studio a `conciliacion_diaria` y `embudo_campana` (paso manual, no lo crea Terraform).

## Costos y limpieza

Casi todo es pago por uso y cuesta centavos con el tráfico de la demo. El mayor cargo fijo es Service Bus Standard (cobro base por hora mientras exista el namespace); le siguen Secrets Manager, el tablero de CloudWatch y Log Analytics. Con `email_alertas` se crean presupuestos mensuales de AWS (pronóstico al 80 % y gasto real al 50, 80 y 100 %); la vista FinOps de la consola estima el costo por servicio y por matrícula (ver `docs/finops.md`). Al terminar la demo, ejecuta el workflow **Terraform MVP** con `destroy` y la confirmación `destruir-mvp`.

## Arquitectura, observabilidad y FinOps

- [`docs/arquitectura-c4/`](docs/arquitectura-c4/README.md): diseño de referencia (C4 niveles 1 a 3).
- [`docs/alineacion-arquitectura.md`](docs/alineacion-arquitectura.md): qué cubre el MVP por iniciativa (5, 6, 9), qué es aproximado y qué brechas siguen abiertas.
- [`docs/observabilidad.md`](docs/observabilidad.md): logs correlacionados, spans, métricas de negocio, alarmas y tableros.
- [`docs/finops.md`](docs/finops.md): costo por servicio, dominio y matrícula, presupuestos y anomalías.

## Diferencias del MVP frente al TO BE

El MVP respeta las 14 decisiones del ADR; estas simplificaciones reducen costo y tiempo de aprovisionamiento y están documentadas para la exposición:

| TO BE (C4 nivel 3) | MVP | Motivo |
| --- | --- | --- |
| OAuth 2.0 client credentials con Entra ID entre nubes | Llave de función (AWS → Azure) y llave compartida (Azure → AWS), ambas en bóveda y sobre TLS; JWT de Entra ID opcional en las rutas de canal | No requiere registrar aplicaciones en el tenant del curso |
| Tres REST APIs con AWS WAF | Un HTTP API con prefijos `/movil`, `/mesa`, `/admin`, `/eventos` y throttling | HTTP API es más barato; WAF se agrega con REST API o CloudFront |
| Adaptador en VPC con Site-to-Site VPN a Lima | Adaptador sin VPC que llama a la API mock por HTTPS | No hay Sistema Académico real (SU3) |
| Deuda consultada al Módulo Financiero (Azure) | La deuda viene en la respuesta del Sistema Académico mock | Un mock menos |
| Pagos en App Service .NET + Azure SQL | Azure Functions Node.js + Table Storage | Mismo patrón Outbox (transacción por partición) y costo casi cero |
| Powertools for AWS Lambda (idempotencia) | Idempotencia con escritura condicional en DynamoDB | Mismo patrón sin dependencias npm |
| Firehose a Parquet + Glue Data Catalog; exportación de Azure a Blob | Firehose a JSON por línea (gzip); los eventos de Azure llegan a bronze a través del Puente | BigQuery lee JSON directamente |
| Notificaciones por correo y push | Registro en CloudWatch Logs | Fuera del flujo crítico |
| Looker Studio con envío programado | Vistas gold listas para conectar | Looker Studio no tiene proveedor de Terraform |

"Abrir campaña" reinicia los cupos con la oferta del mock: úsalo solo entre demostraciones.
