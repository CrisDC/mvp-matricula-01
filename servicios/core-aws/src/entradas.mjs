// Puntos de entrada de las funciones Lambda: cada handler de handlers/ envuelto con la instrumentación
// de observabilidad (correlación, trace_id, span por invocación). Terraform apunta a "entradas.<nombre>".
// Agregar una función = agregar su línea aquí y su clave en infra/modulos/aws/locals.tf (lo verifica una prueba).
import { instrumentar } from "./lib/observabilidad.mjs";
import * as h_adaptadorSistemaAcademico from "./handlers/adaptadorSistemaAcademico.mjs";
import * as h_analitica from "./handlers/analitica.mjs";
import * as h_finops from "./handlers/finops.mjs";
import * as h_integracion from "./handlers/integracion.mjs";
import * as h_lms from "./handlers/lms.mjs";
import * as h_matricula from "./handlers/matricula.mjs";
import * as h_mocks from "./handlers/mocks.mjs";
import * as h_oferta from "./handlers/oferta.mjs";
import * as h_operaciones from "./handlers/operaciones.mjs";
import * as h_panel from "./handlers/panel.mjs";
import * as h_trazabilidad from "./handlers/trazabilidad.mjs";

export const cargaOferta = instrumentar("carga-oferta", h_oferta.cargaOferta, { dominio: "oferta-cupos" });
export const consultaOferta = instrumentar("consulta-oferta", h_oferta.consultaOferta, { dominio: "oferta-cupos" });
export const elegibilidad = instrumentar("elegibilidad", h_oferta.elegibilidad, { dominio: "oferta-cupos" });
export const proyectorOferta = instrumentar("proyector-oferta", h_oferta.proyectorOferta, { dominio: "oferta-cupos" });
export const iniciarMatricula = instrumentar("iniciar-matricula", h_matricula.iniciarMatricula, { dominio: "reservas" });
export const reservaCommand = instrumentar("reserva-command", h_matricula.reservaCommand, { dominio: "reservas" });
export const solicitarBoleta = instrumentar("solicitar-boleta", h_matricula.solicitarBoleta, { dominio: "matricula" });
export const registrarEsperaPago = instrumentar("registrar-espera-pago", h_matricula.registrarEsperaPago, { dominio: "matricula" });
export const confirmarPago = instrumentar("confirmar-pago", h_matricula.confirmarPago, { dominio: "matricula" });
export const registrarMatricula = instrumentar("registrar-matricula", h_matricula.registrarMatricula, { dominio: "matricula" });
export const solicitarDevolucion = instrumentar("solicitar-devolucion", h_matricula.solicitarDevolucion, { dominio: "matricula" });
export const adaptadorSistemaAcademico = instrumentar("adaptador-sistema-academico", h_adaptadorSistemaAcademico.handler, { dominio: "integracion-academica" });
export const encolarAltaLms = instrumentar("encolar-alta-lms", h_lms.encolarAltaLms, { dominio: "integracion-lms" });
export const consumidorLms = instrumentar("consumidor-lms", h_lms.consumidorLms, { dominio: "integracion-lms" });
export const proyectorTrazabilidad = instrumentar("proyector-trazabilidad", h_trazabilidad.proyectorTrazabilidad, { dominio: "trazabilidad" });
export const consultaTrazabilidad = instrumentar("consulta-trazabilidad", h_trazabilidad.consultaTrazabilidad, { dominio: "trazabilidad" });
export const alertaPagosSinMatricula = instrumentar("alerta-pagos-sin-matricula", h_trazabilidad.alertaPagosSinMatricula, { dominio: "trazabilidad" });
export const recibirEvento = instrumentar("recibir-evento", h_integracion.recibirEvento, { dominio: "integracion-nubes" });
export const notificador = instrumentar("notificador", h_integracion.notificador, { dominio: "notificaciones" });
export const operaciones = instrumentar("operaciones", h_operaciones.handler, { dominio: "operaciones" });
export const mockSistemaAcademico = instrumentar("mock-sistema-academico", h_mocks.sistemaAcademico, { dominio: "mocks" });
export const mockLms = instrumentar("mock-lms", h_mocks.lms, { dominio: "mocks" });
export const panel = instrumentar("panel", h_panel.handler, { dominio: "operaciones" });
export const exportadorBigquery = instrumentar("exportador-bigquery", h_analitica.handler, { dominio: "analitica" });
export const finops = instrumentar("finops", h_finops.handler, { dominio: "finops" });
