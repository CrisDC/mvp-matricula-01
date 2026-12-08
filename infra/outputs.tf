output "consola_web" {
  description = "App Móvil Estudiante (simulada) + Consola de Trazabilidad para Mesa de Ayuda"
  value       = module.aws.web_url
}

output "api_url" {
  value = module.aws.api_url
}

output "eventos_entrantes_url" {
  value = module.aws.eventos_url
}

output "saga_arn" {
  value = module.aws.saga_arn
}

output "dashboard_cloudwatch" {
  value = module.aws.dashboard_url
}

output "pagos_url" {
  value = module.azure.pagos_url
}

output "azure_function_app" {
  value = module.azure.function_app
}

output "azure_plan_funciones" {
  value = module.azure.plan_funciones
}

output "azure_resource_group" {
  value = module.azure.resource_group
}

output "pagos_function_key" {
  description = "terraform output -raw pagos_function_key (lo usan los scripts de prueba)"
  value       = module.azure.function_key
  sensitive   = true
}

output "bigquery" {
  value = {
    datasets = module.gcp.datasets
    consola  = module.gcp.consola_bigquery
  }
}
