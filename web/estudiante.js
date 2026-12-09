// Rol Estudiante: App móvil simulada (izquierda) + "detrás de escena" en vivo (derecha).
// Flujo: perfil -> oferta con cupos en tiempo real -> detalle + elegibilidad -> reserva (SAGA) -> pago (Azure) -> constancia.
import { $, $$, esc, hora, soles, duracion, haceCuanto, toast, api, pagarBoleta, chipNube, NUBE_EVENTO } from "./comun.js";
import { dibujarSaga } from "./saga.js";

const PERFILES = [
  { codigo: "20231001", nombre: "Ana Torres", nota: "Regular · sin deudas", color: "#0e9f9a" },
  { codigo: "20231002", nombre: "Bruno Díaz", nota: "Tiene deuda vencida", color: "#c77700" },
  { codigo: "20231003", nombre: "Carmen Ríos", nota: "Le falta el prerrequisito ISW-201", color: "#6b5bd2" },
  { codigo: "20231004", nombre: "Diego Huamán", nota: "Estudiante inactivo", color: "#d14343" },
];
const MODALIDAD = { P: "Presencial", V: "Virtual", H: "Híbrida", Presencial: "Presencial", Virtual: "Virtual", Hibrida: "Híbrida", "Híbrida": "Híbrida" };
const PASOS = [
  ["MatriculaSolicitada", "Solicitud recibida", "API de Canal Móvil · AWS"],
  ["ReservaCreada", "Cupo reservado", "Reserva con vencimiento · DynamoDB"],
  ["BoletaGenerada", "Boleta generada", "Pagos Digitales · Azure"],
  ["PagoConfirmado", "Pago confirmado", "Pasarela → AWS por evento"],
  ["MatriculaConfirmada", "Matrícula registrada", "Sistema Académico"],
  ["AltaLmsRealizada", "Acceso al aula virtual", "LMS · cola FIFO con reintentos"],
];
const TERMINALES = new Set(["COMPLETADA", "VENCIDA", "LIBERADA", "RECHAZADA", "DEVUELTA"]);
const FALLAS = {
  VENCIDA: ["⏱", "Tu reserva venció", "No se recibió el pago a tiempo. El cupo volvió a quedar libre para otros estudiantes."],
  LIBERADA: ["↩", "Reserva liberada", "El pago no se completó y el cupo se liberó."],
  RECHAZADA: ["✕", "No había cupo", "Otro estudiante tomó el último cupo un instante antes. No se te cobró nada."],
  DEVUELTA: ["↩", "Pago devuelto", "El Sistema Académico rechazó la matrícula; la SAGA compensó: devolvió tu pago y liberó el cupo."],
  PAGO_RECHAZADO: ["✕", "Pago rechazado", "El banco rechazó el pago. El cupo se libera automáticamente."],
};
const EXPLICA = {
  MatriculaSolicitada: "La API de Canal validó la elegibilidad e inició la SAGA en Step Functions con el ID de correlación como nombre (un doble clic no crea otra).",
  ReservaCreada: "ReservarCupo descontó el cupo con una escritura condicional atómica en DynamoDB: es imposible sobrevender el último cupo.",
  BoletaGenerada: "Pagos Digitales en Azure creó la boleta y guardó el evento en su Outbox en la misma transacción.",
  PagoConfirmado: "La pasarela confirmó el pago; el Outbox de Azure publicó el evento y AWS lo recibió con consumidor idempotente.",
  PagoRechazado: "El banco rechazó el pago; la SAGA ejecuta la compensación LiberarCupo.",
  MatriculaConfirmada: "El Adaptador anticorrupción registró la matrícula en el Sistema Académico (protegido con circuit breaker).",
  AltaLmsRealizada: "La cola FIFO entregó el alta al LMS (reintentos con backoff y DLQ si falla).",
  ReservaLiberada: "Compensación: el cupo volvió a la oferta.",
  DevolucionRealizada: "Compensación: Azure devolvió el pago.",
  EventoDuplicadoIgnorado: "Un evento repetido llegó y se ignoró: consumidor idempotente.",
  AltaLmsReintento: "El LMS no respondió: se reintenta con backoff.",
};
// Tarjetas de prueba de la pasarela simulada.
const TARJETAS = {
  "4111111111111111": { resultado: "APROBADO", marca: "Visa" },
  "5555555555554444": { resultado: "APROBADO", marca: "Mastercard" },
  "4000000000000002": { resultado: "RECHAZADO", marca: "Visa", motivo: "Fondos insuficientes" },
  "4000000000000069": { resultado: "RECHAZADO", marca: "Visa", motivo: "Tarjeta vencida" },
  "4000002760003184": { resultado: "3DS", marca: "Visa" },
};

const marcaDe = (n) => (/^4/.test(n) ? "Visa" : /^5[1-5]/.test(n) ? "Mastercard" : /^3[47]/.test(n) ? "Amex" : "Tarjeta");
const luhn = (n) => {
  let s = 0;
  for (let i = 0; i < n.length; i++) {
    let d = Number(n[n.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    s += d;
  }
  return n.length >= 13 && s % 10 === 0;
};
const nuevaClave = () => (crypto.randomUUID ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`);

export function montarEstudiante(raiz) {
  const st = {
    perfil: null, vista: "perfiles", oferta: [], ofertaMeta: null, previos: new Map(), cambiados: new Set(),
    filtro: "Todas", texto: "", seccion: null, eleg: null, enviando: false, claves: new Map(),
    m: null, traza: null, saga: null, medio: "TARJETA", pago: null, ultimaLecturaMs: null,
  };
  const timers = [];
  const cada = (fn, ms) => timers.push(setInterval(fn, ms));

  raiz.innerHTML = `
    <div class="titulo-vista">
      <div><h1>App móvil del estudiante</h1><p>A la izquierda lo que ve el estudiante; a la derecha, lo que ocurre en las tres nubes en ese momento.</p></div>
    </div>
    <div class="escenario">
      <div class="telefono"><div class="pantalla">
        <div class="estado-tel"><span id="t-hora"></span><span>5G ▮▮▮ 92%</span></div>
        <div id="t-cab"></div>
        <div class="app-cuerpo" id="t-cuerpo"></div>
        <nav class="app-nav oculto" id="t-nav">
          <button data-ir="oferta"><span>📚</span>Cursos</button>
          <button data-ir="matricula"><span>🧾</span>Mi matrícula</button>
          <button data-ir="perfiles"><span>👤</span>Perfil</button>
        </nav>
      </div></div>
      <div class="escena">
        <div class="panel"><h2>Recorrido de la SAGA <small>Step Functions · en vivo</small></h2><div id="e-saga"></div></div>
        <div class="panel"><h2>Eventos entre nubes <small id="e-corr"></small></h2><div id="e-que" class="aviso info oculto"></div><ul class="feed" id="e-feed"><li class="vacio" style="display:block">Selecciona un estudiante y reserva un curso para ver los eventos.</li></ul></div>
        <div class="panel"><h2>Lectura de la oferta <small>CQRS</small></h2><div id="e-cqrs" class="meta">La App lee la vista materializada; ninguna consulta de campaña llega al Sistema Académico.</div></div>
      </div>
    </div>`;

  const cuerpo = $("#t-cuerpo", raiz);
  const reloj = () => { $("#t-hora", raiz).textContent = new Date().toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); };
  reloj(); cada(reloj, 20000);

  $$("#t-nav button", raiz).forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.ir === "matricula" && !st.m) return toast("Aún no tienes una matrícula en curso");
    ir(b.dataset.ir);
  }));

  function ir(vista) { const cambia = st.vista !== vista; st.vista = vista; pintar(); if (cambia) cuerpo.scrollTop = 0; }

  // ------------------------------------------------------------ cabecera y nav
  function cabecera() {
    const cab = $("#t-cab", raiz);
    $("#t-nav", raiz).classList.toggle("oculto", !st.perfil);
    $$("#t-nav button", raiz).forEach((b) => b.classList.toggle("activa", b.dataset.ir === st.vista || (b.dataset.ir === "oferta" && st.vista === "detalle") || (b.dataset.ir === "matricula" && st.vista === "pago")));
    if (!st.perfil) { cab.innerHTML = `<div class="app-cab"><div class="saludo">Matrícula 2027-1</div><h2>Ingresa a tu cuenta</h2></div>`; return; }
    cab.innerHTML = `<div class="app-cab">
      <div class="saludo">Hola,</div><h2>${esc(st.perfil.nombre)}</h2>
      <div class="fila"><span class="chip">${esc(st.perfil.codigo)}</span><span class="chip">Ing. de Software</span>${st.m && !TERMINALES.has(st.m.estado) ? `<span class="chip">⏳ Matrícula en curso</span>` : ""}</div>
    </div>`;
  }

  // ---------------------------------------------------------------- pantallas
  function pintar() {
    cabecera();
    if (st.vista === "perfiles") return pintarPerfiles();
    if (st.vista === "oferta") return pintarOferta();
    if (st.vista === "detalle") return pintarDetalle();
    if (st.vista === "matricula") return pintarMatricula();
    if (st.vista === "pago") return pintarPago();
  }

  function pintarPerfiles() {
    cuerpo.innerHTML = `
      <p class="meta" style="margin:2px 2px 12px">Inicio de sesión simulado: elige un estudiante de prueba. Cada uno muestra una regla de elegibilidad distinta.</p>
      ${PERFILES.map((p) => `
        <button class="perfil" data-codigo="${p.codigo}">
          <span class="avatar" style="background:${p.color}">${p.nombre.split(" ").map((x) => x[0]).join("")}</span>
          <span><strong>${esc(p.nombre)}</strong><small>${p.codigo} · ${esc(p.nota)}</small></span>
        </button>`).join("")}`;
    $$(".perfil", cuerpo).forEach((b) => b.addEventListener("click", () => {
      st.perfil = PERFILES.find((p) => p.codigo === b.dataset.codigo);
      st.m = null; st.traza = null; st.saga = null; pintarEscena();
      ir("oferta"); cargarOferta();
    }));
  }

  function tarjetaCurso(s) {
    const cap = Number(s.capacidad) || 0;
    const disp = Number(s.cuposDisponibles) || 0;
    const pct = cap ? (disp / cap) * 100 : 0;
    const nivel = disp === 0 ? "cero" : disp <= Math.max(2, cap * 0.15) ? "pocos" : "";
    return `
      <article class="curso ${disp === 0 ? "agotado" : ""} ${st.cambiados.has(s.seccionId) ? "cambio" : ""}" data-seccion="${esc(s.seccionId)}">
        <div class="curso-cab"><h3>${esc(s.curso)}</h3><span class="chip">${esc(s.seccionId)}</span></div>
        <div class="detalle">${esc(s.docente)} · ${esc(s.horario)}<br>${esc(MODALIDAD[s.modalidad] || s.modalidad)} · ${esc(s.creditos)} créditos · ${soles(s.precio)}</div>
        <div class="cupos ${nivel}">
          <div class="barra-cupo"><i style="width:${pct}%"></i></div>
          <span><strong>${disp}</strong> / ${cap} cupos</span>
        </div>
      </article>`;
  }

  function pintarOferta() {
    const modalidades = ["Todas", ...new Set(st.oferta.map((s) => MODALIDAD[s.modalidad] || s.modalidad))];
    const lista = st.oferta.filter((s) =>
      (st.filtro === "Todas" || (MODALIDAD[s.modalidad] || s.modalidad) === st.filtro) &&
      (!st.texto || `${s.curso} ${s.seccionId} ${s.docente}`.toLowerCase().includes(st.texto.toLowerCase())));
    const meta = st.ofertaMeta;
    cuerpo.innerHTML = `
      <div class="buscador"><input id="t-buscar" placeholder="Buscar curso, sección o docente" value="${esc(st.texto)}"></div>
      <div class="filtros">${modalidades.map((m) => `<button class="filtro ${m === st.filtro ? "activo" : ""}" data-f="${esc(m)}">${esc(m)}</button>`).join("")}</div>
      <div class="vivo-barra">
        ${meta?.error ? `<span class="chip error">Sin conexión</span>` : meta?.modoContingencia ? `<span class="chip alerta vivo"><span class="punto"></span> Contingencia</span>` : `<span class="chip ok vivo"><span class="punto"></span> Cupos en vivo</span>`}
        <span id="t-act">${meta?.actualizadoEn ? `actualizado ${haceCuanto(meta.actualizadoEn)}` : ""}</span>
      </div>
      ${meta?.error ? `<div class="aviso error">${esc(meta.error)}</div>` : ""}
      ${meta?.modoContingencia ? `<div class="aviso alerta">${esc(meta.mensaje)}</div>` : ""}
      ${!st.oferta.length && !meta?.error ? `<div class="aviso info">La campaña aún no está abierta. Pide a Operaciones TI que la abra (rol Operaciones → <b>Abrir campaña</b>).</div>` : ""}
      ${lista.map(tarjetaCurso).join("")}`;
    const buscar = $("#t-buscar", cuerpo);
    buscar.addEventListener("input", () => { st.texto = buscar.value; const pos = buscar.selectionStart; pintarOferta(); const b = $("#t-buscar", cuerpo); b.focus(); b.setSelectionRange(pos, pos); });
    $$(".filtro", cuerpo).forEach((b) => b.addEventListener("click", () => { st.filtro = b.dataset.f; pintarOferta(); }));
    $$(".curso", cuerpo).forEach((c) => c.addEventListener("click", () => abrirDetalle(c.dataset.seccion)));
  }

  async function abrirDetalle(seccionId) {
    st.seccion = st.oferta.find((s) => s.seccionId === seccionId);
    st.eleg = null;
    ir("detalle");
    const { status, datos } = await api("GET", `/movil/elegibilidad/${st.perfil.codigo}?seccionId=${encodeURIComponent(seccionId)}`);
    if (st.vista !== "detalle" || st.seccion?.seccionId !== seccionId) return;
    st.eleg = status === 200 ? datos : { elegible: false, motivos: [datos.mensaje || `No se pudo validar (${status})`] };
    pintarDetalle();
  }

  function pintarDetalle() {
    const s = st.oferta.find((x) => x.seccionId === st.seccion?.seccionId) || st.seccion;
    if (!s) return ir("oferta");
    const e = st.eleg;
    const disp = Number(s.cuposDisponibles) || 0;
    const enCurso = st.m && !TERMINALES.has(st.m.estado);
    cuerpo.innerHTML = `
      <button class="volver" id="t-volver">← Cursos</button>
      <div class="hoja">
        <span class="chip">${esc(s.seccionId)}</span>
        <h3 style="margin-top:8px">${esc(s.curso)}</h3>
        <div class="dato"><span>Docente</span><strong>${esc(s.docente)}</strong></div>
        <div class="dato"><span>Horario</span><strong>${esc(s.horario)}</strong></div>
        <div class="dato"><span>Modalidad</span><strong>${esc(MODALIDAD[s.modalidad] || s.modalidad)}</strong></div>
        <div class="dato"><span>Créditos</span><strong>${esc(s.creditos)}</strong></div>
        <div class="dato"><span>Prerrequisitos</span><strong>${s.prerrequisitos?.length ? esc(s.prerrequisitos.join(", ")) : "Ninguno"}</strong></div>
        <div class="dato"><span>Costo</span><strong>${soles(s.precio)}</strong></div>
        <div class="cupos ${disp === 0 ? "cero" : disp <= 2 ? "pocos" : ""}" style="margin-top:10px">
          <div class="barra-cupo"><i style="width:${(disp / (Number(s.capacidad) || 1)) * 100}%"></i></div>
          <span><strong>${disp}</strong> / ${esc(s.capacidad)} cupos</span>
        </div>
      </div>
      ${!e ? `<div class="aviso info">Validando tu elegibilidad con el Sistema Académico…</div>`
        : e.elegible ? `<div class="aviso ${e.provisional ? "alerta" : "ok"}">${e.provisional ? `⚠ ${esc(e.mensaje || "Elegibilidad provisional: el Sistema Académico no responde.")}` : "✓ Cumples los requisitos para esta sección."}</div>`
        : `<div class="aviso error"><strong>No puedes matricularte en esta sección</strong><ul>${(e.motivos || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`}
      ${enCurso ? `<div class="aviso alerta">Ya tienes una matrícula en curso. Termínala antes de reservar otra.</div>` : ""}
      <button class="btn acento bloque" id="t-reservar" ${!e?.elegible || disp === 0 || st.enviando || enCurso ? "disabled" : ""}>
        ${st.enviando ? "Reservando…" : disp === 0 ? "Sin cupos" : `Reservar cupo · ${soles(s.precio)}`}
      </button>
      <p class="meta" style="text-align:center">Tu cupo queda separado mientras pagas. Si no pagas a tiempo, se libera.</p>`;
    $("#t-volver", cuerpo).addEventListener("click", () => ir("oferta"));
    $("#t-reservar", cuerpo).addEventListener("click", () => reservar(s));
  }

  async function reservar(s) {
    if (st.enviando) return;
    st.enviando = true; pintarDetalle();
    // Idempotency-Key estable por estudiante+sección: un reintento o doble clic no crea otra matrícula.
    const k = `${st.perfil.codigo}#${s.seccionId}`;
    if (!st.claves.has(k)) st.claves.set(k, nuevaClave());
    const { status, datos } = await api("POST", "/movil/matriculas", { codigoEstudiante: st.perfil.codigo, seccionId: s.seccionId }, { "idempotency-key": st.claves.get(k) });
    st.enviando = false;
    if (status !== 202) {
      const extra = datos.motivos?.length ? `: ${datos.motivos.join("; ")}` : "";
      toast(`${datos.mensaje || `No se pudo reservar (${status})`}${extra}`, "error");
      pintarDetalle();
      return;
    }
    st.claves.delete(k); // la próxima matrícula de esta sección será otra
    st.m = { correlationId: datos.correlationId, seccion: s, estado: "SOLICITADA", inicio: Date.now(), linea: [], provisional: datos.elegibilidad?.provisional };
    st.pago = null; st.traza = null; st.saga = null;
    toast(datos.duplicado ? "Ya estabas en proceso: se reutilizó tu solicitud" : "Solicitud recibida: separando tu cupo…");
    ir("matricula");
    seguir();
  }

  // ------------------------------------------------------------- mi matrícula
  function pintarMatricula() {
    const m = st.m;
    if (!m) { cuerpo.innerHTML = `<p class="vacio">No tienes una matrícula en curso.</p>`; return; }
    const vistos = new Set(m.linea.map((e) => e.tipo));
    const fallo = FALLAS[m.estado === "LIBERADA" && vistos.has("PagoRechazado") ? "PAGO_RECHAZADO" : m.estado];
    const actual = PASOS.findIndex(([t]) => !vistos.has(t));
    const puedePagar = m.boletaId && ["BOLETA_GENERADA", "RESERVADA", "SOLICITADA"].includes(m.estado) && !vistos.has("PagoConfirmado");
    const seg = Math.round((Date.now() - m.inicio) / 1000);
    cuerpo.innerHTML = `
      ${puedePagar && m.venceEn ? `<div class="reloj" id="t-reloj"><span>Tu cupo está reservado por</span><strong id="t-cuenta">--:--</strong></div>` : ""}
      ${m.estado === "COMPLETADA" ? constancia(m) : ""}
      ${fallo ? `<div class="hoja exito"><div class="sello mal">${fallo[0]}</div><h3>${fallo[1]}</h3><p class="meta">${fallo[2]}</p><button class="btn bloque" id="t-otra">Ver otros cursos</button></div>` : ""}
      <div class="hoja">
        <div class="fila" style="justify-content:space-between"><h3>${esc(m.seccion.curso)}</h3><span class="chip">${esc(m.seccion.seccionId)}</span></div>
        <p class="meta" style="margin:4px 0 12px">Tiempo transcurrido ${duracion(seg)} · meta < 12 min</p>
        <ol class="pasos">${PASOS.map(([tipo, texto, sub], i) => {
          const hecho = vistos.has(tipo);
          const cls = hecho ? "hecho" : fallo && i === actual ? "fallo" : !fallo && i === actual ? "actual" : "";
          const ev = m.linea.find((e) => e.tipo === tipo);
          return `<li class="${cls}"><span class="marca">${hecho ? "✓" : cls === "fallo" ? "✕" : i + 1}</span><span><strong>${texto}</strong><small>${ev ? hora(ev.time) : sub}</small></span></li>`;
        }).join("")}</ol>
      </div>
      ${puedePagar ? `<button class="btn acento bloque" id="t-ir-pagar">Pagar ${soles(m.monto)}</button>` : ""}
      ${!m.boletaId && !fallo && m.estado !== "COMPLETADA" ? `<p class="meta" style="text-align:center">Generando tu boleta de pago…</p>` : ""}
      ${m.provisional ? `<div class="aviso alerta">Tu elegibilidad es provisional: el Sistema Académico la confirmará al registrar la matrícula.</div>` : ""}
      <p class="meta" style="text-align:center">ID de seguimiento <code>${esc(m.correlationId)}</code></p>`;
    $("#t-ir-pagar", cuerpo)?.addEventListener("click", () => { st.pago = null; ir("pago"); });
    $("#t-otra", cuerpo)?.addEventListener("click", () => { ir("oferta"); cargarOferta(); });
    $("#t-aula", cuerpo)?.addEventListener("click", () => toast("Aula virtual del LMS (simulada): ya figuras en la lista del docente."));
    contar();
  }

  function constancia(m) {
    return `<div class="hoja exito">
      <div class="sello">✓</div><h3>¡Matrícula confirmada!</h3>
      <p class="meta">Ya estás inscrito y tienes acceso al aula virtual.</p>
      <div style="text-align:left;margin-top:10px">
        <div class="dato"><span>N.º de matrícula</span><strong class="mono">${esc(m.matriculaId || "—")}</strong></div>
        <div class="dato"><span>Curso</span><strong>${esc(m.seccion.curso)}</strong></div>
        <div class="dato"><span>Horario</span><strong>${esc(m.seccion.horario)}</strong></div>
        <div class="dato"><span>Pagado</span><strong>${soles(m.monto)}${m.pago?.medioPago?.ultimos4 ? ` · ${esc(m.pago.medioPago.marca || "")} •••• ${esc(m.pago.medioPago.ultimos4)}` : ""}</strong></div>
        <div class="dato"><span>Tiempo total</span><strong>${duracion((Date.now() - m.inicio) / 1000)}</strong></div>
      </div>
      <button class="btn primario bloque" id="t-aula" style="margin-top:12px">Ir al aula virtual</button>
    </div>`;
  }

  function contar() {
    const el = $("#t-cuenta", cuerpo);
    if (!el || !st.m?.venceEn) return;
    const s = Math.max(0, Math.round((Date.parse(st.m.venceEn) - Date.now()) / 1000));
    el.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    $("#t-reloj", cuerpo)?.classList.toggle("urgente", s <= 60);
  }

  // ------------------------------------------------------------------ pasarela
  function pintarPago() {
    const m = st.m;
    if (!m?.boletaId) return ir("matricula");
    if (st.pago?.resultado) return pintarResultadoPago();
    cuerpo.innerHTML = `
      <button class="volver" id="t-volver">← Mi matrícula</button>
      <div class="reloj" id="t-reloj"><span>Paga antes de que venza tu reserva</span><strong id="t-cuenta">--:--</strong></div>
      <div class="pasarela" style="position:relative">
        <div class="pasarela-cab"><strong>NexoPay</strong><span>${chipNube("Azure")} Pasarela segura</span></div>
        <div class="pasarela-cuerpo">
          <div class="meta">Boleta <span class="mono">${esc(m.boletaId)}</span></div>
          <div class="monto">${soles(m.monto)}</div>
          <div class="medios">
            <button class="medio ${st.medio === "TARJETA" ? "activo" : ""}" data-medio="TARJETA">💳 Tarjeta</button>
            <button class="medio ${st.medio === "YAPE" ? "activo" : ""}" data-medio="YAPE">📱 Yape</button>
          </div>
          <div id="t-form"></div>
        </div>
        <div class="procesando oculto" id="t-proc"><div><div class="giro"></div><strong id="t-proc-txt">Conectando con tu banco…</strong><p class="meta">No cierres esta pantalla</p></div></div>
      </div>
      <div class="seguro">🔒 Solo se guardan la marca y los últimos 4 dígitos</div>`;
    $("#t-volver", cuerpo).addEventListener("click", () => ir("matricula"));
    $$(".medio", cuerpo).forEach((b) => b.addEventListener("click", () => { st.medio = b.dataset.medio; pintarPago(); }));
    st.medio === "TARJETA" ? formTarjeta() : formYape();
    contar();
  }

  function formTarjeta() {
    const f = $("#t-form", cuerpo);
    f.innerHTML = `
      <div class="tarjeta-visual"><span class="marca-tj" id="tv-marca">Tarjeta</span><span class="num" id="tv-num">•••• •••• •••• ••••</span><div class="pie"><span id="tv-nom">NOMBRE DEL TITULAR</span><span id="tv-exp">MM/AA</span></div></div>
      <label class="campo">Número de tarjeta<input id="c-num" inputmode="numeric" autocomplete="off" placeholder="4111 1111 1111 1111" maxlength="19"></label>
      <label class="campo">Nombre del titular<input id="c-nom" autocomplete="off" placeholder="Como figura en la tarjeta"></label>
      <div class="dos">
        <label class="campo">Vencimiento<input id="c-exp" inputmode="numeric" placeholder="MM/AA" maxlength="5"></label>
        <label class="campo">CVV<input id="c-cvv" inputmode="numeric" placeholder="123" maxlength="4" type="password"></label>
      </div>
      <button class="btn acento bloque" id="c-pagar">Pagar ${soles(st.m.monto)}</button>
      <div class="pruebas-tj"><strong>Tarjetas de prueba:</strong><br>
        <button data-tj="4111111111111111">4111 1111 1111 1111</button> aprobada ·
        <button data-tj="4000000000000002">4000 0000 0000 0002</button> fondos insuficientes ·
        <button data-tj="4000002760003184">4000 0027 6000 3184</button> pide 3-D Secure (código 123456)<br>
        <button class="enlace" id="c-doble" style="font-family:inherit">Demostrar doble clic en Pagar</button> (idempotencia: un solo cobro)
      </div>`;
    const num = $("#c-num", f), nom = $("#c-nom", f), exp = $("#c-exp", f), cvv = $("#c-cvv", f);
    const sinc = () => {
      const d = num.value.replace(/\D/g, "");
      num.value = d.replace(/(.{4})/g, "$1 ").trim();
      $("#tv-num", f).textContent = (d + "•".repeat(Math.max(0, 16 - d.length))).replace(/(.{4})/g, "$1 ").trim();
      $("#tv-marca", f).textContent = marcaDe(d);
      $("#tv-nom", f).textContent = nom.value.toUpperCase() || "NOMBRE DEL TITULAR";
      let e = exp.value.replace(/\D/g, "").slice(0, 4);
      if (e.length > 2) e = `${e.slice(0, 2)}/${e.slice(2)}`;
      exp.value = e;
      $("#tv-exp", f).textContent = e || "MM/AA";
    };
    [num, nom, exp].forEach((i) => i.addEventListener("input", sinc));
    $$("[data-tj]", f).forEach((b) => b.addEventListener("click", () => {
      num.value = b.dataset.tj; nom.value = st.perfil.nombre; exp.value = "1229"; cvv.value = "123"; sinc();
    }));
    const validar = () => {
      const d = num.value.replace(/\D/g, "");
      const [mm, aa] = exp.value.split("/").map(Number);
      const vence = mm >= 1 && mm <= 12 && aa && new Date(2000 + aa, mm) > new Date();
      const errores = [[num, luhn(d)], [nom, nom.value.trim().length >= 3], [exp, vence], [cvv, /^\d{3,4}$/.test(cvv.value)]];
      errores.forEach(([el, ok]) => el.parentElement.classList.toggle("invalido", !ok));
      return errores.every(([, ok]) => ok) ? d : null;
    };
    $("#c-pagar", f).addEventListener("click", async () => {
      const d = validar();
      if (!d) return toast("Revisa los datos de la tarjeta", "error");
      const regla = TARJETAS[d] || { resultado: "APROBADO", marca: marcaDe(d) };
      if (regla.resultado === "3DS") {
        const otp = await pedir3ds();
        if (otp === null) return;
        const ok = otp === "123456";
        return cobrar({ resultado: ok ? "APROBADO" : "RECHAZADO", motivo: ok ? undefined : "Autenticación 3-D Secure fallida", medio: { tipo: "TARJETA", marca: regla.marca, ultimos4: d.slice(-4) } });
      }
      cobrar({ resultado: regla.resultado, motivo: regla.motivo, medio: { tipo: "TARJETA", marca: regla.marca, ultimos4: d.slice(-4) } });
    });
    $("#c-doble", f).addEventListener("click", () => {
      num.value = "4111111111111111"; nom.value = st.perfil.nombre; exp.value = "1229"; cvv.value = "123"; sinc();
      cobrar({ resultado: "APROBADO", medio: { tipo: "TARJETA", marca: "Visa", ultimos4: "1111" } }, 2);
    });
  }

  function formYape() {
    const f = $("#t-form", cuerpo);
    f.innerHTML = `
      <div class="aviso info">Abre Yape, ve a <b>Código de aprobación</b> e ingrésalo aquí. (Simulado: cualquier código de 6 dígitos se aprueba; <span class="mono">000000</span> se rechaza).</div>
      <label class="campo">Celular<input id="y-cel" inputmode="numeric" placeholder="987 654 321" maxlength="11"></label>
      <label class="campo">Código de aprobación<input id="y-cod" inputmode="numeric" placeholder="6 dígitos" maxlength="6"></label>
      <button class="btn acento bloque" id="y-pagar">Pagar ${soles(st.m.monto)} con Yape</button>`;
    $("#y-pagar", f).addEventListener("click", () => {
      const cel = $("#y-cel", f).value.replace(/\D/g, "");
      const cod = $("#y-cod", f).value.replace(/\D/g, "");
      $("#y-cel", f).parentElement.classList.toggle("invalido", !/^9\d{8}$/.test(cel));
      $("#y-cod", f).parentElement.classList.toggle("invalido", cod.length !== 6);
      if (!/^9\d{8}$/.test(cel) || cod.length !== 6) return toast("Celular de 9 dígitos y código de 6 dígitos", "error");
      cobrar({ resultado: cod === "000000" ? "RECHAZADO" : "APROBADO", motivo: cod === "000000" ? "Código de aprobación inválido" : undefined, medio: { tipo: "YAPE", ultimos4: cel.slice(-4) } });
    });
  }

  function pedir3ds() {
    return new Promise((resolver) => {
      const f = $("#t-form", cuerpo);
      const previo = f.innerHTML;
      f.innerHTML = `
        <div class="aviso info"><strong>Verificación de tu banco (3-D Secure)</strong><br>Enviamos un código a tu celular registrado. (Simulado: usa <span class="mono">123456</span>).</div>
        <label class="campo">Código de verificación<input id="o-cod" inputmode="numeric" maxlength="6" placeholder="6 dígitos"></label>
        <button class="btn acento bloque" id="o-ok">Verificar y pagar</button>
        <button class="btn bloque" id="o-no" style="margin-top:8px">Cancelar</button>`;
      $("#o-cod", f).focus();
      $("#o-ok", f).addEventListener("click", () => resolver($("#o-cod", f).value.trim()));
      $("#o-no", f).addEventListener("click", () => { f.innerHTML = previo; formTarjeta(); resolver(null); });
    });
  }

  async function cobrar(cuerpoPago, veces = 1) {
    const proc = $("#t-proc", cuerpo);
    proc.classList.remove("oculto");
    $$("button", $("#t-form", cuerpo)).forEach((b) => { b.disabled = true; });
    const textos = ["Conectando con tu banco…", "Autorizando el cargo…", "Confirmando con Pagos Digitales…"];
    let i = 0;
    const rot = setInterval(() => { const t = $("#t-proc-txt", cuerpo); if (t) t.textContent = textos[++i % textos.length]; }, 700);
    await new Promise((r) => setTimeout(r, 1400));
    const respuestas = await Promise.all(Array.from({ length: veces }, () => pagarBoleta(st.m.boletaId, cuerpoPago)));
    clearInterval(rot);
    const principal = respuestas.find((r) => r.status === 201) || respuestas[0];
    const d = principal.datos;
    const aprobado = principal.status === 201 || d.cobroDuplicadoEvitado || d.estado === "PAGADA";
    st.pago = {
      resultado: aprobado ? "APROBADO" : principal.status === 0 || principal.status >= 400 && principal.status !== 409 ? "ERROR" : "RECHAZADO",
      datos: d, respuestas, medio: cuerpoPago.medio, motivo: d.motivo || cuerpoPago.motivo || d.mensaje,
    };
    if (aprobado) st.m.pago = { ...d, medioPago: d.medioPago || cuerpoPago.medio };
    pintarResultadoPago();
  }

  function pintarResultadoPago() {
    const p = st.pago;
    const dobles = p.respuestas?.length > 1;
    const evitados = p.respuestas?.filter((r) => r.datos.cobroDuplicadoEvitado).length || 0;
    cuerpo.innerHTML = p.resultado === "APROBADO" ? `
      <div class="hoja exito">
        <div class="sello">✓</div><h3>Pago aprobado</h3>
        <p class="meta">Tu banco autorizó el cargo. Estamos registrando tu matrícula.</p>
        <div style="text-align:left;margin-top:10px">
          <div class="dato"><span>Monto</span><strong>${soles(st.m.monto)}</strong></div>
          <div class="dato"><span>Medio</span><strong>${p.medio.tipo === "YAPE" ? "Yape" : esc(p.medio.marca)} •••• ${esc(p.medio.ultimos4)}</strong></div>
          <div class="dato"><span>Autorización</span><strong class="mono">${esc(p.datos.autorizacion || p.datos.pagoId || "—")}</strong></div>
          <div class="dato"><span>ID de pago</span><strong class="mono">${esc(p.datos.pagoId || "—")}</strong></div>
        </div>
        ${dobles ? `<div class="aviso ok">Se enviaron ${p.respuestas.length} solicitudes de pago a la vez: solo hubo <b>un cobro</b> (${evitados} duplicado${evitados === 1 ? "" : "s"} evitado${evitados === 1 ? "" : "s"} por la pasarela).</div>` : ""}
        <button class="btn primario bloque" id="t-seguir" style="margin-top:12px">Ver el estado de mi matrícula</button>
      </div>` : `
      <div class="hoja exito">
        <div class="sello mal">✕</div><h3>${p.resultado === "ERROR" ? "No se pudo procesar" : "Pago rechazado"}</h3>
        <p class="meta">${esc(p.motivo || "El banco no autorizó el cargo.")}</p>
        <div class="aviso alerta">La SAGA libera tu cupo automáticamente (compensación). Puedes volver a reservar si aún hay cupos.</div>
        <button class="btn primario bloque" id="t-seguir" style="margin-top:12px">Ver el estado de mi matrícula</button>
      </div>`;
    $("#t-seguir", cuerpo).addEventListener("click", () => ir("matricula"));
  }

  // ------------------------------------------------------------ datos en vivo
  async function cargarOferta() {
    const t0 = performance.now();
    const { status, datos } = await api("GET", "/movil/oferta");
    st.ultimaLecturaMs = Math.round(performance.now() - t0);
    if (status !== 200) {
      st.ofertaMeta = { error: datos.mensaje ? `${datos.mensaje}${datos.detalle ? ` (${datos.detalle})` : ""}` : `No se pudo leer la oferta (HTTP ${status})` };
    } else {
      st.cambiados = new Set();
      for (const s of datos.secciones) {
        const prev = st.previos.get(s.seccionId);
        if (prev != null && prev !== s.cuposDisponibles) st.cambiados.add(s.seccionId);
        st.previos.set(s.seccionId, s.cuposDisponibles);
      }
      st.oferta = datos.secciones;
      st.ofertaMeta = datos;
      if (st.cambiados.size) setTimeout(() => { st.cambiados.clear(); $$(".curso.cambio", cuerpo).forEach((c) => c.classList.remove("cambio")); }, 1800);
    }
    const c = $("#e-cqrs", raiz);
    if (c) c.innerHTML = status === 200
      ? `Fuente <code>${esc(datos.fuente)}</code> (modelo de lectura) · ${datos.secciones.length} secciones · respuesta en <b>${st.ultimaLecturaMs} ms</b> · Sistema Académico ${datos.sistemaAcademico?.circuito === "CERRADO" ? `<span class="chip ok">circuito cerrado</span>` : `<span class="chip alerta">circuito ${esc(datos.sistemaAcademico?.circuito || "?")}</span>`}`
      : `<span class="chip error">HTTP ${status}</span> ${esc(datos.mensaje || "")}`;
    if (st.vista === "oferta") pintarOferta();
    else if (st.vista === "detalle") pintarDetalle();
  }

  async function seguir() {
    const m = st.m;
    if (!m) return;
    const { status, datos } = await api("GET", `/movil/matriculas/${m.correlationId}`);
    if (status === 200 && st.m === m) {
      const antes = m.estado;
      Object.assign(m, {
        estado: datos.estado || m.estado, boletaId: datos.boletaId || m.boletaId, monto: datos.monto ?? m.monto,
        venceEn: datos.venceEn || m.venceEn, matriculaId: datos.matriculaId || m.matriculaId, linea: datos.lineaDeTiempo || m.linea,
      });
      if (st.vista === "matricula") pintarMatricula();
      if (antes !== m.estado) cabecera();
    }
    await escena();
  }

  async function escena() {
    const m = st.m;
    if (!m) return;
    const [t, s] = await Promise.all([api("GET", `/mesa/trazabilidad/${m.correlationId}`), api("GET", `/mesa/saga/${m.correlationId}`)]);
    if (st.m !== m) return;
    if (t.status === 200) st.traza = t.datos;
    if (s.status === 200) st.saga = s.datos;
    else if (s.status !== 404 && !st.saga) st.saga = { error: s.datos.mensaje || `HTTP ${s.status}` };
    pintarEscena();
  }

  function pintarEscena() {
    const sagaEl = $("#e-saga", raiz);
    sagaEl.innerHTML = st.saga?.error ? `<div class="aviso alerta">No se pudo leer la SAGA: ${esc(st.saga.error)}</div>` : dibujarSaga(st.saga);
    const ev = st.traza?.eventos || [];
    $("#e-corr", raiz).innerHTML = st.m ? `<span class="mono">${esc(st.m.correlationId.slice(0, 13))}…</span>` : "";
    const firma = `${st.m?.correlationId}:${ev.length}`;
    if (st.firmaFeed === firma && ev.length) { /* sin eventos nuevos: no se repinta (evita parpadeo) */ }
    else $("#e-feed", raiz).innerHTML = ev.length
      ? [...ev].reverse().map((e) => `<li><time>${hora(e.time)}</time>${chipNube(e.nube || NUBE_EVENTO[e.tipo] || "AWS")}<span><strong>${esc(e.tipo)}</strong>${e.data?.boletaId ? ` · ${esc(e.data.boletaId)}` : ""}${e.data?.pagoId ? ` · ${esc(e.data.pagoId)}` : ""}${e.data?.motivo ? ` · ${esc(e.data.motivo)}` : ""}</span></li>`).join("")
      : `<li class="vacio" style="display:block">${st.m ? "Esperando los primeros eventos…" : "Selecciona un estudiante y reserva un curso para ver los eventos."}</li>`;
    st.firmaFeed = firma;
    const ultimo = ev.at(-1);
    const que = $("#e-que", raiz);
    que.classList.toggle("oculto", !ultimo || !EXPLICA[ultimo.tipo]);
    if (ultimo && EXPLICA[ultimo.tipo]) que.innerHTML = `<strong>${esc(ultimo.tipo)}:</strong> ${esc(EXPLICA[ultimo.tipo])}`;
  }

  // ------------------------------------------------------------------ ciclos
  cada(() => { if (st.perfil && ["oferta", "detalle"].includes(st.vista)) cargarOferta(); }, 3000);
  cada(() => { if (st.m && (!TERMINALES.has(st.m.estado) || !st.m.cerrado)) { if (TERMINALES.has(st.m.estado)) st.m.cerrado = true; seguir(); } }, 2000);
  cada(() => {
    contar();
    const act = $("#t-act", cuerpo);
    if (act && st.ofertaMeta?.actualizadoEn) act.textContent = `actualizado ${haceCuanto(st.ofertaMeta.actualizadoEn)}`;
  }, 1000);

  pintar();
  pintarEscena();
  return () => timers.forEach(clearInterval);
}
