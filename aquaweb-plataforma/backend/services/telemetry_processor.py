"""Procesador de telemetría: validación estricta, detección de fallos de sensor,
alertas con histéresis/cooldown, semilla determinística y buffer local JSONL.
"""

from __future__ import annotations

from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
import json
import logging
import math
from typing import Any

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from backend.config import DEFAULT_THRESHOLDS, MAX_ABRUPT_JUMP, settings
from backend.models import (
    Alerta,
    Dispositivo,
    Estanque,
    EventoComunicacion,
    LecturaTelemetria,
    MensajeRechazado,
    OrdenControl,
    UmbralParametro,
    utcnow,
)
from backend.schemas import TelemetryPayloadIn
from backend.services.auth import AuthUser
from backend.services.buffer import LocalTelemetryBuffer
from backend.services.ws_manager import LiveWebSocketManager

logger = logging.getLogger("aquaweb.telemetry")

PARAM_FIELD_MAP: dict[str, str] = {
    "ph": "ph",
    "temperatura": "temperatura_c",
    "oxigeno": "oxigeno_mg_l",
}


def ensure_default_entities(db: Session, client_id_mqtt: str) -> Dispositivo:
    """Garantiza la existencia del estanque, umbrales base (pH y Temperatura) y dispositivo MQTT."""
    device = db.scalar(select(Dispositivo).where(Dispositivo.client_id_mqtt == client_id_mqtt))
    if device is not None:
        return device

    estanque = db.scalar(select(Estanque).order_by(Estanque.id.asc()))
    if estanque is None:
        estanque = Estanque(
            nombre="Estanque #1 - Chame",
            ubicacion="Chame, Panamá Oeste, Panamá",
            especie="Por definir",
            volumen_m3=4500.0,
            activo=True,
        )
        db.add(estanque)
        db.flush()

    existing_params = {
        u.parametro
        for u in db.scalars(select(UmbralParametro).where(UmbralParametro.estanque_id == estanque.id))
    }
    for param, cfg in DEFAULT_THRESHOLDS.items():
        if param not in existing_params:
            db.add(
                UmbralParametro(
                    estanque_id=estanque.id,
                    parametro=param,
                    min_optimo=float(cfg["min_optimo"]),
                    max_optimo=float(cfg["max_optimo"]),
                    min_fisico=float(cfg["min_fisico"]),
                    max_fisico=float(cfg["max_fisico"]),
                    unidad=str(cfg["unidad"]),
                )
            )

    device = Dispositivo(
        estanque_id=estanque.id,
        client_id_mqtt=client_id_mqtt,
        nombre=f"Nodo AITRIP ESP32 ({client_id_mqtt})",
        estado_conexion="OFFLINE",
        modo_operacion="AUTO",
        actuador_activo=False,
        intervalo_pub_seg=settings.default_pub_interval_seg,
    )
    db.add(device)
    db.flush()
    return device


def ensure_user_pond_and_device(
    db: Session,
    user: AuthUser,
    requested_device_id: str | None = None,
) -> Dispositivo:
    """Garantiza un estanque y dispositivo aislados para el usuario autenticado."""
    user_ponds = list(
        db.scalars(select(Estanque).where(Estanque.user_id == user.id).order_by(Estanque.id.asc()))
    )
    if user_ponds:
        pond_ids = [p.id for p in user_ponds]
        if requested_device_id:
            dev = db.scalar(
                select(Dispositivo).where(
                    Dispositivo.estanque_id.in_(pond_ids),
                    Dispositivo.client_id_mqtt == requested_device_id,
                )
            )
            if dev is not None:
                return dev
        dev = db.scalar(
            select(Dispositivo).where(Dispositivo.estanque_id.in_(pond_ids)).order_by(Dispositivo.id.asc())
        )
        if dev is not None:
            return dev

    # Si no tiene estanque propio, reclamar un estanque semilla sin dueño (user_id IS NULL)
    unclaimed = db.scalar(select(Estanque).where(Estanque.user_id.is_(None)).order_by(Estanque.id.asc()))
    if unclaimed is not None:
        unclaimed.user_id = user.id
        db.flush()
        dev = db.scalar(
            select(Dispositivo).where(Dispositivo.estanque_id == unclaimed.id).order_by(Dispositivo.id.asc())
        )
        if dev is not None:
            return dev

    # Crear estanque y dispositivo completamente aislados para este usuario
    label = (user.email or user.id)[:40]
    short_uid = user.id.replace("-", "")[:8]
    estanque = Estanque(
        user_id=user.id,
        nombre=f"Estanque de {label} ({short_uid})",
        ubicacion="Chame, Panamá Oeste, Panamá",
        especie="Por definir",
        volumen_m3=4500.0,
        activo=True,
    )
    db.add(estanque)
    db.flush()

    for param, cfg in DEFAULT_THRESHOLDS.items():
        db.add(
            UmbralParametro(
                estanque_id=estanque.id,
                parametro=param,
                min_optimo=float(cfg["min_optimo"]),
                max_optimo=float(cfg["max_optimo"]),
                min_fisico=float(cfg["min_fisico"]),
                max_fisico=float(cfg["max_fisico"]),
                unidad=str(cfg["unidad"]),
            )
        )

    client_id = f"estanque-{short_uid}"
    device = Dispositivo(
        estanque_id=estanque.id,
        client_id_mqtt=client_id,
        nombre=f"Nodo AITRIP ESP32 ({client_id})",
        estado_conexion="OFFLINE",
        modo_operacion="AUTO",
        actuador_activo=False,
        intervalo_pub_seg=settings.default_pub_interval_seg,
    )
    db.add(device)
    db.flush()
    return device


def seed_demo_history_if_empty(db: Session, client_id_mqtt: str) -> dict[str, int]:
    """Siembra 7 días (168 h) de telemetría determinística de pH y Temperatura si el dispositivo no tiene lecturas."""
    device = ensure_default_entities(db, client_id_mqtt)
    existing_count = db.scalar(
        select(func.count(LecturaTelemetria.id)).where(LecturaTelemetria.dispositivo_id == device.id)
    ) or 0
    if existing_count > 0:
        return {"seeded_readings": 0}

    now = utcnow()
    base_ts = now - timedelta(hours=167)
    rows: list[LecturaTelemetria] = []
    for idx in range(168):
        ts = base_ts + timedelta(hours=idx)
        day_phase = ((ts.hour + ts.minute / 60.0) / 24.0) * 2.0 * math.pi
        ph_val = 7.90 + 0.62 * math.sin(day_phase - 1.5) + ((idx % 7) - 3) * 0.04
        if 42 <= idx <= 44:
            ph_val += 1.35
        if 118 <= idx <= 120:
            ph_val -= 1.45

        temp_val = 27.05 + 2.15 * math.sin(day_phase - 1.6) + ((idx % 5) - 2) * 0.08
        oxigeno_val = 6.70 + 1.15 * math.sin(day_phase - 1.5) + ((idx % 5) - 2) * 0.06
        if 134 <= idx <= 136:
            temp_val += 1.95
            oxigeno_val -= 2.35

        ph_val = round(max(0.0, min(14.0, ph_val)), 2)
        temp_val = round(max(-5.0, min(60.0, temp_val)), 2)
        oxigeno_val = round(max(0.0, min(20.0, oxigeno_val)), 2)
        act_val = oxigeno_val < 5.0
        calidad = "SOSPECHOSA" if idx in (90, 91) else "VALIDA"

        rows.append(
            LecturaTelemetria(
                dispositivo_id=device.id,
                ph=ph_val,
                temperatura_c=temp_val,
                oxigeno_mg_l=oxigeno_val,
                actuador_estado=act_val,
                modo_operacion="AUTO",
                calidad_dato=calidad,
                timestamp_dispositivo=ts,
                recibido_en=ts + timedelta(seconds=1),
            )
        )
    db.add_all(rows)

    device.estado_conexion = "ONLINE"
    device.ultimo_latido = now - timedelta(seconds=3)
    device.modo_operacion = "AUTO"
    device.actuador_activo = bool(rows[-1].actuador_estado)

    if (db.scalar(select(func.count(Alerta.id)).where(Alerta.dispositivo_id == device.id)) or 0) == 0:
        db.add_all(
            [
                Alerta(
                    dispositivo_id=device.id,
                    parametro="ph",
                    valor_detectado=9.75,
                    umbral_infringido="> 9.50 pH",
                    severidad="ADVERTENCIA",
                    mensaje="pH elevado por alta fotosíntesis vespertina; aireador activado automáticamente.",
                    estado="RESUELTA",
                    creada_en=now - timedelta(days=5),
                    resuelta_en=now - timedelta(days=4, hours=21),
                ),
                Alerta(
                    dispositivo_id=device.id,
                    parametro="temperatura",
                    valor_detectado=31.35,
                    umbral_infringido="> 30.00 °C",
                    severidad="CRITICA",
                    mensaje="Temperatura superficial excedió 30.0 °C durante pico solar.",
                    estado="RESUELTA",
                    creada_en=now - timedelta(days=1, hours=12),
                    resuelta_en=now - timedelta(days=1, hours=9),
                ),
                Alerta(
                    dispositivo_id=device.id,
                    parametro="sensor_congelado",
                    valor_detectado=7.90,
                    umbral_infringido="mantenimiento_sensor",
                    severidad="ADVERTENCIA",
                    mensaje="Posible sonda pH congelada detectada en ciclos consecutivos; verificar calibración DuvinDD.",
                    estado="ACTIVA",
                    creada_en=now - timedelta(hours=6),
                    resuelta_en=None,
                ),
            ]
        )

    if (db.scalar(select(func.count(EventoComunicacion.id)).where(EventoComunicacion.dispositivo_id == device.id)) or 0) == 0:
        db.add_all(
            [
                EventoComunicacion(
                    dispositivo_id=device.id,
                    estado_anterior="INICIAL",
                    estado_nuevo="ONLINE",
                    gravedad="INFO",
                    detalle="Nodo AITRIP ESP32 conectado al broker MQTT (ONLINE retenido).",
                    registrado_en=now - timedelta(days=7),
                ),
                EventoComunicacion(
                    dispositivo_id=device.id,
                    estado_anterior="ONLINE",
                    estado_nuevo="SIN_DATOS",
                    gravedad="WARNING",
                    detalle="Sin telemetría durante 20.4 s (umbral 15 s).",
                    registrado_en=now - timedelta(days=4, hours=6),
                ),
                EventoComunicacion(
                    dispositivo_id=device.id,
                    estado_anterior="SIN_DATOS",
                    estado_nuevo="ONLINE",
                    gravedad="INFO",
                    detalle="Telemetría restablecida tras reconexión Wi-Fi.",
                    registrado_en=now - timedelta(days=4, hours=5, minutes=58),
                ),
            ]
        )

    if (db.scalar(select(func.count(OrdenControl.id)).where(OrdenControl.dispositivo_id == device.id)) or 0) == 0:
        db.add_all(
            [
                OrdenControl(
                    dispositivo_id=device.id,
                    command_id="11111111-1111-4111-8111-111111111111",
                    tipo_orden="CONTROL_ACTUADOR",
                    payload_json={"modo": "MANUAL", "actuador": 1},
                    estado="APLICADA",
                    detalle_respuesta="Relé JESSINIE / Bomba DaToo encendida en modo MANUAL por orden remota.",
                    creada_en=now - timedelta(days=3, hours=17),
                    actualizada_en=now - timedelta(days=3, hours=17) + timedelta(seconds=2),
                ),
                OrdenControl(
                    dispositivo_id=device.id,
                    command_id="22222222-2222-4222-8222-222222222222",
                    tipo_orden="CAMBIO_MODO",
                    payload_json={"modo": "AUTO"},
                    estado="APLICADA",
                    detalle_respuesta="Modo AUTO restaurado correctamente.",
                    creada_en=now - timedelta(days=3, hours=15),
                    actualizada_en=now - timedelta(days=3, hours=15) + timedelta(seconds=1),
                ),
            ]
        )

    if (db.scalar(select(func.count(MensajeRechazado.id))) or 0) == 0:
        db.add_all(
            [
                MensajeRechazado(
                    topico=f"utp/ds8/{settings.mqtt_grupo}/aquaweb/{client_id_mqtt}/telemetria",
                    payload_crudo='{"ph": 19.8, "temperatura_c": 27.1, "actuador_estado": false, "modo_operacion": "AUTO"}',
                    motivo_rechazo="Validación de telemetría fallida: ph: 'ph' fuera de rango físico [0.0, 14.0]: 19.8.",
                    recibido_en=now - timedelta(days=2, hours=11),
                ),
                MensajeRechazado(
                    topico=f"utp/ds8/{settings.mqtt_grupo}/aquaweb/{client_id_mqtt}/telemetria",
                    payload_crudo="{ph: 7.6, temperatura_c: NaN",
                    motivo_rechazo="JSON corrupto o con NaN/Infinity.",
                    recibido_en=now - timedelta(days=1, hours=4),
                ),
            ]
        )

    return {"seeded_readings": len(rows)}


def _reject_nan_constant(val: str) -> Any:
    raise ValueError(f"Constante JSON no permitida: {val}")


class TelemetryProcessor:
    """Procesa telemetría MQTT con validación, calidad de datos, alertas y resiliencia."""

    def __init__(
        self,
        session_factory: sessionmaker,
        buffer: LocalTelemetryBuffer,
        ws: LiveWebSocketManager | None = None,
        frozen_cycles: int | None = None,
        resolve_cycles: int | None = None,
    ) -> None:
        self.session_factory = session_factory
        self.buffer = buffer
        self.ws = ws
        self.frozen_cycles = frozen_cycles or settings.frozen_sensor_cycles
        self.resolve_cycles = resolve_cycles or settings.alert_resolve_cycles

        # Historial corto en memoria por dispositivo para detectar congelamiento y saltos (pH, Temp, DO)
        self._recent_vectors: dict[str, deque[tuple[float, float, float]]] = defaultdict(
            lambda: deque(maxlen=max(self.frozen_cycles, 5))
        )
        self._last_reading_meta: dict[str, tuple[datetime, dict[str, float]]] = {}
        # Histéresis de resolución: ciclos consecutivos en rango óptimo por (device_id, parametro)
        self._healthy_streaks: dict[tuple[int, str], int] = defaultdict(int)

    def validate_raw_payload(self, payload_bytes: bytes) -> tuple[TelemetryPayloadIn | None, str | None]:
        """Decodifica UTF-8, rechaza NaN/Infinity y valida esquema Pydantic + rangos físicos."""
        try:
            text = payload_bytes.decode("utf-8")
        except UnicodeDecodeError as err:
            return None, f"Error de decodificación UTF-8: {err}"

        if not text.strip():
            return None, "Payload vacío."

        try:
            raw_obj = json.loads(text, parse_constant=_reject_nan_constant)
        except Exception as err:
            return None, f"JSON corrupto o con NaN/Infinity: {err}"

        if not isinstance(raw_obj, dict):
            return None, f"El payload debe ser un objeto JSON, recibido {type(raw_obj).__name__}."

        # Compatibilidad con el firmware del Avance 3 (temperatura, actuador, modo)
        if "temperatura_c" not in raw_obj and "temperatura" in raw_obj:
            raw_obj = dict(raw_obj)
            raw_obj["temperatura_c"] = raw_obj["temperatura"]
            if "actuador_estado" not in raw_obj and "actuador" in raw_obj:
                raw_obj["actuador_estado"] = raw_obj["actuador"]
            if "modo_operacion" not in raw_obj and "modo" in raw_obj:
                raw_obj["modo_operacion"] = raw_obj["modo"]

        try:
            validated = TelemetryPayloadIn.model_validate(raw_obj)
            return validated, None
        except ValidationError as err:
            reasons = "; ".join(f"{'.'.join(str(x) for x in e['loc'])}: {e['msg']}" for e in err.errors())
            return None, f"Validación de telemetría fallida: {reasons}"

    def _detect_sensor_faults(
        self,
        device_key: str,
        payload: TelemetryPayloadIn,
        now: datetime,
    ) -> tuple[str, list[tuple[str, str, float]]]:
        """Detecta sensor congelado (N ciclos idénticos) y saltos abruptos improbables en pH/Temp/DO."""
        faults: list[tuple[str, str, float]] = []
        vec = (payload.ph, payload.temperatura_c, payload.oxigeno_mg_l)
        history = self._recent_vectors[device_key]
        history.append(vec)

        if len(history) >= self.frozen_cycles and len(set(list(history)[-self.frozen_cycles :])) == 1:
            faults.append(
                (
                    "sensor_congelado",
                    f"Valores exactamente idénticos durante {self.frozen_cycles} ciclos consecutivos "
                    f"(pH={payload.ph}, Temp={payload.temperatura_c} °C, DO={payload.oxigeno_mg_l} mg/L).",
                    payload.ph,
                )
            )

        current_map = {
            "ph": payload.ph,
            "temperatura": payload.temperatura_c,
            "oxigeno": payload.oxigeno_mg_l,
        }
        prev = self._last_reading_meta.get(device_key)
        if prev is not None:
            prev_ts, prev_vals = prev
            dt_sec = abs((now - prev_ts).total_seconds())
            if dt_sec <= 30.0:
                for param, max_delta in MAX_ABRUPT_JUMP.items():
                    delta = abs(current_map[param] - prev_vals[param])
                    if delta > max_delta:
                        faults.append(
                            (
                                f"salto_{param}",
                                f"Salto abrupto improbable en '{param}': Δ={delta:.2f} en {dt_sec:.1f} s "
                                f"(límite {max_delta:.2f}). Revisar sonda.",
                                current_map[param],
                            )
                        )

        self._last_reading_meta[device_key] = (now, current_map)
        quality = "SOSPECHOSA" if faults else "VALIDA"
        return quality, faults

    def _upsert_active_alert(
        self,
        db: Session,
        device_id: int,
        lectura_id: int,
        parametro: str,
        valor: float,
        umbral_str: str,
        severidad: str,
        mensaje: str,
    ) -> Alerta:
        """Crea alerta o actualiza la alerta activa existente (anti-ruido / sin duplicados)."""
        existing = db.scalar(
            select(Alerta)
            .where(
                Alerta.dispositivo_id == device_id,
                Alerta.parametro == parametro,
                Alerta.estado.in_(("ACTIVA", "RECONOCIDA")),
            )
            .order_by(Alerta.creada_en.desc())
        )
        if existing is not None:
            existing.lectura_id = lectura_id
            existing.valor_detectado = valor
            existing.umbral_infringido = umbral_str
            existing.severidad = severidad
            existing.mensaje = mensaje
            return existing

        alerta = Alerta(
            dispositivo_id=device_id,
            lectura_id=lectura_id,
            parametro=parametro,
            valor_detectado=valor,
            umbral_infringido=umbral_str,
            severidad=severidad,
            mensaje=mensaje,
            estado="ACTIVA",
        )
        db.add(alerta)
        return alerta

    def _evaluate_thresholds_with_hysteresis(
        self,
        db: Session,
        device: Dispositivo,
        lectura: LecturaTelemetria,
        now: datetime,
    ) -> None:
        """Evalúa umbrales óptimos con histéresis para evitar inundación de alertas."""
        umbrales = list(
            db.scalars(select(UmbralParametro).where(UmbralParametro.estanque_id == device.estanque_id))
        )
        for u in umbrales:
            field_name = PARAM_FIELD_MAP.get(u.parametro)
            if not field_name:
                continue
            val = float(getattr(lectura, field_name))
            span = max(u.max_optimo - u.min_optimo, 0.1)
            key = (device.id, u.parametro)

            if val < u.min_optimo or val > u.max_optimo:
                self._healthy_streaks[key] = 0
                desv = (u.min_optimo - val) if val < u.min_optimo else (val - u.max_optimo)
                severidad = "CRITICA" if desv >= 0.15 * span else "ADVERTENCIA"
                umbral_str = (
                    f"< {u.min_optimo:.2f} {u.unidad}"
                    if val < u.min_optimo
                    else f"> {u.max_optimo:.2f} {u.unidad}"
                )
                msg = (
                    f"{u.parametro.upper()} fuera de rango óptimo ({val:.2f} {u.unidad}; "
                    f"óptimo {u.min_optimo:.2f}–{u.max_optimo:.2f} {u.unidad})."
                )
                self._upsert_active_alert(
                    db, device.id, lectura.id, u.parametro, val, umbral_str, severidad, msg
                )
            else:
                self._healthy_streaks[key] += 1
                if self._healthy_streaks[key] >= self.resolve_cycles:
                    activas = list(
                        db.scalars(
                            select(Alerta).where(
                                Alerta.dispositivo_id == device.id,
                                Alerta.parametro == u.parametro,
                                Alerta.estado.in_(("ACTIVA", "RECONOCIDA")),
                            )
                        )
                    )
                    for al in activas:
                        al.estado = "RESUELTA"
                        al.resuelta_en = now

    def _persist_validated_record(
        self,
        db: Session,
        device_id_mqtt: str,
        payload: TelemetryPayloadIn,
        calidad_dato: str,
        faults: list[tuple[str, str, float]],
        recibido_en: datetime,
    ) -> dict[str, Any]:
        device = ensure_default_entities(db, device_id_mqtt)
        prev_status = device.estado_conexion
        device.ultimo_latido = recibido_en
        device.modo_operacion = payload.modo_operacion
        device.actuador_activo = payload.actuador_estado
        if prev_status != "ONLINE":
            device.estado_conexion = "ONLINE"
            db.add(
                EventoComunicacion(
                    dispositivo_id=device.id,
                    estado_anterior=prev_status,
                    estado_nuevo="ONLINE",
                    gravedad="INFO",
                    detalle="Telemetría recibida: enlace restablecido a ONLINE.",
                    registrado_en=recibido_en,
                )
            )

        lectura = LecturaTelemetria(
            dispositivo_id=device.id,
            ph=payload.ph,
            temperatura_c=payload.temperatura_c,
            oxigeno_mg_l=payload.oxigeno_mg_l,
            actuador_estado=payload.actuador_estado,
            modo_operacion=payload.modo_operacion,
            calidad_dato=calidad_dato,
            timestamp_dispositivo=payload.timestamp_dispositivo,
            recibido_en=recibido_en,
        )
        db.add(lectura)
        db.flush()

        for fault_param, fault_msg, fault_val in faults:
            self._upsert_active_alert(
                db=db,
                device_id=device.id,
                lectura_id=lectura.id,
                parametro=fault_param,
                valor=fault_val,
                umbral_str="mantenimiento_sensor",
                severidad="ADVERTENCIA",
                mensaje=fault_msg,
            )

        self._evaluate_thresholds_with_hysteresis(db, device, lectura, recibido_en)
        estanque = db.get(Estanque, device.estanque_id)
        owner_user_id = str(estanque.user_id) if estanque and estanque.user_id else None

        return {
            "event": "telemetry",
            "owner_user_id": owner_user_id,
            "device_id": device.client_id_mqtt,
            "estado_conexion": device.estado_conexion,
            "modo_operacion": device.modo_operacion,
            "actuador_activo": device.actuador_activo,
            "reading": {
                "id": lectura.id,
                "dispositivo_id": device.id,
                "ph": lectura.ph,
                "temperatura_c": lectura.temperatura_c,
                "oxigeno_mg_l": lectura.oxigeno_mg_l,
                "actuador_estado": lectura.actuador_estado,
                "modo_operacion": lectura.modo_operacion,
                "calidad_dato": lectura.calidad_dato,
                "recibido_en": recibido_en.isoformat(),
            },
        }

    def drain_buffer(self) -> int:
        """Drena en lote las lecturas almacenadas en buffer_pendiente.jsonl hacia la BD."""
        if self.buffer.pending_count() == 0:
            return 0

        def _persist_one(record: dict[str, Any]) -> None:
            payload = TelemetryPayloadIn.model_validate(record["payload"])
            recibido_en = datetime.fromisoformat(record["recibido_en"])
            with self.session_factory() as db:
                self._persist_validated_record(
                    db=db,
                    device_id_mqtt=record["device_id"],
                    payload=payload,
                    calidad_dato=record.get("calidad_dato", "VALIDA"),
                    faults=[],
                    recibido_en=recibido_en,
                )
                db.commit()

        drained = self.buffer.drain(_persist_one)
        if drained:
            logger.info("Drenadas %d lecturas desde buffer local hacia base de datos.", drained)
        return drained

    def process_raw_telemetry(
        self,
        topic: str,
        payload_bytes: bytes,
        device_id_mqtt: str,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Punto de entrada principal del worker MQTT para tramas de telemetría."""
        ts = now or utcnow()
        validated, err_msg = self.validate_raw_payload(payload_bytes)
        if err_msg or validated is None:
            crudo = payload_bytes.decode("utf-8", errors="replace")[:4000]
            logger.warning("Telemetría rechazada en %s: %s", topic, err_msg)
            owner_user_id: str | None = None
            try:
                with self.session_factory() as db:
                    dev = db.scalar(select(Dispositivo).where(Dispositivo.client_id_mqtt == device_id_mqtt))
                    if dev is not None:
                        est = db.get(Estanque, dev.estanque_id)
                        if est and est.user_id:
                            owner_user_id = str(est.user_id)
                    db.add(
                        MensajeRechazado(
                            dispositivo_id=dev.id if dev is not None else None,
                            topico=topic,
                            payload_crudo=crudo,
                            motivo_rechazo=err_msg or "Error de validación desconocido.",
                            recibido_en=ts,
                        )
                    )
                    db.commit()
            except SQLAlchemyError as db_err:
                logger.error("No se pudo auditar mensaje rechazado (BD caída): %s", db_err)
            if self.ws is not None:
                self.ws.broadcast_threadsafe(
                    {"event": "rejected_message", "topico": topic, "motivo": err_msg, "recibido_en": ts.isoformat()},
                    target_user_id=owner_user_id,
                )
            return {"status": "rejected", "reason": err_msg}

        dev_key = validated.device_id or device_id_mqtt
        calidad_dato, faults = self._detect_sensor_faults(dev_key, validated, ts)

        try:
            self.drain_buffer()
            with self.session_factory() as db:
                event_payload = self._persist_validated_record(
                    db=db,
                    device_id_mqtt=dev_key,
                    payload=validated,
                    calidad_dato=calidad_dato,
                    faults=faults,
                    recibido_en=ts,
                )
                db.commit()
            if self.ws is not None:
                owner_id = event_payload.pop("owner_user_id", None)
                self.ws.broadcast_threadsafe(event_payload, target_user_id=owner_id)
            return {"status": "persisted", "calidad_dato": calidad_dato, "faults": len(faults)}
        except SQLAlchemyError as db_err:
            logger.error("Base de datos no disponible (%s). Guardando lectura en buffer local.", db_err)
            self.buffer.append(
                {
                    "device_id": dev_key,
                    "topico": topic,
                    "calidad_dato": calidad_dato,
                    "recibido_en": ts.isoformat(),
                    "payload": validated.model_dump(mode="json"),
                }
            )
            return {"status": "buffered", "pending": self.buffer.pending_count()}
