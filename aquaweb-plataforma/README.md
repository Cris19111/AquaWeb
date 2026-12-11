# AquaWeb IoT — Plataforma Web de Monitoreo, Control Remoto y Analítica Acuícola

Plataforma Full-Stack IoT orientada al monitoreo de estanques acuícolas en Chame, Panamá Oeste. Diseñada bajo un enfoque **100% determinístico**: telemetría en tiempo real de **pH, Temperatura y Oxígeno Disuelto (DO)**, activación automática de la bomba aireadora por umbral de oxígeno, reglas de alerta con histéresis, control remoto con acuse de recibo (`ack`), reportes PDF en Supabase Storage y analítica descriptiva (**sin modelos de IA ni Machine Learning**).

- **Dashboard Web (GitHub Pages):** https://cris19111.github.io/AquaWeb/
- **API Backend (Render):** https://aquaweb-iot-api.onrender.com/api/health
- **Simulador ESP32 en Wokwi:** https://wokwi.com/projects/481675036093105153

---

## 1. Arquitectura General del Monorepo

```mermaid
flowchart LR
    ESP["ESP32 Wokwi (MicroPython v1.20+)\npH (GPIO 34) | Oxígeno DO (GPIO 35)\nDHT22 Temp (GPIO 15) | Relé/Bomba (GPIO 2)\nLED WiFi/MQTT (GPIO 5) | IRQ Bypass (GPIO 4)"]
    BROKER["Broker MQTT\nbroker.hivemq.com:1883\n(o Mosquitto Local)"]
    WORKER["Backend FastAPI + Worker MQTT (Render)\npaho-mqtt v2 | Validación Pydantic v2\nMonitor Conectividad | Alertas | PDF fpdf2"]
    BUFFER["Buffer Local Resiliente\nbackend/data/buffer_pendiente.jsonl"]
    SUPA[("Supabase Cloud\nPostgreSQL (9 Tablas + RLS)\nAuth JWT + Storage (reportes-pdf)")]
    SPA["Frontend SPA (GitHub Pages)\nReact + Vite + TS + Tailwind + Recharts\nPanel Usuario + Panel Desarrollador (#/dev)"]

    ESP -- "telemetria / estado (LWT) / ordenes_ack" --> BROKER
    BROKER -- "ordenes (QoS 1)" --> ESP
    BROKER <--> WORKER
    WORKER <--> SUPA
    WORKER -. "Fallback ante caída DB" .-> BUFFER
    BUFFER -. "Drenado automático en lote" .-> SUPA
    WORKER -- "API REST (JWT) + WebSocket /ws/live" --> SPA
```

### Estructura de Carpetas
```text
aquaweb-plataforma/
├── wokwi/                               # Capa Embebida ESP32 MicroPython v1.20+
│   ├── diagram.json                     # Circuito ESP32 (pot_ph 34, pot_oxigeno 35, dht_temp 15, LEDs, IRQ 4)
│   ├── umqtt_simple.py                  # Cliente MQTT 3.1.1 autónomo (LWT, QoS 1, check_msg)
│   └── main.py                          # Firmware no bloqueante con backoff 2..60 s, bomba por DO y ACK UUID
├── database/                            # Capa de Base de Datos PostgreSQL
│   ├── init.sql                         # DDL idempotente (9 tablas, CHECKs, índices)
│   ├── seed.sql                         # Semilla realista de los últimos 7 días
│   └── mosquitto.conf                   # Broker Mosquitto opcional para pruebas locales
├── docs/
│   └── modelo_er.mmd                    # Diagrama Entidad-Relación (9 tablas) en Mermaid
├── backend/                             # Capa Backend Python 3.11+ FastAPI
│   ├── config.py                        # Pydantic Settings (.env) y límites físicos (pH, Temp, DO)
│   ├── database.py                      # Engine y sesiones SQLAlchemy 2.0 + psycopg (fallback SQLite)
│   ├── models.py                        # Modelos ORM de las 9 tablas
│   ├── schemas.py                       # Validación estricta Pydantic v2
│   ├── main.py                          # API REST + WebSocket /ws/live + JWT / X-API-Key
│   ├── services/
│   │   ├── auth.py                      # Verificación JWT Supabase (JWKS / ES256 / RS256) y X-API-Key
│   │   ├── mqtt_worker.py               # Worker paho-mqtt v2 con reconexión automática
│   │   ├── telemetry_processor.py       # Calidad de dato, sensor congelado, saltos y alertas
│   │   ├── connectivity_monitor.py      # Transiciones ONLINE/SIN_DATOS/OFFLINE y timeouts
│   │   ├── analytics.py                 # Estadística descriptiva, índice de salud y Pearson r
│   │   ├── buffer.py                    # Respaldo local JSONL ante caídas de PostgreSQL
│   │   ├── pdf_reports.py               # Generación fpdf2 y subida/descarga en Supabase Storage
│   │   └── ws_manager.py                # Difusión en tiempo real por WebSocket
│   └── tests/
│       └── test_aquaweb.py              # Suite automatizada pytest (14 pruebas)
├── frontend/                            # SPA React + Vite + TypeScript + Tailwind + Recharts
│   └── src/
│       ├── App.tsx                      # Auth Supabase, WebSocket /ws/live y botón Reconectar
│       ├── components/                  # AuthScreen, GaugeCard
│       ├── lib/                         # API Client, Supabase client, Exportación CSV/JSON/Impresión
│       └── pages/                       # Overview, Histórico, Analítica, Alertas, Control, Reporte, Dev (#/dev)
├── Dockerfile -> backend/Dockerfile     # Contenedor listo para Render
├── .env.example                         # Variables de entorno documentadas
└── requirements.txt                     # Dependencias Python
```

---

## 2. Modelo de Base de Datos (Supabase PostgreSQL — 9 Tablas)

El diagrama completo se encuentra en [`docs/modelo_er.mmd`](docs/modelo_er.mmd) y el DDL idempotente en [`database/init.sql`](database/init.sql). Todas las fechas utilizan `TIMESTAMPTZ` y las tablas aplican restricciones `CHECK`, claves foráneas `ON DELETE CASCADE` y aislamiento multiusuario mediante `user_id` + Row Level Security (RLS):

1. **`estanques`**: metadatos del estanque propietario (`Estanque #1 - Chame`, `4500.00 m³`, `user_id` de Supabase Auth).
2. **`dispositivos`**: nodos ESP32 (`client_id_mqtt = 'estanque-01'`, `estado_conexion`, `modo_operacion`, `actuador_activo`, `ultimo_latido`).
3. **`umbrales_parametros`**: rangos óptimos y físicos para las **3 variables activas**:
   - **pH:** óptimo `6.50 – 9.50 pH` | físico `0.00 – 14.00 pH`
   - **Temperatura:** óptimo `20.00 – 30.00 °C` | físico `-5.00 – 60.00 °C`
   - **Oxígeno Disuelto (DO):** óptimo `5.00 – 9.00 mg/L` | físico `0.00 – 20.00 mg/L`
4. **`lecturas_telemetria`**: series de tiempo (`BIGSERIAL`) con `ph`, `temperatura_c`, `oxigeno_mg_l`, `calidad_dato` (`VALIDA` | `SOSPECHOSA`) e índice compuesto `(dispositivo_id, recibido_en DESC)`.
5. **`alertas`**: alertas determinísticas y de diagnóstico de sensor sin duplicados (`upsert`) con histéresis de resolución.
6. **`eventos_comunicacion`**: registro exclusivo de transiciones entre `ONLINE`, `SIN_DATOS` y `OFFLINE`.
7. **`ordenes_control`**: trazabilidad de órdenes MQTT por `command_id` (`UUID`) y estados `ENVIADA` / `APLICADA` / `RECHAZADA` / `EXPIRADA`.
8. **`mensajes_rechazados`**: auditoría forense de tramas JSON corruptas o físicamente imposibles.
9. **`reportes_pdf`**: historial de reportes PDF generados y respaldados en el bucket privado `reportes-pdf` de Supabase Storage.

---

## 3. Ejecución Local Paso a Paso

### Paso 1: Configurar entorno (Supabase o Docker PostgreSQL local)
```bash
cp .env.example .env
# Opción A: apuntar DATABASE_URL y SUPABASE_* a Supabase Cloud en .env
# Opción B: levantar PostgreSQL 16 (+ Mosquitto opcional) con Docker:
docker compose up -d postgres
```

### Paso 2: Iniciar el Backend FastAPI + Worker MQTT
```bash
pip install -r requirements.txt
uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
```
- Documentación interactiva Swagger: `http://localhost:8000/docs`
- WebSocket en tiempo real: `ws://localhost:8000/ws/live`

### Paso 3: Conectar el ESP32 en Wokwi
1. Abrir https://wokwi.com/projects/481675036093105153 (o cargar `wokwi/diagram.json`, `wokwi/umqtt_simple.py` y `wokwi/main.py`).
2. Verificar en `wokwi/main.py` que `MQTT_BROKER = "broker.hivemq.com"`, `GRUPO = "grupo"` y `DEVICE_ID = "estanque-01"` coincidan con el backend.
3. Presionar **Start Simulation**. Ajustar los potenciómetros de pH (GPIO 34) y Oxígeno Disuelto (GPIO 35), el DHT22 de Temperatura (GPIO 15) o el botón físico de bypass (GPIO 4).

### Paso 4: Ejecutar el Frontend en Local
```bash
cd frontend
npm install
npm run dev
```
Abrir `http://localhost:5173`. Al iniciar sesión con Supabase Auth, las vistas del productor (`#/`, `#/historico`, `#/analitica`, `#/alertas`, `#/control`, `#/reporte`) muestran datos reales en vivo y el enlace **Panel de Desarrollador** (`#/dev`) expone el simulador interactivo de 3 variables, salud del servidor, `Calidad y Rechazados` y `Órdenes MQTT / ACKs`.

---

## 4. Pruebas Automatizadas

```bash
pytest backend/tests -v
```
Ejecuta **14 pruebas automatizadas** que validan esquema Pydantic v2 (`ph`, `temperatura_c`, `oxigeno_mg_l`), auditoría de mensajes rechazados, detección de sensor congelado y saltos abruptos, histéresis de alertas, buffer JSONL ante caída de PostgreSQL, transiciones `ONLINE -> SIN_DATOS -> OFFLINE`, expiración de órdenes, fallback a SQLite, aislamiento multiusuario JWT, generación/almacenamiento PDF, actualización de estanque y simulador personalizado.

---

## 5. Despliegue en la Nube (GitHub Pages + Render + Supabase)

1. **Frontend (GitHub Pages):** Al hacer push a `main`, [`.github/workflows/deploy-pages.yml`](../.github/workflows/deploy-pages.yml) compila la SPA con `HashRouter` y publica en `https://cris19111.github.io/AquaWeb/`.
2. **Backend (Render):** Desplegado vía [`render.yaml`](../render.yaml) como contenedor Docker en `https://aquaweb-iot-api.onrender.com` conectado a `broker.hivemq.com` y Supabase. En plan `free`, si entra en reposo tras ~15 min sin peticiones HTTP, basta abrir la web o pulsar el botón **`Reconectar`** del encabezado para despertarlo y reabrir el WebSocket `/ws/live`.
3. **Base de Datos, Auth y Storage (Supabase):** PostgreSQL administrado con 9 tablas, verificación JWT vía JWKS y bucket `reportes-pdf`.
