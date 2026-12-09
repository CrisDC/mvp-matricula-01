// Pagos Digitales: boletas, pasarela bancaria simulada y devoluciones.
// Cada cambio de estado y su evento se guardan en UNA transacción (Outbox transaccional, D08).
const { app } = require("@azure/functions");
const { randomUUID } = require("node:crypto");
const { tabla, leer, crearCloudEvent, filaOutbox, idBoleta, vistaBoleta, medioPago, json } = require("../lib/comun");

const yaExiste = (e) => e.statusCode === 409 || /EntityAlreadyExists/.test(e.message || "") || e.code === "EntityAlreadyExists";
const conflictoEtag = (e) => e.statusCode === 412 || /UpdateConditionNotSatisfied/.test(e.message || "");

// POST /api/boletas  (llamado por SolicitarBoleta desde AWS; Idempotency-Key = ID de correlación)
app.http("crearBoleta", {
  methods: ["POST"],
  route: "boletas",
  authLevel: "function",
  handler: async (req, ctx) => {
    const b = await req.json().catch(() => ({}));
    const clave = req.headers.get("idempotency-key") || b.reservaId;
    const correlationId = req.headers.get("x-correlation-id") || b.correlationId || clave;
    if (!clave || !b.codigoEstudiante || !(Number(b.monto) > 0)) {
      return json(400, { mensaje: "reservaId (o Idempotency-Key), codigoEstudiante y monto > 0 son obligatorios" });
    }
    const boletaId = idBoleta(clave);
    const t = await tabla();
    const previa = await leer(boletaId, "BOLETA");
    if (previa) return json(200, vistaBoleta(previa), { "idempotent-replay": "true" });

    const ahora = new Date().toISOString();
    const boleta = {
      partitionKey: boletaId, rowKey: "BOLETA", tipo: "BOLETA", estado: "PENDIENTE",
      reservaId: b.reservaId || clave, codigoEstudiante: b.codigoEstudiante, seccionId: b.seccionId || "",
      concepto: b.concepto || "Matrícula", monto: Number(b.monto), moneda: b.moneda || "PEN",
      correlationId, creadaEn: ahora, venceEn: b.venceEn || "",
    };
    const ce = crearCloudEvent("BoletaGenerada", {
      boletaId, reservaId: boleta.reservaId, codigoEstudiante: boleta.codigoEstudiante, monto: boleta.monto, moneda: boleta.moneda,
    }, { correlationId, trace: req.headers.get("traceparent"), componente: "boletas" });
    try {
      await t.submitTransaction([["create", boleta], ["create", filaOutbox(boletaId, ce)]]);
    } catch (e) {
      if (!yaExiste(e)) throw e;
      return json(200, vistaBoleta(await leer(boletaId, "BOLETA")), { "idempotent-replay": "true" });
    }
    ctx.log(JSON.stringify({ mensaje: "Boleta creada", boletaId, correlationId }));
    return json(201, vistaBoleta(boleta));
  },
});

// GET /api/boletas/{boletaId}  (la App Móvil muestra monto y estado)
app.http("verBoleta", {
  methods: ["GET"],
  route: "boletas/{boletaId}",
  authLevel: "anonymous",
  handler: async (req) => {
    const b = await leer(req.params.boletaId, "BOLETA");
    return b ? json(200, vistaBoleta(b)) : json(404, { mensaje: "Boleta no encontrada" });
  },
});

// POST /api/pasarela/boletas/{boletaId}/pagar  (pasarela bancaria simulada)
// Pagar dos veces la misma boleta NO genera un segundo cobro: la boleta ya está PAGADA.
app.http("pasarelaPagar", {
  methods: ["POST"],
  route: "pasarela/boletas/{boletaId}/pagar",
  authLevel: "anonymous",
  handler: async (req, ctx) => {
    const boletaId = req.params.boletaId;
    const cuerpo = await req.json().catch(() => ({}));
    const resultado = String(cuerpo.resultado || "APROBADO").toUpperCase();
    const medio = medioPago(cuerpo.medio);
    const t = await tabla();
    const b = await leer(boletaId, "BOLETA");
    if (!b) return json(404, { mensaje: "Boleta no encontrada" });
    if (b.estado === "PAGADA") {
      return json(200, { mensaje: "La boleta ya estaba pagada: no se realizó un segundo cobro", boletaId, pagoId: b.pagoId, cobroDuplicadoEvitado: true });
    }

    const trace = req.headers.get("traceparent");
    const ahora = new Date().toISOString();
    if (b.estado === "RECHAZADA") {
      return json(409, { mensaje: "La boleta ya fue rechazada por el banco; la reserva se libera", boletaId, estado: "RECHAZADA" });
    }
    if (resultado === "RECHAZADO") {
      const motivo = String(cuerpo.motivo || "Fondos insuficientes (simulado)").slice(0, 120);
      const ce = crearCloudEvent("PagoRechazado", {
        boletaId, reservaId: b.reservaId, codigoEstudiante: b.codigoEstudiante, motivo, medio: medio.medioTipo,
      }, { correlationId: b.correlationId, trace, componente: "pasarela" });
      await t.submitTransaction([
        ["update", { partitionKey: boletaId, rowKey: "BOLETA", estado: "RECHAZADA", rechazadaEn: ahora, motivoRechazo: motivo, ...medio }, "Merge", { etag: b.etag }],
        ["create", filaOutbox(boletaId, ce)],
      ]);
      return json(200, { boletaId, estado: "RECHAZADA", motivo });
    }

    const pagoId = `PAG-${randomUUID().slice(0, 8).toUpperCase()}`;
    const ce = crearCloudEvent("PagoConfirmado", {
      pagoId, boletaId, reservaId: b.reservaId, codigoEstudiante: b.codigoEstudiante, monto: b.monto, moneda: b.moneda, medio: medio.medioTipo,
    }, { correlationId: b.correlationId, trace, componente: "pasarela" });
    try {
      await t.submitTransaction([
        // ETag: si dos clics llegan a la vez, solo uno puede pasar la boleta a PAGADA.
        ["update", { partitionKey: boletaId, rowKey: "BOLETA", estado: "PAGADA", pagoId, pagadaEn: ahora, ...medio }, "Merge", { etag: b.etag }],
        ["create", { partitionKey: boletaId, rowKey: `PAGO-${pagoId}`, tipo: "PAGO", estado: "CONFIRMADO", monto: b.monto, moneda: b.moneda, pagadoEn: ahora, reservaId: b.reservaId, ...medio }],
        ["create", filaOutbox(boletaId, ce)],
      ]);
    } catch (e) {
      if (!conflictoEtag(e)) throw e;
      const actual = await leer(boletaId, "BOLETA");
      return json(200, { mensaje: "Pago concurrente detectado: no se realizó un segundo cobro", boletaId, pagoId: actual.pagoId, cobroDuplicadoEvitado: true });
    }
    ctx.log(JSON.stringify({ mensaje: "Pago confirmado por la pasarela", boletaId, pagoId, correlationId: b.correlationId }));
    const autorizacion = `AUT-${pagoId.slice(4)}`;
    return json(201, {
      boletaId, pagoId, autorizacion, estado: "PAGADA", monto: b.monto, moneda: b.moneda, pagadaEn: ahora,
      medioPago: { tipo: medio.medioTipo, marca: medio.medioMarca ?? null, ultimos4: medio.medioUltimos4 ?? null },
    });
  },
});

// POST /api/devoluciones  (compensación de la SAGA; Idempotency-Key = dev-<pagoId>)
app.http("devoluciones", {
  methods: ["POST"],
  route: "devoluciones",
  authLevel: "function",
  handler: async (req, ctx) => {
    const d = await req.json().catch(() => ({}));
    if (!d.pagoId || !d.boletaId) return json(400, { mensaje: "pagoId y boletaId son obligatorios" });
    const t = await tabla();
    const rk = `DEVOLUCION-${d.pagoId}`;
    const previa = await leer(d.boletaId, rk);
    if (previa) return json(200, { devolucionId: previa.devolucionId, estado: "YA_REGISTRADA" }, { "idempotent-replay": "true" });
    const pago = await leer(d.boletaId, `PAGO-${d.pagoId}`);
    if (!pago) return json(404, { mensaje: `Pago ${d.pagoId} no existe en la boleta ${d.boletaId}` });
    const boleta = await leer(d.boletaId, "BOLETA");

    const devolucionId = `DEV-${randomUUID().slice(0, 8).toUpperCase()}`;
    const ce = crearCloudEvent("DevolucionRealizada", {
      devolucionId, pagoId: d.pagoId, boletaId: d.boletaId, reservaId: pago.reservaId, monto: pago.monto, motivo: d.motivo || "COMPENSACION",
    }, { correlationId: req.headers.get("x-correlation-id") || boleta?.correlationId || pago.reservaId, trace: req.headers.get("traceparent"), componente: "devoluciones" });
    try {
      await t.submitTransaction([
        ["create", { partitionKey: d.boletaId, rowKey: rk, tipo: "DEVOLUCION", devolucionId, pagoId: d.pagoId, monto: pago.monto, motivo: d.motivo || "", creadaEn: new Date().toISOString() }],
        ["update", { partitionKey: d.boletaId, rowKey: `PAGO-${d.pagoId}`, estado: "DEVUELTO" }, "Merge"],
        ["create", filaOutbox(d.boletaId, ce)],
      ]);
    } catch (e) {
      if (!yaExiste(e)) throw e;
      return json(200, { estado: "YA_REGISTRADA" }, { "idempotent-replay": "true" });
    }
    ctx.log(JSON.stringify({ mensaje: "Devolución registrada", devolucionId, pagoId: d.pagoId, motivo: d.motivo }));
    return json(201, { devolucionId, estado: "REGISTRADA", monto: pago.monto });
  },
});
