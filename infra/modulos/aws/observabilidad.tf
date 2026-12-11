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
    "api-5xx" = {
      descripcion = "La API de canal devuelve errores 5xx (disponibilidad)"
      namespace   = "AWS/ApiGateway", metrica = "5xx", estadistica = "Sum", umbral = 5, dimensiones = { ApiId = aws_apigatewayv2_api.api.id, Stage = "$default" }
    }
    "saga-fallida" = {
      descripcion = "Hay ejecuciones fallidas de la SAGA de matrícula (I5): revisar GET /mesa/saga/{correlationId}"
      namespace   = "AWS/States", metrica = "ExecutionsFailed", estadistica = "Sum", umbral = 0, dimensiones = { StateMachineArn = local.arn_saga }
    }
    "registro-sa-throttling" = {
      descripcion = "registrar-matricula está siendo limitado por el tope de concurrencia hacia el Sistema Académico (la SAGA reintenta)"
      namespace   = "AWS/Lambda", metrica = "Throttles", estadistica = "Sum", umbral = 20, dimensiones = { FunctionName = local.nombre_fn["registrar-matricula"] }
    }
    "firma-eventos-rechazada" = {
      descripcion = "Eventos de otras nubes rechazados por firma HMAC inválida o vencida (I9-RNF2)"
      namespace   = local.ns, metrica = "EventosRechazadosFirma", estadistica = "Sum", umbral = 3, dimensiones = {}
    }
    "reservas-bloqueadas" = {
      descripcion = "El Interruptor de Reservas está apagado y está rechazando solicitudes (I5-RNF2). Reactivar con PUT /admin/reservas"
      namespace   = local.ns, metrica = "ReservasBloqueadasInterruptor", estadistica = "Sum", umbral = 0, dimensiones = {}
    }
    "costo-proyectado" = {
      descripcion = "El costo mensual proyectado (estimación FinOps) supera el presupuesto"
      namespace   = local.ns, metrica = "CostoProyectadoMensualUSD", estadistica = "Maximum", umbral = var.presupuesto_mensual_usd, dimensiones = {}
      periodo     = 3600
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
  period              = try(each.value.periodo, 60)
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

# Latencia p95 de la API: usa estadística extendida, por eso no está en local.alarmas.
resource "aws_cloudwatch_metric_alarm" "latencia_p95" {
  alarm_name          = "${local.p}-api-latencia-p95"
  alarm_description   = "La latencia p95 de la API supera ${var.umbral_latencia_p95_ms} ms (RNF de tiempo de respuesta)"
  namespace           = "AWS/ApiGateway"
  metric_name         = "Latency"
  extended_statistic  = "p95"
  dimensions          = { ApiId = aws_apigatewayv2_api.api.id, Stage = "$default" }
  period              = 300
  evaluation_periods  = 2
  threshold           = var.umbral_latencia_p95_ms
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alertas.arn]
  ok_actions          = [aws_sns_topic.alertas.arn]
}

# ---------------------------------------------------------------------------
# Trazas y logs: consultas guardadas de CloudWatch Logs Insights.
# Cada Lambda escribe una línea JSON por invocación (tipo "span") y sus logs llevan
# correlationId, trace_id y span_id. Se consulta con "parse @message" porque el formato
# de log de Lambda es texto (más barato que JSON y compatible con los logs existentes).
# ---------------------------------------------------------------------------
locals {
  grupos_logs = [for k, v in aws_cloudwatch_log_group.fn : v.name]
  consultas_logs = {
    "traza-por-correlacion" = <<-EOT
      # Cambia el valor de CORRELACION por el correlationId de la matrícula (GET /movil/matriculas/{id}).
      fields @timestamp, @log
      | filter @message like "CORRELACION"
      | parse @message /"servicio":"(?<servicio>[^"]+)"/
      | parse @message /"tipo":"(?<tipo>[^"]+)"/
      | parse @message /"mensaje":"(?<mensaje>[^"]*)"/
      | parse @message /"duracion_ms":(?<duracion_ms>[0-9.]+)/
      | parse @message /"estado":"(?<estado>[^"]+)"/
      | sort @timestamp asc
      | limit 200
    EOT
    "spans-lentos" = <<-EOT
      filter @message like /"tipo":"span"/
      | parse @message /"servicio":"(?<servicio>[^"]+)"/
      | parse @message /"duracion_ms":(?<duracion_ms>[0-9.]+)/
      | stats count() as invocaciones, avg(duracion_ms) as promedio_ms, pct(duracion_ms, 95) as p95_ms, max(duracion_ms) as max_ms by servicio
      | sort p95_ms desc
    EOT
    "errores-por-servicio" = <<-EOT
      filter @message like /"tipo":"span"/ and @message not like /"estado":"OK"/
      | parse @message /"servicio":"(?<servicio>[^"]+)"/
      | parse @message /"estado":"(?<estado>[^"]+)"/
      | parse @message /"error":"(?<error>[^"]*)"/
      | stats count() as total by servicio, estado, error
      | sort total desc
    EOT
    "arranques-en-frio" = <<-EOT
      filter @message like /"tipo":"span"/ and @message like /"arranque_frio":true/
      | parse @message /"servicio":"(?<servicio>[^"]+)"/
      | stats count() as arranques_frio by servicio, bin(1h)
      | sort arranques_frio desc
    EOT
    "rechazos-seguridad" = <<-EOT
      filter @message like /RECHAZ|FIRMA_|NO_AUTORIZADO|401/
      | fields @timestamp, @log, @message
      | sort @timestamp desc
      | limit 100
    EOT
  }
}

resource "aws_cloudwatch_query_definition" "consulta" {
  for_each        = local.consultas_logs
  name            = "${local.p}/${each.key}"
  log_group_names = local.grupos_logs
  query_string    = each.value
}

# ---------------------------------------------------------------------------
# Tablero de negocio y FinOps. Complementa al de campaña (arriba).
# ---------------------------------------------------------------------------
resource "aws_cloudwatch_dashboard" "negocio" {
  dashboard_name = "${local.p}-negocio-y-costos"
  dashboard_body = jsonencode({
    widgets = [
      {
        type = "text", x = 0, y = 0, width = 24, height = 2
        properties = { markdown = "## Embudo de matrícula y costo\nMétricas de negocio (EMF) de las funciones, latencia por etapa y costo estimado. Trazas: consulta guardada **${local.p}/traza-por-correlacion** en Logs Insights." }
      },
      {
        type = "metric", x = 0, y = 2, width = 12, height = 6
        properties = {
          title = "Embudo: solicitudes, reservas y matrículas", region = local.region, view = "timeSeries", stat = "Sum", period = 300
          metrics = [for m in ["SolicitudesMatricula", "ReservasCreadas", "ReservasSinCupo", "MatriculasConfirmadas", "MatriculasRechazadas"] : [local.ns, m]]
        }
      },
      {
        type = "metric", x = 12, y = 2, width = 12, height = 6
        properties = {
          title = "Reservas liberadas, vencidas y devoluciones", region = local.region, view = "timeSeries", stat = "Sum", period = 300
          metrics = [for m in ["ReservasLiberadas", "ReservasVencidas", "DevolucionesSolicitadas", "EventosDuplicadosIgnorados", "ReservasBloqueadasInterruptor"] : [local.ns, m]]
        }
      },
      {
        type = "metric", x = 0, y = 8, width = 8, height = 6
        properties = {
          title = "Tiempo de matrícula (segundos)", region = local.region, view = "timeSeries", period = 300
          metrics = [
            [local.ns, "TiempoMatriculaSeg", { stat = "p50", label = "p50" }],
            ["...", { stat = "p95", label = "p95" }],
          ]
        }
      },
      {
        type = "metric", x = 8, y = 8, width = 8, height = 6
        properties = {
          title = "Latencia p95 por etapa (ms)", region = local.region, view = "timeSeries", stat = "p95", period = 300
          metrics = [for k in ["consulta-oferta", "iniciar-matricula", "reserva-command", "confirmar-pago", "registrar-matricula"] :
          ["AWS/Lambda", "Duration", "FunctionName", local.nombre_fn[k], { label = k }]]
          annotations = { horizontal = [{ value = var.umbral_latencia_p95_ms, label = "Umbral API" }] }
        }
      },
      {
        type = "metric", x = 16, y = 8, width = 8, height = 6
        properties = {
          title = "Seguridad: rechazos y firmas inválidas", region = local.region, view = "timeSeries", stat = "Sum", period = 300
          metrics = [[local.ns, "RechazosAutenticacion"], [local.ns, "EventosRechazadosFirma"]]
        }
      },
      {
        type = "metric", x = 0, y = 14, width = 12, height = 6
        properties = {
          title = "FinOps: costo estimado por hora (US$)", region = local.region, view = "timeSeries", period = 3600
          metrics = [[local.ns, "CostoEstimadoUSD", "Dominio", "total", { stat = "Maximum", label = "total/hora" }]]
        }
      },
      {
        type = "metric", x = 12, y = 14, width = 6, height = 6
        properties = {
          title = "FinOps: proyección mensual vs presupuesto (US$)", region = local.region, view = "timeSeries", period = 3600, stat = "Maximum"
          metrics     = [[local.ns, "CostoProyectadoMensualUSD", { label = "proyección" }]]
          annotations = { horizontal = [{ value = var.presupuesto_mensual_usd, label = "Presupuesto" }] }
        }
      },
      {
        type = "metric", x = 18, y = 14, width = 6, height = 6
        properties = {
          title = "FinOps: costo por matrícula (US$)", region = local.region, view = "timeSeries", period = 3600, stat = "Maximum"
          metrics = [[local.ns, "CostoPorMatriculaUSD"]]
        }
      },
      {
        type = "alarm", x = 0, y = 20, width = 24, height = 4
        properties = {
          title  = "Estado de alarmas"
          alarms = concat([for a in aws_cloudwatch_metric_alarm.alarma : a.arn], [aws_cloudwatch_metric_alarm.latencia_p95.arn])
        }
      },
      {
        type = "log", x = 0, y = 24, width = 24, height = 7
        properties = {
          title  = "Servicios más lentos (spans, últimas 3 h)"
          region = local.region
          view   = "table"
          query  = "SOURCE '${aws_cloudwatch_log_group.fn["iniciar-matricula"].name}' | SOURCE '${aws_cloudwatch_log_group.fn["reserva-command"].name}' | SOURCE '${aws_cloudwatch_log_group.fn["registrar-matricula"].name}' | SOURCE '${aws_cloudwatch_log_group.fn["confirmar-pago"].name}' | filter @message like /\"tipo\":\"span\"/ | parse @message /\"servicio\":\"(?<servicio>[^\"]+)\"/ | parse @message /\"duracion_ms\":(?<duracion_ms>[0-9.]+)/ | stats count() as invocaciones, pct(duracion_ms, 95) as p95_ms by servicio | sort p95_ms desc"
        }
      }
    ]
  })
}

# ---------------------------------------------------------------------------
# FinOps: presupuestos reales (Budgets) y detección de anomalías de costo.
# AWS Budgets sin filtros cubre toda la cuenta; con etiquetas filtra el proyecto.
# ---------------------------------------------------------------------------
resource "aws_budgets_budget" "mvp_real" {
  count        = var.email_alertas != "" ? 1 : 0
  name         = "${local.p}-presupuesto-gasto-real"
  budget_type  = "COST"
  limit_amount = tostring(var.presupuesto_mensual_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "notification" {
    for_each = [50, 80, 100]
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = [var.email_alertas]
    }
  }
}

resource "aws_ce_anomaly_monitor" "servicios" {
  count             = var.habilitar_anomalias_costo ? 1 : 0
  name              = "${local.p}-anomalias-por-servicio"
  monitor_type      = "DIMENSIONAL"
  monitor_dimension = "SERVICE"
}

resource "aws_ce_anomaly_subscription" "correo" {
  count            = var.habilitar_anomalias_costo && var.email_alertas != "" ? 1 : 0
  name             = "${local.p}-anomalias-correo"
  frequency        = "DAILY"
  monitor_arn_list = [aws_ce_anomaly_monitor.servicios[0].arn]
  threshold_expression {
    dimension {
      key           = "ANOMALY_TOTAL_IMPACT_ABSOLUTE"
      match_options = ["GREATER_THAN_OR_EQUAL"]
      values        = ["5"]
    }
  }
  subscriber {
    type    = "EMAIL"
    address = var.email_alertas
  }
}
