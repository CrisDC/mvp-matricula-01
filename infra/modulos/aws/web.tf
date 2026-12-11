# Consola web: App Móvil Estudiante (simulada) y Consola de Trazabilidad.
# - Siempre: servida por API Gateway + Lambda en /consola/ (mismo origen que las APIs).
# - Opcional (habilitar_cloudfront): además, SPA en S3 privado + CloudFront con OAC.
#   AWS Academy Learner Lab deniega CloudFront, por eso es opcional.

locals {
  tipos_web    = { html = "text/html; charset=utf-8", js = "text/javascript; charset=utf-8", css = "text/css; charset=utf-8" }
  archivos_web = [for f in fileset(var.ruta_web, "*") : f if f != "config.js" && contains(keys(local.tipos_web), reverse(split(".", f))[0])]
  cf           = var.habilitar_cloudfront ? 1 : 0

  config_web = <<-EOT
    // Generado por Terraform. No editar.
    window.CONFIG = ${jsonencode({
  apiUrl         = aws_apigatewayv2_api.api.api_endpoint
  pasarelaUrl    = "${var.pagos_url}/api/pasarela"
  minutosReserva = var.minutos_reserva
  jwtHabilitado  = local.jwt_habilitado
  prefijo        = local.p
})};
  EOT
}

# ------------------------------------------------- Consola en API Gateway + Lambda
data "archive_file" "consola" {
  type        = "zip"
  output_path = "${path.root}/.build/consola-web.zip"

  source {
    content  = file("${var.ruta_consola}/index.mjs")
    filename = "index.mjs"
  }
  source {
    content  = local.config_web
    filename = "sitio/config.js"
  }
  dynamic "source" {
    for_each = toset(local.archivos_web)
    content {
      content  = file("${var.ruta_web}/${source.value}")
      filename = "sitio/${source.value}"
    }
  }
}

resource "aws_cloudwatch_log_group" "consola" {
  name              = "/aws/lambda/${local.p}-consola-web"
  retention_in_days = var.retencion_logs_dias
}

resource "aws_iam_role" "consola" {
  count              = local.crear_roles ? 1 : 0
  name               = "${local.p}-fn-consola-web"
  assume_role_policy = data.aws_iam_policy_document.lambda_confianza.json
}

resource "aws_iam_role_policy" "consola" {
  count = local.crear_roles ? 1 : 0
  name  = "logs"
  role  = aws_iam_role.consola[0].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.consola.arn}:*" }]
  })
}

resource "aws_lambda_function" "consola" {
  function_name    = "${local.p}-consola-web"
  role             = local.crear_roles ? aws_iam_role.consola[0].arn : var.rol_existente_arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.consola.output_path
  source_code_hash = data.archive_file.consola.output_base64sha256
  timeout          = 5
  memory_size      = 128
  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.consola.name
  }
  tags       = { Dominio = "canales" }
  depends_on = [aws_iam_role_policy.consola]
}

resource "aws_apigatewayv2_integration" "consola" {
  api_id                 = aws_apigatewayv2_api.api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.consola.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "consola" {
  for_each  = toset(["GET /", "GET /consola/{archivo}"])
  api_id    = aws_apigatewayv2_api.api.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.consola.id}"
}

resource "aws_lambda_permission" "consola" {
  statement_id  = "ApiGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.consola.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/*/*"
}

# ------------------------------------------------- Opcional: S3 privado + CloudFront
module "bucket_web" {
  source             = "../bucket_s3_cli"
  count              = local.cf
  nombre             = "${local.p}-web-${local.cuenta}"
  region             = local.region
  vaciar_al_destruir = true
  etiquetas          = { Proyecto = "matricula-digital", Dominio = "canales" }
}

resource "aws_s3_bucket_public_access_block" "web" {
  count                   = local.cf
  bucket                  = module.bucket_web[0].nombre
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "web" {
  count  = local.cf
  bucket = module.bucket_web[0].nombre
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_cloudfront_origin_access_control" "web" {
  count                             = local.cf
  name                              = "${local.p}-web-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "web" {
  count               = local.cf
  enabled             = true
  comment             = "Consola MVP Matrícula Digital (${local.p})"
  default_root_object = "index.html"
  price_class         = "PriceClass_100"

  origin {
    domain_name              = module.bucket_web[0].dominio_regional
    origin_id                = "s3-web"
    origin_access_control_id = aws_cloudfront_origin_access_control.web[0].id
  }

  default_cache_behavior {
    target_origin_id       = "s3-web"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    cache_policy_id        = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # Managed-CachingDisabled
    compress               = true
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
  viewer_certificate {
    cloudfront_default_certificate = true
    minimum_protocol_version       = "TLSv1.2_2021"
  }
  tags = { Dominio = "canales" }
}

data "aws_iam_policy_document" "web" {
  count = local.cf
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${module.bucket_web[0].arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.web[0].arn]
    }
  }
}

resource "aws_s3_bucket_policy" "web" {
  count      = local.cf
  bucket     = module.bucket_web[0].nombre
  policy     = data.aws_iam_policy_document.web[0].json
  depends_on = [aws_s3_bucket_public_access_block.web]
}

resource "aws_s3_object" "web" {
  for_each     = var.habilitar_cloudfront ? toset(local.archivos_web) : toset([])
  bucket       = module.bucket_web[0].nombre
  key          = each.key
  source       = "${var.ruta_web}/${each.key}"
  etag         = filemd5("${var.ruta_web}/${each.key}")
  content_type = local.tipos_web[reverse(split(".", each.key))[0]]
}

resource "aws_s3_object" "config" {
  count        = local.cf
  bucket       = module.bucket_web[0].nombre
  key          = "config.js"
  content_type = local.tipos_web.js
  content      = local.config_web
}
