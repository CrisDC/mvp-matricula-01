# Capa bronze en AWS (D13): todos los eventos del bus -> Data Firehose -> S3 (JSON por línea, gzip).
# BigQuery Data Transfer Service los carga por lotes programados en GCP.

# Creado con la AWS CLI (Learner Lab niega s3:GetBucketObjectLockConfiguration; ver modulos/bucket_s3_cli).
module "bucket_bronze" {
  source             = "../bucket_s3_cli"
  nombre             = "${local.p}-bronze-${local.cuenta}"
  region             = local.region
  vaciar_al_destruir = true
  etiquetas          = { Proyecto = "matricula-digital", Dominio = "analitica", Capa = "bronze" }
}

resource "aws_s3_bucket_public_access_block" "bronze" {
  bucket                  = module.bucket_bronze.nombre
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "bronze" {
  bucket = module.bucket_bronze.nombre
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "aws:kms"
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "bronze" {
  bucket = module.bucket_bronze.nombre
  rule {
    id     = "expirar-bronze"
    status = "Enabled"
    filter {}
    expiration {
      days = 90
    }
  }
}

data "aws_iam_policy_document" "firehose_confianza" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["firehose.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "firehose" {
  count              = local.crear_roles ? 1 : 0
  name               = "${local.p}-firehose-bronze"
  assume_role_policy = data.aws_iam_policy_document.firehose_confianza.json
}

resource "aws_iam_role_policy" "firehose" {
  count = local.crear_roles ? 1 : 0
  name  = "escribir-bronze"
  role  = aws_iam_role.firehose[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:AbortMultipartUpload", "s3:GetBucketLocation", "s3:GetObject", "s3:ListBucket", "s3:ListBucketMultipartUploads", "s3:PutObject"]
        Resource = [module.bucket_bronze.arn, "${module.bucket_bronze.arn}/*"]
      },
      { Effect = "Allow", Action = ["kms:GenerateDataKey", "kms:Decrypt"], Resource = "*" }
    ]
  })
}

resource "aws_kinesis_firehose_delivery_stream" "bronze" {
  name        = "${local.p}-eventos-bronze"
  destination = "extended_s3"

  extended_s3_configuration {
    role_arn            = local.crear_roles ? aws_iam_role.firehose[0].arn : var.rol_existente_arn
    bucket_arn          = module.bucket_bronze.arn
    prefix              = "eventos/anio=!{timestamp:yyyy}/mes=!{timestamp:MM}/dia=!{timestamp:dd}/"
    error_output_prefix = "errores/!{firehose:error-output-type}/anio=!{timestamp:yyyy}/mes=!{timestamp:MM}/dia=!{timestamp:dd}/"
    buffering_size      = 1
    buffering_interval  = 60
    compression_format  = "GZIP"
  }
  tags       = { Dominio = "analitica", Capa = "bronze" }
  depends_on = [aws_iam_role_policy.firehose]
}

data "aws_iam_policy_document" "eventbridge_confianza" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "eventbridge_firehose" {
  count              = local.crear_roles ? 1 : 0
  name               = "${local.p}-eventbridge-firehose"
  assume_role_policy = data.aws_iam_policy_document.eventbridge_confianza.json
}

resource "aws_iam_role_policy" "eventbridge_firehose" {
  count = local.crear_roles ? 1 : 0
  name  = "enviar-a-firehose"
  role  = aws_iam_role.eventbridge_firehose[0].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["firehose:PutRecord", "firehose:PutRecordBatch"], Resource = aws_kinesis_firehose_delivery_stream.bronze.arn }]
  })
}

resource "aws_cloudwatch_event_rule" "bronze" {
  name           = "${local.p}-bronze"
  event_bus_name = aws_cloudwatch_event_bus.matricula.name
  event_pattern  = jsonencode({ source = [{ prefix = "nexo." }] })
}

# El transformador deja un JSON plano por línea, con nombres válidos para BigQuery.
resource "aws_cloudwatch_event_target" "bronze" {
  rule           = aws_cloudwatch_event_rule.bronze.name
  event_bus_name = aws_cloudwatch_event_bus.matricula.name
  arn            = aws_kinesis_firehose_delivery_stream.bronze.arn
  role_arn       = local.crear_roles ? aws_iam_role.eventbridge_firehose[0].arn : var.rol_existente_arn

  input_transformer {
    input_paths = {
      id     = "$.detail.id"
      tipo   = "$.detail-type"
      fuente = "$.source"
      tiempo = "$.detail.time"
      corr   = "$.detail.correlationid"
      data   = "$.detail.data"
    }
    input_template = <<-EOT
      {"id": "<id>", "tipo": "<tipo>", "fuente": "<fuente>", "tiempo": "<tiempo>", "correlationid": "<corr>", "data": <data>}
    EOT
  }
  dead_letter_config {
    arn = aws_sqs_queue.eventos_dlq.arn
  }
}

# Usuario de solo lectura del bucket bronze para BigQuery Data Transfer Service (GCP).
resource "aws_iam_user" "transfer" {
  count = var.crear_usuario_transfer && local.crear_roles ? 1 : 0
  name  = "${local.p}-bigquery-transfer"
  tags  = { Dominio = "analitica", Uso = "BigQuery Data Transfer Service" }
}

resource "aws_iam_user_policy" "transfer" {
  count = length(aws_iam_user.transfer)
  name  = "leer-bronze"
  user  = aws_iam_user.transfer[0].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:ListBucket", "s3:GetBucketLocation"], Resource = module.bucket_bronze.arn },
      { Effect = "Allow", Action = ["s3:GetObject"], Resource = "${module.bucket_bronze.arn}/*" },
      { Effect = "Allow", Action = ["kms:Decrypt"], Resource = "*" }
    ]
  })
}

resource "aws_iam_access_key" "transfer" {
  count = length(aws_iam_user.transfer)
  user  = aws_iam_user.transfer[0].name
}
