// Clientes AWS SDK v3 compartidos. El runtime nodejs22.x ya incluye el SDK v3,
// por eso el paquete de Lambda no necesita node_modules.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { SFNClient } from "@aws-sdk/client-sfn";
import { SQSClient } from "@aws-sdk/client-sqs";
import { LambdaClient } from "@aws-sdk/client-lambda";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import { S3Client } from "@aws-sdk/client-s3";
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";

export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
export const eventBridge = new EventBridgeClient({});
export const sfn = new SFNClient({});
export const sqs = new SQSClient({});
export const lambda = new LambdaClient({});
export const cloudwatch = new CloudWatchClient({});
export const s3 = new S3Client({});
const secretsManager = new SecretsManagerClient({});

// Variables de entorno que Terraform inyecta en todas las funciones.
export const env = {
  tablaCupos: process.env.TABLA_CUPOS,
  tablaReservas: process.env.TABLA_RESERVAS,
  tablaVista: process.env.TABLA_VISTA_OFERTA,
  tablaIdempotencia: process.env.TABLA_IDEMPOTENCIA,
  tablaTrazabilidad: process.env.TABLA_TRAZABILIDAD,
  tablaCircuito: process.env.TABLA_ESTADO_CIRCUITO,
  tablaMocks: process.env.TABLA_MOCKS,
  bus: process.env.BUS_EVENTOS,
  sagaArn: process.env.SAGA_ARN,
  adaptadorFn: process.env.FN_ADAPTADOR,
  colaLmsUrl: process.env.COLA_LMS_URL,
  dlqLmsUrl: process.env.DLQ_LMS_URL,
  pagosUrl: process.env.PAGOS_URL,
  secretoPagosArn: process.env.SECRETO_PAGOS_ARN,
  secretoEventosArn: process.env.SECRETO_EVENTOS_ARN,
  mockSaUrl: process.env.MOCK_SA_URL,
  mockLmsUrl: process.env.MOCK_LMS_URL,
  minutosReserva: Number(process.env.MINUTOS_RESERVA || 15),
  namespaceMetricas: process.env.NAMESPACE_METRICAS || "NexoGlobal/Matricula",
  bucketBronze: process.env.BUCKET_BRONZE,
  gcpProyecto: process.env.GCP_PROYECTO,
  bqDatasetBronze: process.env.BQ_DATASET_BRONZE,
};

const cacheSecretos = new Map();
/** Lee un secreto de Secrets Manager con caché de 5 minutos por contenedor. */
export async function leerSecreto(arn) {
  const enCache = cacheSecretos.get(arn);
  if (enCache && enCache.expira > Date.now()) return enCache.valor;
  const r = await secretsManager.send(new GetSecretValueCommand({ SecretId: arn }));
  cacheSecretos.set(arn, { valor: r.SecretString, expira: Date.now() + 5 * 60 * 1000 });
  return r.SecretString;
}
