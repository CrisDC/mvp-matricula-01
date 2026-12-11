# Microservicios en AWS Lambda (Node.js 22, arm64). Un paquete, un handler por función.

data "archive_file" "core" {
  type        = "zip"
  source_dir  = var.ruta_codigo
  output_path = "${path.root}/.build/core-aws.zip"
}

resource "aws_cloudwatch_log_group" "fn" {
  for_each          = local.funciones
  name              = "/aws/lambda/${local.nombre_fn[each.key]}"
  retention_in_days = var.retencion_logs_dias
  tags              = { Dominio = each.value.dominio }
}

# ---------------------------------------------------------------------------
# Un rol IAM por función con solo las capacidades que necesita (D11).
# ---------------------------------------------------------------------------
data "aws_iam_policy_document" "lambda_confianza" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "fn" {
  for_each           = local.crear_roles ? local.funciones : {}
  name               = "${local.p}-fn-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.lambda_confianza.json
  tags               = { Dominio = each.value.dominio }
}

data "aws_iam_policy_document" "fn" {
  for_each = local.crear_roles ? local.funciones : {}

  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.fn[each.key].arn}:*"]
  }
  statement {
    sid       = "XRay"
    actions   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords"]
    resources = ["*"]
  }
  dynamic "statement" {
    for_each = each.value.permisos
    content {
      sid       = replace(title(replace(statement.value, "_", " ")), " ", "")
      actions   = local.capacidades[statement.value].acciones
      resources = local.capacidades[statement.value].recursos
    }
  }
}

resource "aws_iam_role_policy" "fn" {
  for_each = local.crear_roles ? local.funciones : {}
  name     = "permisos-minimos"
  role     = aws_iam_role.fn[each.key].id
  policy   = data.aws_iam_policy_document.fn[each.key].json
}

# ---------------------------------------------------------------------------
# Funciones
# ---------------------------------------------------------------------------
resource "aws_lambda_function" "fn" {
  for_each         = local.funciones
  function_name    = local.nombre_fn[each.key]
  role             = local.crear_roles ? aws_iam_role.fn[each.key].arn : var.rol_existente_arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = each.value.handler
  filename         = data.archive_file.core.output_path
  source_code_hash = data.archive_file.core.output_base64sha256
  timeout          = each.value.timeout
  memory_size      = each.value.memoria
  publish          = each.value.campana
  # Tope de concurrencia hacia el Sistema Académico (C4: 20 llamadas simultáneas). -1 = sin tope.
  reserved_concurrent_executions = each.key == "registrar-matricula" && var.concurrencia_registro_sa > 0 ? var.concurrencia_registro_sa : -1

  environment {
    variables = local.entorno
  }
  tracing_config {
    mode = var.habilitar_xray ? "Active" : "PassThrough"
  }
  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.fn[each.key].name
  }

  tags       = { Dominio = each.value.dominio }
  depends_on = [aws_iam_role_policy.fn]
}

# Alias "live" para las APIs de campaña; la concurrencia aprovisionada solo existe
# cuando modo_campana = true (D14: se paga capacidad extra solo en campaña).
locals {
  fn_campana = { for k, v in local.funciones : k => v if v.campana }
}

resource "aws_lambda_alias" "live" {
  for_each         = local.fn_campana
  name             = "live"
  function_name    = aws_lambda_function.fn[each.key].function_name
  function_version = aws_lambda_function.fn[each.key].version
}

resource "aws_lambda_provisioned_concurrency_config" "campana" {
  for_each                          = var.modo_campana ? local.fn_campana : {}
  function_name                     = aws_lambda_function.fn[each.key].function_name
  qualifier                         = aws_lambda_alias.live[each.key].name
  provisioned_concurrent_executions = var.concurrencia_campana
}

# ---------------------------------------------------------------------------
# Control de pagos sin matrícula: cada minuto (alerta en 5 min o menos, I6-RNF2).
# ---------------------------------------------------------------------------
data "aws_iam_policy_document" "scheduler_confianza" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  count              = local.crear_roles ? 1 : 0
  name               = "${local.p}-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_confianza.json
}

resource "aws_iam_role_policy" "scheduler" {
  count = local.crear_roles ? 1 : 0
  name  = "invocar-programados"
  role  = aws_iam_role.scheduler[0].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "lambda:InvokeFunction", Resource = [aws_lambda_function.fn["alerta-pagos-sin-matricula"].arn, aws_lambda_function.fn["exportador-bigquery"].arn, aws_lambda_function.fn["finops"].arn] }]
  })
}

resource "aws_scheduler_schedule" "alerta" {
  name                = "${local.p}-pagos-sin-matricula"
  schedule_expression = "rate(1 minute)"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.fn["alerta-pagos-sin-matricula"].arn
    role_arn = local.crear_roles ? aws_iam_role.scheduler[0].arn : var.rol_existente_arn
  }
}

# ---------------------------------------------------------------------------
# Exportación por lotes S3 bronze -> BigQuery (D13) con Workload Identity Federation.
# Reemplaza a Data Transfer Service desde S3, que exige llaves de un usuario IAM.
# ---------------------------------------------------------------------------
resource "aws_scheduler_schedule" "exportador" {
  count               = var.gcp_wif_audiencia != "" ? 1 : 0
  name                = "${local.p}-exportador-bigquery"
  schedule_expression = var.horario_exportador
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.fn["exportador-bigquery"].arn
    role_arn = local.crear_roles ? aws_iam_role.scheduler[0].arn : var.rol_existente_arn
  }
}

# ---------------------------------------------------------------------------
# FinOps: cada hora estima el costo por dominio y lo publica como métrica.
# ---------------------------------------------------------------------------
resource "aws_scheduler_schedule" "finops" {
  name                = "${local.p}-finops-costo-estimado"
  schedule_expression = "rate(1 hour)"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.fn["finops"].arn
    role_arn = local.crear_roles ? aws_iam_role.scheduler[0].arn : var.rol_existente_arn
  }
}
