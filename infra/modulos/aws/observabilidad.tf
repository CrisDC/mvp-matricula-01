# Observabilidad y FinOps (D12, D14): alarmas de negocio y técnicas, tablero y presupuesto.

resource "aws_sns_topic" "alertas" {
  name = "${local.p}-alertas"
}

resource "aws_sns_topic_subscription" "correo" {
  count     = var.email_alertas != "" ? 1 : 0
  topic_arn = aws_sns_topic.alertas.arn
  protocol  = "email"
  endpoint  = var.email_alertas
}

locals {
  ns = "NexoGlobal/Matricula"
  alarmas = {
    "pagos-sin-matricula" = {
      descripcion = "Más del 2% de pagos confirmados no tiene matrícula (I6-RNF2)"
      namespace   = local.ns, metrica = "PagosSinMatriculaPct", estadistica = "Maximum", umbral = 2, dimensiones = {}
    }
    "dlq-alta-lms" = {
      descripcion = "Hay altas al LMS en la cola de errores: reprocesar con POST /admin/lms/reprocesar"
      namespace   = "AWS/SQS", metrica = "ApproximateNumberOfMessagesVisible", estadistica = "Maximum", umbral = 0, dimensiones = { QueueName = local.colas.lms_dlq }
    }
    "dlq-eventos" = {
      descripcion = "Eventos que no pudieron entregarse a su consumidor"
      namespace   = "AWS/SQS", metrica = "ApproximateNumberOfMessagesVisible", estadistica = "Maximum", umbral = 0, dimensiones = { QueueName = local.colas.eventos_dlq }
    }
    "circuito-sistema-academico" = {
      descripcion = "El circuit breaker del Sistema Académico está abierto (I5-RNF2)"
      namespace   = local.ns, metrica = "CircuitoAbierto", estadistica = "Maximum", umbral = 0, dimensiones = { Dependencia = "sistema-academico" }
    }
    "rechazos-auth" = {
      descripcion = "Rechazos 401/403 en las APIs (auditoría de integraciones, I9-RNF2)"
      namespace   = local.ns, metrica = "RechazosAutenticacion", estadistica = "Sum", umbral = 10, dimensiones = {}
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "alarma" {
  for_each            = local.alarmas
  alarm_name          = "${local.p}-${each.key}"
  alarm_description   = each.value.descripcion
  namespace           = each.value.namespace
  metric_name         = each.value.metrica
  statistic           = each.value.estadistica
  dimensions          = each.value.dimensiones
  period              = 60
  evaluation_periods  = 1
  threshold           = each.value.umbral
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alertas.arn]
  ok_actions          = [aws_sns_topic.alertas.arn]
}

# Auditoría de rechazos 401/403 a partir del log de acceso de la API.
resource "aws_cloudwatch_log_metric_filter" "rechazos" {
  name           = "${local.p}-rechazos-auth"
  log_group_name = aws_cloudwatch_log_group.api.name
  pattern        = "{ ($.status = 401) || ($.status = 403) }"
  metric_transformation {
    name          = "RechazosAutenticacion"
    namespace     = local.ns
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_dashboard" "campana" {
  dashboard_name = "${local.p}-campana-matricula"
  dashboard_body = jsonencode({
    widgets = [
      {
        type = "metric", x = 0, y = 0, width = 12, height = 6
        properties = {
          title = "Latencia de la API (p95) y errores 5xx", region = local.region, view = "timeSeries"
          metrics = [
            ["AWS/ApiGateway", "Latency", "ApiId", aws_apigatewayv2_api.api.id, "Stage", "$default", { stat = "p95", label = "p95 ms" }],
            [".", "5xx", ".", ".", ".", ".", { stat = "Sum", yAxis = "right", label = "5xx" }]
          ]
        }
      },
      {
        type = "metric", x = 12, y = 0, width = 12, height = 6
        properties = {
          title = "SAGA: ejecuciones", region = local.region, view = "timeSeries", stat = "Sum"
          metrics = [for m in ["ExecutionsStarted", "ExecutionsSucceeded", "ExecutionsFailed", "ExecutionsTimedOut"] :
          ["AWS/States", m, "StateMachineArn", aws_sfn_state_machine.saga.arn]]
        }
      },
      {
        type = "metric", x = 0, y = 6, width = 8, height = 6
        properties = {
          title = "Pagos sin matrícula (%)", region = local.region, view = "timeSeries", stat = "Maximum"
          metrics = [[local.ns, "PagosSinMatriculaPct"]]
          annotations = { horizontal = [{ value = 2, label = "Umbral 2%" }] }
        }
      },
      {
        type = "metric", x = 8, y = 6, width = 8, height = 6
        properties = {
          title = "Cola LMS y DLQ", region = local.region, view = "timeSeries", stat = "Maximum"
          metrics = [
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", local.colas.lms],
            ["...", local.colas.lms_dlq]
          ]
        }
      },
      {
        type = "metric", x = 16, y = 6, width = 8, height = 6
        properties = {
          title = "Circuit breaker Sistema Académico", region = local.region, view = "timeSeries", stat = "Maximum"
          metrics = [[local.ns, "CircuitoAbierto", "Dependencia", "sistema-academico"]]
        }
      },
      {
        type = "metric", x = 0, y = 12, width = 24, height = 6
        properties = {
          title = "Invocaciones y errores por microservicio", region = local.region, view = "timeSeries", stat = "Sum"
          metrics = [for k in ["consulta-oferta", "iniciar-matricula", "reserva-command", "confirmar-pago", "registrar-matricula", "consumidor-lms"] :
          ["AWS/Lambda", "Errors", "FunctionName", local.nombre_fn[k], { label = "errores ${k}" }]]
        }
      }
    ]
  })
}

resource "aws_budgets_budget" "mvp" {
  count        = var.email_alertas != "" ? 1 : 0
  name         = "${local.p}-presupuesto"
  budget_type  = "COST"
  limit_amount = tostring(var.presupuesto_mensual_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.email_alertas]
  }
}
