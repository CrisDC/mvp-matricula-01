terraform {
  required_version = ">= 1.10.0"

  # Estado remoto en S3 con bloqueo nativo (use_lockfile). Configuración parcial:
  #   terraform init -backend-config=entornos/backend.hcl   (local)
  #   el workflow pasa bucket, key y region con -backend-config.
  backend "s3" {}

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.0, < 7.0"
    }
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
    google = {
      source  = "hashicorp/google"
      version = ">= 6.0, < 8.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.4"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = {
      Proyecto      = "matricula-digital"
      Caso          = "universidad-nexo-global"
      Alternativa   = "A"
      Nube          = "aws"
      Estudiante    = "${var.estudiante}${var.estudiante_id}"
      GestionadoPor = "terraform"
      CentroCosto   = "matricula"
    }
  }
}

provider "azurerm" {
  features {
    key_vault {
      # false: purgar exige Microsoft.KeyVault/locations/deletedVaults/purge/action a nivel de
      # suscripción, y el pipeline solo es Contributor del RG. El Key Vault queda en borrado
      # temporal 7 días (soft_delete_retention_days) y se elimina solo; el nombre lleva un sufijo
      # aleatorio, así que un nuevo despliegue no choca con él.
      purge_soft_delete_on_destroy    = false
      recover_soft_deleted_key_vaults = true
    }
  }
  # null = usa ARM_SUBSCRIPTION_ID o la suscripción activa de "az login".
  subscription_id = var.azure_subscription_id
  # "none": con permisos solo sobre el Resource Group no se pueden registrar proveedores.
  resource_provider_registrations = var.azure_registrar_proveedores
}

provider "google" {
  project = var.gcp_project
  region  = "us-central1"
}
