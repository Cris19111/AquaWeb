-- ============================================================================
-- AquaWeb IoT — Script de Datos Semilla Realistas (Últimos 7 días / 168 horas)
-- Variables físicas activas: pH (PH0-14 + ADS1115) y Temperatura (DROK DS18B20)
-- Idempotente: seguro para re-ejecutar sin duplicar registros base.
-- ============================================================================

BEGIN;

-- 1. Estanque piloto acuícola (Chame, Panamá Oeste)
INSERT INTO estanques (nombre, ubicacion, especie, volumen_m3, activo)
VALUES (
    'Estanque #1 - Chame',
    'Chame, Panamá Oeste, Panamá',
    'Por definir',
    4500.00,
    TRUE
)
ON CONFLICT (nombre) DO NOTHING;

-- 2. Dispositivo ESP32 principal
INSERT INTO dispositivos (
    estanque_id,
    client_id_mqtt,
    nombre,
    estado_conexion,
    modo_operacion,
    actuador_activo,
    intervalo_pub_seg,
    ultimo_latido
)
SELECT
    e.id,
    'estanque-01',
    'Nodo AITRIP ESP32 Estanque #1',
    'ONLINE',
    'AUTO',
    FALSE,
    5,
    NOW() - INTERVAL '3 seconds'
FROM estanques e
WHERE e.nombre = 'Estanque #1 - Chame'
ON CONFLICT (client_id_mqtt) DO NOTHING;

-- 3. Umbrales óptimos y físicos de referencia para pH, Temperatura y Oxígeno Disuelto
INSERT INTO umbrales_parametros (estanque_id, parametro, min_optimo, max_optimo, min_fisico, max_fisico, unidad)
SELECT e.id, v.parametro, v.min_opt, v.max_opt, v.min_fis, v.max_fis, v.unidad
FROM estanques e
CROSS JOIN (
    VALUES
        ('ph',          6.50,  9.50,  0.00, 14.00, 'pH'),
        ('temperatura', 20.00, 30.00, -5.00, 60.00, '°C'),
        ('oxigeno',      5.00,  9.00,  0.00, 20.00, 'mg/L')
) AS v(parametro, min_opt, max_opt, min_fis, max_fis, unidad)
WHERE e.nombre = 'Estanque #1 - Chame'
ON CONFLICT (estanque_id, parametro) DO NOTHING;

-- 4. Telemetría realista de los últimos 7 días (168 lecturas horarias determinísticas)
--    Correlación positiva moderada Temperatura vs. pH por fotosíntesis diurna
DO $$
DECLARE
    v_dev_id INTEGER;
    v_count  BIGINT;
BEGIN
    SELECT id INTO v_dev_id FROM dispositivos WHERE client_id_mqtt = 'estanque-01' LIMIT 1;
    SELECT COUNT(*) INTO v_count FROM lecturas_telemetria WHERE dispositivo_id = v_dev_id;

    IF v_dev_id IS NOT NULL AND v_count = 0 THEN
        INSERT INTO lecturas_telemetria (
            dispositivo_id,
            ph,
            temperatura_c,
            oxigeno_mg_l,
            actuador_estado,
            modo_operacion,
            calidad_dato,
            timestamp_dispositivo,
            recibido_en
        )
        SELECT
            v_dev_id,
            ROUND((
                7.90
                + 0.62 * SIN(EXTRACT(EPOCH FROM ts) / 86400.0 * 2.0 * PI() - 1.5)
                + CASE WHEN idx BETWEEN 42 AND 44 THEN 1.35 ELSE 0.0 END
                + CASE WHEN idx BETWEEN 118 AND 120 THEN -1.45 ELSE 0.0 END
                + ((idx % 7) - 3) * 0.04
            )::NUMERIC, 2) AS ph_val,
            ROUND((
                27.05
                + 2.15 * SIN(EXTRACT(EPOCH FROM ts) / 86400.0 * 2.0 * PI() - 1.6)
                + CASE WHEN idx BETWEEN 134 AND 136 THEN 1.95 ELSE 0.0 END
                + ((idx % 5) - 2) * 0.08
            )::NUMERIC, 2) AS temp_val,
            ROUND((
                6.70
                + 1.15 * SIN(EXTRACT(EPOCH FROM ts) / 86400.0 * 2.0 * PI() - 1.5)
                - CASE WHEN idx BETWEEN 134 AND 136 THEN 2.35 ELSE 0.0 END
                + ((idx % 5) - 2) * 0.06
            )::NUMERIC, 2) AS oxigeno_val,
            (idx BETWEEN 134 AND 136) AS act_val,
            'AUTO',
            CASE WHEN idx IN (90, 91) THEN 'SOSPECHOSA' ELSE 'VALIDA' END,
            ts,
            ts + INTERVAL '1 second'
        FROM (
            SELECT
                ROW_NUMBER() OVER () - 1 AS idx,
                gs AS ts
            FROM generate_series(
                NOW() - INTERVAL '167 hours',
                NOW(),
                INTERVAL '1 hour'
            ) AS gs
        ) series;

        -- 5. Alertas históricas + 1 alerta activa de ejemplo
        INSERT INTO alertas (
            dispositivo_id, lectura_id, parametro, valor_detectado,
            umbral_infringido, severidad, mensaje, estado, creada_en, resuelta_en
        )
        VALUES
            (
                v_dev_id, NULL, 'ph', 9.75, '> 9.50 pH', 'ADVERTENCIA',
                'pH elevado por alta fotosíntesis vespertina; aireador activado automáticamente.',
                'RESUELTA', NOW() - INTERVAL '5 days', NOW() - INTERVAL '4 days 21 hours'
            ),
            (
                v_dev_id, NULL, 'temperatura', 31.35, '> 30.00 °C', 'CRITICA',
                'Temperatura superficial excedió el límite óptimo de 30.0 °C durante pico solar.',
                'RESUELTA', NOW() - INTERVAL '1 day 12 hours', NOW() - INTERVAL '1 day 9 hours'
            ),
            (
                v_dev_id, NULL, 'ph', 6.18, '< 6.50 pH', 'ADVERTENCIA',
                'Descenso de pH en madrugada por respiración del cultivo; recambio parcial activado.',
                'RECONOCIDA', NOW() - INTERVAL '2 days', NULL
            ),
            (
                v_dev_id, NULL, 'sensor_congelado', 7.90, 'mantenimiento_sensor', 'ADVERTENCIA',
                'Posible sonda pH congelada detectada en lecturas consecutivas; verificar calibración DuvinDD.',
                'ACTIVA', NOW() - INTERVAL '6 hours', NULL
            );

        -- 6. Eventos de comunicación (transiciones reales de conectividad)
        INSERT INTO eventos_comunicacion (
            dispositivo_id, estado_anterior, estado_nuevo, gravedad, detalle, registrado_en
        )
        VALUES
            (v_dev_id, 'INICIAL', 'ONLINE', 'INFO', 'Nodo AITRIP ESP32 conectado al broker MQTT (ONLINE retenido).', NOW() - INTERVAL '7 days'),
            (v_dev_id, 'ONLINE', 'SIN_DATOS', 'WARNING', 'Sin telemetría durante 20.4 s (umbral 15 s).', NOW() - INTERVAL '4 days 6 hours'),
            (v_dev_id, 'SIN_DATOS', 'ONLINE', 'INFO', 'Telemetría restablecida tras reconexión Wi-Fi.', NOW() - INTERVAL '4 days 5 hours 58 minutes'),
            (v_dev_id, 'ONLINE', 'OFFLINE', 'CRITICAL', 'Desconexión abrupta detectada vía Testamento LWT del broker.', NOW() - INTERVAL '2 days 3 hours'),
            (v_dev_id, 'OFFLINE', 'ONLINE', 'INFO', 'Nodo ESP32 recuperado tras backoff exponencial.', NOW() - INTERVAL '2 days 2 hours 55 minutes');

        -- 7. Historial de órdenes remotas de ejemplo
        INSERT INTO ordenes_control (
            dispositivo_id, command_id, tipo_orden, payload_json, estado, detalle_respuesta, creada_en, actualizada_en
        )
        VALUES
            (
                v_dev_id, '11111111-1111-4111-8111-111111111111', 'CONTROL_ACTUADOR',
                '{"modo": "MANUAL", "actuador": 1}'::JSONB, 'APLICADA',
                'Relé JESSINIE / Bomba DaToo encendida en modo MANUAL por orden remota.',
                NOW() - INTERVAL '3 days 17 hours', NOW() - INTERVAL '3 days 17 hours' + INTERVAL '2 seconds'
            ),
            (
                v_dev_id, '22222222-2222-4222-8222-222222222222', 'CAMBIO_MODO',
                '{"modo": "AUTO"}'::JSONB, 'APLICADA',
                'Modo AUTO restaurado correctamente.',
                NOW() - INTERVAL '3 days 15 hours', NOW() - INTERVAL '3 days 15 hours' + INTERVAL '1 second'
            ),
            (
                v_dev_id, '33333333-3333-4333-8333-333333333333', 'ACTUALIZAR_UMBRALES',
                '{"parametro": "ph", "min_optimo": 6.5, "max_optimo": 9.5}'::JSONB, 'APLICADA',
                'Umbrales de pH sincronizados con el nodo.',
                NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day' + INTERVAL '2 seconds'
            ),
            (
                v_dev_id, '44444444-4444-4444-8444-444444444444', 'CONTROL_ACTUADOR',
                '{"modo": "MANUAL", "actuador": 1}'::JSONB, 'EXPIRADA',
                'Sin acuse de recibo (ordenes_ack) tras 15 s durante microcorte de red.',
                NOW() - INTERVAL '2 days 3 hours', NOW() - INTERVAL '2 days 3 hours' + INTERVAL '15 seconds'
            );

        -- 8. Mensajes rechazados (auditoría forense de ejemplo)
        INSERT INTO mensajes_rechazados (topico, payload_crudo, motivo_rechazo, recibido_en)
        VALUES
            (
                'utp/ds8/grupo/aquaweb/estanque-01/telemetria',
                '{"ph": 19.8, "temperatura_c": 27.1, "actuador_estado": false, "modo_operacion": "AUTO"}',
                'Validación de telemetría fallida: ph: ph fuera de rango físico [0.0, 14.0]: 19.8.',
                NOW() - INTERVAL '2 days 11 hours'
            ),
            (
                'utp/ds8/grupo/aquaweb/estanque-01/telemetria',
                '{ph: 7.6, temperatura_c: NaN',
                'JSON corrupto o con NaN/Infinity.',
                NOW() - INTERVAL '1 day 4 hours'
            );
    END IF;
END $$;

COMMIT;
