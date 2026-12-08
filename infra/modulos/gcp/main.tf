# Analítica de conciliación y campaña en GCP (D13): BigQuery con capas bronze, silver y gold,
# carga por lotes desde S3 (BigQuery Data Transfer Service) y consulta programada diaria.

variable "project_id" {
  type = string
}

variable "ubicacion" {
  type    = string
  default = "US"
}

variable "prefijo" {
  description = "Prefijo de datasets (solo letras, números y _)"
  type        = string
}

variable "s3_bucket" {
  description = "Bucket bronze en AWS con los eventos (JSON por línea, gzip)"
  type        = string
}

variable "aws_access_key_id" {
  type      = string
  default   = ""
  sensitive = true
}

variable "aws_secret_access_key" {
  type      = string
  default   = ""
  sensitive = true
}

variable "habilitar_apis" {
  description = "Habilita las APIs de BigQuery y Data Transfer en el proyecto (requiere permiso serviceusage)"
  type        = bool
  default     = true
}

variable "habilitar_transfer_s3" {
  type    = bool
  default = true
}

variable "habilitar_consulta_programada" {
  type    = bool
  default = true
}

variable "service_account_transferencias" {
  type    = string
  default = ""
}

variable "sa_exportador" {
  description = "Cuenta de servicio del exportador AWS -> BigQuery (creada en infra/bootstrap). Vacío = sin permiso"
  type        = string
  default     = ""
}

variable "horario_transfer" {
  description = "Frecuencia de la carga desde S3"
  type        = string
  default     = "every 6 hours"
}

locals {
  labels = { proyecto = "matricula-digital", caso = "universidad-nexo-global", alternativa = "a", gestionado-por = "terraform" }
  ds = {
    bronze = "${var.prefijo}_bronze"
    silver = "${var.prefijo}_silver"
    gold   = "${var.prefijo}_gold"
  }
}

resource "google_project_service" "apis" {
  for_each           = var.habilitar_apis ? toset(["bigquery.googleapis.com", "bigquerydatatransfer.googleapis.com"]) : toset([])
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

resource "google_bigquery_dataset" "capa" {
  for_each                   = local.ds
  project                    = var.project_id
  dataset_id                 = each.value
  location                   = var.ubicacion
  description                = "Matrícula Digital - capa ${each.key}"
  delete_contents_on_destroy = true
  labels                     = merge(local.labels, { capa = each.key })
  depends_on                 = [google_project_service.apis]
}

resource "google_bigquery_table" "eventos_raw" {
  project             = var.project_id
  dataset_id          = google_bigquery_dataset.capa["bronze"].dataset_id
  table_id            = "eventos_raw"
  deletion_protection = false
  description         = "Eventos de ambas nubes tal como llegan del bus (append-only, puede tener repetidos)"
  labels              = local.labels

  time_partitioning {
    type  = "DAY"
    field = "tiempo"
  }

  schema = jsonencode([
    { name = "id", type = "STRING", mode = "REQUIRED", description = "CloudEvent id" },
    { name = "tipo", type = "STRING", mode = "NULLABLE", description = "detail-type (PagoConfirmado, MatriculaConfirmada...)" },
    { name = "fuente", type = "STRING", mode = "NULLABLE", description = "nexo.matricula | nexo.pagos | nexo.lms" },
    { name = "tiempo", type = "TIMESTAMP", mode = "NULLABLE" },
    { name = "correlationid", type = "STRING", mode = "NULLABLE" },
    { name = "data", type = "JSON", mode = "NULLABLE" }
  ])
}

# El exportador (Lambda en AWS, vía Workload Identity Federation) solo puede escribir en bronze.
resource "google_bigquery_dataset_iam_member" "exportador" {
  count      = var.sa_exportador != "" ? 1 : 0
  project    = var.project_id
  dataset_id = google_bigquery_dataset.capa["bronze"].dataset_id
  role       = "roles/bigquery.dataEditor"
  member     = "serviceAccount:${var.sa_exportador}"
}

# ---------------------------------------------------------------------------
# Silver: eventos únicos y campos tipados.
# ---------------------------------------------------------------------------
resource "google_bigquery_table" "silver_eventos" {
  project             = var.project_id
  dataset_id          = google_bigquery_dataset.capa["silver"].dataset_id
  table_id            = "eventos"
  deletion_protection = false
  view {
    use_legacy_sql = false
    query          = <<-SQL
      SELECT
        id, tipo, fuente, tiempo,
        DATE(tiempo, "America/Lima") AS fecha,
        correlationid,
        IF(fuente = "nexo.pagos", "Azure", "AWS") AS nube,
        JSON_VALUE(data, "$.codigoEstudiante") AS codigo_estudiante,
        JSON_VALUE(data, "$.seccionId") AS seccion_id,
        JSON_VALUE(data, "$.boletaId") AS boleta_id,
        JSON_VALUE(data, "$.pagoId") AS pago_id,
        JSON_VALUE(data, "$.matriculaId") AS matricula_id,
        SAFE_CAST(JSON_VALUE(data, "$.monto") AS NUMERIC) AS monto,
        JSON_VALUE(data, "$.motivo") AS motivo,
        data
      FROM `${var.project_id}.${local.ds.bronze}.eventos_raw`
      WHERE TRUE
      QUALIFY ROW_NUMBER() OVER (PARTITION BY id ORDER BY tiempo) = 1
    SQL
  }
  depends_on = [google_bigquery_table.eventos_raw]
}

# ---------------------------------------------------------------------------
# Gold: conciliación diaria para Tesorería, embudo de campaña y calidad de eventos.
# ---------------------------------------------------------------------------
resource "google_bigquery_table" "gold_conciliacion" {
  project             = var.project_id
  dataset_id          = google_bigquery_dataset.capa["gold"].dataset_id
  table_id            = "conciliacion_diaria"
  deletion_protection = false
  view {
    use_legacy_sql = false
    query          = <<-SQL
      WITH e AS (SELECT * FROM `${var.project_id}.${local.ds.silver}.eventos`),
      pagos AS (SELECT fecha, correlationid, pago_id, monto FROM e WHERE tipo = "PagoConfirmado"),
      matriculas AS (SELECT DISTINCT correlationid FROM e WHERE tipo = "MatriculaConfirmada"),
      devoluciones AS (SELECT pago_id, ANY_VALUE(monto) AS monto, ANY_VALUE(motivo) AS motivo FROM e WHERE tipo = "DevolucionRealizada" GROUP BY pago_id)
      SELECT
        p.fecha,
        COUNT(*) AS pagos_confirmados,
        SUM(p.monto) AS monto_cobrado,
        COUNTIF(m.correlationid IS NOT NULL) AS pagos_con_matricula,
        COUNTIF(d.pago_id IS NOT NULL) AS pagos_devueltos,
        IFNULL(SUM(d.monto), 0) AS monto_devuelto,
        COUNTIF(m.correlationid IS NULL AND d.pago_id IS NULL) AS pagos_sin_matricula_ni_devolucion,
        ROUND(100 * SAFE_DIVIDE(COUNTIF(m.correlationid IS NULL AND d.pago_id IS NULL), COUNT(*)), 2) AS pct_pagos_sin_matricula,
        SUM(p.monto) - IFNULL(SUM(d.monto), 0) AS monto_neto
      FROM pagos p
      LEFT JOIN matriculas m USING (correlationid)
      LEFT JOIN devoluciones d USING (pago_id)
      GROUP BY p.fecha
    SQL
  }
  depends_on = [google_bigquery_table.silver_eventos]
}

resource "google_bigquery_table" "gold_embudo" {
  project             = var.project_id
  dataset_id          = google_bigquery_dataset.capa["gold"].dataset_id
  table_id            = "embudo_campana"
  deletion_protection = false
  view {
    use_legacy_sql = false
    query          = <<-SQL
      WITH flujo AS (
        SELECT
          correlationid,
          ANY_VALUE(seccion_id) AS seccion_id,
          MIN(IF(tipo = "MatriculaSolicitada", tiempo, NULL)) AS solicitada,
          MIN(IF(tipo = "ReservaCreada", tiempo, NULL)) AS reservada,
          MIN(IF(tipo = "PagoConfirmado", tiempo, NULL)) AS pagada,
          MIN(IF(tipo = "MatriculaConfirmada", tiempo, NULL)) AS matriculada,
          MIN(IF(tipo = "AltaLmsRealizada", tiempo, NULL)) AS alta_lms,
          LOGICAL_OR(tipo = "ReservaLiberada") AS liberada
        FROM `${var.project_id}.${local.ds.silver}.eventos`
        GROUP BY correlationid
      )
      SELECT
        DATE(solicitada, "America/Lima") AS fecha,
        seccion_id,
        COUNT(*) AS solicitudes,
        COUNTIF(reservada IS NOT NULL) AS reservas,
        COUNTIF(pagada IS NOT NULL) AS pagos,
        COUNTIF(matriculada IS NOT NULL) AS matriculas,
        COUNTIF(alta_lms IS NOT NULL) AS altas_lms,
        COUNTIF(liberada) AS reservas_liberadas,
        ROUND(AVG(TIMESTAMP_DIFF(matriculada, solicitada, SECOND)) / 60, 2) AS minutos_promedio_matricula,
        ROUND(AVG(TIMESTAMP_DIFF(alta_lms, matriculada, SECOND)) / 60, 2) AS minutos_promedio_alta_lms
      FROM flujo
      WHERE solicitada IS NOT NULL
      GROUP BY fecha, seccion_id
    SQL
  }
  depends_on = [google_bigquery_table.silver_eventos]
}

resource "google_bigquery_table" "gold_calidad" {
  project             = var.project_id
  dataset_id          = google_bigquery_dataset.capa["gold"].dataset_id
  table_id            = "calidad_eventos"
  deletion_protection = false
  view {
    use_legacy_sql = false
    query          = <<-SQL
      SELECT
        DATE(tiempo, "America/Lima") AS fecha,
        COUNT(*) AS eventos_recibidos,
        COUNT(DISTINCT id) AS eventos_unicos,
        COUNT(*) - COUNT(DISTINCT id) AS eventos_repetidos_en_bronze,
        COUNTIF(tipo = "EventoDuplicadoIgnorado") AS duplicados_neutralizados_por_idempotencia,
        COUNTIF(tipo = "AltaLmsReintento") AS reintentos_lms,
        COUNTIF(tipo = "AltaLmsFallida") AS altas_lms_a_dlq
      FROM `${var.project_id}.${local.ds.bronze}.eventos_raw`
      GROUP BY fecha
    SQL
  }
  depends_on = [google_bigquery_table.eventos_raw]
}

# ---------------------------------------------------------------------------
# Carga por lotes desde S3 y consulta programada diaria de conciliación.
# ---------------------------------------------------------------------------
resource "google_bigquery_data_transfer_config" "s3" {
  count                  = var.habilitar_transfer_s3 ? 1 : 0
  project                = var.project_id
  display_name           = "${var.prefijo}-eventos-desde-s3"
  location               = var.ubicacion
  data_source_id         = "amazon_s3"
  service_account_name   = var.service_account_transferencias != "" ? var.service_account_transferencias : null
  schedule               = var.horario_transfer
  destination_dataset_id = google_bigquery_dataset.capa["bronze"].dataset_id
  params = {
    destination_table_name_template = google_bigquery_table.eventos_raw.table_id
    data_path                       = "s3://${var.s3_bucket}/eventos/*"
    access_key_id                   = var.aws_access_key_id
    file_format                     = "JSON"
    write_disposition               = "APPEND"
    ignore_unknown_values           = "true"
    max_bad_records                 = "10"
  }
  sensitive_params {
    secret_access_key = var.aws_secret_access_key
  }
  depends_on = [google_project_service.apis]
}

resource "google_bigquery_data_transfer_config" "conciliacion" {
  count                  = var.habilitar_consulta_programada ? 1 : 0
  project                = var.project_id
  display_name           = "${var.prefijo}-conciliacion-diaria"
  location               = var.ubicacion
  data_source_id         = "scheduled_query"
  service_account_name   = var.service_account_transferencias != "" ? var.service_account_transferencias : null
  schedule               = "every day 11:00" # 06:00 hora de Lima (UTC-5)
  destination_dataset_id = google_bigquery_dataset.capa["gold"].dataset_id
  params = {
    destination_table_name_template = "conciliacion_historica"
    write_disposition               = "WRITE_TRUNCATE"
    query                           = "SELECT *, CURRENT_TIMESTAMP() AS generado_en FROM `${var.project_id}.${local.ds.gold}.conciliacion_diaria`"
  }
  depends_on = [google_bigquery_table.gold_conciliacion]
}

output "datasets" {
  value = local.ds
}

output "consola_bigquery" {
  value = "https://console.cloud.google.com/bigquery?project=${var.project_id}"
}
