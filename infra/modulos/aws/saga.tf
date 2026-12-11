# Orquestador de Matrícula: AWS Step Functions Standard (SAGA, D07).

resource "aws_cloudwatch_log_group" "saga" {
  name              = "/aws/vendedlogs/states/${local.saga}"
  retention_in_days = var.retencion_logs_dias
}

data "aws_iam_policy_document" "sfn_confianza" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["states.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "saga" {
  count              = local.crear_roles ? 1 : 0
  name               = "${local.p}-saga"
  assume_role_policy = data.aws_iam_policy_document.sfn_confianza.json
}

resource "aws_iam_role_policy" "saga" {
  count = local.crear_roles ? 1 : 0
  name  = "saga-matricula"
  role  = aws_iam_role.saga[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "InvocarPasos"
        Effect = "Allow"
        Action = "lambda:InvokeFunction"
        Resource = [for k in ["reserva-command", "solicitar-boleta", "registrar-espera-pago", "registrar-matricula", "solicitar-devolucion"] :
        aws_lambda_function.fn[k].arn]
      },
      { Sid = "PublicarEventos", Effect = "Allow", Action = "events:PutEvents", Resource = aws_cloudwatch_event_bus.matricula.arn },
      { Sid = "XRay", Effect = "Allow", Action = ["xray:PutTraceSegments", "xray:PutTelemetryRecords", "xray:GetSamplingRules", "xray:GetSamplingTargets"], Resource = "*" },
      {
        Sid    = "Logs"
        Effect = "Allow"
        Action = ["logs:CreateLogDelivery", "logs:GetLogDelivery", "logs:UpdateLogDelivery", "logs:DeleteLogDelivery", "logs:ListLogDeliveries",
        "logs:PutResourcePolicy", "logs:DescribeResourcePolicies", "logs:DescribeLogGroups"]
        Resource = "*"
      }
    ]
  })
}

resource "aws_sfn_state_machine" "saga" {
  name     = local.saga
  type     = "STANDARD"
  role_arn = local.crear_roles ? aws_iam_role.saga[0].arn : var.rol_existente_arn

  definition = templatefile("${path.module}/asl/saga-matricula.asl.json", {
    fn_reserva       = aws_lambda_function.fn["reserva-command"].arn
    fn_boleta        = aws_lambda_function.fn["solicitar-boleta"].arn
    fn_espera        = aws_lambda_function.fn["registrar-espera-pago"].arn
    fn_registrar     = aws_lambda_function.fn["registrar-matricula"].arn
    fn_devolucion    = aws_lambda_function.fn["solicitar-devolucion"].arn
    bus              = aws_cloudwatch_event_bus.matricula.name
    segundos_reserva = var.minutos_reserva * 60
  })

  logging_configuration {
    log_destination        = "${aws_cloudwatch_log_group.saga.arn}:*"
    include_execution_data = true
    level                  = "ERROR"
  }
  tracing_configuration {
    enabled = var.habilitar_xray
  }
  tags       = { Dominio = "matricula", Patron = "saga" }
  depends_on = [aws_iam_role_policy.saga]
}
