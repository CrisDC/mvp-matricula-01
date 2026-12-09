variable "github_repo" {
  description = "Repositorio en formato propietario/nombre"
  type        = string
}

variable "github_sujeto_repo" {
  description = "Prefijo del claim sub de GitHub si el repo usa IDs inmutables, p. ej. repo:usuario@123/repo@456. Vacío = repo:<github_repo>"
  type        = string
  default     = ""
}

variable "estudiante" {
  type    = string
  default = "csant"
}

variable "estudiante_id" {
  type    = string
  default = "92"
}

variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "crear_oidc_aws" {
  description = "false si no puedes crear roles IAM (p. ej. AWS Academy): el pipeline usará llaves de acceso"
  type        = bool
  default     = true
}

variable "aws_oidc_ya_existe" {
  description = "true si la cuenta ya tiene el proveedor OIDC de token.actions.githubusercontent.com"
  type        = bool
  default     = false
}

variable "crear_identidad_azure" {
  description = "false si el tenant no permite registrar aplicaciones"
  type        = bool
  default     = true
}

variable "azure_tipo_identidad" {
  description = "identidad-administrada (no requiere permisos en Entra ID) o app (app registration + service principal)"
  type        = string
  default     = "identidad-administrada"
  validation {
    condition     = contains(["identidad-administrada", "app"], var.azure_tipo_identidad)
    error_message = "Usa identidad-administrada o app."
  }
}

variable "asignar_rol_azure" {
  description = "false si no eres Owner/User Access Administrator del RG: pide al docente que asigne Contributor a la app"
  type        = bool
  default     = true
}

variable "azure_subscription_id" {
  type    = string
  default = null
}

variable "azure_resource_group" {
  type    = string
  default = "rg-prg-arq-multinube"
}

variable "crear_wif_gcp" {
  description = "false si no puedes crear pools de identidad ni cuentas de servicio en el proyecto"
  type        = bool
  default     = true
}

variable "crear_wif_aws_gcp" {
  description = "Crea la federación AWS -> GCP del exportador a BigQuery (pool, proveedor AWS y cuenta de servicio)"
  type        = bool
  default     = true
}

variable "aws_rol_lambda" {
  description = "Rol con el que corren las Lambdas (en AWS Academy: LabRole)"
  type        = string
  default     = "LabRole"
}

variable "gcp_project" {
  type    = string
  default = "utec-posgrado-01"
}

output "variables_github" {
  description = "Variables (no secretas) para GitHub Actions"
  value = { for k, v in {
    TF_STATE_BUCKET                = module.bucket_estado.nombre
    AWS_REGION                     = var.aws_region
    AWS_ROLE_ARN                   = try(aws_iam_role.github[0].arn, "")
    AZURE_CLIENT_ID                = local.azure_client_id
    AZURE_TENANT_ID                = var.crear_identidad_azure ? data.azurerm_client_config.actual.tenant_id : ""
    AZURE_SUBSCRIPTION_ID          = coalesce(var.azure_subscription_id, "")
    GCP_PROJECT                    = var.gcp_project
    GCP_WORKLOAD_IDENTITY_PROVIDER = try(google_iam_workload_identity_pool_provider.github[0].name, "")
    GCP_SERVICE_ACCOUNT            = try(google_service_account.github[0].email, "")
  } : k => v if v != "" }
}

output "comandos_gh" {
  description = "Copia y ejecuta para cargar las variables en el repositorio"
  value = join("\n", [for k, v in {
    TF_STATE_BUCKET                = module.bucket_estado.nombre
    AWS_REGION                     = var.aws_region
    AWS_ROLE_ARN                   = try(aws_iam_role.github[0].arn, "")
    AZURE_CLIENT_ID                = local.azure_client_id
    AZURE_TENANT_ID                = var.crear_identidad_azure ? data.azurerm_client_config.actual.tenant_id : ""
    AZURE_SUBSCRIPTION_ID          = coalesce(var.azure_subscription_id, "")
    GCP_PROJECT                    = var.gcp_project
    GCP_WORKLOAD_IDENTITY_PROVIDER = try(google_iam_workload_identity_pool_provider.github[0].name, "")
    GCP_SERVICE_ACCOUNT            = try(google_service_account.github[0].email, "")
  } : "gh variable set ${k} --repo ${var.github_repo} --body '${v}'" if v != ""])
}

output "federacion_aws_gcp" {
  description = "Identificadores que usa infra/main.tf para el exportador (deben coincidir con los locals de la raíz)"
  value = var.crear_wif_aws_gcp ? {
    audiencia      = "//iam.googleapis.com/${google_iam_workload_identity_pool_provider.aws[0].name}"
    cuenta_servicio = google_service_account.exportador[0].email
    rol_permitido  = local.rol_lambda_arn
  } : null
}
