# Arquitectura C4 (niveles 1 a 3): Módulo de Reserva de Cupos y Registro de Matrícula
**Universidad Nexo Global · AWS como nube principal · Iniciativas 5, 6 y 9, habilitadas por 18, 20 y 7 (con 8 como apoyo de trazabilidad)**

Documento de arquitectura de solución. Los diagramas están en Mermaid y siguen el C4 Model: **Nivel 1** (contexto), **Nivel 2** (contenedores) y **Nivel 3** (componentes). No incluye Nivel 4 (código).

---

## 0. Cómo leer este documento

| Nivel | Pregunta que responde | Público | Qué debe entender al terminar |
|---|---|---|---|
| **1 · Contexto** | ¿Qué sistema construimos y con quién se relaciona? | Dirección, negocio, Registros, Tesorería, Mesa de Ayuda | Qué es nuevo, qué se modifica y qué se mantiene |
| **2 · Contenedores** | ¿De qué piezas desplegables se compone y cómo hablan? | Arquitectos, líderes técnicos, seguridad, operaciones | Tecnología de cada pieza, dirección y protocolo de cada llamada |
| **3 · Componentes** | ¿Cómo está hecha por dentro cada pieza clave? | Desarrolladores y QA | Qué función o módulo escribir, qué llama a qué, contratos, tablas y reglas |

**Convenciones de los diagramas (todos)**

| Elemento | Significado |
|---|---|
| Verde | **NUEVO** en AWS. En L3, verde claro = componente nuevo |
| Ámbar | **MODIFICAR**: sistema existente que cambia (en L3, ámbar claro = componente nuevo dentro de un sistema on-premise) |
| Gris | Sistema existente **sin cambios** |
| Azul oscuro (óvalo) | Persona o actor |
| Cilindro | Almacén de datos |
| Banderín | Cola, bus o scheduler |
| Flecha continua | Llamada o mensaje. **La punta indica quién recibe** (de quien inicia hacia quien responde) |
| Flecha punteada | Replicación de datos, validación o disparo indirecto |
| `[ ... ]` en cada flecha | Protocolo y mecanismo (por ejemplo `[HTTPS/JSON · OAuth 2.0]`) |
| Número delante de la etiqueta | Orden del flujo principal dentro de ese diagrama |
| Recuadro con borde | Frontera: nube, centro de datos o contenedor que se descompone |

> **Nota sobre Mermaid.** El tipo nativo `C4Context/C4Container/C4Component` de Mermaid no permite controlar el orden ni las rutas de las flechas, y con este nivel de detalle las etiquetas se encimaban. Por eso cada diagrama usa `flowchart` de Mermaid con las **convenciones del C4 Model** (persona, sistema, contenedor, componente, fronteras, relaciones con tecnología). Hay **un solo diagrama por nivel**, con disposición horizontal (el flujo va de izquierda a derecha). Piden el motor de layout ELK; si tu visor no lo carga, Mermaid usa el motor estándar y el diagrama sigue siendo válido, solo con otra distribución. Por el tamaño, conviene verlos en el `.svg` o `.png` que van junto a este archivo (se puede hacer zoom sin perder nitidez). El detalle por contenedor del Nivel 3 también está disponible como diagramas de apoyo en la carpeta `anexo-detalle` del paquete.

---

## 1. Alcance, supuestos y decisiones de arquitectura

### 1.1 Alcance
Diseñar el módulo que permite al estudiante **ver cupos en tiempo real, reservar secciones 15 minutos, pagar y quedar matriculado**, con las siguientes metas del caso:

| Meta | Valor | Fuente |
|---|---|---|
| Usuarios concurrentes | 9,000 o más | RNF-2.1 |
| Respuesta | menor a 2 s (p95) | RNF-2.1 |
| Disponibilidad en campaña | 99.9% | RNF-2.1, OE2 |
| Antigüedad máxima del cupo mostrado | 5 s | I5-RF1 |
| Duración de la reserva | 15 min | I5-RF2 |
| Pagos duplicados | 0 | I6-RNF1 |
| Alta en el LMS tras confirmar | 5 min o menos | I9-RF1 |
| Alerta por pagos sin matrícula | más de 2% en 10 min, aviso en 5 min o menos | I6-RNF2 |
| Operaciones en campaña | 220,000 en 3 semanas | RNF-2.1 |

### 1.2 Qué viene del caso y qué es supuesto
- **Del caso/diagramas:** sistemas existentes y su ubicación (Sistema Académico y Módulo Financiero on-premise en Lima con SQL Server y .NET; Pagos Digitales en Azure; LMS y Salesforce SaaS; BigQuery en GCP; App Móvil en AWS con Cognito y Node.js), VPN IPsec entre Lima y las nubes, el gap list de las iniciativas 5, 6, 7, 8, 9, 18 y 20 y los criterios de aceptación.
- **Supuesto (marcado así en el documento):** servicios AWS concretos, tamaños, timeouts, nombres de tablas y colas, retención de trazas, moneda y tarifario, y el diseño interno de las APIs. Todo supuesto es ajustable con las pruebas de carga.
- **Región:** `us-east-1` (el caso ubica AWS en EEUU). Multi-AZ. Recuperación ante desastre entre regiones queda fuera del alcance inicial; el diseño la admite con DynamoDB Global Tables y Aurora Global Database.

### 1.3 Decisiones clave (resumen tipo ADR)

| # | Decisión | Por qué | Alternativa descartada |
|---|---|---|---|
| D1 | **Separar lectura y escritura (CQRS):** la consulta de cupos lee una caché; la reserva escribe en DynamoDB | Con 9,000 usuarios consultando cada 5 s (unos 1,800 req/s) y pocas reservas por segundo, cada camino escala por separado | Todo contra la base transaccional del Sistema Académico (hoy bloquea tablas) |
| D2 | **Inventario de cupos en DynamoDB**, con actualización condicional atómica (`available >= 1`) | Evita vender más cupos que los existentes sin bloqueos y escala sin intervención | Redis como fuente de verdad (riesgo de perder estado); SQL con bloqueos de fila (no escala al pico) |
| D3 | **Sistema Académico = registro oficial de la matrícula**; AWS = autoridad del cupo **durante la reserva**. La matrícula se envía por cola | El SA es on-premise y se satura. La cola absorbe el pico y limita la concurrencia hacia Lima. El SA valida de nuevo las reglas (autoridad final) | Escritura síncrona al SA desde la API |
| D4 | **Saga orquestada con Step Functions** para reserva → pago → matrícula, con compensación | Un solo lugar muestra el estado de cada matrícula y define timeouts y devoluciones | Coreografía pura entre servicios (difícil de depurar y de auditar) |
| D5 | **Eventos de dominio por EventBridge** (el Bus de Eventos de la iniciativa 20) para LMS, notificaciones, analítica y trazas | Desacopla a los consumidores. Permite archivar y reproducir eventos | Llamadas punto a punto |
| D6 | **Idempotencia en todas las fronteras** (clave `Idempotency-Key`, `eventId`, `reservationId`) | Cumple "cero pagos duplicados" aunque haya reintentos, doble clic o webhooks repetidos | Confiar en que no habrá repeticiones |
| D7 | **Pagos Digitales se queda en Azure.** AWS lo llama por API y recibe webhooks firmados | Lo pide el alcance (lo existente se mantiene) | Migrarlo a AWS |
| D8 | **Réplica de lectura del SA con AWS DMS (CDC) hacia Aurora PostgreSQL** | Consultas de catálogo, prerrequisitos y deuda sin tocar el SA transaccional (iniciativa 7) | Consultar el SA directamente |
| D9 | **Patrón Outbox en el SA** para publicar eventos | Garantiza que el evento se publica si y solo si la transacción se confirmó | Publicar desde la aplicación después del commit |
| D10 | **Identidad:** Cognito (estudiantes) con claim `student_id` del ID maestro; IAM Identity Center con Entra ID (personal) | Un solo identificador para reserva, pago, LMS y soporte (iniciativa 20) | IDs distintos por sistema |

### 1.4 Punto a decidir con el negocio (diferencia con un criterio del caso)
El criterio **I5-RNF2** dice que, si el Sistema Académico no responde, el estudiante ve los cupos con su hora de actualización y **la reserva no se registra**. Este diseño es más tolerante: la reserva **no depende del SA en línea** (el inventario está en AWS) y la matrícula espera en la cola hasta que el SA vuelva. Para cumplir el criterio al pie de la letra se incluye el componente **Interruptor de Reservas** (AWS AppConfig): si se apaga la bandera `reservasHabilitadas`, la API responde 503 con el mensaje «La reserva no está disponible en este momento, inténtalo en unos minutos». Una prueba sintética (CloudWatch Synthetics, cada 20 s) la apaga tras 5 fallos seguidos y la enciende tras 3 éxitos (supuesto: equivale a «pasa 1 minuto» del criterio). **Valor por defecto propuesto: encendida siempre; decisión del negocio.**

---

## 2. Nivel 1 · Contexto del sistema

**Para quién:** dirección, negocio y áreas usuarias. **Qué muestra:** la Plataforma de Matrícula y Cupos (verde) en el centro, quiénes la usan y con qué sistemas conversa.


```mermaid
%%{init: {"theme":"base","layout":"elk","elk":{"mergeEdges":false,"nodePlacementStrategy":"NETWORK_SIMPLEX"},"flowchart":{"curve":"basis","nodeSpacing":60,"rankSpacing":80,"htmlLabels":true},"themeVariables":{"fontFamily":"Arial","fontSize":"14px","edgeLabelBackground":"#FFFFFF","lineColor":"#334155"}}}%%
flowchart LR
  classDef person fill:#1E293B,stroke:#0F172A,color:#fff
  classDef sysnew fill:#10B981,stroke:#047857,color:#000,stroke-width:4px
  classDef sysmod fill:#FBBF24,stroke:#B45309,color:#000,stroke-width:2px
  classDef sysext fill:#CBD5E1,stroke:#64748B,color:#000

  estudiante(["<b>Estudiante de posgrado</b><br/>[Persona]<br/>Consulta cupos, reserva secciones,<br/>paga y se matricula"]):::person
  registros(["<b>Registros Académicos</b><br/>[Persona]<br/>Define secciones, horarios y cupos"]):::person
  tesoreria(["<b>Tesorería</b><br/>[Persona]<br/>Revisa diferencias entre<br/>pagos y matrículas"]):::person
  mesa(["<b>Mesa de Ayuda</b><br/>[Persona]<br/>Rastrea una matrícula<br/>de punta a punta"]):::person
  ops(["<b>Operaciones TI</b><br/>[Persona]<br/>Vigila la campaña<br/>y atiende alertas"]):::person
  docente(["<b>Docente</b><br/>[Persona]<br/>Ve sus secciones y alumnos"]):::person

  app["<b>App Móvil Estudiante</b><br/>[Sistema · AWS · MODIFICAR]<br/>Canal del estudiante (proveedor)"]:::sysmod
  plataforma["<b>Plataforma de Matrícula y Cupos</b><br/>[Sistema · AWS · NUEVO]<br/>Muestra cupos en tiempo real, reserva secciones 15 min,<br/>coordina pago y matrícula y avisa a los demás sistemas"]:::sysnew

  sa["<b>Sistema Académico</b><br/>[Sistema · On-premise Lima · MODIFICAR]<br/>Registro oficial de matrícula, secciones y cupos"]:::sysmod
  fin["<b>Módulo Financiero</b><br/>[Sistema · On-premise Lima · sin cambios]<br/>Deuda y plan de pago"]:::sysext
  pagos["<b>Pagos Digitales</b><br/>[Sistema · Azure · MODIFICAR]<br/>Cobros y devoluciones"]:::sysmod
  banco["<b>Pasarelas bancarias</b><br/>[Externo]<br/>Tarjetas y transferencias"]:::sysext
  lms["<b>LMS</b><br/>[SaaS · sin cambios]<br/>Aula virtual"]:::sysext
  gcp["<b>Plataforma analítica</b><br/>[GCP BigQuery · sin cambios]<br/>Analítica educativa"]:::sysext
  entra["<b>Microsoft Entra ID</b><br/>[SaaS · sin cambios]<br/>Identidad del personal (SSO)"]:::sysext

  estudiante -->|"1 · Usa la app<br/>[App iOS/Android]"| app
  app -->|"2 · Consulta cupos y reserva<br/>[HTTPS/JSON · OAuth 2.0]"| plataforma
  plataforma -->|"9 · Avisa el estado<br/>[Push APNs/FCM]"| app
  plataforma -->|"3 · Crea boleta / pide devolución<br/>[HTTPS/JSON · OAuth 2.0]"| pagos
  estudiante -->|"4 · Paga la boleta<br/>[HTTPS checkout web]"| pagos
  pagos -->|"5 · Avisa el resultado del pago<br/>[Webhook HTTPS · mTLS]"| plataforma
  pagos <-->|"Cobra y devuelve<br/>[API de pasarela]"| banco
  plataforma -->|"6 · Registra la matrícula<br/>[HTTPS · mTLS por VPN]"| sa
  sa -->|"Publica cambios y replica datos<br/>[Eventos HTTPS + CDC · VPN]"| plataforma
  fin -.->|"Replica deuda y plan de pago<br/>[CDC por VPN]"| plataforma
  plataforma -->|"7 · Inscribe alumnos y docentes<br/>[HTTPS/JSON · OAuth 2.0]"| lms
  plataforma -->|"8 · Envía eventos de matrícula<br/>[HTTPS a Pub/Sub]"| gcp
  entra -->|"Autentica al personal<br/>[SAML 2.0]"| plataforma
  registros -->|"Mantiene secciones y cupos<br/>[Cliente interno LAN/WAN]"| sa
  docente -->|"Ve sus secciones<br/>[HTTPS]"| lms
  tesoreria -->|"Recibe reporte diario<br/>[Correo + panel web]"| plataforma
  mesa -->|"Consulta la traza<br/>[HTTPS]"| plataforma
  ops -->|"Monitorea y recibe alertas<br/>[HTTPS + Teams]"| plataforma
```


**Lectura rápida del flujo numerado**
1. El estudiante usa la app (modificada para llamar a las nuevas APIs).
2. La app consulta cupos y reserva en la plataforma.
3. La plataforma pide la boleta a Pagos Digitales (Azure).
4. El estudiante paga en el checkout web de Pagos Digitales.
5. Pagos Digitales avisa el resultado del pago por webhook firmado.
6. La plataforma registra la matrícula en el Sistema Académico (Lima) por VPN.
7. La plataforma inscribe al alumno y al docente en el LMS.
8. La plataforma publica los eventos hacia la analítica en GCP.
9. La plataforma avisa el estado al estudiante (push y correo).

**Qué cambia en los sistemas existentes**

| Sistema | Cambio | Iniciativa |
|---|---|---|
| App Móvil Estudiante | Consume las APIs de Matrícula y Cupos; muestra cupos, reserva y estado | I5 |
| Sistema Académico | Expone una API de matrícula idempotente, publica eventos con Outbox y habilita CDC | I18 |
| Pagos Digitales | Boleta idempotente por reserva, API de devoluciones y webhooks firmados con mTLS | I6 |
| Módulo Financiero, LMS, BigQuery, Entra ID | Sin cambios de código (solo se leen o se les envían datos) | I6, I9, I20 |

---

## 3. Nivel 2 · Contenedores

**Para quién:** arquitectos, líderes técnicos, seguridad y operaciones. Un *contenedor* es una pieza desplegable o un almacén de datos. Un único diagrama agrupa todo en cuatro zonas: entrada y seguridad, cupos y reservas, pago y matrícula, y eventos y operación. Las flechas llevan un prefijo para seguir cada flujo en orden: **R** = consulta y reserva, **P** = pago y matrícula, **E** = eventos, notificaciones y operación. Las flechas sin prefijo son apoyo (replicación, validaciones). La persona «Estudiante» y la «App Móvil» aparecen dos veces solo para evitar flechas que cruzan todo el diagrama.

### 3.1 Diagrama de contenedores (vista única)

```mermaid
%%{init: {"theme":"base","layout":"elk","elk":{"mergeEdges":false,"cycleBreakingStrategy":"GREEDY","nodePlacementStrategy":"NETWORK_SIMPLEX","hierarchyHandling":"INCLUDE_CHILDREN"},"flowchart":{"curve":"basis","nodeSpacing":55,"rankSpacing":80,"htmlLabels":true},"themeVariables":{"fontFamily":"Arial","fontSize":"14px","edgeLabelBackground":"#FFFFFF","lineColor":"#334155","clusterBkg":"#F8FAFC","clusterBorder":"#64748B"}}}%%
flowchart LR
  classDef person fill:#1E293B,stroke:#0F172A,color:#fff
  classDef new fill:#10B981,stroke:#047857,color:#000,stroke-width:2px
  classDef newdb fill:#A7F3D0,stroke:#047857,color:#000,stroke-width:2px
  classDef newq fill:#6EE7B7,stroke:#047857,color:#000,stroke-width:2px
  classDef mod fill:#FBBF24,stroke:#B45309,color:#000,stroke-width:2px
  classDef ext fill:#CBD5E1,stroke:#64748B,color:#000
  classDef extdb fill:#E2E8F0,stroke:#64748B,color:#000
  estudiante(["<b>Estudiante</b><br/>[Persona]<br/>Consulta cupos, reserva y paga"]):::person
  estudiante2(["<b>Estudiante</b><br/>[Persona]<br/>Paga la boleta (checkout web)"]):::person
  tesoreria(["<b>Tesorería</b><br/>[Persona]<br/>Recibe el reporte diario"]):::person
  mesa(["<b>Mesa de Ayuda</b><br/>[Persona]<br/>Rastrea una matrícula"]):::person
  ops(["<b>Operaciones TI</b><br/>[Persona]<br/>Vigila y atiende alertas"]):::person

    app["<b>App Móvil Estudiante</b><br/>[Contenedor: iOS/Android · proveedor · MODIFICAR]<br/>Cupos, reserva y estado.<br/>Consulta cada 5 s con ETag; envía Idempotency-Key"]:::mod

  subgraph AWS["☁ AWS · EEUU · Multi-AZ · Plataforma de Matrícula y Cupos (NUEVO)"]
      cdn["<b>Borde Web</b><br/>[Contenedor: CloudFront + AWS WAF + Shield Standard]<br/>TLS 1.2+, límite de tasa, anti-bots"]:::new
      apigw["<b>API de Matrícula</b><br/>[Contenedor: API Gateway HTTP API]<br/>Único punto de entrada REST /v1.<br/>Valida el JWT y limita el caudal"]:::new
      cognito["<b>Directorio de Estudiantes</b><br/>[Contenedor: Amazon Cognito User Pool]<br/>Login institucional. JWT con student_id"]:::new
      ident["<b>Identidad del Estudiante</b><br/>[Contenedor: Lambda + DynamoDB]<br/>ID maestro: DNI, código, correo,<br/>usuario LMS, cuenta financiera"]:::new
      cupos["<b>Servicio de Cupos y Reservas</b><br/>[Contenedor: Lambda Node.js 20]<br/>Consulta (lectura); reserva, libera<br/>y expira (escritura)"]:::new
      inventario[("<b>Inventario de Cupos y Reservas</b><br/>[Contenedor: DynamoDB on-demand + Streams]<br/>Fuente de verdad del cupo y de la reserva")]:::newdb
      cache[("<b>Caché de Cupos</b><br/>[Contenedor: ElastiCache Valkey Multi-AZ]<br/>Cupos con 5 s o menos de antigüedad")]:::newdb
      replica[("<b>Réplica de Lectura del Sistema Académico</b><br/>[Contenedor: AWS DMS + Aurora PostgreSQL]<br/>Catálogo, prerrequisitos, vacante y deuda")]:::newdb
      orq["<b>Orquestador de Matrícula</b><br/>[Contenedor: Step Functions Standard + Lambda]<br/>Saga reserva → pago → matrícula,<br/>con compensación (devolución)"]:::new
      pagosint["<b>Integración con Pagos Digitales</b><br/>[Contenedor: API Gateway mTLS + Lambda]<br/>Cliente de pagos y receptor de webhooks<br/>(valida firma, deduplica)"]:::new
      colasa>"<b>Cola de Inscripciones</b><br/>[Contenedor: SQS FIFO + DLQ]<br/>Absorbe picos; protege al SA"]:::newq
      adapsa["<b>Adaptador del Sistema Académico</b><br/>[Contenedor: Lambda en VPC]<br/>Llama a la API del Registro<br/>a ritmo controlado"]:::new
      concil["<b>Conciliación de Pagos</b><br/>[Contenedor: EventBridge Scheduler + Step Functions]<br/>Cada día compara pagos vs matrículas<br/>y dispara devoluciones"]:::new
      bus>"<b>Bus de Eventos</b><br/>[Contenedor: EventBridge + Schema Registry + Archive]<br/>Eventos de dominio versionados"]:::newq
      lmsint["<b>Integración LMS</b><br/>[Contenedor: SQS + Lambda]<br/>Altas y bajas con reintentos y DLQ"]:::new
      notif["<b>Notificaciones</b><br/>[Contenedor: Lambda + SES + SNS Mobile Push]<br/>Correo y push; reportes a Tesorería"]:::new
      traza[("<b>Trazabilidad de Transacciones</b><br/>[Contenedor: Lambda + DynamoDB + Firehose a S3]<br/>Línea de tiempo por ID de correlación")]:::newdb
      consola["<b>Consola de Operación</b><br/>[Contenedor: Managed Grafana + CloudWatch + X-Ray]<br/>Tableros y alertas de TODOS los contenedores"]:::new
  end

  app2["<b>App Móvil Estudiante</b><br/>[Contenedor · mismo de arriba]<br/>Recibe la notificación push"]:::mod
  subgraph AZ["☁ Microsoft Azure · EEUU · se mantiene"]
    pagos["<b>Pagos Digitales</b><br/>[Contenedor: API Management + Azure Functions + Azure SQL · MODIFICAR]<br/>Boleta, cobro, devolución y webhooks"]:::mod
  end

  subgraph ONP["🏢 On-premise · Centro de Datos Lima · se mantiene"]
    saapi["<b>API Registro Académico</b><br/>[Contenedor: .NET REST sobre IIS · NUEVO en I18]<br/>Matrícula idempotente por reservationId"]:::mod
    saout["<b>Publicador de Eventos</b><br/>[Contenedor: .NET Worker · NUEVO en I18]<br/>Lee la tabla Outbox y publica"]:::mod
    sadb[("<b>BD Académica</b><br/>[Contenedor: SQL Server con CDC]<br/>Secciones, cupos, matrículas, Outbox")]:::extdb
    findb[("<b>BD Financiera</b><br/>[Contenedor: SQL Server con CDC]<br/>Deuda y plan de pago")]:::extdb
  end

  subgraph SAAS["SaaS y otras nubes · se mantienen"]
    lms["<b>LMS</b><br/>[Contenedor: API REST SaaS]<br/>Aula virtual"]:::ext
    gcp["<b>Plataforma analítica</b><br/>[Contenedor: Pub/Sub + BigQuery en GCP]"]:::ext
    entra["<b>Microsoft Entra ID</b><br/>[Contenedor: SaaS]<br/>Identidad del personal"]:::ext
  end

  %% ① Consulta y reserva (R)
  estudiante -->|"R1 · Usa la app<br/>[iOS/Android]"| app
  app -->|"R2 · Inicia sesión<br/>[OIDC Auth Code + PKCE · HTTPS]"| cognito
  app -->|"R3 · GET cupos / POST reserva<br/>[HTTPS/JSON · Bearer JWT (firma validada con JWKS de Cognito)]"| cdn
  cdn -->|"R4 · Reenvía solicitudes limpias<br/>[HTTPS · origen protegido]"| apigw
  cognito -->|"Obtiene student_id al emitir el token<br/>[Lambda trigger]"| ident
  apigw -->|"R5 · Invoca la ruta<br/>[Lambda proxy · IAM]"| cupos
  cupos -->|"R6 · Lee cupos<br/>[RESP3 sobre TLS]"| cache
  cupos -->|"R7 · Valida prerrequisitos, vacante y deuda<br/>[SQL · TLS · solo lectura]"| replica
  cupos <-->|"R8 · Reserva o libera cupo<br/>[DynamoDB TransactWriteItems]"| inventario
  inventario -->|"R9 · Proyecta cambios de cupo<br/>[DynamoDB Streams → Lambda]"| cache
  cupos -->|"R10 · Inicia la saga de pago<br/>[Step Functions StartExecution]"| orq
  bus -->|"SeccionActualizada, MatriculaManualRegistrada<br/>[Regla EventBridge → SQS → Lambda]"| cupos
  sadb -.->|"CDC secciones, horarios, prerrequisitos<br/>[AWS DMS · VPN IPsec]"| replica
  findb -.->|"CDC deuda y plan de pago<br/>[AWS DMS · VPN IPsec]"| replica

  %% ③ Pago y matrícula (P)
  orq -->|"P1 · Crea boleta o pide devolución<br/>[Lambda invoke]"| pagosint
  pagosint -->|"P2 · POST /boletas · /reversas<br/>[HTTPS/JSON · OAuth 2.0 · Idempotency-Key]"| pagos
  estudiante2 -->|"P3 · Paga en el checkout<br/>[HTTPS]"| pagos
  pagos -->|"P4 · Webhook payment.confirmed / rejected / refunded<br/>[HTTPS · mTLS · firma HMAC-SHA256]"| pagosint
  pagosint -->|"P5 · Reanuda la saga<br/>[SendTaskSuccess / SendTaskFailure]"| orq
  orq -->|"P6 · Cambia el estado de la reserva<br/>[DynamoDB UpdateItem condicional]"| inventario
  orq -->|"P7 · Encola RegistrarMatricula<br/>[SQS SendMessage FIFO]"| colasa
  colasa -->|"P8 · Entrega con concurrencia limitada<br/>[Lambda event source mapping]"| adapsa
  adapsa -->|"P9 · POST /v1/matriculas<br/>[HTTPS · mTLS por VPN · Idempotency-Key]"| saapi
  saapi -->|"Escribe matrícula + Outbox<br/>[SQL local]"| sadb
  adapsa -->|"P10 · Informa el resultado<br/>[SendTaskSuccess / SendTaskFailure]"| orq
  orq -->|"P11 · Publica MatriculaConfirmada, MatriculaRechazada, PagoPorDevolver...<br/>[EventBridge PutEvents]"| bus
  concil -->|"Consulta pagos del día<br/>[HTTPS/JSON · OAuth 2.0]"| pagos
  concil -->|"Inicia devolución de pagos sin matrícula<br/>[StartExecution]"| orq

  %% ④ Eventos, notificaciones y operación (E)
  sadb -->|"Lee la tabla Outbox cada 1 s<br/>[SQL local]"| saout
  saout -->|"E1 · Publica SeccionCambiada, DocenteReasignado...<br/>[PutEvents · HTTPS por VPN + VPC endpoint]"| bus
  bus -->|"E2 · Matrícula y cambios de sección<br/>[Regla → SQS]"| lmsint
  lmsint -->|"E3 · Altas y bajas de alumnos y docentes<br/>[HTTPS/JSON · OAuth 2.0 · TLS 1.2+]"| lms
  bus -->|"E4 · Eventos de estado<br/>[Regla → Lambda]"| notif
  notif -->|"E5 · Push<br/>[SNS → APNs/FCM]"| app2
  notif -->|"E6 · Reporte y alertas<br/>[SES · correo]"| tesoreria
  bus -->|"E7 · Todos los eventos<br/>[API Destination → Pub/Sub HTTPS]"| gcp
  bus -->|"E8 · Todos los eventos<br/>[Regla → Lambda]"| traza
  consola -->|"E9 · Lee la línea de tiempo<br/>[HTTPS API · IAM]"| traza
  mesa -->|"E10 · Consulta la traza<br/>[HTTPS]"| consola
  ops <-->|"E11 · Revisa tableros / recibe alertas<br/>[HTTPS · SNS → Teams y correo]"| consola
  entra -->|"E13 · SSO del personal<br/>[SAML 2.0 · IAM Identity Center]"| consola
```


### 3.2 Catálogo de contenedores

| Contenedor | Tecnología (supuesto salvo indicación) | Responsabilidad | Dónde corre | Escala y objetivo |
|---|---|---|---|---|
| Borde Web | CloudFront, AWS WAF, Shield Standard | TLS 1.2+, filtro de bots, límite por IP (2,000 req/5 min) | AWS global | Absorbe el pico antes de la API |
| API de Matrícula | API Gateway HTTP API + autorizador JWT de Cognito | Único punto de entrada REST `/v1`; límite de caudal por usuario | AWS | Cuota subida a 10,000 req/s; ráfaga 5,000 |
| Directorio de Estudiantes | Amazon Cognito User Pool | Login con correo institucional (OIDC + PKCE); JWT con `student_id` | AWS | Hasta 42,000 usuarios |
| Identidad del Estudiante | Lambda + DynamoDB | ID maestro: DNI, código de alumno, correo, usuario LMS, cuenta financiera | AWS | Lecturas por clave, menos de 20 ms |
| Servicio de Cupos y Reservas | Lambda Node.js 20 | Consultar, reservar, cancelar, expirar, proyectar y sincronizar cupos | AWS | Concurrencia reservada por función (ver 5.2) |
| Inventario de Cupos y Reservas | DynamoDB on-demand, Streams, PITR | Fuente de verdad del cupo y del estado de cada reserva | AWS Multi-AZ | Pre-calentado antes de campaña |
| Caché de Cupos | ElastiCache for Valkey (Redis OSS), Multi-AZ, cifrada | Cupos con 5 s o menos de antigüedad | AWS Multi-AZ | 2 nodos `cache.r7g.large` (supuesto) |
| Réplica de Lectura del SA | AWS DMS (full load + CDC) y Aurora PostgreSQL 15 | Catálogo, prerrequisitos, vacante y deuda sin tocar el SA | AWS Multi-AZ | Lag objetivo menor a 5 s; lector con autoescalado (Aurora Serverless v2, 2 a 16 ACU) |
| Orquestador de Matrícula | Step Functions Standard + Lambda | Saga de pago y matrícula con compensación | AWS | Una ejecución por reserva (unos 220,000 en 3 semanas) |
| Integración con Pagos Digitales | API Gateway (dominio con mTLS) + Lambda | Cliente de la API de pagos y receptor de webhooks | AWS | Responde el webhook en menos de 3 s |
| Cola de Inscripciones | SQS FIFO + DLQ | Absorbe picos y limita la concurrencia hacia el SA | AWS | Un grupo por estudiante |
| Adaptador del Sistema Académico | Lambda en VPC | Llama a la API de matrícula del SA a ritmo controlado | AWS | Concurrencia reservada 20 |
| Conciliación de Pagos | EventBridge Scheduler + Step Functions + Lambda | Compara pagos y matrículas cada día; inicia devoluciones | AWS | Una ejecución diaria |
| Bus de Eventos | Amazon EventBridge (bus personalizado, Schema Registry, Archive) | Eventos de dominio versionados | AWS | Archivo 90 días con reproducción |
| Integración LMS | SQS + Lambda | Altas, bajas y cambios en el LMS con reintentos | AWS | Alta en 5 min o menos |
| Notificaciones | Lambda + SES + SNS Mobile Push | Correo y push al estudiante; reportes a Tesorería | AWS | Sin estado |
| Trazabilidad de Transacciones | Lambda + DynamoDB + Firehose a S3 | Línea de tiempo por ID de correlación | AWS | TTL 90 días en caliente |
| Consola de Operación | Amazon Managed Grafana + CloudWatch + X-Ray | Tableros, alarmas y trazas distribuidas | AWS | SSO con Entra ID |
| API Registro Académico (NUEVO en I18) | .NET sobre IIS | Matrícula idempotente por `reservationId` | On-premise Lima | Ver 4.5 |
| Publicador de Eventos (NUEVO en I18) | .NET Worker | Publica la tabla Outbox al bus | On-premise Lima | 1 s de latencia de sondeo |
| Pagos Digitales (MODIFICAR) | API Management + Azure Functions + Azure SQL | Boletas, cobros, devoluciones, webhooks | Azure | Sin cambios de plataforma |

**Red y seguridad transversales (supuesto)**
- **VPC** con subredes privadas en 3 zonas de disponibilidad. Solo el Adaptador del SA, el Cliente de Pagos y los Lambda que consultan Aurora van dentro de la VPC. Los demás Lambda corren fuera para evitar cold starts de red.
- **Endpoints de VPC** para DynamoDB y S3 (gateway) y para SQS, EventBridge, Secrets Manager, KMS, Step Functions y STS (interface). Sin NAT para el tráfico de negocio.
- **Lima ↔ AWS:** Site-to-Site VPN IPsec con 2 túneles y BGP (ya existe el enlace de las consultas académicas). Direct Connect queda como mejora si el volumen lo justifica.
- **Cifrado:** TLS 1.2+ en todo el tráfico; KMS (llaves administradas por el cliente) para DynamoDB, Aurora, SQS, S3 y ElastiCache. Secretos en Secrets Manager con rotación.
- **IAM:** un rol por función con mínimo privilegio. Sin credenciales fijas en código.
- **Datos personales:** los registros de log guardan `studentId` y `reservationId`, nunca DNI ni correo. El DNI solo viaja en la creación de la boleta hacia Pagos Digitales.
- **Cuentas AWS:** `nexo-prod`, `nexo-nonprod`, `nexo-security` (CloudTrail y logs centralizados) y `nexo-network` (VPN). Infraestructura como código con AWS CDK (TypeScript), coherente con el stack Node.js existente.

---

## 4. Nivel 3 · Componentes

**Para quién:** desarrolladores y QA. Un *componente* es una función, módulo o estado dentro de un contenedor. Un único diagrama muestra cómo se conectan los componentes de la ruta crítica (reserva → pago → matrícula). Cada recuadro con borde es un contenedor del Nivel 2; los contenedores de apoyo (Integración LMS, Identidad, Conciliación, Notificaciones, Trazabilidad y Consola) aparecen como una sola caja con sus componentes listados dentro y se describen en las secciones 4.6 y 4.7. Las flechas llevan prefijo: **R** = consulta y reserva, **S** (sin letra) = estados de la saga, **W** = webhooks y cliente de Pagos Digitales, **A** = Sistema Académico y réplica, **E** = eventos hacia los contenedores de apoyo. Los colores: verde claro = componente nuevo en AWS; ámbar claro = componente nuevo en el Sistema Académico on-premise.

### 4.0 Diagrama de componentes (vista única)

```mermaid
%%{init: {"theme":"base","layout":"elk","elk":{"mergeEdges":false,"cycleBreakingStrategy":"GREEDY","nodePlacementStrategy":"NETWORK_SIMPLEX","hierarchyHandling":"INCLUDE_CHILDREN"},"flowchart":{"curve":"basis","nodeSpacing":55,"rankSpacing":80,"htmlLabels":true},"themeVariables":{"fontFamily":"Arial","fontSize":"14px","edgeLabelBackground":"#FFFFFF","lineColor":"#334155","clusterBkg":"#F8FAFC","clusterBorder":"#64748B"}}}%%
flowchart LR
  classDef person fill:#1E293B,stroke:#0F172A,color:#fff
  classDef new fill:#10B981,stroke:#047857,color:#000,stroke-width:2px
  classDef newdb fill:#A7F3D0,stroke:#047857,color:#000,stroke-width:2px
  classDef newq fill:#6EE7B7,stroke:#047857,color:#000,stroke-width:2px
  classDef mod fill:#FBBF24,stroke:#B45309,color:#000,stroke-width:2px
  classDef ext fill:#CBD5E1,stroke:#64748B,color:#000
  classDef extdb fill:#E2E8F0,stroke:#64748B,color:#000
  classDef comp fill:#D1FAE5,stroke:#047857,color:#000,stroke-width:2px
  classDef compq fill:#A7F3D0,stroke:#047857,color:#000,stroke-width:2px
  classDef compdb fill:#A7F3D0,stroke:#047857,color:#000,stroke-width:2px
  classDef comp2 fill:#FDE68A,stroke:#B45309,color:#000,stroke-width:2px
  app["<b>App Móvil Estudiante</b><br/>[Contenedor: iOS/Android]"]:::mod
  apigw["<b>API de Matrícula</b><br/>[Contenedor: API Gateway HTTP API]<br/>Valida el JWT y limita el caudal"]:::new
  sched>"<b>EventBridge Scheduler</b><br/>[Servicio AWS]<br/>at(+15 min) por reserva · rate(1 minute)"]:::newq
  inv[("<b>Inventario de Cupos y Reservas</b><br/>[Contenedor: DynamoDB nexo-inventario]<br/>GSI1 estudiante · GSI2 vencimiento · GSI3 boleta · GSI4 confirmadas · Streams")]:::newdb
  idem[("<b>Tabla de Idempotencia</b><br/>[Contenedor: DynamoDB nexo-idempotencia]<br/>PK = clave · TTL")]:::newdb
  cache[("<b>Caché de Cupos</b><br/>[Contenedor: ElastiCache Valkey]<br/>hash cupos:term:section")]:::newdb
  replica[("<b>Réplica de Lectura del SA</b><br/>[Contenedor: Aurora PostgreSQL]<br/>esquemas catalogo y estudiante")]:::newdb
  bus>"<b>Bus de Eventos</b><br/>[Contenedor: EventBridge]"]:::newq
  pagos["<b>Pagos Digitales</b><br/>[Contenedor en Azure · MODIFICAR]<br/>Boletas, cobros, devoluciones, webhooks"]:::mod
  dms["<b>Réplica por CDC</b><br/>[Servicio AWS: DMS full load + CDC]<br/>Lag menor a 5 s"]:::new
  sadb[("<b>BD Académica</b><br/>[On-premise · SQL Server con CDC]<br/>Matrícula, Cupos, Outbox, Idempotencia")]:::extdb
  findb[("<b>BD Financiera</b><br/>[On-premise · SQL Server con CDC]<br/>Deuda y plan de pago")]:::extdb
  lmsint["<b>Integración LMS</b><br/>[Contenedor: SQS + Lambda]<br/>Procesador de Eventos, Mapeador de IDs,<br/>Cliente LMS y Reprocesador de DLQ"]:::new
  ident["<b>Identidad del Estudiante</b><br/>[Contenedor: Lambda + DynamoDB]<br/>Disparador pre-token (student_id),<br/>Resolutor de ID maestro, Vinculador"]:::new
  concil["<b>Conciliación de Pagos</b><br/>[Contenedor: Scheduler + Step Functions + Lambda]<br/>Extractores, Comparador, Generador de Reporte<br/>y Disparador de Devoluciones (diario 23:30 Lima)"]:::new
  notif["<b>Notificaciones</b><br/>[Contenedor: Lambda + SES + SNS]<br/>Correo, push y reporte a Tesorería"]:::new
  traza["<b>Trazabilidad de Transacciones</b><br/>[Contenedor: Lambda + DynamoDB + Firehose a S3]<br/>Registrador, Archivador, API de Consulta"]:::new
  consola["<b>Consola de Operación</b><br/>[Contenedor: Managed Grafana + CloudWatch + X-Ray]<br/>Tableros, Alarmas, Trazas distribuidas de TODOS los contenedores"]:::new
  lms["<b>LMS</b><br/>[SaaS · sin cambios]"]:::ext

  subgraph SVC["Contenedor: Servicio de Cupos y Reservas · Lambda Node.js 20"]
    listsec["<b>Consulta de Secciones</b><br/>[Lambda listSections]<br/>GET /v1/terms/{t}/courses/{c}/sections<br/>ETag · max-age=2"]:::comp
    getres["<b>Estado de Reserva</b><br/>[Lambda getReservation]<br/>GET /v1/reservations/{id}"]:::comp
    create["<b>Reservador</b><br/>[Lambda createReservation]<br/>POST /v1/reservations (máx. 6 secciones)<br/>Idempotente · transacción atómica"]:::comp
    cancel["<b>Cancelador</b><br/>[Lambda cancelReservation]<br/>DELETE /v1/reservations/{id}"]:::comp
    gate["<b>Interruptor de Reservas</b><br/>[Módulo + AWS AppConfig]<br/>Bandera reservasHabilitadas (caché 10 s).<br/>Apagada: 503 sin tocar el inventario"]:::comp
    elig["<b>Validador de Elegibilidad</b><br/>[Módulo]<br/>Vacante, deuda, prerrequisitos, cruce"]:::comp
    expire["<b>Expirador</b><br/>[Lambda expireReservation]<br/>Reservada → Liberada, +1 cupo"]:::comp
    sweep["<b>Barredor de Reservas</b><br/>[Lambda sweepExpired]<br/>Cada minuto, consulta GSI2"]:::comp
    proj["<b>Proyector de Cupos</b><br/>[Lambda projectInventory]<br/>Stream → caché (lote 100, 1 s)"]:::comp
    syncc["<b>Sincronizador de Capacidad</b><br/>[Lambda syncCapacity]<br/>SeccionActualizada, MatriculaManualRegistrada"]:::comp
    seed["<b>Cargador Inicial de Cupos</b><br/>[Lambda seedInventory]<br/>Manual, antes de la campaña"]:::comp
  end

  subgraph ORQ["Contenedor: Orquestador de Matrícula · Step Functions · máquina MatriculaSaga (una ejecución por reserva)"]
    s1["<b>1 · CrearBoleta</b><br/>[Task Lambda]<br/>Guarda boletaId y checkoutUrl.<br/>Retry 3 veces, backoff x2"]:::comp
    s2["<b>2 · EsperarPago</b><br/>[Task waitForTaskToken]<br/>Token en RES#id.taskToken.<br/>TimeoutSeconds = 960"]:::comp
    s3{"<b>3 · ¿Resultado del pago?</b><br/>[Choice]<br/>rejected: NotificarRechazo y espera otra vez"}:::comp
    s5["<b>5 · MarcarPagada</b><br/>[Task Lambda]<br/>Reservada → Pagada (condicional)"]:::comp
    s6["<b>6 · EncolarMatricula</b><br/>[Task SQS waitForTaskToken]<br/>GroupId = studentId · DedupId = reservationId<br/>TimeoutSeconds = 1800"]:::comp
    s7{"<b>7 · ¿Resultado de la matrícula?</b><br/>[Choice]"}:::comp
    s8["<b>8 · ConfirmarMatricula</b><br/>[Task Lambda]<br/>Pagada → Confirmada.<br/>Publica MatriculaConfirmada"]:::comp
    s9["<b>9 · CompensarYDevolver</b><br/>[Task Lambda]<br/>Verifica en el SA, → PorDevolver, libera cupos,<br/>pide devolución, publica MatriculaRechazada"]:::comp
    s10["<b>10 · ExpirarReserva</b><br/>[Task Lambda]<br/>Reservada → Liberada, +1 cupo.<br/>Publica ReservaExpirada"]:::comp
  end

  subgraph PI["Contenedor: Integración con Pagos Digitales · API Gateway mTLS + Lambda"]
    cli["<b>Cliente de Pagos</b><br/>[Módulo + Lambda]<br/>OAuth 2.0 en caché, timeout 8 s,<br/>3 reintentos, Idempotency-Key"]:::comp
    rcv["<b>Receptor de Webhooks</b><br/>[Lambda paymentWebhook]<br/>POST /webhooks/pagos · 200 en menos de 3 s"]:::comp
    sig["<b>Validador de Firma</b><br/>[Módulo]<br/>HMAC-SHA256, tolerancia 5 min"]:::comp
    dedup["<b>Deduplicador</b><br/>[Módulo]<br/>PutItem condicional EVT#eventId"]:::comp
    corr["<b>Correlador de Pago</b><br/>[Módulo]<br/>Reserva por boletaId (GSI3); compara monto"]:::comp
    disp["<b>Despachador</b><br/>[Módulo]<br/>Reservada: reanuda la saga.<br/>Otro caso: devolución + PagoSinReserva"]:::comp
  end

  subgraph AQ["Contenedores: Cola de Inscripciones + Adaptador del Sistema Académico · AWS"]
    q>"<b>Cola de Inscripciones</b><br/>[SQS FIFO matriculas.fifo]<br/>Visibilidad 60 s · maxReceive 5"]:::compq
    dlq>"<b>Cola de Errores</b><br/>[SQS FIFO DLQ]<br/>Alarma con 1 o más mensajes"]:::compq
    cons["<b>Consumidor de Cola</b><br/>[Lambda registerEnrollment en VPC]<br/>1 mensaje por invocación · concurrencia 20"]:::comp
    apic["<b>Cliente API Registro</b><br/>[Módulo HTTP mTLS]<br/>Timeout 10 s · backoff · circuito 50% / 1 min"]:::comp
    chk["<b>Verificador de Estado</b><br/>[Módulo]<br/>GET ?reservationId= antes de dar fallo"]:::comp
    rep["<b>Reportero de Resultado</b><br/>[Módulo]<br/>SendTaskSuccess / SendTaskFailure"]:::comp
  end

  subgraph SAAPI["ON-PREMISE Lima · Contenedor: API Registro Académico · .NET sobre IIS · NUEVO en I18"]
    ctl["<b>Controlador de Matrículas</b><br/>[ASP.NET Core]<br/>POST y GET /v1/matriculas · mTLS"]:::comp2
    rules["<b>Reglas de Matrícula</b><br/>[Servicio .NET]<br/>Cupo, prerrequisitos, deuda, cruce"]:::comp2
    idm["<b>Idempotencia</b><br/>[Repositorio SQL]<br/>Tabla Idempotencia(reservationId)"]:::comp2
    wr["<b>Escritor de Matrícula</b><br/>[Servicio .NET]<br/>1 transacción: matrícula + cupo + Outbox"]:::comp2
  end
  subgraph SAPUB["ON-PREMISE Lima · Contenedor: Publicador de Eventos · .NET Worker · NUEVO en I18"]
    ob["<b>Lector de Outbox</b><br/>[Worker .NET]<br/>Cada 1 s, READPAST"]:::comp2
    pub["<b>Publicador</b><br/>[AWS SDK]<br/>PutEvents lote de 10, reintentos"]:::comp2
  end

  %% R · consulta y reserva
  app -->|"R1 · GET secciones cada 5 s · POST/GET/DELETE reservas<br/>[HTTPS/JSON · Bearer JWT · Idempotency-Key]"| apigw
  apigw -->|"R2 · GET secciones<br/>[Lambda proxy]"| listsec
  apigw -->|"R3 · POST reserva<br/>[Lambda proxy]"| create
  apigw -->|"GET reserva<br/>[Lambda proxy]"| getres
  apigw -->|"DELETE reserva<br/>[Lambda proxy]"| cancel
  listsec -->|"Lee cupos<br/>[RESP3 · HGETALL]"| cache
  create -->|"R4 · Registra la clave<br/>[PutItem condicional]"| idem
  create -->|"R5 · ¿Habilitado?<br/>[llamada local]"| gate
  create -->|"R6 · Valida reglas<br/>[llamada local]"| elig
  elig -->|"Estado académico y deuda<br/>[SQL · solo lectura]"| replica
  create <-->|"R7 · Descuenta cupos y crea la reserva<br/>[TransactWriteItems]"| inv
  create -->|"R8 · Schedule at(+15 min)<br/>[CreateSchedule]"| sched
  create -->|"R9 · Inicia la saga (name = reservationId)<br/>[StartExecution]"| s1
  sched -->|"+15 min por reserva<br/>[Lambda invoke]"| expire
  sched -->|"Cada minuto<br/>[Lambda invoke]"| sweep
  sweep -->|"Por cada vencida<br/>[invoke asíncrono]"| expire
  inv -->|"Cambios de cupo<br/>[DynamoDB Streams]"| proj
  proj -->|"HSET available, capacity, ts<br/>[RESP3 · TLS]"| cache
  busc>"<b>Bus de Eventos</b><br/>[Mismo contenedor EventBridge]<br/>Reglas de entrega hacia el Servicio de Cupos"]:::newq
  busc -->|"SeccionActualizada · MatriculaManualRegistrada<br/>[Regla → SQS → Lambda]"| syncc

  SVC -->|"Resto de funciones: GetItem, TransactWriteItems condicional, Query GSI2, PutItem<br/>[DynamoDB · ver tablas 4.1 y 4.2]"| inv
  SVC -->|"Horarios, elegibilidad y carga inicial<br/>[SQL · TLS · solo lectura]"| replica

  %% S · saga
  s1 -->|"Crea boleta<br/>[Lambda invoke]"| cli
  s1 --> s2
  s2 -->|"Token recibido"| s3
  s2 -.->|"Timeout 960 s"| s10
  s1 -.->|"Pagos no responde tras 3 reintentos"| s10
  s3 -->|"confirmed"| s5
  s5 --> s6
  s5 -.->|"Reserva ya Liberada (pago tardío)"| s9
  s6 -->|"S1 · Encola RegistrarMatricula + taskToken<br/>[SQS SendMessage FIFO]"| q
  s6 -->|"Token recibido"| s7
  s7 -->|"ok"| s8
  s7 -->|"rechazada o reintentos agotados"| s9
  s5 -->|"Cada transición<br/>[UpdateItem condicional]"| inv
  s8 -->|"Publica MatriculaConfirmada<br/>[PutEvents]"| bus
  s9 -->|"Pide devolución<br/>[Lambda invoke]"| cli
  s9 -->|"Publica MatriculaRechazada, PagoPorDevolver<br/>[PutEvents]"| bus
  s10 -->|"Publica ReservaExpirada<br/>[PutEvents]"| bus

  %% W · pagos
  cli -->|"W1 · POST /v1/boletas · POST /v1/pagos/{id}/reversas<br/>[HTTPS/JSON · OAuth 2.0 · Idempotency-Key]"| pagos
  pagos -->|"W2 · Webhook payment.confirmed / rejected / refunded<br/>[HTTPS · mTLS · X-Signature · X-Event-Id]"| rcv
  rcv -->|"W3 · Verifica firma<br/>[llamada local]"| sig
  rcv -->|"W4 · Descarta repetidos<br/>[llamada local]"| dedup
  dedup -->|"PutItem condicional<br/>[DynamoDB]"| idem
  rcv -->|"W5 · Ubica la reserva<br/>[llamada local]"| corr
  corr -->|"Query GSI3<br/>[DynamoDB]"| inv
  rcv -->|"W6 · Decide<br/>[llamada local]"| disp
  disp -.->|"Reanuda con el token guardado<br/>[SendTaskSuccess]"| s2
  disp -->|"Pide devolución si corresponde<br/>[llamada local]"| cli
  disp -->|"PagoSinReserva · PagoDuplicado<br/>[PutEvents]"| bus

  %% A · Sistema Académico
  q -->|"A1 · Entrega el mensaje<br/>[event source mapping]"| cons
  q -.->|"Tras 5 fallos<br/>[redrive]"| dlq
  cons -->|"A2 · Llama a la API<br/>[llamada local]"| apic
  apic -->|"A3 · POST /v1/matriculas · Idempotency-Key = reservationId<br/>[HTTPS TLS 1.2+ · mTLS · por VPN IPsec]"| ctl
  ctl -->|"A4 · Valida reglas<br/>[llamada local]"| rules
  ctl -->|"A5 · Revisa y guarda la clave<br/>[llamada local]"| idm
  ctl -->|"A6 · Registra la matrícula<br/>[llamada local]"| wr
  wr -->|"1 transacción<br/>[SQL Server]"| sadb
  idm -->|"Lee y escribe<br/>[SQL Server]"| sadb
  rules -->|"Lee reglas y cupo<br/>[SQL Server]"| sadb
  cons -->|"En error técnico<br/>[llamada local]"| chk
  chk -->|"GET ?reservationId=<br/>[HTTPS · mTLS · VPN]"| ctl
  cons -->|"A7 · Informa<br/>[llamada local]"| rep
  rep -.->|"A8 · ok / rechazada / error técnico<br/>[SendTaskSuccess / Failure]"| s7
  sadb -->|"A9 · Eventos pendientes<br/>[SQL local]"| ob
  ob --> pub
  pub -->|"A10 · PutEvents MatriculaManualRegistrada, SeccionActualizada...<br/>[HTTPS · VPC endpoint · VPN]"| bus
  sadb -.->|"A11 · CDC secciones, prerrequisitos, estudiante<br/>[SQL Server CDC → DMS · VPN]"| dms
  findb -.->|"A12 · CDC deuda y plan de pago<br/>[SQL Server CDC → DMS · VPN]"| dms
  dms -->|"Aplica cambios<br/>[PostgreSQL · TLS]"| replica

  %% E · contenedores de apoyo (se detallan en el Anexo)
  bus -->|"E1 · MatriculaConfirmada, SeccionCambiada, DocenteReasignado<br/>[Regla → SQS]"| lmsint
  lmsint -->|"Altas y bajas<br/>[HTTPS/JSON · OAuth 2.0 · TLS 1.2+]"| lms
  lmsint -->|"Resuelve ID del LMS<br/>[HTTPS · IAM SigV4]"| ident
  bus -->|"E2 · Eventos de estado<br/>[Regla → Lambda]"| notif
  bus -->|"E3 · Todos los eventos<br/>[Regla → Lambda]"| traza
  concil -->|"Inicia devolución de pagos sin matrícula<br/>[StartExecution]"| s9
  concil -->|"Pagos del día<br/>[HTTPS/JSON · OAuth 2.0]"| pagos
  concil -->|"Reservas Confirmadas (GSI4)<br/>[DynamoDB Query]"| inv
  concil -->|"Reporte diario<br/>[Lambda invoke]"| notif
  consola -->|"Lee la línea de tiempo<br/>[HTTPS · IAM]"| traza
```



### 4.1 Servicio de Cupos y Reservas · consulta y reserva


**API pública (contrato con la app)**

Todas las llamadas llevan `Authorization: Bearer <JWT de Cognito>`. El claim `student_id` identifica al estudiante. `X-Correlation-Id` es opcional; si falta, la API lo genera.

| Método y ruta | Cuerpo / cabeceras | Respuestas |
|---|---|---|
| `GET /v1/terms/{termId}/courses/{courseId}/sections` | `If-None-Match` opcional | `200` lista `[{sectionId, schedule, modality, capacity, remaining, asOf}]` con `ETag` y `Cache-Control: max-age=2` · `304` sin cambios |
| `POST /v1/reservations` | Cabecera `Idempotency-Key` (UUID, obligatoria). Cuerpo `{termId, sectionIds[1..6]}` | `201 {reservationId, state:"Reservada", expiresAt, checkoutUrl:null}` · `200` si la clave se repite (mismo resultado) · `403 NO_ELEGIBLE {code}` con `PREREQUISITO_NO_CUMPLIDO`, `DEUDA_VENCIDA`, `SIN_VACANTE` o `CRUCE_HORARIO` · `409 SECCION_SIN_CUPOS {sectionId}` · `409 RESERVA_ACTIVA_EXISTENTE` · `422 MAX_SECCIONES` · `429` con `Retry-After` · `503` si el interruptor está apagado |
| `GET /v1/reservations/{reservationId}` | — | `200 {state, expiresAt, checkoutUrl, boletaId, matriculaId?}`. `checkoutUrl` aparece entre 1 y 2 s después de crear la reserva; la app consulta cada 1 s hasta tenerlo |
| `DELETE /v1/reservations/{reservationId}` | — | `204` si estaba `Reservada` · `409` en otro estado |

**Reglas de negocio de la reserva**
1. Un estudiante tiene **una sola reserva activa por periodo** (ítem `LOCK#term#studentId`).
2. Máximo 6 secciones por reserva (límite de la transacción: secciones + reserva + lock, 8 ítems).
3. Se rechaza un curso repetido, un cruce de horario, una deuda vencida, un prerrequisito sin aprobar o un estudiante sin vacante aceptada.
4. El Sistema Académico **vuelve a validar** todas las reglas al registrar la matrícula. Si discrepa, la matrícula se rechaza y el pago se devuelve (D3).

**Modelo de datos · tabla `nexo-inventario` (DynamoDB, on-demand, un solo diseño de tabla)**

| Ítem | PK | SK | Atributos principales |
|---|---|---|---|
| Sección | `SEC#{termId}#{sectionId}` | `META` | `courseId`, `capacity`, `reserved`, `confirmed`, `available`, `version`, `schedule`, `modality`, `updatedAt` |
| Reserva | `RES#{reservationId}` | `META` | `studentId`, `termId`, `sectionIds[]`, `state`, `expiresAt`, `expiresAtEpoch`, `boletaId`, `checkoutUrl`, `paymentId`, `amount`, `taskToken`, `correlationId`, `createdAt`, `version` |
| Bloqueo por estudiante | `LOCK#{termId}#{studentId}` | `META` | `reservationId`, `ttl` (vencimiento + 1 h, como seguro) |

| Índice | Clave | Para qué |
|---|---|---|
| GSI1 | `STU#{studentId}#{termId}` / `RES#{createdAt}` | Reservas de un estudiante |
| GSI2 (disperso) | `ACTIVE#{0..9}` / `expiresAt` | Reservas `Reservada` por vencer (la clave se borra al salir de ese estado) |
| GSI3 | `BOL#{boletaId}` | Ubicar la reserva desde el webhook de pago |
| GSI4 (disperso) | `CONF#{yyyy-MM-dd}` / `{confirmedAt}#{reservationId}` | Reservas `Confirmada` del día (conciliación) |

**Transacción de reserva (`TransactWriteItems`, todo o nada)**
1. Por cada sección: `UpdateItem` con `SET available = available - 1, reserved = reserved + 1, version = version + 1` y condición `available >= 1`.
2. `Put` de `RES#id` con condición `attribute_not_exists(PK)`.
3. `Put` de `LOCK#term#studentId` con condición `attribute_not_exists(PK)`.

Si una condición falla, no se descuenta nada. Sección popular: si se esperan más de 300 intentos por segundo sobre una misma sección, se activa el modo **contador por fragmentos** (`SEC#...#SHARD#0..3`, supuesto) para repartir las escrituras. Antes de la transacción, el Reservador consulta la caché y responde `409 SECCION_SIN_CUPOS` sin gastar escritura cuando el cupo es 0.

**Estados de la reserva**

| Estado | Significa | Transiciones permitidas (condicionales por `state` y `version`) |
|---|---|---|
| `Reservada` | Cupo apartado, esperando pago (15 min) | → `Pagada`, → `Liberada` |
| `Pagada` | Pago confirmado, matrícula en proceso | → `Confirmada`, → `PorDevolver` |
| `Confirmada` | Matrícula registrada en el SA (final) | — |
| `Liberada` | Venció o se canceló; cupos devueltos (final) | → `PorDevolver` solo si llega un pago tardío |
| `PorDevolver` | Hay un pago que devolver | → `Devuelta` |
| `Devuelta` | Devolución completada (final) | — |

Los nombres `Reservada`, `Liberada`, `Confirmada` y `PorDevolver` son los de los criterios de aceptación. `Pagada` y `Devuelta` son estados internos agregados.

### 4.2 Servicio de Cupos y Reservas · expiración, proyección y sincronización


**Detalles de implementación**

| Componente | Disparador | Regla clave |
|---|---|---|
| Expirador | Schedule único `at(+15 min)` por reserva, creado al reservar | `TransactWriteItems`: `Reservada → Liberada`, `available +1`, `reserved -1`, borra `LOCK` y la clave de GSI2. Si el estado ya cambió, la condición falla y no hace nada (idempotente) |
| Barredor de Reservas | `rate(1 minute)` | Consulta GSI2 con `expiresAt < ahora` en los 10 fragmentos y reinvoca al Expirador. Garantiza que ninguna reserva quede colgada si falló el schedule |
| Proyector de Cupos | DynamoDB Streams (lote 100, ventana 1 s, reintentos con bisección) | Escribe `HSET cupos:{term}:{section} available capacity version ts` **solo si** `version` es mayor que la guardada (script Lua). Así un reintento viejo no pisa un dato nuevo |
| Sincronizador de Capacidad | Regla del bus → SQS → Lambda | `SeccionActualizada`: ajusta `capacity` y recalcula `available = capacity - reserved - confirmed`. `MatriculaManualRegistrada`: suma 1 a `confirmed` y resta 1 a `available` (matrícula hecha directo por Registros en el SA) |
| Cargador Inicial de Cupos | Manual, una semana antes de la campaña | Crea los ítems de sección desde la réplica con `PutItem` condicional (no pisa los existentes) y deja la caché poblada |

**Caché de Cupos:** hash `cupos:{termId}:{sectionId}`. Si la clave no existe, el Servicio lee DynamoDB y la rellena. Si ElastiCache cae, la consulta degrada a lecturas por lote en DynamoDB (más lento, sigue funcionando).

### 4.3 Orquestador de Matrícula (máquina de estados `MatriculaSaga`)


**Reglas de la saga**

| Estado | Entrada | Salida / manejo de errores |
|---|---|---|
| 1 CrearBoleta | `reservationId`, `studentId`, `termId`, `sectionIds`, `amount`, `correlationId` | Guarda `boletaId` y `checkoutUrl` en la reserva. `Retry`: 3 veces, intervalo 2 s, factor 2. Si falla: `Catch` → ExpirarReserva y aviso «Inténtalo de nuevo» |
| 2 EsperarPago | Token de la tarea guardado en `RES#id.taskToken` | `TimeoutSeconds = 960`. Al vencer: ExpirarReserva |
| 3 Resultado del pago | `payment.confirmed` o `payment.rejected` | `rejected`: NotificarRechazo y vuelve a esperar con token nuevo. La reserva sigue viva hasta vencer (criterio I6-RF1, pago rechazado) |
| 5 MarcarPagada | — | `Reservada → Pagada` condicional. Si la reserva ya estaba `Liberada` (carrera entre pago y vencimiento): CompensarYDevolver |
| 6 EncolarMatricula | Mensaje FIFO con `taskToken` | `MessageGroupId = studentId`, `MessageDeduplicationId = reservationId`. `TimeoutSeconds = 1800`. Mientras espera, la app muestra «Pago recibido, matriculando…» |
| 7 Resultado de la matrícula | `ok`, `rechazada` o error técnico | `ok`: ConfirmarMatricula. `rechazada` o error técnico tras 5 intentos: CompensarYDevolver |
| 8 ConfirmarMatricula | — | `Pagada → Confirmada`, `reserved -1`, `confirmed +1`, publica `MatriculaConfirmada` |
| 9 CompensarYDevolver | — | Primero verifica en el SA (`GET ?reservationId`) que **no** haya matrícula. Luego `→ PorDevolver`, devuelve cupos, pide la devolución y publica `MatriculaRechazada` y `PagoPorDevolver` |
| 10 ExpirarReserva | — | `Reservada → Liberada`, devuelve cupos, publica `ReservaExpirada` |

### 4.4 Integración con Pagos Digitales


**Contrato con Pagos Digitales (supuesto: se acuerda con el equipo de Azure como parte de I6)**

*AWS → Pagos Digitales* (`OAuth 2.0 client credentials`, `TLS 1.2+`, cabecera `Idempotency-Key`)

| Llamada | Cuerpo | Respuesta |
|---|---|---|
| `POST /payments/v1/boletas` | `{reservationId, studentCode, studentDni, amount, currency, description, expiresAt}` (la clave de idempotencia es el `reservationId`) | `201 {boletaId, checkoutUrl}` · `200` igual si se repite |
| `POST /payments/v1/pagos/{paymentId}/reversas` | `{reservationId, reason}` | `202 {refundId}` · `200` si se repite |
| `GET /payments/v1/pagos?fecha=YYYY-MM-DD&estado=confirmed&page=` | — | Lista paginada (la usa la conciliación) |

*Pagos Digitales → AWS* (`POST https://pagos-webhooks.<dominio>/webhooks/pagos`, dominio con **mTLS**; el certificado de cliente lo emite una CA privada y su cadena vive en un truststore de S3)

| Cabecera | Contenido |
|---|---|
| `X-Event-Id` | UUID único del evento (clave de deduplicación) |
| `X-Signature` | `t=<epoch>,v1=<hex(HMAC-SHA256(secreto, t + "." + cuerpo))>`. Se rechaza si `t` difiere más de 5 min |

Cuerpo: `{eventId, type, boletaId, paymentId, amount, currency, reservationId, occurredAt}` con `type` en `payment.confirmed`, `payment.rejected`, `payment.refunded`, `payment.duplicate`.

**Reglas del receptor**
1. Firma inválida o evento viejo → `401`, sin efecto, métrica `WebhookFirmaInvalida`.
2. Evento ya visto (`PutItem` condicional en `nexo-idempotencia`, TTL 7 días) → `200` sin procesar.
3. Se ubica la reserva por GSI3 (`BOL#boletaId`) y se compara monto y estudiante. Si no coincide → `PagoSinReserva` y devolución.
4. `payment.confirmed` con reserva `Reservada` → `SendTaskSuccess` con el token guardado.
5. `payment.confirmed` con reserva `Liberada` o ya pagada (pago repetido) → `PorDevolver`, devolución idempotente y evento `PagoSinReserva` o `PagoDuplicado`.
6. `payment.refunded` → `PorDevolver → Devuelta` y evento `PagoDevuelto`.
7. Se responde `200` en menos de 3 s; todo trabajo pesado va por la saga.

### 4.5 Integración con el Sistema Académico (cola, adaptador, API y Outbox on-premise, réplica por CDC)


**Contrato de la API Registro Académico (NUEVA en I18, on-premise)**

`POST https://sa-api.<dominio-interno>/api/registro-academico/v1/matriculas` con certificado de cliente (mTLS), `Idempotency-Key = reservationId` y `X-Correlation-Id`.

| Elemento | Detalle |
|---|---|
| Cuerpo | `{reservationId, studentCode, termId, sections:[sectionId], payment:{paymentId, amount, paidAt}}` |
| `201` | `{matriculaId, status:"Confirmada"}` |
| `200` | Mismo resultado guardado, cuando el `reservationId` ya se procesó |
| `409` | `{code}` con `SIN_CUPO`, `PRERREQUISITO`, `DEUDA`, `YA_MATRICULADO`. Es un **rechazo de negocio** → se devuelve el pago |
| `5xx` o timeout | Error técnico → reintento. El mensaje vuelve a la cola hasta 5 veces; luego va a la DLQ y la saga lo trata como fallo (después de verificar el estado) |
| `GET ...?reservationId=` | `200 {matriculaId, status}` o `404`. Lo usa el Verificador de Estado |

**Reglas de implementación**
- La transacción única del Escritor de Matrícula inserta la matrícula, descuenta el cupo del SA e inserta la fila en `OutboxEvent`. Si algo falla, nada queda a medias.
- La tabla `Idempotencia(reservationId, resultJson, createdAt)` evita doble matrícula aunque el mensaje llegue dos veces.
- El Lector de Outbox usa `SELECT TOP 100 ... WITH (READPAST, UPDLOCK)` cada 1 s y marca `publishedAt` tras el `PutEvents`. Entrega **al menos una vez**; los consumidores deduplican por `id` del evento.
- Límite de ritmo hacia Lima: concurrencia reservada 20 y un mensaje por invocación (supuesto: unas 40 matrículas por segundo con 500 ms de latencia; se calibra en las pruebas de carga). La cola de espera nunca bloquea la reserva ni la consulta.
- Réplica: DMS requiere CDC activado en la BD Académica y en la BD Financiera y un usuario de solo lectura. Esquemas de destino `catalogo` (secciones, horarios, prerrequisitos, planes) y `estudiante` (vacante, estado de deuda).

### 4.6 Integración LMS e Identidad del Estudiante


| Componente | Regla |
|---|---|
| Procesador de Eventos (LMS) | Procesa `MatriculaConfirmada` (alta en las secciones), `SeccionCambiada` (baja en la anterior y alta en la nueva) y `DocenteReasignado` (alta del nuevo docente y baja del anterior). Idempotente por `eventId` |
| Cliente LMS | OAuth 2.0 client credentials y TLS 1.2+. Si falla: 5 reintentos con espera creciente (1, 2, 4, 8, 16 s) y luego la DLQ con alarma a Soporte. El estudiante no se vuelve a matricular |
| Reprocesador de Errores | Herramienta manual que reencola los mensajes de la DLQ cuando el LMS vuelve |
| Disparador pre-token | Cognito lo invoca antes de emitir el JWT; busca por correo institucional y agrega `student_id`. Si no existe el cruce, el login falla con un mensaje claro y se avisa a Registros |
| Vinculador de Identidades | Mantiene el cruce DNI, código de alumno, correo, usuario LMS y cuenta financiera con el evento `EstudianteVinculado` de la iniciativa 20 |

La tabla `nexo-identidad` usa `PK = STU#{studentId}` y los índices por DNI, código, correo y `lmsUserId`. El DNI se guarda cifrado con una llave KMS propia.

### 4.7 Conciliación de Pagos, Trazabilidad y Consola de Operación


**Conciliación diaria (`cron(30 23 * * ? *)`, zona America/Lima)**
1. Obtiene los pagos `confirmed` del día en Pagos Digitales y las reservas `Confirmada` del día (GSI4).
2. Cruza por `boletaId` y monto. Resultados: *pago sin matrícula* (inicia devolución idempotente), *matrícula sin pago* (alerta a Tesorería, no se anula sola), *monto distinto* (alerta).
3. Genera el CSV cifrado en S3 y lo envía a Tesorería con el resumen. Cumple I6-RF2: «las diferencias se envían a Tesorería en un reporte».

**Correlación y trazabilidad**
- `X-Correlation-Id` se crea en la API (o se acepta si es un UUID válido) y viaja en la cabecera HTTP, en el atributo del mensaje SQS, en el `detail.correlationId` de cada evento, en la entrada de Step Functions y en cada línea de log.
- El Registrador de Trazas guarda cada evento del bus en `nexo-trazas` (`PK = CORR#{id}`, `SK = TS#{iso}#{fuente}`, GSI por `studentId`, TTL 90 días) y lo archiva en S3 (Parquet; retención de 5 años como supuesto a validar con Cumplimiento).
- Mesa de Ayuda busca por código de estudiante o ID de correlación en el tablero y ve reserva, pago, matrícula y LMS con fecha, hora y sistema (criterio I6-RNF2).

**Alarmas mínimas**

| Alarma | Umbral | Destino |
|---|---|---|
| Pagos sin matrícula | más de 2% de los pagos confirmados en 10 min | Operaciones TI en 5 min o menos (I6-RNF2) |
| p95 de reserva y consulta | más de 2 s durante 3 min | Operaciones TI |
| Tasa de errores 5xx | más de 1% durante 3 min | Operaciones TI |
| Edad del mensaje más antiguo en la Cola de Inscripciones | más de 5 min | Operaciones TI |
| Mensajes en cualquier DLQ | 1 o más | Soporte y Operaciones TI |
| Lag de la réplica DMS | más de 30 s | Operaciones TI |
| CPU de ElastiCache o Aurora | más de 70% durante 2 min | Operaciones TI |

---

## 5. Contratos transversales

### 5.1 Eventos de dominio (EventBridge, bus `nexo-eventos`)

Sobre común (campos obligatorios): `id` (UUID v7), `source`, `detail-type`, `time`, `detail.version` (entero, empieza en 1), `detail.correlationId`, `detail.studentId`, `detail.reservationId` (cuando aplique), `detail.termId`. Los esquemas se registran en el Schema Registry. Cambios que rompen compatibilidad suben `version`. Los consumidores **deduplican por `id`** (entrega al menos una vez).

| Evento (`source` · `detail-type`) | Lo publica | Lo consumen |
|---|---|---|
| `nexo.matricula` · `MatriculaConfirmada` (+ `matriculaId`, `sectionIds`) | Orquestador | Integración LMS, Notificaciones, Trazabilidad, Analítica (GCP) |
| `nexo.matricula` · `MatriculaRechazada` (+ `code`) | Orquestador | Notificaciones, Trazabilidad, Analítica |
| `nexo.matricula` · `PagoPorDevolver`, `PagoDevuelto` | Orquestador, Integración con Pagos | Notificaciones, Trazabilidad, Analítica |
| `nexo.matricula` · `PagoRechazado` | Orquestador | Notificaciones, Trazabilidad |
| `nexo.matricula` · `ReservaExpirada` | Orquestador | Notificaciones, Trazabilidad |
| `nexo.pagos` · `PagoSinReserva`, `PagoDuplicado` | Integración con Pagos | Notificaciones, Trazabilidad, Conciliación |
| `nexo.academico` · `SeccionActualizada` (+ `capacity`, `schedule`) | Publicador (SA) | Sincronizador de Capacidad, Trazabilidad |
| `nexo.academico` · `MatriculaManualRegistrada` | Publicador (SA) | Sincronizador de Capacidad, Trazabilidad |
| `nexo.academico` · `SeccionCambiada`, `DocenteReasignado` | Publicador (SA) | Integración LMS, Trazabilidad |

El archivo del bus guarda 90 días y permite reproducir eventos hacia un consumidor que falló.

### 5.2 Capacidad y escalado (supuestos a validar con pruebas de carga)

| Tema | Valor de diseño |
|---|---|
| Lecturas de cupos | 9,000 usuarios consultando cada 5 s ≈ 1,800 req/s, atendidas por la caché |
| Reservas | Diseño para 150 req/s sostenidos (holgura sobre unos 40 req/s esperados en el minuto pico) |
| Lambda | Concurrencia aprovisionada en `listSections` y `createReservation` desde 1 hora antes de campaña (acción programada de Application Auto Scaling). Resto bajo demanda |
| DynamoDB | On-demand con *warm throughput* configurado antes de campaña; contador por fragmentos para secciones muy disputadas |
| Aurora | Lector Serverless v2 de 2 a 16 ACU; solo lecturas de catálogo y elegibilidad |
| API Gateway | Cuota de cuenta elevada a 10,000 req/s; límite por ruta de reserva: 500 req/s y ráfaga 1,000 |
| Hacia Lima | Máximo 20 matrículas en paralelo; la cola absorbe el resto |
| Pruebas de carga | Herramienta: Distributed Load Testing on AWS. Escenario base: 9,000 usuarios durante 30 minutos; aceptación: p95 menor a 2 s y errores menores a 1% (criterio I5-RNF1). Escenario de falla: SA apagado 10 min y recuperación |

### 5.3 Modos de falla y respuesta

| Falla | Qué pasa | Cómo se recupera |
|---|---|---|
| Sistema Académico lento o caído | La consulta y la reserva siguen. Las matrículas esperan en la cola. La app muestra «Pago recibido, matriculando…». Alarma por edad de la cola | Al volver el SA se vacía la cola. El circuito del cliente se cierra solo. No se devuelve ningún pago sin verificar antes que no hay matrícula |
| Sistema Académico rechaza la matrícula | Saga → CompensarYDevolver | Pago a `PorDevolver`, devolución automática, cupos liberados, aviso al estudiante |
| Pagos Digitales no responde al crear la boleta | 3 reintentos y luego se libera la reserva | El estudiante reintenta; no hubo cobro |
| Webhook duplicado, fuera de orden o con firma inválida | Se deduplica por `eventId`; las transiciones ilegales se ignoran y se registran | Ninguna acción |
| Pago llega con la reserva vencida | `PorDevolver` y devolución idempotente | Notificación al estudiante |
| ElastiCache no disponible | La consulta degrada a DynamoDB | Failover Multi-AZ automático |
| Réplica atrasada más de 30 s | Alarma. La elegibilidad usa datos algo viejos | El SA vuelve a validar al registrar (autoridad final) |
| LMS no disponible | Reintentos con espera creciente y luego DLQ | Reprocesador manual sin volver a matricular |
| Caída de una zona de disponibilidad | Servicios Multi-AZ continúan | Automática |
| Se pierde un schedule de expiración | El Barredor lo cubre en menos de 1 min | Automática |

---

## 6. Trazabilidad con los requisitos del caso

| Requisito | Componentes que lo cumplen |
|---|---|
| **I5-RF1** Consulta de cupos en tiempo real | Consulta de Secciones, Caché de Cupos, Proyector de Cupos, Réplica de Lectura, Validador de Elegibilidad |
| **I5-RF2** Reserva temporal de 15 min | Reservador, transacción en Inventario, Expirador, Barredor, schedule único |
| **I5-RNF1** Rendimiento en campaña | CQRS, caché, autoescalado, concurrencia aprovisionada, pruebas de carga |
| **I5-RNF2** Continuidad ante falla del SA | Caché y réplica independientes del SA, Interruptor de Reservas (sección 1.4) |
| **I6-RF1** Matrícula confirmada por pago | Integración con Pagos, Orquestador (estados 1 a 8), Cola de Inscripciones, API Registro Académico |
| **I6-RF2** Reversa automática y conciliación | Estado CompensarYDevolver, Conciliación de Pagos, Disparador de Devoluciones |
| **I6-RNF1** Pago sin duplicados | `Idempotency-Key`, Deduplicador, FIFO con deduplicación, Idempotencia del SA |
| **I6-RNF2** Trazabilidad de punta a punta | `X-Correlation-Id`, Registrador de Trazas, API de Consulta, Tableros, Alarmas |
| **I9-RF1 / RF2** Alta en el LMS y lista del docente | Integración LMS (Procesador de Eventos, Cliente LMS), eventos `MatriculaConfirmada`, `SeccionCambiada`, `DocenteReasignado` |
| **I9-RNF1** Entrega garantizada | Cola del LMS con reintentos, DLQ y Reprocesador |
| **I9-RNF2** Integración segura | OAuth 2.0, TLS 1.2+, rechazo 401 o 403 con auditoría (CloudTrail y logs) |
| **I18** Eventos del Registro Académico | API Registro Académico, Outbox, Publicador de Eventos |
| **I20** Bus de eventos e ID único | Bus de Eventos, Identidad del Estudiante, Vinculador, claim `student_id` |
| **I7** Escalabilidad elástica | Réplica de Lectura, autoescalado, Cola de Inscripciones, pruebas de carga |
| **I8** Observabilidad de matrícula y pagos | Trazabilidad de Transacciones, Consola de Operación, Alarmas |

---

## 7. Supuestos y preguntas abiertas

1. **Tarifario y moneda:** el monto de la boleta sale del tarifario del Módulo Financiero. El caso no lo detalla; se asume que está disponible en la réplica (esquema `estudiante`).
2. **Acuerdos con Azure:** contrato de la API de pagos, firma de webhooks, API de devoluciones e idempotencia son una propuesta; deben acordarse con el equipo de Pagos Digitales.
3. **Cambios en el SA (I18):** la API de matrícula, la tabla Outbox, la tabla de idempotencia y CDC deben confirmarse con Registros Académicos y el proveedor del SA. Es la ruta crítica del calendario (meses 1 a 6).
4. **Interruptor de Reservas:** decidir el valor por defecto (sección 1.4).
5. **Retención:** 90 días de trazas en caliente y 5 años en S3 son supuestos a validar con Cumplimiento y la Oficial de Protección de Datos.
6. **Costos:** el cálculo de costo mensual de AWS no está incluido; depende del resultado de las pruebas de carga.
7. **Sala de espera virtual:** si en campañas futuras una sola sección concentra una demanda mucho mayor a su cupo, se puede agregar una sala de espera delante de la reserva. No se incluye porque el caso no la pide y el diseño actual cubre 9,000 usuarios.
8. **Canal web:** el caso solo menciona la App Móvil como canal del estudiante; un portal web usaría la misma API.
