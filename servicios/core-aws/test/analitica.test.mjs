// Exportador S3 -> BigQuery con Workload Identity Federation (sin llaves).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { createHash, createHmac } from "node:crypto";
import { SignatureV4 } from "@smithy/signature-v4";
import { mockClient } from "aws-sdk-client-mock";
import { S3Client, ListObjectsV2Command, GetObjectCommand } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";

Object.assign(process.env, {
  TABLA_IDEMPOTENCIA: "idem", BUCKET_BRONZE: "mat-bronze", GCP_PROYECTO: "utec-posgrado-01", BQ_DATASET_BRONZE: "mat_csant92_bronze",
  GCP_WIF_AUDIENCIA: "//iam.googleapis.com/projects/949052388233/locations/global/workloadIdentityPools/aws-matcsant92/providers/learner-lab",
  GCP_SA_EXPORTADOR: "exp-matcsant92@utec-posgrado-01.iam.gserviceaccount.com", AWS_REGION: "us-east-1",
  AWS_ACCESS_KEY_ID: "ASIAEXAMPLE", AWS_SECRET_ACCESS_KEY: "secreto", AWS_SESSION_TOKEN: "token-sesion",
});

const { firmarSigV4, tokenSujetoAws } = await import("../src/lib/gcp.mjs");
const { aFila, exportar } = await import("../src/handlers/analitica.mjs");

// Adaptador SHA-256 / HMAC para el firmador oficial (interfaz Checksum de Smithy).
class Sha256 {
  constructor(secreto) { this.h = secreto ? createHmac("sha256", Buffer.from(secreto)) : createHash("sha256"); }
  update(d) { this.h.update(Buffer.from(d)); }
  async digest() { return new Uint8Array(this.h.digest()); }
}

const cred = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", sessionToken: "TOKEN/de+sesion==" };
const fecha = new Date("2026-12-08T21:10:00Z");

test("SigV4 propio coincide con el firmador oficial del SDK (@smithy/signature-v4)", async () => {
  const url = "https://sts.us-east-1.amazonaws.com?Action=GetCallerIdentity&Version=2011-06-15";
  const propio = firmarSigV4({ metodo: "POST", url, region: "us-east-1", servicio: "sts", credenciales: cred, fecha,
    cabeceras: { "x-goog-cloud-target-resource": process.env.GCP_WIF_AUDIENCIA } });
  const oficial = await new SignatureV4({ credentials: cred, region: "us-east-1", service: "sts", sha256: Sha256, applyChecksum: false }).sign({
    method: "POST", protocol: "https:", hostname: "sts.us-east-1.amazonaws.com", path: "/",
    query: { Action: "GetCallerIdentity", Version: "2011-06-15" },
    headers: { host: "sts.us-east-1.amazonaws.com", "x-goog-cloud-target-resource": process.env.GCP_WIF_AUDIENCIA },
    body: "",
  }, { signingDate: fecha });
  const firma = (h) => h.match(/Signature=([0-9a-f]+)/)[1];
  assert.equal(firma(propio.authorization), firma(oficial.headers.authorization));
});

test("El token del sujeto tiene el formato que espera Google STS", () => {
  const t = JSON.parse(decodeURIComponent(tokenSujetoAws({ audiencia: process.env.GCP_WIF_AUDIENCIA, region: "us-east-1", credenciales: cred, fecha })));
  assert.equal(t.method, "POST");
  assert.match(t.url, /^https:\/\/sts\.us-east-1\.amazonaws\.com\?Action=GetCallerIdentity&Version=2011-06-15$/);
  const nombres = t.headers.map((h) => h.key);
  for (const n of ["Authorization", "host", "x-amz-date", "x-amz-security-token", "x-goog-cloud-target-resource"]) assert.ok(nombres.includes(n), n);
  assert.match(t.headers.find((h) => h.key === "Authorization").value, /SignedHeaders=host;x-amz-date;x-amz-security-token;x-goog-cloud-target-resource/);
});

test("aFila convierte el registro de Firehose al esquema de bronze (data como texto JSON)", () => {
  const f = aFila(JSON.stringify({ id: "e1", tipo: "PagoConfirmado", fuente: "nexo.pagos", tiempo: "2026-12-08T21:00:00Z", correlationid: "c1", data: { monto: 840 } }));
  assert.equal(f.insertId, "e1");
  assert.equal(f.json.data, '{"monto":840}');
});

const s3 = mockClient(S3Client);
const ddb = mockClient(DynamoDBDocumentClient);
beforeEach(() => { s3.reset(); ddb.reset(); });

test("exportar: intercambia token sin llaves, inserta en BigQuery y avanza el checkpoint", async () => {
  const lineas = [1, 2, 3].map((i) => JSON.stringify({ id: `e${i}`, tipo: "ReservaCreada", fuente: "nexo.matricula", tiempo: "2026-12-08T21:00:00Z", correlationid: "c", data: { i } })).join("\n") + "\n";
  const ahora = new Date();
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: "eventos/x.gz", LastModified: ahora }] });
  s3.on(GetObjectCommand).resolves({ Body: { transformToByteArray: async () => gzipSync(lineas) } });
  ddb.on(GetCommand).resolves({});
  ddb.on(PutCommand).resolves({});
  const llamadas = [];
  globalThis.fetch = async (url, op) => {
    llamadas.push({ url: String(url), op });
    if (String(url).includes("sts.googleapis.com")) return new Response(JSON.stringify({ access_token: "federado" }), { status: 200 });
    if (String(url).includes("generateAccessToken")) return new Response(JSON.stringify({ accessToken: "sa-token", expireTime: new Date(Date.now() + 3600e3).toISOString() }), { status: 200 });
    return new Response(JSON.stringify({}), { status: 200 });
  };
  const r = await exportar();
  assert.deepEqual([r.objetos, r.filas, r.errores], [1, 3, 0]);
  const sts = llamadas.find((l) => l.url.includes("sts.googleapis.com"));
  assert.equal(new URLSearchParams(sts.op.body).get("subject_token_type"), "urn:ietf:params:aws:token-type:aws4_request");
  const bq = llamadas.find((l) => l.url.includes("insertAll"));
  assert.match(bq.url, /datasets\/mat_csant92_bronze\/tables\/eventos_raw\/insertAll$/);
  assert.equal(bq.op.headers.authorization, "Bearer sa-token");
  assert.equal(JSON.parse(bq.op.body).rows.length, 3);
  assert.equal(ddb.commandCalls(PutCommand).at(-1).args[0].input.Item.hasta, ahora.getTime());
});
