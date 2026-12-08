# Guion de la demo (unos 15 minutos)

Preparación: `minutos_reserva = 3` en `infra/entornos/mvp.tfvars`, despliegue hecho, campaña abierta y tres pestañas del navegador abiertas: la consola web, el tablero de CloudWatch y la consola de Step Functions.

## 1. Flujo feliz (4 min)

1. App Móvil → código `20231001` → **Ver oferta y cupos**. Señalar el banner: los cupos vienen de la vista CQRS con su hora de actualización, sin tocar el Sistema Académico.
2. **Matricularme** en `BDD-201-A`. Aparece el ID de correlación y los pasos avanzan: reserva en AWS, boleta en Azure.
3. **Pagar (pasarela simulada)**. El pago se confirma en Azure, viaja por Outbox → Service Bus → Puente → API de Eventos en AWS y reanuda la SAGA.
4. Esperar a "Alta en el LMS" y leer el tiempo transcurrido frente a la meta de 12 minutos.
5. Mesa de Ayuda → pegar el ID de correlación: línea de tiempo con eventos de **AWS** y **Azure**. Abrir el enlace de la ejecución en Step Functions y mostrar el grafo de la SAGA.

## 2. Pagos duplicados (3 min)

1. Nueva matrícula en `ADM-110-H` y **Pagar dos veces seguidas**: una respuesta 201 y otra "no se realizó un segundo cobro" (ETag + estado de la boleta).
2. En la terminal: Actions → Pruebas de confirmación → `evento-repetido`. Azure vuelve a publicar el mismo `PagoConfirmado`; en Mesa de Ayuda aparece `EventoDuplicadoIgnorado` y una sola matrícula.

## 3. Último cupo (2 min)

Actions → Pruebas de confirmación → `ultimo-cupo`: cinco estudiantes compiten por `MAT-150-A` (1 cupo). Una reserva gana, las demás quedan `RECHAZADA` y el cupo nunca es negativo.

## 4. Caos (4 min)

1. Operaciones → activar **Sistema Académico caído**. Volver a App Móvil y matricular: la elegibilidad queda provisional y la oferta muestra modo contingencia. En Operaciones, la salud muestra el circuito `ABIERTO`.
2. Desactivar el interruptor; al minuto el circuito pasa a `SEMIABIERTO` y luego a `CERRADO`.
3. Activar **LMS caído**, completar una matrícula y mostrar en Mesa de Ayuda los eventos `AltaLmsReintento`. Tras 5 intentos el mensaje queda en la DLQ (alarma `dlq-alta-lms`). Desactivar el interruptor y pulsar **Reprocesar DLQ del LMS**: el estado pasa a `COMPLETADA`.
4. Activar **Sistema Académico rechaza la matrícula**, pagar una matrícula y mostrar la compensación: `DevolucionSolicitada` (AWS) → `DevolucionRealizada` (Azure) → `ReservaLiberada`.

## 5. Vencimiento y analítica (2 min)

1. Matricular y **no pagar**: a los 3 minutos la SAGA libera el cupo (`VENCIDA`).
2. BigQuery → `gold.conciliacion_diaria` y `gold.embudo_campana` (si la transferencia aún no corrió, usar "Run now" en Data Transfers).
3. Cerrar con el tablero de CloudWatch: latencia p95, ejecuciones de la SAGA, pagos sin matrícula y DLQ.
