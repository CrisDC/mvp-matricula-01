# Variables del entorno "mvp" (se versionan: no contienen secretos).
# El pipeline las usa con -var-file=entornos/mvp.tfvars.
# Valores ajustados con el preflight de AWS del 2026-12-08 (AWS Academy Learner Lab, crédito US$50).

estudiante    = "csant"
estudiante_id = "92"

# ------------------------------------------------------------------ AWS ----
aws_region      = "us-east-1" # Learner Lab: solo us-east-1 / us-west-2
minutos_reserva = 3           # 15 en una campaña real (I5-RF2); 3 para la demo en clase

# Learner Lab no permite crear roles IAM, pero LabRole sí se puede asignar
# a Lambda, Step Functions, Firehose, EventBridge y Scheduler (probado).
aws_rol_existente_nombre = "LabRole"

# Denegados en Learner Lab (probado con sondas):
habilitar_cloudfront        = false # la consola se sirve en <api>/consola/index.html
habilitar_xray              = false # X-Ray: AccessDenied
habilitar_registro_esquemas = false # schemas:CreateRegistry denegado; los contratos quedan en contratos/

# Permitido pero opcional: PITR no se probó y cuesta crédito.
habilitar_pitr = false

# AWS Budgets sí está permitido: con un correo se crea el presupuesto con alerta al 80%.
email_alertas           = "" # con correo: presupuestos y alarmas por SNS
presupuesto_mensual_usd = 20

# FinOps: la concurrencia aprovisionada costaría ~US$43/mes del crédito de US$50.
modo_campana = false

# ---------------------------------------------------------------- Azure ----
# Preflight de Azure del 2026-12-08: Owner + Contributor sobre el RG, proveedores registrados,
# sin Azure Policy. La validación ARM rechazó el plan Consumption Y1 Linux (Microsoft.Web/serverFarms):
# se usa Flex Consumption. Confírmalo con la nueva versión de azure-preflight.sh (sección 6),
# que valida cada plan por separado; si recomienda otro, cambia azure_plan_funciones.
azure_subscription_id       = "dae9efe2-426a-42a6-bc31-f93b033c296f"
azure_resource_group        = "rg-prg-arq-multinube" # eastus2
azure_registrar_proveedores = "none"
azure_plan_funciones        = "flex" # flex | consumo-linux | consumo-windows
azure_zip_deploy            = false  # el código lo publica el job desplegar-pagos

# ------------------------------------------------------------------ GCP ----
# Preflight de GCP del 2026-12-08: APIs de BigQuery, Data Transfer, IAM y STS ya habilitadas;
# la organización prohíbe llaves de cuentas de servicio (iam.managed.disableServiceAccountKeyCreation).
gcp_project        = "utec-posgrado-01"
habilitar_apis_gcp = false # ya están habilitadas; la cuenta del pipeline no necesita serviceusage.services.enable

# Sin usuarios IAM en AWS ni llaves en GCP: la carga S3 -> BigQuery la hace una Lambda con
# Workload Identity Federation (pool aws-matcsant92, creado por infra/bootstrap).
habilitar_transfer_s3         = false
habilitar_exportador_bigquery = true
habilitar_consulta_programada = true # conciliación diaria (bigquery.transfers.update permitido)
gcp_service_account_transferencias = "gh-matcsant92@utec-posgrado-01.iam.gserviceaccount.com"

# ------------------------------------------------ Observabilidad y FinOps ----
metricas_negocio             = true  # ~12 métricas personalizadas (~US$3.6/mes en total si hay tráfico)
retencion_logs_dias          = 14
umbral_latencia_p95_ms       = 2000
concurrencia_registro_sa     = 0     # C4: 20. En Learner Lab la cuota total es baja; pruébalo antes de activarlo
exigir_firma_eventos         = false # true tras desplegar Azure con la firma HMAC (si no, se rechazan los pagos)
finops_fijos_mensuales_usd   = 1.5
finops_cost_explorer         = false # LabRole no tiene ce:GetCostAndUsage
finops_metricas_por_dominio  = false
habilitar_anomalias_costo    = false # no disponible en Learner Lab
