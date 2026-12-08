# Dominio Pagos en Azure (SU4): Pagos Digitales (mock) con Outbox transaccional,
# Service Bus (tópico pagos) y Puente de Eventos hacia AWS.

data "azurerm_resource_group" "rg" {
  name = var.resource_group_name
}

data "azurerm_client_config" "actual" {}

locals {
  nombre    = "${var.prefijo}-${var.sufijo}"
  compacto  = replace(local.nombre, "-", "")
  ubicacion = coalesce(var.ubicacion, data.azurerm_resource_group.rg.location)
  tags = {
    Proyecto     = "matricula-digital"
    Caso         = "universidad-nexo-global"
    Alternativa  = "A"
    Dominio      = "pagos"
    Nube         = "azure"
    GestionadoPor = "terraform"
    Estudiante   = var.prefijo
  }
}

# ---------------------------------------------------------------------------
# Almacenamiento: runtime de Functions + Table Storage (boletas, pagos y outbox
# en la misma partición -> una transacción atómica por boleta).
# ---------------------------------------------------------------------------
resource "azurerm_storage_account" "st" {
  name                            = substr("st${local.compacto}", 0, 24)
  resource_group_name             = data.azurerm_resource_group.rg.name
  location                        = local.ubicacion
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  min_tls_version                 = "TLS1_2"
  https_traffic_only_enabled      = true
  allow_nested_items_to_be_public = false
  tags                            = local.tags
}

# ---------------------------------------------------------------------------
# Bus de Pagos: Service Bus, tópico "pagos" y suscripción del Puente hacia AWS.
# La deduplicación del broker queda apagada a propósito (ADR D08: no se confía en ella).
# ---------------------------------------------------------------------------
resource "azurerm_servicebus_namespace" "sb" {
  name                = "sb-${local.nombre}"
  resource_group_name = data.azurerm_resource_group.rg.name
  location            = local.ubicacion
  sku                 = var.servicebus_sku
  minimum_tls_version = "1.2"
  tags                = local.tags
}

resource "azurerm_servicebus_topic" "pagos" {
  name                         = "pagos"
  namespace_id                 = azurerm_servicebus_namespace.sb.id
  default_message_ttl          = "P7D"
  requires_duplicate_detection = false
}

resource "azurerm_servicebus_subscription" "puente" {
  name                                 = "puente-aws"
  topic_id                             = azurerm_servicebus_topic.pagos.id
  max_delivery_count                   = 10
  lock_duration                        = "PT1M"
  dead_lettering_on_message_expiration = true
}

resource "azurerm_servicebus_namespace_authorization_rule" "funcion" {
  name         = "funcion-pagos"
  namespace_id = azurerm_servicebus_namespace.sb.id
  listen       = true
  send         = true
  manage       = false
}

# ---------------------------------------------------------------------------
# Secretos en Key Vault; la Function App los lee con una identidad administrada.
# ---------------------------------------------------------------------------
resource "azurerm_user_assigned_identity" "pagos" {
  name                = "id-pagos-${local.nombre}"
  resource_group_name = data.azurerm_resource_group.rg.name
  location            = local.ubicacion
  tags                = local.tags
}

resource "azurerm_key_vault" "kv" {
  name                       = substr("kv${local.compacto}", 0, 24)
  resource_group_name        = data.azurerm_resource_group.rg.name
  location                   = local.ubicacion
  tenant_id                  = data.azurerm_client_config.actual.tenant_id
  sku_name                   = "standard"
  soft_delete_retention_days = 7
  purge_protection_enabled   = false
  tags                       = local.tags

  access_policy {
    tenant_id          = data.azurerm_client_config.actual.tenant_id
    object_id          = data.azurerm_client_config.actual.object_id
    secret_permissions = ["Get", "List", "Set", "Delete", "Purge", "Recover"]
  }
}

resource "azurerm_key_vault_access_policy" "pagos" {
  key_vault_id       = azurerm_key_vault.kv.id
  tenant_id          = azurerm_user_assigned_identity.pagos.tenant_id
  object_id          = azurerm_user_assigned_identity.pagos.principal_id
  secret_permissions = ["Get"]
}

resource "azurerm_key_vault_secret" "servicebus" {
  name         = "servicebus-conexion"
  value        = azurerm_servicebus_namespace_authorization_rule.funcion.primary_connection_string
  key_vault_id = azurerm_key_vault.kv.id
}

resource "azurerm_key_vault_secret" "eventos" {
  name         = "aws-eventos-api-key"
  value        = var.eventos_api_key
  key_vault_id = azurerm_key_vault.kv.id
}

# ---------------------------------------------------------------------------
# Observabilidad: Application Insights sobre Log Analytics.
# ---------------------------------------------------------------------------
resource "azurerm_log_analytics_workspace" "law" {
  name                = "log-${local.nombre}"
  resource_group_name = data.azurerm_resource_group.rg.name
  location            = local.ubicacion
  sku                 = "PerGB2018"
  retention_in_days   = 30
  tags                = local.tags
}

resource "azurerm_application_insights" "ai" {
  name                = "appi-pagos-${local.nombre}"
  resource_group_name = data.azurerm_resource_group.rg.name
  location            = local.ubicacion
  workspace_id        = azurerm_log_analytics_workspace.law.id
  application_type    = "Node.JS"
  tags                = local.tags
}

# ---------------------------------------------------------------------------
# Pagos Digitales (mock): Azure Functions con Node.js 22. El plan es configurable porque la
# validación ARM del preflight rechazó el plan Y1 Linux en rg-prg-arq-multinube:
#   flex            -> Flex Consumption (FC1), el plan serverless recomendado por Microsoft
#   consumo-linux   -> Consumption Y1 Linux (el original)
#   consumo-windows -> Consumption Y1 Windows (el código se publica con node_modules)
# ---------------------------------------------------------------------------
locals {
  es_flex     = var.plan_funciones == "flex"
  es_linux    = var.plan_funciones == "consumo-linux"
  es_windows  = var.plan_funciones == "consumo-windows"
  nombre_func = "func-pagos-${local.nombre}"

  ajustes_comunes = {
    TABLA_PAGOS         = "pagos"
    SERVICEBUS_CONEXION = "@Microsoft.KeyVault(SecretUri=${azurerm_key_vault_secret.servicebus.versionless_id})"
    AWS_EVENTOS_API_KEY = "@Microsoft.KeyVault(SecretUri=${azurerm_key_vault_secret.eventos.versionless_id})"
    AWS_EVENTOS_URL     = var.aws_eventos_url
    OUTBOX_LOTE         = "50"
  }
}

data "archive_file" "pagos" {
  type        = "zip"
  source_dir  = var.ruta_codigo
  output_path = "${path.root}/.build/pagos-azure.zip"
  excludes    = ["node_modules", "local.settings.json", "test", ".funcignore"]
}

resource "azurerm_service_plan" "plan" {
  name                = "asp-pagos-${local.nombre}"
  resource_group_name = data.azurerm_resource_group.rg.name
  location            = local.ubicacion
  os_type             = local.es_windows ? "Windows" : "Linux"
  sku_name            = local.es_flex ? "FC1" : "Y1"
  tags                = local.tags
}

# ------------------------------------------------------------- Consumption Y1 Linux
resource "azurerm_linux_function_app" "pagos" {
  count                      = local.es_linux ? 1 : 0
  name                       = local.nombre_func
  resource_group_name        = data.azurerm_resource_group.rg.name
  location                   = local.ubicacion
  service_plan_id            = azurerm_service_plan.plan.id
  storage_account_name       = azurerm_storage_account.st.name
  storage_account_access_key = azurerm_storage_account.st.primary_access_key
  https_only                 = true

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.pagos.id]
  }
  key_vault_reference_identity_id = azurerm_user_assigned_identity.pagos.id

  site_config {
    minimum_tls_version                    = "1.2"
    application_insights_connection_string = azurerm_application_insights.ai.connection_string
    application_stack {
      node_version = "22"
    }
    cors {
      allowed_origins = var.cors_origenes
    }
  }

  app_settings = merge(local.ajustes_comunes, {
    SCM_DO_BUILD_DURING_DEPLOYMENT = "true" # npm install remoto (Oryx) durante el despliegue
    ENABLE_ORYX_BUILD              = "true"
  })

  zip_deploy_file = var.zip_deploy ? data.archive_file.pagos.output_path : null

  tags       = local.tags
  depends_on = [azurerm_key_vault_access_policy.pagos]
}

# ----------------------------------------------------------- Consumption Y1 Windows
resource "azurerm_windows_function_app" "pagos" {
  count                      = local.es_windows ? 1 : 0
  name                       = local.nombre_func
  resource_group_name        = data.azurerm_resource_group.rg.name
  location                   = local.ubicacion
  service_plan_id            = azurerm_service_plan.plan.id
  storage_account_name       = azurerm_storage_account.st.name
  storage_account_access_key = azurerm_storage_account.st.primary_access_key
  https_only                 = true

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.pagos.id]
  }
  key_vault_reference_identity_id = azurerm_user_assigned_identity.pagos.id

  site_config {
    minimum_tls_version                    = "1.2"
    application_insights_connection_string = azurerm_application_insights.ai.connection_string
    application_stack {
      node_version = "~22"
    }
    cors {
      allowed_origins = var.cors_origenes
    }
  }

  app_settings = local.ajustes_comunes
  tags         = local.tags
  depends_on   = [azurerm_key_vault_access_policy.pagos]
}

# -------------------------------------------------------------- Flex Consumption
resource "azurerm_storage_container" "despliegue" {
  count                 = local.es_flex ? 1 : 0
  name                  = "despliegue-pagos"
  storage_account_id    = azurerm_storage_account.st.id
  container_access_type = "private"
}

resource "azurerm_function_app_flex_consumption" "pagos" {
  count               = local.es_flex ? 1 : 0
  name                = local.nombre_func
  resource_group_name = data.azurerm_resource_group.rg.name
  location            = local.ubicacion
  service_plan_id     = azurerm_service_plan.plan.id
  https_only          = true

  storage_container_type      = "blobContainer"
  storage_container_endpoint  = "${azurerm_storage_account.st.primary_blob_endpoint}${azurerm_storage_container.despliegue[0].name}"
  storage_authentication_type = "StorageAccountConnectionString"
  storage_access_key          = azurerm_storage_account.st.primary_access_key
  runtime_name                = "node"
  runtime_version             = "22"
  maximum_instance_count      = 40
  instance_memory_in_mb       = 2048

  # Las referencias a Key Vault se resuelven con la identidad asignada por el sistema.
  identity {
    type         = "SystemAssigned, UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.pagos.id]
  }

  site_config {
    minimum_tls_version                    = "1.2"
    application_insights_connection_string = azurerm_application_insights.ai.connection_string
    cors {
      allowed_origins = var.cors_origenes
    }
  }

  app_settings = merge(local.ajustes_comunes, {
    AzureWebJobsStorage = azurerm_storage_account.st.primary_connection_string
  })
  tags = local.tags
}

resource "azurerm_key_vault_access_policy" "flex" {
  count              = local.es_flex ? 1 : 0
  key_vault_id       = azurerm_key_vault.kv.id
  tenant_id          = azurerm_function_app_flex_consumption.pagos[0].identity[0].tenant_id
  object_id          = azurerm_function_app_flex_consumption.pagos[0].identity[0].principal_id
  secret_permissions = ["Get"]
}

# ----------------------------------------------------------------- Comunes
locals {
  hostname_func = coalesce(
    try(azurerm_linux_function_app.pagos[0].default_hostname, null),
    try(azurerm_windows_function_app.pagos[0].default_hostname, null),
    try(azurerm_function_app_flex_consumption.pagos[0].default_hostname, null),
  )
}

data "azurerm_function_app_host_keys" "pagos" {
  name                = local.nombre_func
  resource_group_name = data.azurerm_resource_group.rg.name
  depends_on          = [azurerm_linux_function_app.pagos, azurerm_windows_function_app.pagos, azurerm_function_app_flex_consumption.pagos]
}
