// Acceso a GCP desde AWS Lambda SIN llaves (ADR D11): Workload Identity Federation.
//   1. La Lambda firma (SigV4) una solicitud sts:GetCallerIdentity con sus credenciales temporales (LabRole).
//   2. Google STS valida esa firma contra AWS y entrega un token federado.
//   3. El token federado suplanta una cuenta de servicio con permiso solo sobre el dataset bronze.
// Necesario porque AWS Academy no permite crear usuarios IAM (llaves para Data Transfer Service)
// y la organización de GCP prohíbe las llaves JSON de cuentas de servicio.
import { createHash, createHmac } from "node:crypto";
import { ErrorNombrado, fetchConTimeout } from "./util.mjs";

const sha256hex = (d) => createHash("sha256").update(d, "utf8").digest("hex");
const hmac = (k, d) => createHmac("sha256", k).update(d, "utf8").digest();

/**
 * Firma AWS Signature Version 4. Devuelve las cabeceras firmadas (incluye authorization).
 * cabeceras: objeto con nombres en minúsculas que también se firman.
 */
export function firmarSigV4({ metodo, url, cabeceras = {}, cuerpo = "", region, servicio, credenciales, fecha = new Date() }) {
  const u = new URL(url);
  const amzDate = fecha.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dia = amzDate.slice(0, 8);
  const hdrs = { ...cabeceras, host: u.host, "x-amz-date": amzDate };
  if (credenciales.sessionToken) hdrs["x-amz-security-token"] = credenciales.sessionToken;

  const nombres = Object.keys(hdrs).map((k) => k.toLowerCase()).sort();
  const valor = (k) => String(hdrs[k] ?? hdrs[Object.keys(hdrs).find((x) => x.toLowerCase() === k)]).trim().replace(/\s+/g, " ");
  const canonCabeceras = nombres.map((k) => `${k}:${valor(k)}\n`).join("");
  const firmadas = nombres.join(";");
  const query = [...u.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`).join("&");
  const canonica = [metodo, u.pathname || "/", query, canonCabeceras, firmadas, sha256hex(cuerpo)].join("\n");

  const alcance = `${dia}/${region}/${servicio}/aws4_request`;
  const aFirmar = ["AWS4-HMAC-SHA256", amzDate, alcance, sha256hex(canonica)].join("\n");
  const kFirma = hmac(hmac(hmac(hmac(`AWS4${credenciales.secretAccessKey}`, dia), region), servicio), "aws4_request");
  const firma = createHmac("sha256", kFirma).update(aFirmar, "utf8").digest("hex");

  const salida = {};
  for (const k of nombres) salida[k] = valor(k);
  salida.authorization = `AWS4-HMAC-SHA256 Credential=${credenciales.accessKeyId}/${alcance}, SignedHeaders=${firmadas}, Signature=${firma}`;
  return salida;
}

/** subject_token para Google STS: GetCallerIdentity firmado, serializado como JSON y codificado. */
export function tokenSujetoAws({ audiencia, region, credenciales, fecha }) {
  const url = `https://sts.${region}.amazonaws.com?Action=GetCallerIdentity&Version=2011-06-15`;
  const firmadas = firmarSigV4({
    metodo: "POST", url, region, servicio: "sts", credenciales, fecha,
    cabeceras: { "x-goog-cloud-target-resource": audiencia },
  });
  const headers = Object.entries(firmadas).map(([key, value]) => ({ key: key === "authorization" ? "Authorization" : key, value }));
  return encodeURIComponent(JSON.stringify({ url, method: "POST", headers }));
}

let tokenCache = { valor: null, expira: 0 };

/** Token de acceso de GCP para la cuenta de servicio configurada (con caché por contenedor). */
export async function tokenGcp({
  audiencia = process.env.GCP_WIF_AUDIENCIA,
  cuentaServicio = process.env.GCP_SA_EXPORTADOR,
  region = process.env.AWS_REGION,
  credenciales = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    sessionToken: process.env.AWS_SESSION_TOKEN,
  },
} = {}) {
  if (tokenCache.valor && tokenCache.expira > Date.now() + 60_000) return tokenCache.valor;
  if (!audiencia || !cuentaServicio) throw new ErrorNombrado("ConfiguracionGcp", "Faltan GCP_WIF_AUDIENCIA o GCP_SA_EXPORTADOR");

  const sts = await fetchConTimeout("https://sts.googleapis.com/v1/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      audience: audiencia,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      subject_token_type: "urn:ietf:params:aws:token-type:aws4_request",
      subject_token: tokenSujetoAws({ audiencia, region, credenciales }),
    }),
  }, 10000);
  const federado = await sts.json().catch(() => ({}));
  if (!sts.ok) throw new ErrorNombrado("ErrorGcpSts", `Google STS ${sts.status}: ${federado.error_description ?? JSON.stringify(federado)}`);

  const iam = await fetchConTimeout(
    `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(cuentaServicio)}:generateAccessToken`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${federado.access_token}` },
      body: JSON.stringify({ scope: ["https://www.googleapis.com/auth/cloud-platform"], lifetime: "3600s" }),
    }, 10000);
  const sa = await iam.json().catch(() => ({}));
  if (!iam.ok) throw new ErrorNombrado("ErrorGcpIam", `generateAccessToken ${iam.status}: ${sa.error?.message ?? JSON.stringify(sa)}`);

  tokenCache = { valor: sa.accessToken, expira: Date.parse(sa.expireTime) || Date.now() + 3_000_000 };
  return tokenCache.valor;
}

/** BigQuery tabledata.insertAll. filas: [{ insertId, json }]. Devuelve el número de errores. */
export async function insertarBigQuery({ proyecto, dataset, tabla, filas, token }) {
  const r = await fetchConTimeout(
    `https://bigquery.googleapis.com/bigquery/v2/projects/${proyecto}/datasets/${dataset}/tables/${tabla}/insertAll`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ rows: filas, ignoreUnknownValues: true, skipInvalidRows: true }),
    }, 20000);
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErrorNombrado(r.status >= 500 ? "ErrorTransitorio" : "ErrorBigQuery", `insertAll ${r.status}: ${json.error?.message ?? ""}`);
  return { errores: (json.insertErrors || []).length, detalle: (json.insertErrors || []).slice(0, 3) };
}
