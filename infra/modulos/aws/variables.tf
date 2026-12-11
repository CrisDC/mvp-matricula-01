variable "prefijo" {
  description = "Prefijo de nombres, p. ej. mat-csant92"
  type        = string
}

variable "region" {
  description = "Región de AWS (SU6: EE. UU.)"
  type        = string
}

variable "minutos_reserva" {
  description = "Minutos que dura la reserva antes de liberar el cupo (I5-RF2). Para la demo se puede bajar a 3."
  type        = number
  default     = 15
}

variable "pagos_url" {
  description = "URL base de Pagos Digitales en Azure (https://<function-app>.azurewebsites.net)"
  type        = string
}

variable "pagos_function_key" {
  description = "Llave de función de Azure para llamar a Pagos Digitales (se guarda en Secrets Manager)"
  type        = string
  sensitive   = true
}

variable "eventos_api_key" {
  description = "Llave compartida que Azure envía a la API de Eventos entrantes"
  type        = string
  sensitive   = true
}

variable "rol_existente_arn" {
  description = "Si tu cuenta no permite crear roles IAM (p. ej. AWS Academy LabRole), pon aquí el ARN del rol a usar en todas las funciones."
  type        = string
  default     = ""
}

variable "email_alertas" {
  description = "Correo para alarmas de CloudWatch y presupuesto. Vacío = sin suscripción."
  type        = string
  default     = ""
}

variable "presupuesto_mensual_usd" {
  description = "Presupuesto mensual de AWS para el MVP (FinOps)"
  type        = number
  default     = 20
}

variable "modo_campana" {
  description = "true activa concurrencia aprovisionada en las APIs de campaña (D14: capacidad extra solo en campaña)"
  type        = bool
  default     = false
}

variable "concurrencia_campana" {
  description = "Concurrencia aprovisionada por función de campaña cuando modo_campana = true"
  type        = number
  default     = 5
}

variable "entra_tenant_id" {
  description = "Tenant de Microsoft Entra ID. Si se llena, las rutas /movil, /mesa y /admin exigen un JWT (D11)."
  type        = string
  default     = ""
}

variable "entra_audiencia" {
  description = "Audiencia (Application ID URI o client id) esperada en el JWT de Entra ID"
  type        = string
  default     = ""
}

variable "crear_usuario_transfer" {
  description = "Crea un usuario IAM de solo lectura del bucket bronze para BigQuery Data Transfer Service"
  type        = bool
  default     = true
}

variable "cors_origenes_extra" {
  description = "Orígenes adicionales permitidos por CORS (p. ej. http://localhost:5500)"
  type        = list(string)
  default     = []
}

variable "ruta_codigo" {
  description = "Carpeta src del core (servicios/core-aws/src)"
  type        = string
}

variable "ruta_web" {
  description = "Carpeta de la consola web (web/)"
  type        = string
}

variable "ruta_contratos" {
  description = "Carpeta con los JSON Schema de los CloudEvents"
  type        = string
}

variable "ruta_consola" {
  description = "Carpeta servicios/consola-web (handler que sirve la consola desde API Gateway)"
  type        = string
}

# Interruptores según lo que permita la cuenta (ver preflight de AWS).
variable "habilitar_cloudfront" {
  description = "false en AWS Academy Learner Lab (CloudFront denegado): la consola se sirve en <api>/consola/"
  type        = bool
  default     = true
}

variable "habilitar_xray" {
  description = "Tracing activo en Lambda y Step Functions. false si X-Ray está denegado"
  type        = bool
  default     = true
}

variable "habilitar_registro_esquemas" {
  description = "Registro de esquemas de EventBridge. false si schemas:CreateRegistry está denegado (los contratos quedan en contratos/)"
  type        = bool
  default     = true
}

variable "habilitar_pitr" {
  description = "Point-in-time recovery en cupos y reservas (costo y permiso adicional)"
  type        = bool
  default     = true
}

# Exportación a BigQuery con Workload Identity Federation (sin llaves). Los valores los calcula
# infra/main.tf a partir de lo que crea infra/bootstrap en GCP.
variable "gcp_proyecto" {
  type    = string
  default = ""
}

variable "gcp_dataset_bronze" {
  type    = string
  default = ""
}

variable "gcp_wif_audiencia" {
  description = "//iam.googleapis.com/projects/<número>/locations/global/workloadIdentityPools/<pool>/providers/<proveedor>. Vacío = sin exportador programado"
  type        = string
  default     = ""
}

variable "gcp_sa_exportador" {
  description = "Cuenta de servicio de GCP que suplanta el exportador (solo dataEditor del dataset bronze)"
  type        = string
  default     = ""
}

variable "horario_exportador" {
  description = "Frecuencia de la exportación por lotes a BigQuery"
  type        = string
  default     = "rate(1 hour)"
}

# --- Observabilidad, seguridad y FinOps (alineación con la arquitectura C4) ---

variable "metricas_negocio" {
  description = "Publica métricas de negocio (EMF) desde las funciones. Cada métrica personalizada de CloudWatch cuesta ~US$0.30/mes; son ~12 métricas sin dimensiones."
  type        = bool
  default     = true
}

variable "exigir_firma_eventos" {
  description = "true rechaza eventos entrantes sin firma HMAC (x-signature). Activar después de desplegar Azure con la firma (si no, se cortan los eventos de pago)."
  type        = bool
  default     = false
}

variable "retencion_logs_dias" {
  description = "Retención de los grupos de logs (CloudWatch Logs)"
  type        = number
  default     = 14
}

variable "concurrencia_registro_sa" {
  description = "Concurrencia reservada de registrar-matricula: tope de llamadas simultáneas hacia el Sistema Académico (el C4 define 20). 0 = sin tope. La SAGA reintenta si se excede."
  type        = number
  default     = 0
}

variable "umbral_latencia_p95_ms" {
  description = "Alarma de latencia p95 de la API (RNF de respuesta)"
  type        = number
  default     = 2000
}

variable "finops_fijos_mensuales_usd" {
  description = "Costos fijos mensuales conocidos que no salen de métricas de uso (Secrets Manager, Key Vault, etc.) para la proyección"
  type        = number
  default     = 1.5
}

variable "finops_cost_explorer" {
  description = "Consulta Cost Explorer (gasto real) desde /mesa/finops. Cada consulta cuesta US$0.01; requiere permiso ce:GetCostAndUsage (no disponible en AWS Academy)."
  type        = bool
  default     = false
}

variable "habilitar_anomalias_costo" {
  description = "Crea un monitor de anomalías de costo (AWS Cost Anomaly Detection) y su suscripción por correo. No disponible en AWS Academy."
  type        = bool
  default     = false
}

variable "finops_metricas_por_dominio" {
  description = "Publica CostoEstimadoUSD por dominio (una métrica personalizada de ~US$0.30/mes por dominio). Falso = solo el total; el detalle por dominio sigue disponible en GET /mesa/finops."
  type        = bool
  default     = false
}
