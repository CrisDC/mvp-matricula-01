# FinOps: visibilidad del costo

## Qué se ve y dónde
| Qué | Dónde |
| --- | --- |
| Costo estimado por servicio, por dominio, por matrícula y proyección mensual | Consola → Operaciones TI → **Costos (FinOps)**, o `GET /mesa/finops?horas=24` |
| Costo estimado por hora, proyección vs. presupuesto, costo por matrícula | Tablero CloudWatch `<prefijo>-negocio-y-costos` |
| Gasto real de la cuenta | AWS Billing o, con `finops_cost_explorer = true`, el mismo endpoint (US$0.01 por consulta) |
| Costo de un cambio de infraestructura antes de aplicarlo | Comentario de **Infracost** en el PR (secreto `INFRACOST_API_KEY`) |

## Cómo se calcula la estimación
La función `finops` (cada hora y bajo demanda) lee el **uso real** de CloudWatch (invocaciones y duración de Lambda, unidades de DynamoDB, solicitudes de API, ejecuciones de Step Functions, mensajes SQS, bytes de Firehose) y lo multiplica por los precios públicos de us-east-1 (`lib/finops.mjs`, sobrescribibles con `FINOPS_PRECIOS`). Es una **estimación sin capa gratuita**; la factura real puede ser menor. La asignación por dominio usa la misma etiqueta `Dominio` que ya llevan las funciones y tablas.

La proyección mensual = costo variable del período llevado a 730 h + `finops_fijos_mensuales_usd` (Secrets Manager y otros cargos fijos que no salen de métricas de uso).

## Controles
- **Etiquetas** en todos los recursos: `Proyecto`, `Caso`, `Alternativa`, `Nube`, `Estudiante`, `GestionadoPor`, `CentroCosto` y `Dominio` por función. Para filtrar por etiqueta en Cost Explorer hay que activarlas como *cost allocation tags* en la consola de Billing (no está disponible en AWS Academy).
- **Presupuestos** (con `email_alertas`): pronóstico al 80 % y gasto real al 50 %, 80 % y 100 %.
- **Alarma `costo-proyectado`**: la proyección mensual supera `presupuesto_mensual_usd`.
- **Detección de anomalías** (`habilitar_anomalias_costo = true`): monitor por servicio, aviso diario si el impacto pasa de US$5. No disponible en AWS Academy.
- **Recomendaciones automáticas** en la vista FinOps: presupuesto excedido, servicio que concentra más del 60 %, costo por matrícula sobre la meta (US$0.05), `modo_campana` activo, función Lambda dominante.

## Costo de la propia observabilidad
Cada métrica personalizada cuesta ~US$0.30/mes. Por eso son ~12 sin dimensiones y el costo por dominio como métrica es opcional (`finops_metricas_por_dominio`); el detalle por dominio se consulta bajo demanda sin costo extra. Los logs con retención de 14 días y sin nivel DEBUG mantienen la ingesta baja.

## Palancas cuando el costo sube
Apagar `modo_campana` fuera de campaña; bajar la retención de logs; revisar la memoria de la función dominante (Lambda Power Tuning); reducir el sondeo de la consola; ejecutar `destroy` al terminar la demo (Service Bus Standard es el mayor cargo fijo).
