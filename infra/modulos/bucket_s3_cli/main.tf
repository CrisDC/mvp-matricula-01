# Bucket S3 creado con la AWS CLI en lugar de aws_s3_bucket.
#
# Por qué: en AWS Academy Learner Lab una SCP de la organización niega explícitamente
# s3:GetBucketObjectLockConfiguration. El recurso aws_s3_bucket (cualquier versión del proveedor)
# lee esa configuración después de crear el bucket y en cada refresh, y en la partición "aws"
# trata el AccessDenied como error fatal. Crear el bucket con la CLI evita esa lectura; el resto
# de la configuración (cifrado, bloqueo de acceso público, ciclo de vida, versionado, políticas)
# sigue en Terraform con los recursos aws_s3_bucket_* separados, que no la necesitan.
#
# Requiere la AWS CLI v2 en quien ejecuta Terraform (Codespaces y ubuntu-latest ya la traen),
# con las mismas credenciales que usa el proveedor (variables AWS_* o ~/.aws/credentials).

terraform {
  required_version = ">= 1.10.0"
}

variable "nombre" {
  description = "Nombre global del bucket"
  type        = string
}

variable "region" {
  type = string
}

variable "vaciar_al_destruir" {
  description = "true: terraform destroy borra el bucket y su contenido. false: el bucket se conserva (p. ej. el del estado)"
  type        = bool
  default     = false
}

variable "etiquetas" {
  type    = map(string)
  default = {}
}

resource "terraform_data" "bucket" {
  input = {
    nombre = var.nombre
    region = var.region
    vaciar = var.vaciar_al_destruir
  }

  provisioner "local-exec" {
    interpreter = ["bash", "-c"]
    command     = file("${path.module}/crear.sh")
    environment = {
      NOMBRE    = var.nombre
      REGION    = var.region
      ETIQUETAS = length(var.etiquetas) > 0 ? jsonencode({ TagSet = [for k, v in var.etiquetas : { Key = k, Value = v }] }) : ""
    }
  }

  provisioner "local-exec" {
    when        = destroy
    interpreter = ["bash", "-c"]
    command     = <<-EOT
      if [ "${self.input.vaciar}" = "true" ]; then
        aws s3 rb "s3://${self.input.nombre}" --force --region "${self.input.region}" || echo "Aviso: no se pudo borrar ${self.input.nombre}; bórralo desde la consola"
      else
        echo "Se conserva el bucket ${self.input.nombre} (vaciar_al_destruir = false)"
      fi
    EOT
  }
}

output "nombre" {
  value = terraform_data.bucket.output.nombre
}

output "arn" {
  value = "arn:aws:s3:::${terraform_data.bucket.output.nombre}"
}

output "dominio_regional" {
  value = "${terraform_data.bucket.output.nombre}.s3.${terraform_data.bucket.output.region}.amazonaws.com"
}
