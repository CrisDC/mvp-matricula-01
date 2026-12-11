variable "estudiante" {
  description = "Identificador del alumno para nombres de recursos (labs del curso)"
  type        = string
  default     = "csant"
}

variable "estudiante_id" {
  type    = string
  default = "92"
}

# ---------------------------------------------------------------- AWS ------
variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "aws_rol_existente_nombre" {
  description = "Alternativa a aws_rol_existente_arn: solo el nombre del rol (p. ej. LabRole); el ARN se arma con la cuenta activa"
  type        = string
  default     = ""
}

variable "aws_rol_existente_arn" {
  description = "Solo si la cuenta no permite crear roles IAM (p. ej. AWS Academy): ARN de LabRole"
  type        = string
  default     = ""
}

variable "minutos_reserva" {
  description = "Duración de la reserva (I5-RF2 = 15). Para demos en clase se puede usar 3."
  type        = number
  default     = 15
}

variable "email_alertas" {
  description = "Correo para alarmas y presupuesto (confirmar la suscripción SNS que llega por correo)"
  type        = string
  default     = ""
}

variable "presupuesto_mensual_usd" {
  type    = number
  default = 20
}

variable "modo_campana" {
  description = "Activa concurrencia aprovisionada solo durante la campaña (tiene costo por hora)"
  type        = bool
  default     = false
}

variable "concurrencia_campana" {
  type    = number
  default = 5
}

variable "entra_tenant_id" {
  description = "Opcional: tenant de Microsoft Entra ID para exigir JWT en /movil, /mesa y /admin"
  type        = string
  default     = ""
}

variable "entra_audiencia" {
  type    = string
  default = ""
}

variable "cors_origenes_extra" {
  description = "Orígenes extra para CORS, p. ej. [\"http://localhost:5500\"] para probar la consola en local"
  type        = list(string)
  default     = []
}

variable "habilitar_cloudfront" {
  description = "false en AWS Academy Learner Lab: la consola se sirve desde API Gateway en /consola/"
  type        = bool
  default     = true
}

variable "habilitar_xray" {
  type    = bool
  default = true
}

variable "habilitar_registro_esquemas" {
  type    = bool
  default = true
}

variable "habilitar_pitr" {
  type    = bool
  default = true
}

# -------------------------------------------------------------- Azure ------
variable "azure_subscription_id" {
  type    = string
  default = null
}

variable "azure_resource_group" {
  type    = string
  default = "rg-prg-arq-multinube"
}

variable "azure_ubicacion" {
  description = "null = la región del Resource Group"
  type        = string
  default     = null
}

variable "azure_registrar_proveedores" {
  description = "none | core | extended | all. none si solo tienes permisos sobre el RG (el preflight verifica que estén registrados)"
  type        = string
  default     = "none"
}

variable "servicebus_sku" {
  type    = string
  default = "Standard"
}

variable "azure_plan_funciones" {
  description = "flex | consumo-linux | consumo-windows. La validación ARM rechazó Y1 Linux en el RG compartido"
  type        = string
  default     = "flex"
}

variable "azure_zip_deploy" {
  description = "false (pipeline): el código lo publica el job desplegar-pagos con Azure/functions-action. true: zip deploy desde Terraform"
  type        = bool
  default     = false
}

# ---------------------------------------------------------------- GCP ------
variable "gcp_project" {
  type    = string
  default = "utec-posgrado-01"
}

variable "gcp_ubicacion" {
  type    = string
  default = "US"
}

variable "habilitar_apis_gcp" {
  type    = bool
  default = true
}

variable "habilitar_transfer_s3" {
  description = "Crea el usuario IAM de lectura en AWS y la transferencia S3 -> BigQuery"
  type        = bool
  default     = true
}

variable "gcp_service_account_transferencias" {
  description = "Cuenta de servicio con la que corren la transferencia S3 y la consulta programada (la del pipeline). Vacío = credenciales de quien aplica"
  type        = string
  default     = ""
}

variable "habilitar_consulta_programada" {
  type    = bool
  default = true
}

variable "habilitar_exportador_bigquery" {
  description = "Exportación por lotes S3 -> BigQuery desde Lambda con Workload Identity Federation (requiere infra/bootstrap con crear_wif_aws_gcp = true)"
  type        = bool
  default     = true
}

# --- Observabilidad, seguridad y FinOps ---

variable "metricas_negocio" {
  description = "Publica métricas de negocio (EMF); ~US$0.30/mes por métrica"
  type        = bool
  default     = true
}

variable "exigir_firma_eventos" {
  description = "Rechaza eventos sin firma HMAC. Activar tras desplegar Azure con firma"
  type        = bool
  default     = false
}

variable "retencion_logs_dias" {
  description = "Retención de logs en días"
  type        = number
  default     = 14
}

variable "concurrencia_registro_sa" {
  description = "Tope de llamadas simultáneas al Sistema Académico (C4: 20). 0 = sin tope"
  type        = number
  default     = 0
}

variable "umbral_latencia_p95_ms" {
  description = "Umbral de la alarma de latencia p95"
  type        = number
  default     = 2000
}

variable "finops_fijos_mensuales_usd" {
  description = "Costos fijos mensuales conocidos para la proyección"
  type        = number
  default     = 1.5
}

variable "finops_cost_explorer" {
  description = "Consulta Cost Explorer desde /mesa/finops (US$0.01 por consulta)"
  type        = bool
  default     = false
}

variable "habilitar_anomalias_costo" {
  description = "Cost Anomaly Detection (no disponible en AWS Academy)"
  type        = bool
  default     = false
}

variable "finops_metricas_por_dominio" {
  description = "Publica CostoEstimadoUSD por dominio (una métrica personalizada de ~US$0.30/mes por dominio). Falso = solo el total; el detalle por dominio sigue disponible en GET /mesa/finops."
  type        = bool
  default     = false
}
