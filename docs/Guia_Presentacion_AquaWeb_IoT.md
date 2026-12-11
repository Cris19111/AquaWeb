# Guía Maestra de Sustentación y Defensa Técnica — AquaWeb IoT

**Proyecto:** AquaWeb IoT — Plataforma Determinística de Telemetría, Control Remoto y Analítica Descriptiva Acuícola  
**Universidad Tecnológica de Panamá (UTP)** — Facultad de Ingeniería de Sistemas Computacionales (FISC)  
**Asignatura:** Desarrollo de Software VIII | **Grupo:** `1GS133`  
**Docente:** Prof. José Collado  
**Estudiante:** Cristian Joel Pinto Ortega — Cédula: `8-1015-1885`

### Enlaces de Producción (Listos para la Defensa)
- **Dashboard Web (GitHub Pages):** https://cris19111.github.io/AquaWeb/
- **API Backend FastAPI (Render):** https://aquaweb-iot-api.onrender.com/api/health
- **Simulación ESP32 (Wokwi):** https://wokwi.com/projects/481675036093105153
- **Repositorio GitHub:** https://github.com/Cris19111/AquaWeb
- **Presentación Final (.pptx):** `docs/Presentacion_AquaWeb_IoT_Final.pptx`

---

## 1. Checklist Previo a las 9:00 AM (Salón 3-409)

> **Regla de oro:** Render en plan gratuito (`plan: free`) suspende el contenedor tras ~15 minutos sin tráfico HTTP. Despiértalo **5 a 10 minutos antes** de tu turno.

1. Abre **https://cris19111.github.io/AquaWeb/** e inicia sesión con `kyokoi11o4@gmail.com` (estanque asignado: **`Estanque #1 - Chame`**).
2. Verifica en el encabezado el botón **`Reconectar`** o abre **Panel de Desarrollador (`#/dev`)** y pulsa **`Probar /api/health`**. Debe mostrar:
   - **`WS Live`**
   - **`BD: postgresql`** (conectada a Supabase)
   - **`MQTT OK`** (`broker.hivemq.com:1883`)
   - **`Buffer: 0`**
3. Abre **https://wokwi.com/projects/481675036093105153** en una pestaña contigua y confirma en `main.py` que `GRUPO = "grupo"` y `DEVICE_ID = "estanque-01"`.
4. (Opcional en local) Si deseas mostrar consola/tests locales en vivo:
   ```bash
   pip install -r requirements.txt
   cd aquaweb-plataforma
   python -m pytest backend/tests/test_aquaweb.py -v
   ```
5. **Plan B ante falla de red en el aula:** Si el proyector/Wi-Fi falla temporalmente contra Wokwi, el Panel de Desarrollador (`#/dev`) permite inyectar lecturas reales de las **3 variables** (`pH`, `Temperatura`, `Oxígeno Disuelto`) y los **8 escenarios** directamente hacia Render y Supabase. Como respaldo de emergencia, `backend/database.py` también conmuta automáticamente a SQLite local si PostgreSQL no responde.

---

## 2. Guion Cronometrado de la Presentación (15 Minutos Exactos)

### Bloque 1 — Problema y Usuarios (2:00 min | Slides 2–3)
- **Contexto (Panama / Chame):** En granjas acuícolas pequeñas y medianas de Panamá, el control de calidad de agua sigue haciéndose con tiras reactivas o medidores manuales 2 o 3 veces al día.
- **Brecha crítica:** De madrugada ocurre caída de oxígeno disuelto (respiración sin fotosíntesis) y durante el mediodía suben temperatura y pH (aumentando amonio tóxico NH₃). Según FAO SOFIA, las fallas fisicoquímicas provocan pérdidas del **15 % al 30 %**.
- **Por qué IoT determinístico (~USD 55–75):** Equipos comerciales como YSI ProDSS o Aqua TROLL cuestan USD 3,500–7,000 y no accionan bombas de bajo costo con acuse de recibo. AquaWeb sustituye el monitoreo manual por telemetría continua cada 5 s, control determinístico de bomba aireadora por **Oxígeno Disuelto (`DO < 5.0 mg/L`)** y trazabilidad auditable sin usar modelos de IA/ML de caja negra.

### Bloque 2 — Arquitectura, Diagramas y Diseño (3:00 min | Slides 4–6)
- **Arquitectura de 4 Capas Desacopladas:**
  1. **Percepción y Actuación (ESP32 Wokwi):** Potenciómetro **pH** (`GPIO 34`), potenciómetro **Oxígeno Disuelto** (`GPIO 35`), **DHT22 Temperatura** (`GPIO 15`), **Relé/Bomba Aireadora** (`GPIO 2`, se activa en `AUTO` cuando `DO < 5.0 mg/L`), **LED Wi-Fi/MQTT** (`GPIO 5`) y **Botón físico IRQ** (`GPIO 4`).
  2. **Comunicación (`broker.hivemq.com:1883` + API):** Tópicos `utp/ds8/grupo/aquaweb/estanque-01/{telemetria, estado, ordenes, ordenes_ack}` con **Last Will & Testament (`OFFLINE` retenido)** + REST y **WebSocket `/ws/live`**.
  3. **Backend FastAPI en Render:** Worker `paho-mqtt v2`, validación estricta **Pydantic v2**, detección de fallos (sonda congelada y salto abrupto), histéresis de alertas, buffer **JSONL** y motor de reportes **PDF (`fpdf2`)**.
  4. **Nube Supabase + Frontend React (GitHub Pages):** **9 tablas PostgreSQL** con aislamiento multiusuario (`user_id` + RLS), **Supabase Auth JWT (JWKS)** y **Supabase Storage (`reportes-pdf`)** consumidos desde una SPA React con separación clara entre **Panel del Productor** (`#/`..`#/reporte`) y **Panel de Desarrollador** (`#/dev`).

### Bloque 3 — Demostración en Vivo (7:00 min | Slides 7–8)
1. **(1:00) Acceso y Seguridad:** Iniciar sesión en GitHub Pages (`Estanque #1 - Chame`), explicar que cada usuario ve solo su estanque (JWT Supabase validado por JWKS en FastAPI) y mostrar el botón **`Reconectar`** del encabezado.
2. **(2:00) Telemetría en Tiempo Real desde Wokwi:** Arrancar Wokwi (`Start the simulation`). Mostrar en consola `[MQTT OK] ONLINE retenido` y `[TELEMETRIA TX]` con `ph`, `temperatura_c` y `oxigeno_mg_l`. Ver en el dashboard cómo los 3 medidores cambian en vivo vía WebSocket `/ws/live`.
3. **(2:00) Automatización por Oxígeno Disuelto + Control Remoto Bidireccional:**
   - Bajar en Wokwi el potenciómetro de **Oxígeno Disuelto** debajo de **`5.0 mg/L`**: en modo `AUTO`, el **LED rojo (GPIO 2 — Bomba Aireadora)** se enciende automáticamente en Wokwi y el dashboard refleja `Bomba Aireadora: Encendida` + alerta `CRITICA` de `oxigeno`.
   - Ir a **`#/control`**, cambiar a `MANUAL`, apagar/encender la bomba y mostrar cómo `POST /api/commands` llega por MQTT a Wokwi y regresa el `ACK APLICADA` con `command_id` UUID.
   - Pulsar el botón verde **Bypass IRQ (GPIO 4)** en Wokwi para demostrar el bypass físico local incluso sin red.
4. **(2:00) Analítica, Auditoría `#/dev` y Reporte PDF en Supabase Storage:**
   - Mostrar **`#/historico`**, **`#/analitica`** (índice de salud, correlación de Pearson `r`, cumplimiento %) y **`#/reporte`** (generar/descargar PDF almacenado en Supabase Storage `reportes-pdf`).
   - Abrir **`#/dev`** (`Panel de Desarrollador`): enseñar `WS Live`, `BD: postgresql`, `MQTT OK`, `Buffer: 0`, enviar un payload fuera de rango para que aparezca en **`Calidad y Rechazados`**, y cerrar la demo deteniendo Wokwi para observar el disparo automático de **LWT `OFFLINE`** en **`Eventos de Conectividad`**.

### Bloque 4 — Pruebas y Conclusiones (3:00 min | Slides 10–12)
- Mostrar **`14/14` pruebas `pytest` aprobadas**, compilación TypeScript/Vite con `0` errores, los **8 escenarios límite MQTT** (LWT, `SIN_DATOS`, backoff `2..60 s`, rechazo NaN/fuera de rango, sensor congelado, salto abrupto, ACK UUID, buffer JSONL) y los **desafíos técnicos resueltos** (especialmente el bug de 9 vs. 10 bytes en la cabecera `CONNECT` de `umqtt_simple.py`, `paho-mqtt VERSION2` y la sincronización `GRUPO = "grupo"`).

---

## 3. Guía Completa para Explicar Cualquier Módulo del Código (Criterio #3 del Profesor)

> **Objetivo:** Que cualquier integrante pueda abrir cualquier archivo y explicar en 30 segundos **qué hace**, **por qué está diseñado así** y **qué función concreta lo ejecuta**.

### A. Capa Embebida (`aquaweb-plataforma/wokwi/`)
| Archivo | Funciones / Elementos Clave | Cómo explicarlo al profesor |
| :--- | :--- | :--- |
| **`diagram.json`** | `pot_ph` (`GPIO 34`), `pot_oxigeno` (`GPIO 35`), `dht_temp` (`GPIO 15`), `led_bomba` (`GPIO 2`), `led_estado` (`GPIO 5`), `btn_bypass` (`GPIO 4`) | Modela el hardware real del estanque: entradas analógicas ADC de 12 bits (`ATTN_11DB`, `0–3.3 V`) para pH y DO, bus digital `1-Wire` para temperatura, salidas GPIO con resistencia `220 Ω` para bomba/estado y pulsador con `PULL_DOWN` para interrupción física. |
| **`umqtt_simple.py`** | `MQTTClient.connect()`, `set_last_will()`, `publish()`, `check_msg()`, `ping()` | Cliente MQTT 3.1.1 ligero para MicroPython. Configura el **Last Will (`OFFLINE` retenido QoS 1)** en la trama `CONNECT` antes de abrir socket. **Detalle estrella:** corregimos la cabecera variable `CONNECT` a **10 bytes** (`b"\x00\x04MQTT\x04\x02\0\0"`) porque versiones recortadas de 9 bytes causaban `ETIMEDOUT` con HiveMQ. `check_msg()` lee órdenes sin bloquear el bucle principal. |
| **`main.py`** | `leer_ph()`, `leer_oxigeno()`, `leer_temperatura()`, `actualizar_actuador()`, `isr_boton_bypass()`, `procesar_irq_boton()`, `validar_y_aplicar_orden()`, `enviar_ack()` | Bucle no bloqueante cada `50 ms` usando `time.ticks_ms()` / `ticks_diff()` (sin `sleep` largos): muestrea cada `2 s` y publica cada `5 s`. En `AUTO`, `actualizar_actuador()` enciende la bomba aireadora **únicamente cuando `oxigeno_mg_l < u["oxigeno"]["min"]` (`5.0 mg/L`)**. `isr_boton_bypass` solo levanta una bandera con antirrebote de `250 ms` y el cambio se aplica fuera de la ISR. Si se cae Wi-Fi o MQTT, sigue protegiendo el estanque en local mientras reconecta con **backoff exponencial (`2 -> 4 -> 8 -> 16 -> 32 -> 60 s`)**. |

### B. Capa Backend (`aquaweb-plataforma/backend/`)
| Archivo | Clases / Funciones Clave | Cómo explicarlo al profesor |
| :--- | :--- | :--- |
| **`config.py`** | `ACTIVE_PARAMETERS`, `PHYSICAL_LIMITS`, `DEFAULT_THRESHOLDS`, `MAX_ABRUPT_JUMP`, `Settings` | Fuente única de verdad con **Pydantic Settings v2**: carga `.env` (`DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `MQTT_GRUPO="grupo"`, `MQTT_DEVICE_ID="estanque-01"`) y define límites físicos (`pH 0–14`, `Temp -5–60 °C`, `DO 0–20 mg/L`) y saltos abruptos máximos (`ΔpH 2.5`, `ΔT 8.0 °C`, `ΔDO 4.0 mg/L`). |
| **`schemas.py`** | `_validate_strict_finite_number()`, `TelemetryPayloadIn`, `ControlCommandRequest`, `ThresholdUpdateRequest`, `CustomTelemetrySimulateRequest` | Valida estrictamente tipos y rangos antes de tocar la BD. **`isinstance(value, bool)` se rechaza explícitamente** porque en Python `bool` hereda de `int` (`True == 1`), y se bloquea `NaN`/`Infinity`. También impide órdenes incoherentes (ej. fijar `actuador` en modo `AUTO`). |
| **`models.py` & `database.py`** | `Estanque`, `Dispositivo`, `UmbralParametro`, `LecturaTelemetria`, `Alerta`, `EventoComunicacion`, `OrdenControl`, `MensajeRechazado`, `ReportePdf`; `init_active_engine()`, `check_db_connection()` | Mapeo ORM SQLAlchemy 2.0 de las **9 tablas** en PostgreSQL/Supabase con `CHECK` constraints, `TIMESTAMPTZ` e índice compuesto `(dispositivo_id, recibido_en DESC)`. `init_active_engine()` prueba PostgreSQL al arrancar y, si falla, conmuta automáticamente a SQLite local (`sqlite_fallback`). |
| **`services/auth.py`** | `_get_jwks_client()`, `verify_supabase_jwt()`, `get_current_user()`, `verify_write_access()` | Verifica tokens JWT firmados por Supabase Auth (`ES256` / `RS256`) mediante el endpoint público **JWKS** (`PyJWKClient`), extrayendo el `user_id` (`sub`) para aislar cada estanque. En rutas de escritura también soporta `X-API-Key` para scripts CLI/tests. |
| **`services/mqtt_worker.py`** | `AquaWebMQTTWorker`, `_on_connect()`, `_parse_topic()`, `_on_message()`, `publish_command()`, `_monitor_loop()` | Cliente `paho-mqtt >= 2.1.0` con **`CallbackAPIVersion.VERSION2`**. Suscrito a `utp/ds8/grupo/aquaweb/#`, enruta `telemetria`, `estado` y `ordenes_ack`, publica órdenes QoS 1 y ejecuta cada `3 s` el ciclo de monitoreo de conectividad y drenado de buffer. |
| **`services/telemetry_processor.py`** | `TelemetryProcessor`, `validate_raw_payload()`, `_detect_sensor_faults()`, `_evaluate_thresholds_with_hysteresis()`, `_persist_validated_record()`, `drain_buffer()`, `ensure_user_pond_and_device()` | Corazón del procesamiento determinístico: (1) rechaza JSON corrupto/NaN (`_reject_nan_constant`) y guarda evidencia en `mensajes_rechazados`; (2) detecta **sensor congelado** (`5` lecturas idénticas) y **salto abrupto** (`<= 30 s`) marcando `SOSPECHOSA`; (3) aplica **upsert de alertas** sin duplicados e **histéresis de resolución** tras `2` lecturas sanas; (4) si falla PostgreSQL, guarda en `LocalTelemetryBuffer` y difunde por WebSocket al instante. |
| **`services/connectivity_monitor.py`** | `ConnectivityMonitor`, `transition_device_state()`, `handle_status_message()`, `handle_command_ack()`, `evaluate_cycle()` | Máquina de estados finita **`ONLINE -> SIN_DATOS -> OFFLINE`**: solo escribe en `eventos_comunicacion` cuando cambia de estado (evita spam en BD). Marca `SIN_DATOS` tras `3 × intervalo_pub_seg` (`15 s`) sin lecturas, procesa **LWT `OFFLINE`** (ignorando un `OFFLINE` retenido viejo si hubo latido reciente), actualiza órdenes con su `ACK` (`APLICADA`/`RECHAZADA`) y las marca `EXPIRADA` tras `15 s` sin respuesta. |
| **`services/buffer.py`** | `LocalTelemetryBuffer.append()`, `pending_count()`, `drain()` | Cola resiliente JSONL protegida con **`threading.Lock`**: ante una caída temporal de PostgreSQL almacena cada lectura válida en disco y, cuando vuelve la conexión, `drain()` la reinyecta en lote en orden FIFO sin perder datos. |
| **`services/analytics.py`** | `compute_deterministic_diagnosis()`, `_pearson_r()`, `aggregate_readings()`, `compute_uptime_pct()`, `compute_descriptive_analytics()` | Motor estadístico 100% determinístico: calcula promedio, mediana, mín, máx, desviación estándar, % de cumplimiento de umbrales, histogramas, % de disponibilidad (`uptime`) en la ventana temporal, correlación **`r` de Pearson** (`Temp` vs `pH` y `Temp` vs `DO`) e **Índice de Salud del Estanque**. |
| **`services/pdf_reports.py`** | `build_aquaculture_pdf_bytes()`, `upload_pdf_to_storage()`, `download_pdf_from_storage()`, `delete_pdf_from_storage()` | Genera reportes técnicos PDF en memoria con **`fpdf2`** (encabezado de finca, KPIs, cumplimiento, alertas recientes) y los sube/descarga/elimina mediante la API REST privada de **Supabase Storage** (bucket `reportes-pdf`), registrando metadatos en `reportes_pdf`. |
| **`services/ws_manager.py` & `main.py`** | `LiveWebSocketManager.broadcast_threadsafe()`, endpoints `@app.get/post/put/patch/delete`, `@app.websocket("/ws/live")` | Puente seguro entre el hilo síncrono de `paho-mqtt` (`call_soon_threadsafe`) y los sockets asíncronos de FastAPI/Uvicorn, entregando eventos en vivo filtrados por `target_user_id`. `main.py` expone los 21 endpoints REST + `/ws/live`. |

### C. Capa Frontend (`aquaweb-plataforma/frontend/src/`)
| Archivo | Responsabilidad Clave | Cómo explicarlo al profesor |
| :--- | :--- | :--- |
| **`App.tsx` & `lib/supabase.ts` & `lib/api.ts`** | Sesión Supabase (`persistSession`, `flowType: "pkce"`), polling cada `10 s`, WebSocket `/ws/live`, `handleForceReconnect` (`Reconectar`), `HashRouter` | Maneja la autenticación del usuario, adjunta el JWT Bearer en cada llamada HTTP y en la query del WebSocket, y evita 404 en GitHub Pages gracias a `HashRouter`. El botón **`Reconectar`** del encabezado fuerza cierre y reapertura del WebSocket + recarga HTTP inmediata (`fetchOverview`). |
| **`components/AuthScreen.tsx`** | Login y registro real con empresa, dirección y verificación de correo | Gestiona inicio de sesión y alta de usuarios en Supabase Auth. |
| **`pages/OverviewPage.tsx` & `GaugeCard.tsx`** | Dashboard del usuario final (`Estanque #1 - Chame`, 3 gauges, diagnóstico y bomba) | Muestra en lenguaje claro solo lo operativo: 3 medidores (`pH`, `Temperatura`, `Oxígeno Disuelto`), sparklines, estado general del agua y estado de la bomba aireadora con paleta fría plana (sin gradientes). |
| **`pages/HistoryPage.tsx` & `AnalyticsPage.tsx`** | Series de tiempo Recharts (`raw`/`minute`/`hour`), correlación Pearson y exportación CSV/JSON | Permiten analizar tendencias de las 3 variables y exportar datos limpios. |
| **`pages/AlertsAuditPage.tsx` & `ControlPage.tsx` & `ReportPage.tsx`** | Gestión de alertas, cambio de modo/bomba/umbrales y reportes PDF en Supabase Storage | Centralizan operación remota (`POST /api/commands`), calibración de umbrales (`PUT /api/thresholds`) y descarga de PDFs almacenados en Supabase. |
| **`pages/DeveloperPage.tsx` (`#/dev`)** | Panel técnico separado: `Forzar Reconexión`, `/api/health`, simulador 3 variables, `Calidad y Rechazados`, `Órdenes MQTT / ACKs`, `Eventos Conectividad` | Separa la vista técnica de depuración e ingeniería del panel limpio del productor acuícola. |

---

## 4. Banco de Preguntas Frecuentes del Profesor (Respuestas Directas)

1. **"¿Por qué no usan Inteligencia Artificial?"**  
   Porque los límites biológicos en acuicultura son conocidos y auditables; un productor necesita explicabilidad exacta ("la bomba encendió porque el Oxígeno Disuelto bajó a `3.85 mg/L < 5.00 mg/L`"), no una predicción opaca sin trazabilidad.
2. **"¿Cómo detectan si el ESP32 perdió internet vs. si dejó de medir?"**  
   Distinguiendo **3 estados**: si deja de enviar telemetría `15 s` (`3 × 5 s`) pero el broker aún no dispara LWT, pasa a **`SIN_DATOS`**; si se desconecta abruptamente por caída de red o energía, al expirar `keepalive = 15 s` el broker HiveMQ publica el Testamento **LWT `OFFLINE`** retenido.
3. **"¿Qué pasa si se cae la base de datos mientras el sensor sigue enviando?"**  
   `TelemetryProcessor` captura `SQLAlchemyError` y escribe la lectura validada en `backend/data/buffer_pendiente.jsonl` con `threading.Lock`. Al regresar PostgreSQL, `drain_buffer()` la inserta automáticamente en lote sin duplicar ni perder datos.
4. **"¿Cómo garantizan que un usuario no vea los datos del estanque de otro?"**  
   FastAPI exige el JWT firmado de Supabase Auth, verifica la firma criptográfica con las llaves públicas **JWKS**, extrae `user.id` y filtra `estanques.user_id == user.id` en cada endpoint y envío WebSocket (reforzado con RLS en Supabase).
5. **"¿Por qué la bomba ahora responde al Oxígeno Disuelto y no solo a pH/Temperatura?"**  
   En un estanque real, encender un aireador oxigena el agua pero no corrige directamente acidez ni temperatura térmica. Por eso Wokwi (`GPIO 35` + `GPIO 2`) y el simulador activan la bomba aireadora determinísticamente cuando **`DO < min_optimo` (`5.0 mg/L`)**, manteniendo alertas independientes para los 3 parámetros.
