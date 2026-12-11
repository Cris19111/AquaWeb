-- ============================================================================
-- AquaWeb IoT — Script DDL Idempotente (PostgreSQL 16)
-- Plataforma de Monitoreo, Control Remoto y Analítica Descriptiva Acuícola
-- ============================================================================

BEGIN;

-- 1. Estanques acuícolas (aislados por usuario propietario)
CREATE TABLE IF NOT EXISTS estanques (
    id          SERIAL PRIMARY KEY,
    user_id     UUID,
    nombre      VARCHAR(120) NOT NULL UNIQUE,
    ubicacion   VARCHAR(180) NOT NULL,
    especie     VARCHAR(120) NOT NULL DEFAULT 'Por definir',
    volumen_m3  NUMERIC(10, 2) NOT NULL CHECK (volumen_m3 > 0),
    activo      BOOLEAN NOT NULL DEFAULT TRUE,
    creado_en   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_estanques_user_id
    ON estanques (user_id);

-- 2. Dispositivos embebidos ESP32 vinculados a cada estanque
CREATE TABLE IF NOT EXISTS dispositivos (
    id                SERIAL PRIMARY KEY,
    estanque_id       INTEGER NOT NULL REFERENCES estanques(id) ON DELETE CASCADE,
    client_id_mqtt    VARCHAR(120) NOT NULL UNIQUE,
    nombre            VARCHAR(120) NOT NULL,
    estado_conexion   VARCHAR(20) NOT NULL DEFAULT 'OFFLINE'
                          CHECK (estado_conexion IN ('ONLINE', 'SIN_DATOS', 'OFFLINE')),
    modo_operacion    VARCHAR(10) NOT NULL DEFAULT 'AUTO'
                          CHECK (modo_operacion IN ('AUTO', 'MANUAL')),
    actuador_activo   BOOLEAN NOT NULL DEFAULT FALSE,
    intervalo_pub_seg INTEGER NOT NULL DEFAULT 5 CHECK (intervalo_pub_seg BETWEEN 1 AND 3600),
    ultimo_latido     TIMESTAMPTZ,
    creado_en         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dispositivos_estanque
    ON dispositivos (estanque_id);

-- 3. Umbrales óptimos y límites físicos por estanque y parámetro
CREATE TABLE IF NOT EXISTS umbrales_parametros (
    id             SERIAL PRIMARY KEY,
    estanque_id    INTEGER NOT NULL REFERENCES estanques(id) ON DELETE CASCADE,
    parametro      VARCHAR(20) NOT NULL
                       CHECK (parametro IN ('ph', 'temperatura', 'oxigeno')),
    min_optimo     NUMERIC(10, 2) NOT NULL,
    max_optimo     NUMERIC(10, 2) NOT NULL,
    min_fisico     NUMERIC(10, 2) NOT NULL,
    max_fisico     NUMERIC(10, 2) NOT NULL,
    unidad         VARCHAR(20) NOT NULL,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_umbral_estanque_parametro UNIQUE (estanque_id, parametro),
    CONSTRAINT chk_umbrales_orden CHECK (
        min_fisico <= min_optimo
        AND min_optimo < max_optimo
        AND max_optimo <= max_fisico
    )
);

-- 4. Series de tiempo de telemetría (variables activas: pH, Temperatura y Oxígeno Disuelto)
CREATE TABLE IF NOT EXISTS lecturas_telemetria (
    id                    BIGSERIAL PRIMARY KEY,
    dispositivo_id        INTEGER NOT NULL REFERENCES dispositivos(id) ON DELETE CASCADE,
    ph                    NUMERIC(5, 2) NOT NULL CHECK (ph >= 0.0 AND ph <= 14.0),
    temperatura_c         NUMERIC(5, 2) NOT NULL CHECK (temperatura_c >= -5.0 AND temperatura_c <= 60.0),
    oxigeno_mg_l          NUMERIC(5, 2) NOT NULL DEFAULT 6.50 CHECK (oxigeno_mg_l >= 0.0 AND oxigeno_mg_l <= 20.0),
    actuador_estado       BOOLEAN NOT NULL,
    modo_operacion        VARCHAR(10) NOT NULL CHECK (modo_operacion IN ('AUTO', 'MANUAL')),
    calidad_dato          VARCHAR(15) NOT NULL DEFAULT 'VALIDA'
                              CHECK (calidad_dato IN ('VALIDA', 'SOSPECHOSA')),
    timestamp_dispositivo TIMESTAMPTZ,
    recibido_en           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Índice compuesto obligatorio para consultas de series de tiempo
CREATE INDEX IF NOT EXISTS idx_lecturas_dispositivo_recibido
    ON lecturas_telemetria (dispositivo_id, recibido_en DESC);

CREATE INDEX IF NOT EXISTS idx_lecturas_calidad_recibido
    ON lecturas_telemetria (calidad_dato, recibido_en DESC);

-- 5. Alertas basadas en reglas determinísticas y diagnóstico de sensor
CREATE TABLE IF NOT EXISTS alertas (
    id                BIGSERIAL PRIMARY KEY,
    dispositivo_id    INTEGER NOT NULL REFERENCES dispositivos(id) ON DELETE CASCADE,
    lectura_id        BIGINT REFERENCES lecturas_telemetria(id) ON DELETE SET NULL,
    parametro         VARCHAR(30) NOT NULL,
    valor_detectado   NUMERIC(10, 2),
    umbral_infringido VARCHAR(60) NOT NULL,
    severidad         VARCHAR(20) NOT NULL CHECK (severidad IN ('ADVERTENCIA', 'CRITICA')),
    mensaje           TEXT NOT NULL,
    estado            VARCHAR(20) NOT NULL DEFAULT 'ACTIVA'
                          CHECK (estado IN ('ACTIVA', 'RECONOCIDA', 'RESUELTA')),
    creada_en         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resuelta_en       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_alertas_dispositivo_estado
    ON alertas (dispositivo_id, estado, creada_en DESC);

CREATE INDEX IF NOT EXISTS idx_alertas_lectura
    ON alertas (lectura_id);

-- 6. Historial de transiciones de estado de conectividad (solo cambios de estado)
CREATE TABLE IF NOT EXISTS eventos_comunicacion (
    id              BIGSERIAL PRIMARY KEY,
    dispositivo_id  INTEGER NOT NULL REFERENCES dispositivos(id) ON DELETE CASCADE,
    estado_anterior VARCHAR(20) NOT NULL,
    estado_nuevo    VARCHAR(20) NOT NULL CHECK (estado_nuevo IN ('ONLINE', 'SIN_DATOS', 'OFFLINE')),
    gravedad        VARCHAR(15) NOT NULL CHECK (gravedad IN ('INFO', 'WARNING', 'CRITICAL')),
    detalle         TEXT NOT NULL,
    registrado_en   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_eventos_dispositivo_fecha
    ON eventos_comunicacion (dispositivo_id, registrado_en DESC);

-- 7. Trazabilidad de órdenes remotas MQTT hacia el ESP32
CREATE TABLE IF NOT EXISTS ordenes_control (
    id                BIGSERIAL PRIMARY KEY,
    dispositivo_id    INTEGER NOT NULL REFERENCES dispositivos(id) ON DELETE CASCADE,
    command_id        UUID NOT NULL UNIQUE,
    tipo_orden        VARCHAR(40) NOT NULL,
    payload_json      JSONB NOT NULL,
    estado            VARCHAR(20) NOT NULL DEFAULT 'ENVIADA'
                          CHECK (estado IN ('ENVIADA', 'APLICADA', 'RECHAZADA', 'EXPIRADA')),
    detalle_respuesta TEXT,
    creada_en         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actualizada_en    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ordenes_dispositivo_fecha
    ON ordenes_control (dispositivo_id, creada_en DESC);

-- 8. Auditoría forense de paquetes MQTT corruptos o fuera de rango físico
CREATE TABLE IF NOT EXISTS mensajes_rechazados (
    id             BIGSERIAL PRIMARY KEY,
    dispositivo_id INTEGER REFERENCES dispositivos(id) ON DELETE SET NULL,
    topico         VARCHAR(255) NOT NULL,
    payload_crudo  TEXT NOT NULL,
    motivo_rechazo TEXT NOT NULL,
    recibido_en    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rechazados_fecha
    ON mensajes_rechazados (recibido_en DESC);

CREATE INDEX IF NOT EXISTS idx_rechazados_dispositivo
    ON mensajes_rechazados (dispositivo_id);

-- 9. Historial de reportes PDF almacenados en Supabase Storage (bucket privado)
CREATE TABLE IF NOT EXISTS reportes_pdf (
    id               BIGSERIAL PRIMARY KEY,
    user_id          UUID NOT NULL,
    estanque_id      INTEGER NOT NULL REFERENCES estanques(id) ON DELETE CASCADE,
    dispositivo_id   INTEGER NOT NULL REFERENCES dispositivos(id) ON DELETE CASCADE,
    rango            VARCHAR(20) NOT NULL,
    nombre_archivo   VARCHAR(255) NOT NULL,
    storage_bucket   VARCHAR(80) NOT NULL DEFAULT 'reportes-pdf',
    storage_path     VARCHAR(512) NOT NULL UNIQUE,
    tamano_bytes     INTEGER NOT NULL CHECK (tamano_bytes > 0),
    indice_salud_pct NUMERIC(5, 2),
    uptime_pct       NUMERIC(5, 2),
    pearson_temp_ph  NUMERIC(6, 4),
    total_lecturas   INTEGER NOT NULL DEFAULT 0,
    creado_en        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reportes_user_fecha
    ON reportes_pdf (user_id, creado_en DESC);

CREATE INDEX IF NOT EXISTS idx_reportes_estanque
    ON reportes_pdf (estanque_id);

CREATE INDEX IF NOT EXISTS idx_reportes_dispositivo
    ON reportes_pdf (dispositivo_id);

-- Seguridad Supabase (Data API / PostgREST + Auth Multi-Usuario):
-- Habilita Row Level Security (RLS) en las 9 tablas expuestas en el esquema public.
-- Políticas TO authenticated restringidas estrictamente al dueño (auth.uid()).
ALTER TABLE public.estanques ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dispositivos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.umbrales_parametros ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lecturas_telemetria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alertas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eventos_comunicacion ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ordenes_control ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mensajes_rechazados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reportes_pdf ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "estanques_owner_all" ON public.estanques;
CREATE POLICY "estanques_owner_all" ON public.estanques
    FOR ALL TO authenticated
    USING (user_id = (select auth.uid()))
    WITH CHECK (user_id = (select auth.uid()));

DROP POLICY IF EXISTS "dispositivos_owner_all" ON public.dispositivos;
CREATE POLICY "dispositivos_owner_all" ON public.dispositivos
    FOR ALL TO authenticated
    USING (estanque_id IN (SELECT id FROM public.estanques WHERE user_id = (select auth.uid())))
    WITH CHECK (estanque_id IN (SELECT id FROM public.estanques WHERE user_id = (select auth.uid())));

DROP POLICY IF EXISTS "umbrales_owner_all" ON public.umbrales_parametros;
CREATE POLICY "umbrales_owner_all" ON public.umbrales_parametros
    FOR ALL TO authenticated
    USING (estanque_id IN (SELECT id FROM public.estanques WHERE user_id = (select auth.uid())))
    WITH CHECK (estanque_id IN (SELECT id FROM public.estanques WHERE user_id = (select auth.uid())));

DROP POLICY IF EXISTS "lecturas_owner_all" ON public.lecturas_telemetria;
CREATE POLICY "lecturas_owner_all" ON public.lecturas_telemetria
    FOR ALL TO authenticated
    USING (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())))
    WITH CHECK (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "alertas_owner_all" ON public.alertas;
CREATE POLICY "alertas_owner_all" ON public.alertas
    FOR ALL TO authenticated
    USING (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())))
    WITH CHECK (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "eventos_owner_all" ON public.eventos_comunicacion;
CREATE POLICY "eventos_owner_all" ON public.eventos_comunicacion
    FOR ALL TO authenticated
    USING (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())))
    WITH CHECK (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "ordenes_owner_all" ON public.ordenes_control;
CREATE POLICY "ordenes_owner_all" ON public.ordenes_control
    FOR ALL TO authenticated
    USING (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())))
    WITH CHECK (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "rechazados_owner_all" ON public.mensajes_rechazados;
CREATE POLICY "rechazados_owner_all" ON public.mensajes_rechazados
    FOR ALL TO authenticated
    USING (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())))
    WITH CHECK (dispositivo_id IN (SELECT d.id FROM public.dispositivos d JOIN public.estanques e ON e.id = d.estanque_id WHERE e.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "reportes_owner_all" ON public.reportes_pdf;
CREATE POLICY "reportes_owner_all" ON public.reportes_pdf
    FOR ALL TO authenticated
    USING (user_id = (select auth.uid()))
    WITH CHECK (user_id = (select auth.uid()));

COMMIT;
