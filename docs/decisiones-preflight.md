# Ajustes del MVP según el preflight (2026-12-08)

El preflight se ejecutó en las tres cuentas reales del curso (paquete `preflight-multinube`). Este documento registra lo que permitió y negó cada una, y qué se cambió en el MVP para que funcione en ellas sin salir de las decisiones del ADR.

## AWS · AWS Academy Learner Lab (rol `voclabs`, crédito US$50)

| Resultado del preflight | Decisión en el MVP | Dónde |
| --- | --- | --- |
| ❌ `iam:CreateRole`, `iam:CreateUser`, `iam:CreateOpenIDConnectProvider` | Todas las funciones, la SAGA, Firehose, EventBridge y Scheduler usan **LabRole** (probado: sí se puede asignar con `iam:PassRole`). Se pierde un rol por función (D11): el mínimo privilegio queda documentado en `capacidades` y se aplica si la cuenta permite crear roles | `aws_rol_existente_nombre = "LabRole"` |
| ❌ CloudFront | La consola web se sirve desde el mismo HTTP API: `<api>/consola/index.html`. Al ser del mismo origen, no requiere CORS | `habilitar_cloudfront = false`, `modulos/aws/web.tf` |
| ❌ X-Ray | Tracing desactivado; la correlación de punta a punta sigue con `correlationid` + `traceparent` en cada CloudEvent y el servicio Trazabilidad (D12) | `habilitar_xray = false` |
| ❌ EventBridge Schemas | Los contratos CloudEvents versionados quedan en `contratos/` (D04) | `habilitar_registro_esquemas = false` |
| ❌ Usuarios IAM, por lo que no hay llaves para BigQuery Data Transfer Service | **Exportador por lotes en Lambda** (cada hora y a pedido) que lee S3 bronze y carga BigQuery usando **Workload Identity Federation**: firma `sts:GetCallerIdentity` con las credenciales temporales de LabRole y obtiene un token de GCP sin llaves | `handlers/analitica.mjs`, `lib/gcp.mjs`, `infra/bootstrap` |
| ❌ OIDC de GitHub | El pipeline entra a AWS con las credenciales temporales del laboratorio (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` como secretos), que hay que renovar en cada sesión | `docs/github-actions.md` |
| ❌ `s3:GetBucketObjectLockConfiguration` (SCP de la organización, detectado en el bootstrap) | `aws_s3_bucket` lee esa configuración tras crear el bucket y en cada refresh, y falla. Los buckets (estado, bronze, web) se crean con la AWS CLI desde `modulos/bucket_s3_cli`; cifrado, bloqueo público y ciclo de vida siguen en Terraform | `modulos/bucket_s3_cli` |
| ✅ Lambda, Step Functions, DynamoDB, SQS FIFO, EventBridge, Scheduler, HTTP API, S3, Secrets Manager, Firehose, SNS, alarmas, tablero, Budgets | Sin cambios | |
| Concurrencia de Lambda 1,000 | Demos y prueba de carga reducida sin problema; `modo_campana = false` por costo (≈US$43/mes) | `mvp.tfvars` |
| Crédito: US$42.36 disponibles; MVP ≈US$6.5/mes | Alcanza. Hay una EC2 `t3.micro` encendida de otro lab (≈US$7.6/mes): conviene detenerla | |

## Azure · suscripción utec-posgrado-cc971200, RG rg-prg-arq-multinube (eastus2)

| Resultado del preflight | Decisión en el MVP |
| --- | --- |
| ✅ Owner + Contributor sobre el RG | El bootstrap asigna Contributor a la identidad del pipeline |
| ✅ Los 7 proveedores registrados, sin Azure Policy | `azure_registrar_proveedores = "none"` |
| ❌ Validación ARM: `Microsoft.Web/serverFarms` rechazó el plan **Consumption Y1 Linux** | El plan de Functions es configurable: `flex` (Flex Consumption, por defecto), `consumo-linux` o `consumo-windows`. El job `desplegar-pagos` publica el código según el plan. La nueva versión del preflight valida cada plan por separado y muestra los errores internos: ejecútala para confirmar `azure_plan_funciones` |
| ❌ El tenant no permite registrar aplicaciones (`Authorization_RequestDenied` en el bootstrap) | El pipeline usa una **identidad administrada asignada por el usuario** `id-github-mat-csant92` en el RG, con credenciales federadas de GitHub (OIDC, sin secretos). Solo requiere Owner/Contributor en el RG | `azure_tipo_identidad = "identidad-administrada"` |
| Hay 2 Service Bus en el RG | Se crea uno propio Standard (se podría compartir para bajar costo) |

## GCP · proyecto utec-posgrado-01

| Resultado del preflight | Decisión en el MVP |
| --- | --- |
| ✅ BigQuery, Data Transfer, IAM, STS y Credentials ya habilitadas | `habilitar_apis_gcp = false` |
| ⚠️ `bigquery.tables.create` no aparece a nivel de proyecto | Es normal: BigQuery lo concede a nivel de dataset y quien crea el dataset queda como OWNER. El preflight ya no lo marca como falla |
| ⚠️ `iam.managed.disableServiceAccountKeyCreation` activa | Sin llaves JSON: GitHub Actions entra con Workload Identity Federation y el exportador de AWS también |
| ✅ `workloadIdentityPoolAdmin`, `serviceAccountAdmin`, `projectIamAdmin` | `infra/bootstrap` crea dos pools: `gh-matcsant92` (GitHub) y `aws-matcsant92` (solo admite `arn:aws:sts::<cuenta>:assumed-role/LabRole`), y las cuentas `gh-matcsant92` y `exp-matcsant92` |
| ✅ `bigquery.transfers.update`, fuente `scheduled_query` | Se mantiene la consulta programada diaria de conciliación |
| ⚠️ "Listar transferencias" | Falso positivo por una advertencia de `bq`; corregido en el preflight |

## Qué queda igual respecto del ADR

Las 14 decisiones se mantienen. Los cambios son de implementación:

- **D11:** un rol compartido (LabRole) en lugar de uno por función.
- **D12:** sin X-Ray.
- **D13:** el lote lo ejecuta una Lambda en lugar de Data Transfer Service. Sigue siendo una carga por lotes programada y con capas bronze, silver y gold.
- **D03:** la consola se sirve desde API Gateway.

Todos estos cambios se revierten cambiando las variables de `mvp.tfvars` en una cuenta sin las restricciones de Learner Lab.
