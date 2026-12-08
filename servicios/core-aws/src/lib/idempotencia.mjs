// Consumidor idempotente (D08): registra cada evento procesado en DynamoDB con
// escritura condicional. Un evento repetido (mismo CloudEvent id) no se vuelve a procesar.
import { PutCommand, UpdateCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, env } from "./aws.mjs";

const DIAS_RETENCION = 7;

/**
 * Ejecuta fn() una sola vez por clave. Devuelve { duplicado: true } si la clave ya
 * fue procesada (o está en proceso). Si fn() falla, borra la marca para permitir el reintento.
 */
export async function unaSolaVez(clave, fn) {
  const ttl = Math.floor(Date.now() / 1000) + DIAS_RETENCION * 86400;
  try {
    await ddb.send(new PutCommand({
      TableName: env.tablaIdempotencia,
      Item: { clave, estado: "EN_PROCESO", creadoEn: new Date().toISOString(), ttl },
      ConditionExpression: "attribute_not_exists(clave)",
    }));
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return { duplicado: true };
    throw e;
  }
  try {
    const resultado = await fn();
    await ddb.send(new UpdateCommand({
      TableName: env.tablaIdempotencia,
      Key: { clave },
      UpdateExpression: "SET estado = :c, completadoEn = :t",
      ExpressionAttributeValues: { ":c": "COMPLETADO", ":t": new Date().toISOString() },
    }));
    return { duplicado: false, resultado };
  } catch (e) {
    await ddb.send(new DeleteCommand({ TableName: env.tablaIdempotencia, Key: { clave } })).catch(() => {});
    throw e;
  }
}
