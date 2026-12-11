# MVP Plataforma de Matrícula Digital - Alternativa A (core serverless en AWS)
# Universidad Nexo Global - Grupo 5 - ADR "Decisiones de arquitectura de la Plataforma de Matrícula Digital"
#
#   AWS   : core de matrícula (API Gateway, Lambda, Step Functions, DynamoDB, EventBridge, SQS, CloudFront)
#   Azure : dominio Pagos (Functions, Table Storage + Outbox, Service Bus, Key Vault, App Insights)
#   GCP   : analítica (BigQuery bronze/silver/gold, Data Transfer Service, consulta programada)

data "aws_caller_identity" "actual" {}

data "google_project" "actual" {
  project_id = var.gcp_project
}

locals {
  prefijo = "mat-${var.estudiante}${var.estudiante_id}"
  rol_aws = var.aws_rol_existente_nombre != "" ? "arn:aws:iam::${data.aws_caller_identity.actual.account_id}:role/${var.aws_rol_existente_nombre}" : var.aws_rol_existente_arn
  raiz    = "${path.root}/.."

  # Federación AWS -> GCP para el exportador (los recursos los crea infra/bootstrap; aquí solo se referencian).
  compacto          = replace(local.prefijo, "-", "")
  gcp_wif_audiencia = var.habilitar_exportador_bigquery ? "//iam.googleapis.com/projects/${data.google_project.actual.number}/locations/global/workloadIdentityPools/aws-${local.compacto}/providers/aws-lab" : ""
  gcp_sa_exportador = var.habilitar_exportador_bigquery ? "exp-${local.compacto}@${var.gcp_project}.iam.gserviceaccount.com" : ""
}

resource "random_string" "sufijo" {
  length  = 4
  special = false
  upper   = false
}

# Llave que el Puente de Eventos (Azure) presenta a la API de Eventos entrantes (AWS).
resource "random_password" "eventos_api_key" {
  length  = 40
  special = false
}

module "aws" {
  source = "./modulos/aws"

  prefijo                 = local.prefijo
  region                  = var.aws_region
  minutos_reserva         = var.minutos_reserva
  pagos_url               = module.azure.pagos_url
  pagos_function_key      = module.azure.function_key
  eventos_api_key         = random_password.eventos_api_key.result
  rol_existente_arn       = local.rol_aws
  email_alertas           = var.email_alertas
  presupuesto_mensual_usd = var.presupuesto_mensual_usd
  modo_campana            = var.modo_campana
  concurrencia_campana    = var.concurrencia_campana
  entra_tenant_id         = var.entra_tenant_id
  entra_audiencia         = var.entra_audiencia
  crear_usuario_transfer  = var.habilitar_transfer_s3
  cors_origenes_extra     = var.cors_origenes_extra
  ruta_codigo             = "${local.raiz}/servicios/core-aws/src"
  ruta_web                = "${local.raiz}/web"
  ruta_contratos          = "${local.raiz}/contratos"
  ruta_consola            = "${local.raiz}/servicios/consola-web"

  habilitar_cloudfront        = var.habilitar_cloudfront
  habilitar_xray              = var.habilitar_xray
  habilitar_registro_esquemas = var.habilitar_registro_esquemas
  habilitar_pitr              = var.habilitar_pitr

  metricas_negocio           = var.metricas_negocio
  exigir_firma_eventos       = var.exigir_firma_eventos
  retencion_logs_dias        = var.retencion_logs_dias
  concurrencia_registro_sa   = var.concurrencia_registro_sa
  umbral_latencia_p95_ms     = var.umbral_latencia_p95_ms
  finops_fijos_mensuales_usd = var.finops_fijos_mensuales_usd
  finops_cost_explorer       = var.finops_cost_explorer
  finops_metricas_por_dominio = var.finops_metricas_por_dominio
  habilitar_anomalias_costo  = var.habilitar_anomalias_costo

  gcp_proyecto       = var.gcp_project
  gcp_dataset_bronze = "${replace(local.prefijo, "-", "_")}_bronze"
  gcp_wif_audiencia  = local.gcp_wif_audiencia
  gcp_sa_exportador  = local.gcp_sa_exportador
}

module "azure" {
  source = "./modulos/azure"

  prefijo             = local.prefijo
  sufijo              = random_string.sufijo.result
  resource_group_name = var.azure_resource_group
  ubicacion           = var.azure_ubicacion
  servicebus_sku      = var.servicebus_sku
  aws_eventos_url     = module.aws.eventos_url
  eventos_api_key     = random_password.eventos_api_key.result
  cors_origenes       = concat([module.aws.origen_web], var.cors_origenes_extra)
  ruta_codigo         = "${local.raiz}/servicios/pagos-azure"
  zip_deploy          = var.azure_zip_deploy
  plan_funciones      = var.azure_plan_funciones
}

module "gcp" {
  source = "./modulos/gcp"

  project_id                    = var.gcp_project
  ubicacion                     = var.gcp_ubicacion
  prefijo                       = replace(local.prefijo, "-", "_")
  s3_bucket                     = module.aws.bucket_bronze
  aws_access_key_id             = module.aws.transfer_access_key_id
  aws_secret_access_key         = module.aws.transfer_secret_access_key
  habilitar_apis                = var.habilitar_apis_gcp
  habilitar_transfer_s3         = var.habilitar_transfer_s3 && local.rol_aws == ""
  habilitar_consulta_programada = var.habilitar_consulta_programada
  service_account_transferencias = var.gcp_service_account_transferencias
  sa_exportador                 = local.gcp_sa_exportador
}
