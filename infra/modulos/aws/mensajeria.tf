# Integración EDA (D04, D10): EventBridge con registro de esquemas, colas SQS y DLQ.

resource "aws_cloudwatch_event_bus" "matricula" {
  name = local.bus
  tags = { Dominio = "integracion" }
}

# Archivo de eventos: permite reproducir (replay) eventos de los últimos 7 días.
resource "aws_cloudwatch_event_archive" "matricula" {
  name             = "${local.p}-archivo"
  event_source_arn = aws_cloudwatch_event_bus.matricula.arn
  retention_days   = 7
}

# Contratos CloudEvents versionados (registro de esquemas).
resource "aws_schemas_registry" "contratos" {
  count       = var.habilitar_registro_esquemas ? 1 : 0
  name        = "${local.p}-contratos"
  description = "Contratos CloudEvents de la Plataforma de Matrícula Digital"
}

resource "aws_schemas_schema" "evento" {
  for_each      = var.habilitar_registro_esquemas ? fileset(var.ruta_contratos, "*.schema.json") : toset([])
  name          = "pe.nexoglobal.${trimsuffix(each.value, ".schema.json")}"
  registry_name = aws_schemas_registry.contratos[0].name
  type          = "JSONSchemaDraft4"
  content       = file("${var.ruta_contratos}/${each.value}")
}

# ---------------------------------------------------------------------------
# Colas
# ---------------------------------------------------------------------------
resource "aws_sqs_queue" "lms_dlq" {
  name                      = local.colas.lms_dlq
  fifo_queue                = true
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
  tags                      = { Dominio = "integracion-lms" }
}

resource "aws_sqs_queue" "lms" {
  name                        = local.colas.lms
  fifo_queue                  = true
  content_based_deduplication = false
  deduplication_scope         = "messageGroup"
  fifo_throughput_limit       = "perMessageGroupId"
  visibility_timeout_seconds  = 180
  sqs_managed_sse_enabled     = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.lms_dlq.arn
    maxReceiveCount     = 5
  })
  tags = { Dominio = "integracion-lms" }
}

resource "aws_sqs_queue" "traza_dlq" {
  name                      = local.colas.traza_dlq
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
  tags                      = { Dominio = "trazabilidad" }
}

resource "aws_sqs_queue" "traza" {
  name                       = local.colas.traza
  visibility_timeout_seconds = 180
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.traza_dlq.arn
    maxReceiveCount     = 5
  })
  tags = { Dominio = "trazabilidad" }
}

resource "aws_sqs_queue" "eventos_dlq" {
  name                      = local.colas.eventos_dlq
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
  tags                      = { Dominio = "integracion" }
}

resource "aws_sqs_queue" "proyector_dlq" {
  name                      = local.colas.proyector_dlq
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
  tags                      = { Dominio = "oferta-cupos" }
}

data "aws_iam_policy_document" "cola_desde_eventbridge" {
  for_each = { traza = aws_sqs_queue.traza.arn, eventos_dlq = aws_sqs_queue.eventos_dlq.arn }
  statement {
    sid       = "EventBridgeEnvia"
    actions   = ["sqs:SendMessage"]
    resources = [each.value]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:events:${local.region}:${local.cuenta}:rule/${local.bus}/*"]
    }
  }
}

resource "aws_sqs_queue_policy" "traza" {
  queue_url = aws_sqs_queue.traza.id
  policy    = data.aws_iam_policy_document.cola_desde_eventbridge["traza"].json
}

resource "aws_sqs_queue_policy" "eventos_dlq" {
  queue_url = aws_sqs_queue.eventos_dlq.id
  policy    = data.aws_iam_policy_document.cola_desde_eventbridge["eventos_dlq"].json
}

# ---------------------------------------------------------------------------
# Reglas del bus -> consumidores Lambda
# ---------------------------------------------------------------------------
locals {
  reglas_lambda = {
    "confirmar-pago" = {
      patron = { source = ["nexo.pagos"], "detail-type" = ["PagoConfirmado", "PagoRechazado"] }
      fn     = "confirmar-pago"
    }
    "alta-lms" = {
      patron = { source = ["nexo.matricula"], "detail-type" = ["MatriculaConfirmada"] }
      fn     = "encolar-alta-lms"
    }
    "notificador" = {
      patron = { "detail-type" = ["MatriculaConfirmada", "ReservaLiberada", "DevolucionSolicitada", "DevolucionRealizada"] }
      fn     = "notificador"
    }
  }
}

resource "aws_cloudwatch_event_rule" "lambda" {
  for_each       = local.reglas_lambda
  name           = "${local.p}-${each.key}"
  event_bus_name = aws_cloudwatch_event_bus.matricula.name
  event_pattern  = jsonencode(each.value.patron)
}

resource "aws_cloudwatch_event_target" "lambda" {
  for_each       = local.reglas_lambda
  rule           = aws_cloudwatch_event_rule.lambda[each.key].name
  event_bus_name = aws_cloudwatch_event_bus.matricula.name
  arn            = aws_lambda_function.fn[each.value.fn].arn

  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 50
  }
  dead_letter_config {
    arn = aws_sqs_queue.eventos_dlq.arn
  }
}

resource "aws_lambda_permission" "eventbridge" {
  for_each      = local.reglas_lambda
  statement_id  = "EventBridge-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn[each.value.fn].function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.lambda[each.key].arn
}

# Errores de la función tras 2 reintentos asíncronos -> DLQ de eventos.
resource "aws_lambda_function_event_invoke_config" "consumidores" {
  for_each                     = toset([for r in local.reglas_lambda : r.fn])
  function_name                = aws_lambda_function.fn[each.value].function_name
  maximum_retry_attempts       = 2
  maximum_event_age_in_seconds = 3600
  destination_config {
    on_failure {
      destination = aws_sqs_queue.eventos_dlq.arn
    }
  }
}

# Todos los eventos del dominio -> Trazabilidad (vía SQS para absorber picos).
resource "aws_cloudwatch_event_rule" "trazabilidad" {
  name           = "${local.p}-trazabilidad"
  event_bus_name = aws_cloudwatch_event_bus.matricula.name
  event_pattern  = jsonencode({ source = [{ prefix = "nexo." }] })
}

resource "aws_cloudwatch_event_target" "trazabilidad" {
  rule           = aws_cloudwatch_event_rule.trazabilidad.name
  event_bus_name = aws_cloudwatch_event_bus.matricula.name
  arn            = aws_sqs_queue.traza.arn
  dead_letter_config {
    arn = aws_sqs_queue.eventos_dlq.arn
  }
}

# ---------------------------------------------------------------------------
# Fuentes de eventos de las funciones (SQS y DynamoDB Streams)
# ---------------------------------------------------------------------------
resource "aws_lambda_event_source_mapping" "consumidor_lms" {
  event_source_arn        = aws_sqs_queue.lms.arn
  function_name           = aws_lambda_function.fn["consumidor-lms"].arn
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]
}

resource "aws_lambda_event_source_mapping" "proyector_trazabilidad" {
  event_source_arn                   = aws_sqs_queue.traza.arn
  function_name                      = aws_lambda_function.fn["proyector-trazabilidad"].arn
  batch_size                         = 10
  maximum_batching_window_in_seconds = 1
  function_response_types            = ["ReportBatchItemFailures"]
}

resource "aws_lambda_event_source_mapping" "proyector_oferta" {
  event_source_arn               = aws_dynamodb_table.cupos.stream_arn
  function_name                  = aws_lambda_function.fn["proyector-oferta"].arn
  starting_position              = "LATEST"
  batch_size                     = 100
  maximum_batching_window_in_seconds = 0
  bisect_batch_on_function_error = true
  maximum_retry_attempts         = 5
  function_response_types        = ["ReportBatchItemFailures"]
  destination_config {
    on_failure {
      destination_arn = aws_sqs_queue.proyector_dlq.arn
    }
  }
}
