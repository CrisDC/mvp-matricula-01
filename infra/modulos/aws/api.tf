# API Gateway (D03): API de Canal Móvil (/movil), API de Canal Mesa de Ayuda (/mesa),
# administración (/admin), API de Eventos entrantes (/eventos) y mocks (/mock).
# En el MVP comparten un HTTP API con prefijos por canal.

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/apigateway/${local.p}-api"
  retention_in_days = var.retencion_logs_dias
}

resource "aws_apigatewayv2_api" "api" {
  name          = "${local.p}-api"
  protocol_type = "HTTP"
  description   = "APIs de Canal y de Eventos de la Plataforma de Matrícula Digital"

  cors_configuration {
    # La consola en /consola/ es del mismo origen; CloudFront (si existe) y localhost para desarrollo.
    allow_origins  = concat([for d in aws_cloudfront_distribution.web : "https://${d.domain_name}"], var.cors_origenes_extra, ["http://localhost:5500"])
    allow_methods  = ["GET", "POST", "PUT", "OPTIONS"]
    allow_headers  = ["content-type", "authorization", "idempotency-key", "traceparent", "x-correlation-id"]
    expose_headers = ["x-correlation-id"]
    max_age        = 300
  }
}

resource "aws_apigatewayv2_authorizer" "entra" {
  count            = local.jwt_habilitado ? 1 : 0
  api_id           = aws_apigatewayv2_api.api.id
  name             = "entra-id"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  jwt_configuration {
    issuer   = "https://login.microsoftonline.com/${var.entra_tenant_id}/v2.0"
    audience = [var.entra_audiencia]
  }
}

locals {
  fn_api = toset(values(local.rutas))
  # Las funciones de campaña se invocan por su alias (para la concurrencia aprovisionada).
  invoke_arn = { for k in local.fn_api : k => contains(keys(local.fn_campana), k) ? aws_lambda_alias.live[k].invoke_arn : aws_lambda_function.fn[k].invoke_arn }
}

resource "aws_apigatewayv2_integration" "fn" {
  for_each               = local.fn_api
  api_id                 = aws_apigatewayv2_api.api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = local.invoke_arn[each.key]
  payload_format_version = "2.0"
  timeout_milliseconds   = 29000
}

resource "aws_apigatewayv2_route" "ruta" {
  for_each  = local.rutas
  api_id    = aws_apigatewayv2_api.api.id
  route_key = each.key
  target    = "integrations/${aws_apigatewayv2_integration.fn[each.value].id}"

  # /eventos se autentica con la llave compartida dentro de la función; /mock simula sistemas externos.
  authorization_type = local.jwt_habilitado && can(regex("^[A-Z]+ /(movil|mesa|admin)/", each.key)) ? "JWT" : "NONE"
  authorizer_id      = local.jwt_habilitado && can(regex("^[A-Z]+ /(movil|mesa|admin)/", each.key)) ? aws_apigatewayv2_authorizer.entra[0].id : null
}

resource "aws_lambda_permission" "api" {
  for_each      = local.fn_api
  statement_id  = "ApiGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn[each.key].function_name
  qualifier     = contains(keys(local.fn_campana), each.key) ? aws_lambda_alias.live[each.key].name : null
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/*/*"
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.api.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = 5000
    throttling_rate_limit  = 10000
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api.arn
    format = jsonencode({
      requestId     = "$context.requestId"
      ruta          = "$context.routeKey"
      status        = "$context.status"
      latenciaMs    = "$context.responseLatency"
      integracionMs = "$context.integrationLatency"
      ip            = "$context.identity.sourceIp"
      error         = "$context.error.message"
      errorIntegra  = "$context.integrationErrorMessage"
      statusIntegra = "$context.integration.status"
      statusLambda  = "$context.integration.integrationStatus"
      authError     = "$context.authorizer.error"
    })
  }
}
