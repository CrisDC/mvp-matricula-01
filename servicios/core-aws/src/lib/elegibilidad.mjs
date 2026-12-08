// Regla de elegibilidad: estudiante activo, sin deuda vencida y con prerrequisitos aprobados.
// Si el Sistema Académico no responde, la elegibilidad queda "provisional" y se vuelve a
// validar al registrar la matrícula (el Sistema Académico es el sistema de registro, SU1).
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, env } from "./aws.mjs";
import { sistemaAcademico } from "./clientes.mjs";

const ERRORES_TECNICOS = ["CircuitoAbierto", "Timeout", "ErrorTransitorio", "ErrorServidor"];

export async function evaluarElegibilidad(codigoEstudiante, seccionId) {
  const { Item: seccion } = await ddb.send(new GetCommand({ TableName: env.tablaVista, Key: { seccionId } }));
  if (!seccion) return { elegible: false, seccionNoExiste: true, motivos: [`La sección ${seccionId} no existe`] };

  let est;
  try {
    ({ data: est } = await sistemaAcademico("estudiante", { codigoEstudiante }));
  } catch (e) {
    if (ERRORES_TECNICOS.includes(e.name)) {
      return {
        elegible: true, provisional: true, fuente: "fallback", seccion,
        motivos: [], mensaje: "El Sistema Académico no responde; los requisitos se validan al registrar la matrícula.",
      };
    }
    return { elegible: false, fuente: "sistema-academico", seccion, motivos: [e.message] };
  }

  const motivos = [];
  if (!est.activo) motivos.push("El estudiante no está activo en el ciclo");
  if (est.deudaVencida) motivos.push("Tiene deuda vencida en el Módulo Financiero");
  const faltan = (seccion.prerrequisitos || []).filter((p) => !est.cursosAprobados.includes(p));
  if (faltan.length) motivos.push(`Le faltan prerrequisitos: ${faltan.join(", ")}`);
  return { elegible: motivos.length === 0, provisional: false, fuente: "sistema-academico", estudiante: est.nombre, seccion, motivos };
}
