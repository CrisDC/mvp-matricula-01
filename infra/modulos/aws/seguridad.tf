# Secretos de integración entre nubes (D11): nunca en variables de entorno en claro.

resource "aws_secretsmanager_secret" "pagos" {
  name                    = "${local.p}/pagos-azure/function-key"
  description             = "Llave para llamar a la API de Pagos Digitales en Azure"
  recovery_window_in_days = 0
  tags                    = { Dominio = "integracion-nubes" }
}

resource "aws_secretsmanager_secret_version" "pagos" {
  secret_id     = aws_secretsmanager_secret.pagos.id
  secret_string = var.pagos_function_key
}

resource "aws_secretsmanager_secret" "eventos" {
  name                    = "${local.p}/eventos-entrantes/api-key"
  description             = "Llave que presenta el Puente de Eventos de Azure en POST /eventos"
  recovery_window_in_days = 0
  tags                    = { Dominio = "integracion-nubes" }
}

resource "aws_secretsmanager_secret_version" "eventos" {
  secret_id     = aws_secretsmanager_secret.eventos.id
  secret_string = var.eventos_api_key
}
