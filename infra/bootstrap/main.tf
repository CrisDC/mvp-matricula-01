# Bootstrap (se ejecuta UNA vez, desde Codespaces, con tus sesiones personales y estado local):
#   1. Bucket S3 para el estado remoto de infra/ (con bloqueo nativo use_lockfile).
#   2. Identidades del pipeline sin secretos de larga duración (OIDC de GitHub):
#      AWS: proveedor OIDC + rol · Azure: app de Entra ID + credenciales federadas · GCP: Workload Identity Federation.
#   3. Federación AWS -> GCP para el exportador a BigQuery: un pool de Workload Identity que solo
#      acepta al rol de las Lambdas (LabRole) de tu cuenta, y una cuenta de servicio sin llaves.
# Cada identidad se puede omitir si el preflight indica que no tienes permisos; en ese caso el
# pipeline usa secretos (llaves) que configures a mano.

terraform {
  required_version = ">= 1.10.0"
  required_providers {
    aws     = { source = "hashicorp/aws", version = ">= 6.0, < 7.0" }
    azurerm = { source = "hashicorp/azurerm", version = "~> 4.0" }
    azuread = { source = "hashicorp/azuread", version = "~> 3.0" }
    google  = { source = "hashicorp/google", version = ">= 6.0, < 8.0" }
  }
}

provider "aws" {
  region = var.aws_region
}

provider "azurerm" {
  features {}
  subscription_id                 = var.azure_subscription_id
  resource_provider_registrations = "none"
}

provider "azuread" {}

provider "google" {
  project = var.gcp_project
}

locals {
  issuer   = "https://token.actions.githubusercontent.com"
  prefijo  = "mat-${var.estudiante}${var.estudiante_id}"
  compacto = replace(local.prefijo, "-", "")
}

# =============================================================== AWS =====
data "aws_caller_identity" "actual" {}

# Creado con la AWS CLI: en Learner Lab una SCP niega s3:GetBucketObjectLockConfiguration, que
# aws_s3_bucket necesita leer (ver modulos/bucket_s3_cli). El bucket se conserva al destruir.
module "bucket_estado" {
  source    = "../modulos/bucket_s3_cli"
  nombre    = "${local.prefijo}-tfstate-${data.aws_caller_identity.actual.account_id}"
  region    = var.aws_region
  etiquetas = { Proyecto = "matricula-digital", Uso = "terraform-state" }
}

resource "aws_s3_bucket_versioning" "estado" {
  bucket = module.bucket_estado.nombre
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "estado" {
  bucket = module.bucket_estado.nombre
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "aws:kms"
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_public_access_block" "estado" {
  bucket                  = module.bucket_estado.nombre
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_iam_openid_connect_provider" "github" {
  count          = var.crear_oidc_aws && !var.aws_oidc_ya_existe ? 1 : 0
  url            = local.issuer
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_openid_connect_provider" "github" {
  count = var.crear_oidc_aws && var.aws_oidc_ya_existe ? 1 : 0
  url   = local.issuer
}

locals {
  oidc_aws_arn = var.crear_oidc_aws ? (var.aws_oidc_ya_existe ? data.aws_iam_openid_connect_provider.github[0].arn : aws_iam_openid_connect_provider.github[0].arn) : ""
}

resource "aws_iam_role" "github" {
  count = var.crear_oidc_aws ? 1 : 0
  name  = "${local.prefijo}-github-actions"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = local.oidc_aws_arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = { "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com" }
        StringLike   = { "token.actions.githubusercontent.com:sub" = "repo:${var.github_repo}:*" }
      }
    }]
  })
  max_session_duration = 3600
}

# PowerUserAccess (todo menos IAM/Organizations) + IAM acotado a los nombres del MVP.
resource "aws_iam_role_policy_attachment" "poweruser" {
  count      = var.crear_oidc_aws ? 1 : 0
  role       = aws_iam_role.github[0].name
  policy_arn = "arn:aws:iam::aws:policy/PowerUserAccess"
}

resource "aws_iam_role_policy" "iam_acotado" {
  count = var.crear_oidc_aws ? 1 : 0
  name  = "iam-solo-mvp"
  role  = aws_iam_role.github[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "RolesYUsuariosDelMvp"
        Effect = "Allow"
        Action = ["iam:*Role*", "iam:*RolePolicy*", "iam:*User*", "iam:*UserPolicy*", "iam:*AccessKey*", "iam:PassRole", "iam:TagRole", "iam:TagUser"]
        Resource = [
          "arn:aws:iam::${data.aws_caller_identity.actual.account_id}:role/${local.prefijo}-*",
          "arn:aws:iam::${data.aws_caller_identity.actual.account_id}:user/${local.prefijo}-*"
        ]
      },
      { Sid = "Lectura", Effect = "Allow", Action = ["iam:Get*", "iam:List*", "iam:SimulatePrincipalPolicy"], Resource = "*" },
      { Sid = "RolesVinculados", Effect = "Allow", Action = "iam:CreateServiceLinkedRole", Resource = "*" }
    ]
  })
}

# ============================================================= Azure =====
# Dos formas de dar identidad al pipeline, ambas con OIDC de GitHub (sin secretos):
#   "identidad-administrada" (por defecto): identidad administrada asignada por el usuario dentro del RG,
#      con credenciales federadas. Solo requiere Contributor/Owner en el RG; NO requiere permisos en
#      Entra ID. Es la opción para tenants que bloquean el registro de aplicaciones (Authorization_RequestDenied).
#   "app": app registration + service principal de Entra ID (requiere poder registrar aplicaciones).
locals {
  azure_mi  = var.crear_identidad_azure && var.azure_tipo_identidad == "identidad-administrada"
  azure_app = var.crear_identidad_azure && var.azure_tipo_identidad == "app"
  # Prefijo del claim "sub" del token OIDC de GitHub. Formato clásico: repo:<owner>/<repo>.
  # Algunos repos emiten el formato con IDs inmutables: repo:<owner>@<owner_id>/<repo>@<repo_id>.
  # Se toma de var.github_sujeto_repo (cópialo del log de azure/login, "subject claim").
  sujeto_repo = var.github_sujeto_repo != "" ? var.github_sujeto_repo : "repo:${var.github_repo}"
  sujetos_github = {
    main = "${local.sujeto_repo}:ref:refs/heads/main"
    pr   = "${local.sujeto_repo}:pull_request"
    mvp  = "${local.sujeto_repo}:environment:mvp"
  }
}

data "azurerm_client_config" "actual" {}

data "azurerm_resource_group" "rg" {
  count = var.crear_identidad_azure ? 1 : 0
  name  = var.azure_resource_group
}

# ---------- Opción "identidad-administrada"
resource "azurerm_user_assigned_identity" "github" {
  count               = local.azure_mi ? 1 : 0
  name                = "id-github-${local.prefijo}"
  resource_group_name = data.azurerm_resource_group.rg[0].name
  location            = data.azurerm_resource_group.rg[0].location
  tags                = { Proyecto = "matricula-digital", Uso = "github-actions" }
}

# Azure no admite escrituras concurrentes de credenciales federadas sobre la misma identidad
# administrada: se crean en cadena (main -> pr -> mvp) con depends_on.
resource "azurerm_federated_identity_credential" "github_main" {
  count                     = local.azure_mi ? 1 : 0
  name                      = "github-main"
  user_assigned_identity_id = azurerm_user_assigned_identity.github[0].id
  audience                  = ["api://AzureADTokenExchange"]
  issuer                    = local.issuer
  subject                   = local.sujetos_github.main
}

resource "azurerm_federated_identity_credential" "github_pr" {
  count                     = local.azure_mi ? 1 : 0
  name                      = "github-pr"
  user_assigned_identity_id = azurerm_user_assigned_identity.github[0].id
  audience                  = ["api://AzureADTokenExchange"]
  issuer                    = local.issuer
  subject                   = local.sujetos_github.pr
  depends_on                = [azurerm_federated_identity_credential.github_main]
}

resource "azurerm_federated_identity_credential" "github_mvp" {
  count                     = local.azure_mi ? 1 : 0
  name                      = "github-mvp"
  user_assigned_identity_id = azurerm_user_assigned_identity.github[0].id
  audience                  = ["api://AzureADTokenExchange"]
  issuer                    = local.issuer
  subject                   = local.sujetos_github.mvp
  depends_on                = [azurerm_federated_identity_credential.github_pr]
}

# ---------- Opción "app"
resource "azuread_application" "github" {
  count        = local.azure_app ? 1 : 0
  display_name = "github-${local.prefijo}"
}

resource "azuread_service_principal" "github" {
  count     = local.azure_app ? 1 : 0
  client_id = azuread_application.github[0].client_id
}

resource "azuread_application_federated_identity_credential" "github" {
  for_each       = local.azure_app ? local.sujetos_github : {}
  application_id = azuread_application.github[0].id
  display_name   = "github-${each.key}"
  audiences      = ["api://AzureADTokenExchange"]
  issuer         = local.issuer
  subject        = each.value
}

# ---------- Rol sobre el RG (cualquiera de las dos opciones)
locals {
  azure_client_id    = local.azure_mi ? azurerm_user_assigned_identity.github[0].client_id : (local.azure_app ? azuread_application.github[0].client_id : "")
  azure_principal_id = local.azure_mi ? azurerm_user_assigned_identity.github[0].principal_id : (local.azure_app ? azuread_service_principal.github[0].object_id : "")
}

resource "azurerm_role_assignment" "github" {
  count                            = var.crear_identidad_azure && var.asignar_rol_azure ? 1 : 0
  scope                            = data.azurerm_resource_group.rg[0].id
  role_definition_name             = "Contributor"
  principal_id                     = local.azure_principal_id
  principal_type                   = "ServicePrincipal"
  skip_service_principal_aad_check = true
}

# =============================================================== GCP =====
data "google_project" "actual" {
  count = var.crear_wif_gcp ? 1 : 0
}

resource "google_iam_workload_identity_pool" "github" {
  count                     = var.crear_wif_gcp ? 1 : 0
  workload_identity_pool_id = "gh-${local.compacto}"
  display_name              = "GitHub ${local.prefijo}"
}

resource "google_iam_workload_identity_pool_provider" "github" {
  count                              = var.crear_wif_gcp ? 1 : 0
  workload_identity_pool_id          = google_iam_workload_identity_pool.github[0].workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
  }
  attribute_condition = "assertion.repository == '${var.github_repo}'"
  oidc {
    issuer_uri = local.issuer
  }
}

resource "google_service_account" "github" {
  count        = var.crear_wif_gcp ? 1 : 0
  account_id   = "gh-${local.compacto}"
  display_name = "GitHub Actions ${local.prefijo}"
}

resource "google_project_iam_member" "github" {
  for_each = var.crear_wif_gcp ? toset(["roles/bigquery.admin", "roles/serviceusage.serviceUsageConsumer", "roles/browser"]) : toset([])
  project  = var.gcp_project
  role     = each.value
  member   = "serviceAccount:${google_service_account.github[0].email}"
}

resource "google_service_account_iam_member" "wif" {
  count              = var.crear_wif_gcp ? 1 : 0
  service_account_id = google_service_account.github[0].name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github[0].name}/attribute.repository/${var.github_repo}"
}

# Las transferencias y la consulta programada de BigQuery se ejecutan como esta cuenta.
resource "google_service_account_iam_member" "dts" {
  for_each = var.crear_wif_gcp ? {
    actuar = { role = "roles/iam.serviceAccountUser", member = "serviceAccount:${google_service_account.github[0].email}" }
    tokens = { role = "roles/iam.serviceAccountTokenCreator", member = "serviceAccount:service-${data.google_project.actual[0].number}@gcp-sa-bigquerydatatransfer.iam.gserviceaccount.com" }
  } : {}
  service_account_id = google_service_account.github[0].name
  role               = each.value.role
  member             = each.value.member
}

# ===================================================== Federación AWS -> GCP =====
# La Lambda exportadora (rol LabRole) obtiene un token de GCP firmando sts:GetCallerIdentity.
# Sin llaves: AWS Academy no permite crear usuarios IAM y la organización de GCP prohíbe llaves JSON.
locals {
  rol_lambda_arn = "arn:aws:sts::${data.aws_caller_identity.actual.account_id}:assumed-role/${var.aws_rol_lambda}"
}

resource "google_iam_workload_identity_pool" "aws" {
  count                     = var.crear_wif_aws_gcp ? 1 : 0
  workload_identity_pool_id = "aws-${local.compacto}"
  display_name              = "AWS ${local.prefijo}"
  description               = "Exportador S3 -> BigQuery del MVP de matrícula"
}

resource "google_iam_workload_identity_pool_provider" "aws" {
  count                              = var.crear_wif_aws_gcp ? 1 : 0
  workload_identity_pool_id          = google_iam_workload_identity_pool.aws[0].workload_identity_pool_id
  workload_identity_pool_provider_id = "aws-lab"
  display_name                       = "AWS ${data.aws_caller_identity.actual.account_id}"
  attribute_mapping = {
    "google.subject"     = "assertion.arn"
    "attribute.aws_role" = "assertion.arn.contains('assumed-role') ? assertion.arn.extract('{account_arn}assumed-role/') + 'assumed-role/' + assertion.arn.extract('assumed-role/{role_name}/') : assertion.arn"
  }
  attribute_condition = "attribute.aws_role == '${local.rol_lambda_arn}'"
  aws {
    account_id = data.aws_caller_identity.actual.account_id
  }
}

resource "google_service_account" "exportador" {
  count        = var.crear_wif_aws_gcp ? 1 : 0
  account_id   = "exp-${local.compacto}"
  display_name = "Exportador S3 -> BigQuery ${local.prefijo}"
  description  = "La suplanta la Lambda exportadora vía Workload Identity Federation; solo dataEditor del dataset bronze"
}

resource "google_service_account_iam_member" "exportador_wif" {
  count              = var.crear_wif_aws_gcp ? 1 : 0
  service_account_id = google_service_account.exportador[0].name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.aws[0].name}/attribute.aws_role/${local.rol_lambda_arn}"
}
