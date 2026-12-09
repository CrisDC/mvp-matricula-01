data "aws_caller_identity" "actual" {}

locals {
  p           = var.prefijo
  cuenta      = data.aws_caller_identity.actual.account_id
  region      = var.region
  crear_roles = var.rol_existente_arn == ""

  # Nombres y ARN deterministas: evitan ciclos entre las funciones (un solo for_each)
  # y los recursos que las referencian (SAGA, colas, adaptador).
  tablas = {
    cupos        = "${local.p}-cupos"
    reservas     = "${local.p}-reservas"
    vista        = "${local.p}-vista-oferta"
    idempotencia = "${local.p}-idempotencia"
    trazabilidad = "${local.p}-trazabilidad"
    circuito     = "${local.p}-estado-circuito"
    mocks        = "${local.p}-mocks-externos"
  }
  arn_tabla = { for k, v in local.tablas : k => "arn:aws:dynamodb:${local.region}:${local.cuenta}:table/${v}" }

  bus      = "${local.p}-matricula"
  arn_bus  = "arn:aws:events:${local.region}:${local.cuenta}:event-bus/${local.bus}"
  saga     = "${local.p}-saga-matricula"
  arn_saga = "arn:aws:states:${local.region}:${local.cuenta}:stateMachine:${local.saga}"

  colas = {
    lms           = "${local.p}-alta-lms.fifo"
    lms_dlq       = "${local.p}-alta-lms-dlq.fifo"
    traza         = "${local.p}-trazabilidad"
    traza_dlq     = "${local.p}-trazabilidad-dlq"
    eventos_dlq   = "${local.p}-eventos-dlq"
    proyector_dlq = "${local.p}-proyector-oferta-dlq"
  }
  url_cola = { for k, v in local.colas : k => "https://sqs.${local.region}.amazonaws.com/${local.cuenta}/${v}" }
  arn_cola = { for k, v in local.colas : k => "arn:aws:sqs:${local.region}:${local.cuenta}:${v}" }

  nombre_fn = { for k in keys(local.funciones_def) : k => "${local.p}-${k}" }
  arn_fn    = { for k, v in local.nombre_fn : k => "arn:aws:lambda:${local.region}:${local.cuenta}:function:${v}" }

  # ---------------------------------------------------------------------------
  # Microservicios (AWS Lambda, Node.js 22). permisos = capacidades IAM de cada
  # función (rol por función, mínimo privilegio, D11).
  # ---------------------------------------------------------------------------
  fn_defecto = { handler = "", timeout = 10, memoria = 256, permisos = [], campana = false, dominio = "matricula" }

  funciones_def = {
    "carga-oferta"                = { handler = "handlers/oferta.cargaOferta", timeout = 30, permisos = ["cupos_rw", "invocar_adaptador"], dominio = "oferta-cupos" }
    "consulta-oferta"             = { handler = "handlers/oferta.consultaOferta", memoria = 512, permisos = ["vista_r", "circuito_r"], campana = true, dominio = "oferta-cupos" }
    "elegibilidad"                = { handler = "handlers/oferta.elegibilidad", permisos = ["vista_r", "invocar_adaptador"], dominio = "oferta-cupos" }
    "proyector-oferta"            = { handler = "handlers/oferta.proyectorOferta", permisos = ["vista_rw", "stream_cupos", "proyector_dlq"], dominio = "oferta-cupos" }
    "iniciar-matricula"           = { handler = "handlers/matricula.iniciarMatricula", memoria = 512, permisos = ["vista_r", "invocar_adaptador", "iniciar_saga", "publicar"], campana = true, dominio = "reservas" }
    "reserva-command"             = { handler = "handlers/matricula.reservaCommand", permisos = ["cupos_rw", "reservas_rw", "publicar"], dominio = "reservas" }
    "solicitar-boleta"            = { handler = "handlers/matricula.solicitarBoleta", timeout = 20, permisos = ["reservas_rw", "secreto_pagos"] }
    "registrar-espera-pago"       = { handler = "handlers/matricula.registrarEsperaPago", permisos = ["reservas_rw"] }
    "confirmar-pago"              = { handler = "handlers/matricula.confirmarPago", timeout = 30, permisos = ["reservas_rw", "idempotencia_rw", "saga_callback", "secreto_pagos", "publicar", "eventos_dlq"] }
    "registrar-matricula"         = { handler = "handlers/matricula.registrarMatricula", timeout = 20, permisos = ["reservas_rw", "invocar_adaptador"] }
    "solicitar-devolucion"        = { handler = "handlers/matricula.solicitarDevolucion", timeout = 20, permisos = ["secreto_pagos", "publicar"] }
    "adaptador-sistema-academico" = { handler = "handlers/adaptadorSistemaAcademico.handler", permisos = ["circuito_rw"], dominio = "integracion-academica" }
    "encolar-alta-lms"            = { handler = "handlers/lms.encolarAltaLms", permisos = ["cola_lms_enviar", "eventos_dlq"], dominio = "integracion-lms" }
    "consumidor-lms"              = { handler = "handlers/lms.consumidorLms", timeout = 30, permisos = ["cola_lms_consumir", "idempotencia_rw", "publicar"], dominio = "integracion-lms" }
    "proyector-trazabilidad"      = { handler = "handlers/trazabilidad.proyectorTrazabilidad", timeout = 30, permisos = ["traza_rw", "cola_traza_consumir"], dominio = "trazabilidad" }
    "consulta-trazabilidad"       = { handler = "handlers/trazabilidad.consultaTrazabilidad", permisos = ["traza_r"], dominio = "trazabilidad" }
    "alerta-pagos-sin-matricula"  = { handler = "handlers/trazabilidad.alertaPagosSinMatricula", timeout = 60, permisos = ["traza_r", "metricas"], dominio = "trazabilidad" }
    "recibir-evento"              = { handler = "handlers/integracion.recibirEvento", permisos = ["secreto_eventos", "publicar"], dominio = "integracion-nubes" }
    "notificador"                 = { handler = "handlers/integracion.notificador", permisos = ["eventos_dlq"], dominio = "notificaciones" }
    "operaciones"                 = { handler = "handlers/operaciones.handler", timeout = 60, permisos = ["circuito_r", "mocks_rw", "cola_lms_admin"], dominio = "operaciones" }
    "mock-sistema-academico"      = { handler = "handlers/mocks.sistemaAcademico", permisos = ["mocks_rw"], dominio = "mocks" }
    "mock-lms"                    = { handler = "handlers/mocks.lms", permisos = ["mocks_rw"], dominio = "mocks" }
    "panel"                       = { handler = "handlers/panel.handler", timeout = 30, memoria = 512, permisos = ["traza_r", "vista_r", "saga_leer"], dominio = "operaciones" }
    "exportador-bigquery"         = { handler = "handlers/analitica.handler", timeout = 300, memoria = 512, permisos = ["bronze_leer", "kms_descifrar", "checkpoint"], dominio = "analitica" }
  }
  funciones = { for k, v in local.funciones_def : k => merge(local.fn_defecto, v) }

  capacidades = {
    cupos_rw            = { acciones = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:ConditionCheckItem"], recursos = [local.arn_tabla.cupos] }
    reservas_rw         = { acciones = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:ConditionCheckItem"], recursos = [local.arn_tabla.reservas] }
    vista_r             = { acciones = ["dynamodb:GetItem", "dynamodb:Scan", "dynamodb:Query"], recursos = [local.arn_tabla.vista] }
    vista_rw            = { acciones = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"], recursos = [local.arn_tabla.vista] }
    circuito_r          = { acciones = ["dynamodb:GetItem"], recursos = [local.arn_tabla.circuito] }
    circuito_rw         = { acciones = ["dynamodb:GetItem", "dynamodb:UpdateItem"], recursos = [local.arn_tabla.circuito] }
    idempotencia_rw     = { acciones = ["dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"], recursos = [local.arn_tabla.idempotencia] }
    traza_rw            = { acciones = ["dynamodb:PutItem", "dynamodb:UpdateItem"], recursos = [local.arn_tabla.trazabilidad] }
    traza_r             = { acciones = ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:Scan"], recursos = [local.arn_tabla.trazabilidad, "${local.arn_tabla.trazabilidad}/index/*"] }
    mocks_rw            = { acciones = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Scan"], recursos = [local.arn_tabla.mocks] }
    stream_cupos        = { acciones = ["dynamodb:DescribeStream", "dynamodb:GetRecords", "dynamodb:GetShardIterator", "dynamodb:ListStreams"], recursos = ["${local.arn_tabla.cupos}/stream/*"] }
    publicar            = { acciones = ["events:PutEvents"], recursos = [local.arn_bus] }
    iniciar_saga        = { acciones = ["states:StartExecution"], recursos = [local.arn_saga] }
    saga_leer           = { acciones = ["states:DescribeExecution", "states:GetExecutionHistory", "states:ListExecutions"], recursos = [local.arn_saga, "arn:aws:states:${local.region}:${local.cuenta}:execution:${local.saga}:*"] }
    saga_callback       = { acciones = ["states:SendTaskSuccess", "states:SendTaskFailure", "states:SendTaskHeartbeat"], recursos = ["*"] }
    invocar_adaptador   = { acciones = ["lambda:InvokeFunction"], recursos = [local.arn_fn["adaptador-sistema-academico"]] }
    secreto_pagos       = { acciones = ["secretsmanager:GetSecretValue"], recursos = [aws_secretsmanager_secret.pagos.arn] }
    secreto_eventos     = { acciones = ["secretsmanager:GetSecretValue"], recursos = [aws_secretsmanager_secret.eventos.arn] }
    cola_lms_enviar     = { acciones = ["sqs:SendMessage"], recursos = [local.arn_cola.lms] }
    cola_lms_consumir   = { acciones = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility", "sqs:GetQueueAttributes"], recursos = [local.arn_cola.lms] }
    cola_lms_admin      = { acciones = ["sqs:GetQueueAttributes", "sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:SendMessage"], recursos = [local.arn_cola.lms, local.arn_cola.lms_dlq] }
    cola_traza_consumir = { acciones = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"], recursos = [local.arn_cola.traza] }
    eventos_dlq         = { acciones = ["sqs:SendMessage"], recursos = [local.arn_cola.eventos_dlq] }
    proyector_dlq       = { acciones = ["sqs:SendMessage"], recursos = [local.arn_cola.proyector_dlq] }
    metricas            = { acciones = ["cloudwatch:PutMetricData"], recursos = ["*"] }
    bronze_leer         = { acciones = ["s3:ListBucket", "s3:GetObject"], recursos = ["arn:aws:s3:::${local.p}-bronze-${local.cuenta}", "arn:aws:s3:::${local.p}-bronze-${local.cuenta}/*"] }
    kms_descifrar       = { acciones = ["kms:Decrypt"], recursos = ["*"] }
    checkpoint          = { acciones = ["dynamodb:GetItem", "dynamodb:PutItem"], recursos = [local.arn_tabla.idempotencia] }
  }

  # Mismas variables para todas las funciones; el acceso real lo limita el rol IAM.
  entorno = {
    TABLA_CUPOS               = local.tablas.cupos
    TABLA_RESERVAS            = local.tablas.reservas
    TABLA_VISTA_OFERTA        = local.tablas.vista
    TABLA_IDEMPOTENCIA        = local.tablas.idempotencia
    TABLA_TRAZABILIDAD        = local.tablas.trazabilidad
    TABLA_ESTADO_CIRCUITO     = local.tablas.circuito
    TABLA_MOCKS               = local.tablas.mocks
    BUS_EVENTOS               = local.bus
    SAGA_ARN                  = local.arn_saga
    FN_ADAPTADOR              = local.nombre_fn["adaptador-sistema-academico"]
    COLA_LMS_URL              = local.url_cola.lms
    DLQ_LMS_URL               = local.url_cola.lms_dlq
    PAGOS_URL                 = var.pagos_url
    SECRETO_PAGOS_ARN         = aws_secretsmanager_secret.pagos.arn
    SECRETO_EVENTOS_ARN       = aws_secretsmanager_secret.eventos.arn
    MOCK_SA_URL               = "${aws_apigatewayv2_api.api.api_endpoint}/mock/sa"
    MOCK_LMS_URL              = "${aws_apigatewayv2_api.api.api_endpoint}/mock/lms"
    MINUTOS_RESERVA           = tostring(var.minutos_reserva)
    NAMESPACE_METRICAS        = "NexoGlobal/Matricula"
    SEGUNDOS_GRACIA_MATRICULA = "120"
    NODE_OPTIONS              = "--enable-source-maps"
    BUCKET_BRONZE             = "${local.p}-bronze-${local.cuenta}"
    GCP_PROYECTO              = var.gcp_proyecto
    BQ_DATASET_BRONZE         = var.gcp_dataset_bronze
    GCP_WIF_AUDIENCIA         = var.gcp_wif_audiencia
    GCP_SA_EXPORTADOR         = var.gcp_sa_exportador
  }

  # API de Canal Móvil, API de Canal Mesa de Ayuda, API de Eventos entrantes y mocks.
  rutas = {
    "GET /movil/oferta"                    = "consulta-oferta"
    "GET /movil/oferta/{seccionId}"        = "consulta-oferta"
    "GET /movil/elegibilidad/{codigo}"     = "elegibilidad"
    "POST /movil/matriculas"               = "iniciar-matricula"
    "GET /movil/matriculas/{correlationId}" = "consulta-trazabilidad"
    "GET /mesa/trazabilidad/{correlationId}" = "consulta-trazabilidad"
    "GET /mesa/estudiantes/{codigo}"       = "consulta-trazabilidad"
    "GET /mesa/salud"                      = "operaciones"
    "GET /mesa/saga/{correlationId}"       = "panel"
    "GET /mesa/metricas"                   = "panel"
    "POST /admin/campana/abrir"            = "carga-oferta"
    "GET /admin/mocks"                     = "operaciones"
    "PUT /admin/mocks"                     = "operaciones"
    "POST /admin/lms/reprocesar"           = "operaciones"
    "POST /admin/analitica/exportar"       = "exportador-bigquery"
    "POST /eventos"                        = "recibir-evento"
    "ANY /mock/sa/{proxy+}"                = "mock-sistema-academico"
    "ANY /mock/lms/{proxy+}"               = "mock-lms"
  }
  jwt_habilitado = var.entra_tenant_id != "" && var.entra_audiencia != ""

  tags_dominio = { for k, v in local.funciones : k => { Dominio = v.dominio } }
}
