// API mock del Sistema Académico (SU3) y del LMS SaaS (SU5).
// Responden con el formato "legado" para que el Adaptador anticorrupción tenga algo que traducir.
// Se controlan con PUT /admin/mocks para las pruebas de caos.
import { GetCommand, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";
import { ddb, env } from "../lib/aws.mjs";
import { leerConfigMocks } from "./operaciones.mjs";
import { respuesta, leerCuerpo, cabecera, dormir, ahoraIso } from "../lib/util.mjs";

const SECCIONES = [
  { COD_SECCION: "ISW-301-A", COD_CURSO: "ISW-301", DES_CURSO: "Arquitectura de Software", NOM_DOCENTE: "Dra. Rosa Quispe", DES_HORARIO: "Lun y Mié 19:00-22:00", TIP_MODALIDAD: "H", NUM_VACANTES: 40, NUM_CREDITOS: 4, IMP_CREDITO: 210, PRE_REQUISITOS: "ISW-201" },
  { COD_SECCION: "ISW-301-B", COD_CURSO: "ISW-301", DES_CURSO: "Arquitectura de Software", NOM_DOCENTE: "Mg. Luis Paredes", DES_HORARIO: "Sáb 08:00-13:00", TIP_MODALIDAD: "V", NUM_VACANTES: 2, NUM_CREDITOS: 4, IMP_CREDITO: 210, PRE_REQUISITOS: "ISW-201" },
  { COD_SECCION: "BDD-201-A", COD_CURSO: "BDD-201", DES_CURSO: "Bases de Datos", NOM_DOCENTE: "Ing. Carla Mendoza", DES_HORARIO: "Mar y Jue 19:00-22:00", TIP_MODALIDAD: "P", NUM_VACANTES: 35, NUM_CREDITOS: 4, IMP_CREDITO: 210, PRE_REQUISITOS: "" },
  { COD_SECCION: "RED-210-N", COD_CURSO: "RED-210", DES_CURSO: "Redes y Comunicaciones", NOM_DOCENTE: "Ing. Jorge Salas", DES_HORARIO: "Vie 19:00-22:00", TIP_MODALIDAD: "V", NUM_VACANTES: 50, NUM_CREDITOS: 3, IMP_CREDITO: 210, PRE_REQUISITOS: "ISW-101" },
  { COD_SECCION: "ADM-110-H", COD_CURSO: "ADM-110", DES_CURSO: "Gestión de Proyectos", NOM_DOCENTE: "Mg. Patricia León", DES_HORARIO: "Mié 07:00-10:00", TIP_MODALIDAD: "H", NUM_VACANTES: 30, NUM_CREDITOS: 3, IMP_CREDITO: 190, PRE_REQUISITOS: "" },
  { COD_SECCION: "MAT-150-A", COD_CURSO: "MAT-150", DES_CURSO: "Estadística Aplicada", NOM_DOCENTE: "Dr. Andrés Vega", DES_HORARIO: "Sáb 14:00-18:00", TIP_MODALIDAD: "P", NUM_VACANTES: 1, NUM_CREDITOS: 3, IMP_CREDITO: 190, PRE_REQUISITOS: "" },
];

const ALUMNOS = {
  "20231001": { NOM_ALUMNO: "Ana Torres", EST_ALUMNO: "A", FLG_DEUDA_VENCIDA: "N", CURSOS_APROBADOS: "ISW-101;ISW-201;MAT-101" },
  "20231002": { NOM_ALUMNO: "Bruno Díaz", EST_ALUMNO: "A", FLG_DEUDA_VENCIDA: "S", CURSOS_APROBADOS: "ISW-101;ISW-201" },
  "20231003": { NOM_ALUMNO: "Carmen Ríos", EST_ALUMNO: "A", FLG_DEUDA_VENCIDA: "N", CURSOS_APROBADOS: "ISW-101" },
  "20231004": { NOM_ALUMNO: "Diego Huamán", EST_ALUMNO: "I", FLG_DEUDA_VENCIDA: "N", CURSOS_APROBADOS: "ISW-101" },
};

function alumno(codigo) {
  if (ALUMNOS[codigo]) return { COD_ALUMNO: codigo, ...ALUMNOS[codigo] };
  // Cualquier otro código de 8 dígitos que empiece en 2 es un alumno regular (pruebas de carga).
  if (/^2\d{7}$/.test(codigo)) return { COD_ALUMNO: codigo, NOM_ALUMNO: `Alumno ${codigo}`, EST_ALUMNO: "A", FLG_DEUDA_VENCIDA: "N", CURSOS_APROBADOS: "ISW-101;ISW-201;MAT-101" };
  return null;
}

export const sistemaAcademico = async (evento) => {
  const cfg = await leerConfigMocks();
  if (cfg.saCaido) {
    await dormir(Number(cfg.saLatenciaMs) || 4000); // supera el timeout de 3 s del Adaptador
    return respuesta(503, { DES_MENSAJE: "Sistema Académico no disponible (simulado)" });
  }
  const [recurso, id] = (evento.pathParameters?.proxy || "").split("/");
  const metodo = evento.requestContext.http.method;

  if (metodo === "GET" && recurso === "oferta") return respuesta(200, { SECCIONES });

  if (metodo === "GET" && recurso === "alumnos") {
    const a = alumno(id);
    return a ? respuesta(200, a) : respuesta(404, { DES_MENSAJE: `Alumno ${id} no existe` });
  }

  if (metodo === "POST" && recurso === "matriculas") {
    const b = leerCuerpo(evento);
    const clave = cabecera(evento, "idempotency-key") || b.ID_RESERVA;
    const previa = (await ddb.send(new GetCommand({ TableName: env.tablaMocks, Key: { pk: `SA#MAT#${clave}` } }))).Item;
    if (previa) return respuesta(200, previa.respuesta); // misma reserva -> misma matrícula
    if (cfg.saRechazarMatricula) return respuesta(409, { DES_MENSAJE: "Cruce de horario detectado por el Sistema Académico (simulado)" });
    const r = { NUM_MATRICULA: `MAT-2027-1-${randomUUID().slice(0, 8).toUpperCase()}`, FEC_REGISTRO: ahoraIso(), COD_ALUMNO: b.COD_ALUMNO, COD_SECCION: b.COD_SECCION };
    await ddb.send(new PutCommand({ TableName: env.tablaMocks, Item: { pk: `SA#MAT#${clave}`, respuesta: r } }));
    return respuesta(201, r);
  }
  return respuesta(404, { DES_MENSAJE: "Recurso no encontrado" });
};

export const lms = async (evento) => {
  const cfg = await leerConfigMocks();
  if (cfg.lmsCaido) return respuesta(503, { message: "LMS en mantenimiento (simulado)" });
  const [recurso, id, sub] = (evento.pathParameters?.proxy || "").split("/");
  const metodo = evento.requestContext.http.method;

  if (metodo === "POST" && recurso === "inscripciones") {
    const b = leerCuerpo(evento);
    const pk = `LMS#${b.seccionId}#${b.codigoEstudiante}`;
    const previa = (await ddb.send(new GetCommand({ TableName: env.tablaMocks, Key: { pk } }))).Item;
    if (previa) return respuesta(200, previa);
    const item = { pk, inscripcionLmsId: `LMS-${randomUUID().slice(0, 8)}`, ...b, inscritoEn: ahoraIso() };
    await ddb.send(new PutCommand({ TableName: env.tablaMocks, Item: item }));
    return respuesta(201, item);
  }

  // Lista de alumnos que ve el docente en el LMS: GET /mock/lms/secciones/{id}/alumnos
  if (metodo === "GET" && recurso === "secciones" && (!sub || sub === "alumnos")) {
    const r = await ddb.send(new ScanCommand({
      TableName: env.tablaMocks, FilterExpression: "begins_with(pk, :p)", ExpressionAttributeValues: { ":p": `LMS#${id}#` },
    }));
    return respuesta(200, { seccionId: id, alumnos: r.Items.map((i) => ({ codigoEstudiante: i.codigoEstudiante, inscritoEn: i.inscritoEn })) });
  }
  return respuesta(404, { message: "Not found" });
};
