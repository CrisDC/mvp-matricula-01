# Base de datos por servicio (DynamoDB on-demand, cifrado con KMS administrado).

resource "aws_dynamodb_table" "cupos" {
  name             = local.tablas.cupos
  billing_mode     = "PAY_PER_REQUEST"
  hash_key         = "seccionId"
  stream_enabled   = true # alimenta la proyección CQRS
  stream_view_type = "NEW_IMAGE"

  attribute {
    name = "seccionId"
    type = "S"
  }
  server_side_encryption { enabled = true }
  point_in_time_recovery { enabled = var.habilitar_pitr }
  tags = { Dominio = "oferta-cupos", Modelo = "escritura" }
}

resource "aws_dynamodb_table" "reservas" {
  name         = local.tablas.reservas
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"

  attribute {
    name = "pk"
    type = "S"
  }
  server_side_encryption { enabled = true }
  point_in_time_recovery { enabled = var.habilitar_pitr }
  tags = { Dominio = "reservas" }
}

resource "aws_dynamodb_table" "vista" {
  name         = local.tablas.vista
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "seccionId"

  attribute {
    name = "seccionId"
    type = "S"
  }
  server_side_encryption { enabled = true }
  tags = { Dominio = "oferta-cupos", Modelo = "lectura" }
}

resource "aws_dynamodb_table" "idempotencia" {
  name         = local.tablas.idempotencia
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "clave"

  attribute {
    name = "clave"
    type = "S"
  }
  ttl {
    attribute_name = "ttl"
    enabled        = true
  }
  server_side_encryption { enabled = true }
  tags = { Dominio = "matricula", Patron = "idempotent-consumer" }
}

resource "aws_dynamodb_table" "trazabilidad" {
  name         = local.tablas.trazabilidad
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "correlationId"
  range_key    = "sk"

  attribute {
    name = "correlationId"
    type = "S"
  }
  attribute {
    name = "sk"
    type = "S"
  }
  attribute {
    name = "codigoEstudiante"
    type = "S"
  }
  attribute {
    name = "actualizadoEn"
    type = "S"
  }
  # Índice disperso: solo los ítems RESUMEN tienen codigoEstudiante en la raíz.
  global_secondary_index {
    name            = "porEstudiante"
    hash_key        = "codigoEstudiante"
    range_key       = "actualizadoEn"
    projection_type = "ALL"
  }
  server_side_encryption { enabled = true }
  tags = { Dominio = "trazabilidad" }
}

resource "aws_dynamodb_table" "circuito" {
  name         = local.tablas.circuito
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "nombre"

  attribute {
    name = "nombre"
    type = "S"
  }
  server_side_encryption { enabled = true }
  tags = { Dominio = "integracion-academica", Patron = "circuit-breaker" }
}

resource "aws_dynamodb_table" "mocks" {
  name         = local.tablas.mocks
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"

  attribute {
    name = "pk"
    type = "S"
  }
  server_side_encryption { enabled = true }
  tags = { Dominio = "mocks" }
}
