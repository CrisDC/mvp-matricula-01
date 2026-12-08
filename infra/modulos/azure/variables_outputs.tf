variable "prefijo" {
  type = string
}

variable "sufijo" {
  description = "Sufijo aleatorio para nombres globalmente únicos (Key Vault, Storage, Function App)"
  type        = string
}

variable "resource_group_name" {
  description = "Resource Group existente (cuenta compartida del curso)"
  type        = string
}

variable "ubicacion" {
  description = "Región de Azure; null = la del Resource Group"
  type        = string
  default     = null
}

variable "servicebus_sku" {
  description = "Standard es el mínimo con tópicos. Premium solo si se usan private endpoints."
  type        = string
  default     = "Standard"
}

variable "plan_funciones" {
  description = "flex | consumo-linux | consumo-windows (según la validación ARM del preflight de Azure)"
  type        = string
  default     = "flex"
  validation {
    condition     = contains(["flex", "consumo-linux", "consumo-windows"], var.plan_funciones)
    error_message = "plan_funciones debe ser flex, consumo-linux o consumo-windows."
  }
}

variable "aws_eventos_url" {
  description = "URL de la API de Eventos entrantes en AWS"
  type        = string
}

variable "eventos_api_key" {
  type      = string
  sensitive = true
}

variable "cors_origenes" {
  description = "Orígenes que pueden llamar a la pasarela simulada desde el navegador"
  type        = list(string)
}

variable "ruta_codigo" {
  description = "Carpeta servicios/pagos-azure"
  type        = string
}

variable "zip_deploy" {
  description = "Despliega el código con Terraform (zip deploy + build remoto). false = lo publica el job desplegar-pagos del workflow terraform.yml"
  type        = bool
  default     = true
}

output "pagos_url" {
  value = "https://${local.hostname_func}"
}

output "function_app" {
  value = local.nombre_func
}

output "plan_funciones" {
  description = "Lo usa el job desplegar-pagos para elegir cómo publicar el código"
  value       = var.plan_funciones
}

output "resource_group" {
  value = data.azurerm_resource_group.rg.name
}

output "function_key" {
  value     = data.azurerm_function_app_host_keys.pagos.default_function_key
  sensitive = true
}

output "servicebus_namespace" {
  value = azurerm_servicebus_namespace.sb.name
}

output "application_insights" {
  value = azurerm_application_insights.ai.name
}
