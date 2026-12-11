"""API REST + WebSocket (/ws/live) FastAPI para la plataforma AquaWeb IoT."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import json
import logging
from typing import Any
import uuid

from fastapi import Depends, FastAPI, HTTPException, Query, Response, WebSocket, WebSocketDisconnect, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from backend.config import ACTIVE_PARAMETERS, settings
from backend.database import (
    Base,
    SessionLocal,
    check_db_connection,
    get_active_db_engine_name,
    get_db,
    init_active_engine,
)
from backend.models import (
    Alerta,
    Dispositivo,
    Estanque,
    EventoComunicacion,
    LecturaTelemetria,
    MensajeRechazado,
    OrdenControl,
    ReportePdf,
    UmbralParametro,
    utcnow,
)
from backend.schemas import (
    AlertActionRequest,
    AlertOut,
    AnalyticsSummaryOut,
    AuthUserOut,
    BulkAlertActionRequest,
    CommEventOut,
    CommandOut,
    ControlCommandRequest,
    CustomTelemetrySimulateRequest,
    DeviceOut,
    EstanqueOut,
    PdfReportOut,
    PondUpdateIn,
    RegisterRequest,
    RegisterResponse,
    RejectedMessageOut,
    SimulateScenarioRequest,
    ThresholdOut,
    ThresholdUpdateRequest,
)
from backend.services.analytics import (
    aggregate_readings,
    compute_descriptive_analytics,
    compute_deterministic_diagnosis,
    compute_uptime_pct,
)
from backend.services.auth import (
    AuthUser,
    create_supabase_signup_otp,
    get_current_user,
    verify_supabase_jwt,
    verify_write_access,
)
from backend.services.buffer import LocalTelemetryBuffer
from backend.services.connectivity_monitor import ConnectivityMonitor
from backend.services.mqtt_worker import AquaWebMQTTWorker
from backend.services.pdf_reports import (
    build_aquaculture_pdf_bytes,
    delete_pdf_from_storage,
    download_pdf_from_storage,
    upload_pdf_to_storage,
)
from backend.services.telemetry_processor import (
    TelemetryProcessor,
    ensure_default_entities,
    ensure_user_pond_and_device,
    seed_demo_history_if_empty,
)
from backend.services.ws_manager import ws_manager

logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)
logger = logging.getLogger("aquaweb.api")

telemetry_buffer = LocalTelemetryBuffer(settings.buffer_path)
telemetry_processor = TelemetryProcessor(SessionLocal, telemetry_buffer, ws=ws_manager)
connectivity_monitor = ConnectivityMonitor(SessionLocal, ws=ws_manager)
mqtt_worker = AquaWebMQTTWorker(telemetry_processor, connectivity_monitor)


def _resolve_range_window(
    range_preset: str,
    start: datetime | None,
    end: datetime | None,
) -> tuple[datetime, datetime]:
    now = utcnow()
    end_dt = end or now
    if end_dt.tzinfo is None:
        end_dt = end_dt.replace(tzinfo=timezone.utc)
    if start is not None:
        start_dt = start if start.tzinfo is not None else start.replace(tzinfo=timezone.utc)
        return start_dt, end_dt

    deltas = {
        "1h": timedelta(hours=1),
        "6h": timedelta(hours=6),
        "24h": timedelta(hours=24),
        "7d": timedelta(days=7),
        "30d": timedelta(days=30),
    }
    return end_dt - deltas.get(range_preset, timedelta(hours=24)), end_dt


def _get_user_device(
    db: Session,
    user: AuthUser,
    device_id: str | None = None,
) -> Dispositivo:
    """Obtiene el dispositivo perteneciente exclusivamente al usuario autenticado."""
    device = ensure_user_pond_and_device(db, user, requested_device_id=device_id)
    db.commit()
    db.refresh(device)
    return device


@asynccontextmanager
async def lifespan(app: FastAPI):
    ws_manager.bind_loop(asyncio.get_running_loop())
    active_engine, _, engine_name = init_active_engine()
    if check_db_connection(active_engine):
        Base.metadata.create_all(bind=active_engine)
        with SessionLocal() as db:
            ensure_default_entities(db, settings.mqtt_device_id)
            seed_demo_history_if_empty(db, settings.mqtt_device_id)
            db.commit()
        logger.info("Base de datos activa (%s).", engine_name)
    else:
        logger.warning("Base de datos no accesible al iniciar; buffer local activado.")
    mqtt_worker.start()
    try:
        yield
    finally:
        mqtt_worker.stop()


app = FastAPI(
    title="AquaWeb IoT API",
    description="Plataforma determinística de telemetría (pH y Temperatura), autenticación por usuario y reportes PDF en Supabase Storage.",
    version="1.2.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_origin_regex=r"https://.*\.github\.io",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    allow_private_network=True,
)


@app.get("/api/health")
def health_check() -> dict[str, Any]:
    return {
        "status": "ok",
        "database_connected": check_db_connection(),
        "db_engine": get_active_db_engine_name(),
        "mqtt_connected": mqtt_worker.connected,
        "buffer_pending": telemetry_buffer.pending_count(),
        "auth_required": settings.auth_required,
        "timestamp": utcnow().isoformat(),
    }


@app.post("/api/auth/register", response_model=RegisterResponse, status_code=status.HTTP_201_CREATED)
def register_account(body: RegisterRequest) -> RegisterResponse:
    """Crea la cuenta en Supabase Auth vía generate_link y devuelve el código email_otp real."""
    otp = create_supabase_signup_otp(body.email, body.password)
    return RegisterResponse(
        email=body.email,
        verification_mode="simulated_supabase_otp",
        simulated_otp=otp,
        message="Cuenta creada en Supabase. Usa el código de verificación para confirmar tu correo.",
    )


@app.get("/api/auth/me")
def get_auth_me(
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    device = _get_user_device(db, current_user)
    estanque = db.get(Estanque, device.estanque_id)
    return {
        "user": AuthUserOut(id=current_user.id, email=current_user.email).model_dump(mode="json"),
        "estanque": {
            "id": estanque.id,
            "nombre": estanque.nombre,
            "ubicacion": estanque.ubicacion,
            "especie": estanque.especie,
            "volumen_m3": float(estanque.volumen_m3),
        }
        if estanque
        else None,
        "dispositivo": DeviceOut.model_validate(device).model_dump(mode="json"),
    }


@app.patch("/api/pond", response_model=EstanqueOut, dependencies=[Depends(verify_write_access)])
def update_user_pond(
    body: PondUpdateIn,
    device_id: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Estanque:
    device = _get_user_device(db, current_user, device_id)
    estanque = db.get(Estanque, device.estanque_id)
    if estanque is None or str(estanque.user_id) != current_user.id:
        raise HTTPException(status_code=404, detail="Estanque no encontrado.")
    if body.nombre is not None:
        estanque.nombre = body.nombre.strip()
    if body.ubicacion is not None:
        estanque.ubicacion = body.ubicacion.strip()
    if body.volumen_m3 is not None:
        estanque.volumen_m3 = round(float(body.volumen_m3), 2)
    db.commit()
    db.refresh(estanque)
    return estanque


@app.get("/api/devices", response_model=list[DeviceOut])
def list_devices(
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[Dispositivo]:
    dev = _get_user_device(db, current_user)
    pond_ids = list(db.scalars(select(Estanque.id).where(Estanque.user_id == current_user.id)))
    devices = list(
        db.scalars(select(Dispositivo).where(Dispositivo.estanque_id.in_(pond_ids)).order_by(Dispositivo.id.asc()))
    )
    return devices or [dev]


@app.get("/api/overview")
def get_overview(
    device_id: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    device = _get_user_device(db, current_user, device_id)
    estanque = db.get(Estanque, device.estanque_id)
    latest_twenty = list(
        db.scalars(
            select(LecturaTelemetria)
            .where(LecturaTelemetria.dispositivo_id == device.id)
            .order_by(desc(LecturaTelemetria.recibido_en))
            .limit(20)
        )
    )
    thresholds = list(
        db.scalars(
            select(UmbralParametro).where(
                UmbralParametro.estanque_id == device.estanque_id,
                UmbralParametro.parametro.in_(ACTIVE_PARAMETERS),
            )
        )
    )
    active_alerts = list(
        db.scalars(
            select(Alerta)
            .where(Alerta.dispositivo_id == device.id, Alerta.estado.in_(("ACTIVA", "RECONOCIDA")))
            .order_by(desc(Alerta.creada_en))
        )
    )
    recent_chron = list(reversed(latest_twenty))
    latest = latest_twenty[0] if latest_twenty else None
    previous = latest_twenty[1] if len(latest_twenty) > 1 else None
    thr_map = {u.parametro: u for u in thresholds}
    diagnostico = compute_deterministic_diagnosis(
        float(latest.ph) if latest else None,
        float(latest.temperatura_c) if latest else None,
        float(latest.oxigeno_mg_l) if latest else None,
        thr_map,
    )

    def _serialize_reading(r: LecturaTelemetria | None) -> dict[str, Any] | None:
        if r is None:
            return None
        return {
            "id": r.id,
            "ph": float(r.ph),
            "temperatura_c": float(r.temperatura_c),
            "oxigeno_mg_l": float(r.oxigeno_mg_l),
            "actuador_estado": bool(r.actuador_estado),
            "modo_operacion": r.modo_operacion,
            "calidad_dato": r.calidad_dato,
            "recibido_en": r.recibido_en.isoformat(),
        }

    return {
        "estanque": {
            "id": estanque.id,
            "nombre": estanque.nombre,
            "ubicacion": estanque.ubicacion,
            "especie": estanque.especie,
            "volumen_m3": float(estanque.volumen_m3),
        }
        if estanque
        else None,
        "dispositivo": DeviceOut.model_validate(device).model_dump(mode="json"),
        "ultima_lectura": _serialize_reading(latest),
        "lectura_anterior": _serialize_reading(previous),
        "sparkline": [_serialize_reading(r) for r in recent_chron],
        "umbrales": [ThresholdOut.model_validate(u).model_dump(mode="json") for u in thresholds],
        "diagnostico": diagnostico.model_dump(mode="json"),
        "alertas_activas": len(active_alerts),
        "buffer_pendiente": telemetry_buffer.pending_count(),
        "mqtt_conectado": mqtt_worker.connected,
        "db_engine": get_active_db_engine_name(),
    }


@app.get("/api/telemetry")
def get_telemetry(
    device_id: str | None = Query(default=None),
    range_preset: str = Query(default="24h", alias="range"),
    start: datetime | None = Query(default=None),
    end: datetime | None = Query(default=None),
    aggregation: str = Query(default="raw", pattern="^(raw|minute|hour)$"),
    limit: int = Query(default=2000, ge=1, le=10000),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    device = _get_user_device(db, current_user, device_id)
    start_dt, end_dt = _resolve_range_window(range_preset, start, end)
    rows = list(
        db.scalars(
            select(LecturaTelemetria)
            .where(
                LecturaTelemetria.dispositivo_id == device.id,
                LecturaTelemetria.recibido_en >= start_dt,
                LecturaTelemetria.recibido_en <= end_dt,
            )
            .order_by(LecturaTelemetria.recibido_en.asc())
            .limit(limit)
        )
    )
    items = aggregate_readings(rows, granularity=aggregation)
    return {
        "device_id": device.client_id_mqtt,
        "range_start": start_dt.isoformat(),
        "range_end": end_dt.isoformat(),
        "aggregation": aggregation,
        "count": len(items),
        "items": items,
    }


@app.get("/api/analytics", response_model=AnalyticsSummaryOut)
def get_analytics(
    device_id: str | None = Query(default=None),
    range_preset: str = Query(default="7d", alias="range"),
    start: datetime | None = Query(default=None),
    end: datetime | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AnalyticsSummaryOut:
    device = _get_user_device(db, current_user, device_id)
    start_dt, end_dt = _resolve_range_window(range_preset, start, end)
    return compute_descriptive_analytics(db, device, start_dt, end_dt)


@app.get("/api/alerts", response_model=list[AlertOut])
def list_alerts(
    device_id: str | None = Query(default=None),
    estado: str | None = Query(default=None),
    severidad: str | None = Query(default=None),
    parametro: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[Alerta]:
    device = _get_user_device(db, current_user, device_id)
    stmt = select(Alerta).where(Alerta.dispositivo_id == device.id)
    if estado:
        stmt = stmt.where(Alerta.estado == estado)
    if severidad:
        stmt = stmt.where(Alerta.severidad == severidad)
    if parametro:
        stmt = stmt.where(Alerta.parametro == parametro)
    stmt = stmt.order_by(desc(Alerta.creada_en)).limit(limit)
    return list(db.scalars(stmt))


@app.patch("/api/alerts/{alert_id}", response_model=AlertOut)
def update_alert_status(
    alert_id: int,
    body: AlertActionRequest,
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Alerta:
    alerta = db.get(Alerta, alert_id)
    if alerta is None:
        raise HTTPException(status_code=404, detail="Alerta no encontrada.")
    device = db.get(Dispositivo, alerta.dispositivo_id)
    estanque = db.get(Estanque, device.estanque_id) if device else None
    if estanque is None or str(estanque.user_id) != current_user.id:
        raise HTTPException(status_code=404, detail="Alerta no encontrada.")

    alerta.estado = body.estado
    if body.estado == "RESUELTA":
        alerta.resuelta_en = utcnow()
    db.commit()
    db.refresh(alerta)
    return alerta


@app.post("/api/alerts/bulk", dependencies=[Depends(verify_write_access)])
def bulk_update_alerts(
    body: BulkAlertActionRequest,
    device_id: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Reconoce o resuelve masivamente alertas activas del dispositivo del usuario."""
    device = _get_user_device(db, current_user, device_id)
    target_states = ("ACTIVA",) if body.estado == "RECONOCIDA" else ("ACTIVA", "RECONOCIDA")
    alertas = list(
        db.scalars(
            select(Alerta).where(
                Alerta.dispositivo_id == device.id,
                Alerta.estado.in_(target_states),
            )
        )
    )
    now = utcnow()
    for al in alertas:
        al.estado = body.estado
        if body.estado == "RESUELTA":
            al.resuelta_en = now
    db.commit()
    ws_manager.broadcast_threadsafe(
        {"event": "alerts_bulk", "device_id": device.client_id_mqtt, "estado": body.estado, "updated": len(alertas)},
        target_user_id=current_user.id,
    )
    return {"updated": len(alertas), "estado": body.estado}


@app.get("/api/connectivity/events")
def get_connectivity_events(
    device_id: str | None = Query(default=None),
    range_preset: str = Query(default="7d", alias="range"),
    limit: int = Query(default=100, ge=1, le=500),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    device = _get_user_device(db, current_user, device_id)
    start_dt, end_dt = _resolve_range_window(range_preset, None, None)
    events = list(
        db.scalars(
            select(EventoComunicacion)
            .where(EventoComunicacion.dispositivo_id == device.id)
            .order_by(desc(EventoComunicacion.registrado_en))
            .limit(limit)
        )
    )
    uptime = compute_uptime_pct(events, device, start_dt, end_dt)
    return {
        "device_id": device.client_id_mqtt,
        "estado_actual": device.estado_conexion,
        "uptime_pct": uptime,
        "events": [CommEventOut.model_validate(e).model_dump(mode="json") for e in events],
    }


@app.get("/api/data-quality")
def get_data_quality(
    device_id: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    device = _get_user_device(db, current_user, device_id)
    suspicious = list(
        db.scalars(
            select(LecturaTelemetria)
            .where(
                LecturaTelemetria.dispositivo_id == device.id,
                LecturaTelemetria.calidad_dato == "SOSPECHOSA",
            )
            .order_by(desc(LecturaTelemetria.recibido_en))
            .limit(limit)
        )
    )
    rejected = list(
        db.scalars(
            select(MensajeRechazado)
            .where(MensajeRechazado.dispositivo_id == device.id)
            .order_by(desc(MensajeRechazado.recibido_en))
            .limit(limit)
        )
    )
    return {
        "lecturas_sospechosas": aggregate_readings(suspicious, granularity="raw"),
        "mensajes_rechazados": [
            RejectedMessageOut.model_validate(m).model_dump(mode="json") for m in rejected
        ],
    }


@app.get("/api/thresholds", response_model=list[ThresholdOut])
def get_thresholds(
    device_id: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[UmbralParametro]:
    device = _get_user_device(db, current_user, device_id)
    return list(
        db.scalars(
            select(UmbralParametro)
            .where(
                UmbralParametro.estanque_id == device.estanque_id,
                UmbralParametro.parametro.in_(ACTIVE_PARAMETERS),
            )
            .order_by(UmbralParametro.id.asc())
        )
    )


@app.put("/api/thresholds", response_model=ThresholdOut, dependencies=[Depends(verify_write_access)])
def update_threshold(
    body: ThresholdUpdateRequest,
    device_id: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UmbralParametro:
    device = _get_user_device(db, current_user, device_id)
    umbral = db.scalar(
        select(UmbralParametro).where(
            UmbralParametro.estanque_id == device.estanque_id,
            UmbralParametro.parametro == body.parametro,
        )
    )
    if umbral is None:
        raise HTTPException(status_code=404, detail="Parámetro de umbral no encontrado.")

    umbral.min_optimo = round(body.min_optimo, 2)
    umbral.max_optimo = round(body.max_optimo, 2)
    umbral.actualizado_en = utcnow()

    cmd_id = str(uuid.uuid4())
    payload = {
        "command_id": cmd_id,
        "parametro": body.parametro,
        "min_optimo": umbral.min_optimo,
        "max_optimo": umbral.max_optimo,
    }
    orden = OrdenControl(
        dispositivo_id=device.id,
        command_id=cmd_id,
        tipo_orden="ACTUALIZAR_UMBRALES",
        payload_json=payload,
        estado="ENVIADA",
        detalle_respuesta="Enviado al broker MQTT tras actualizar base de datos.",
    )
    db.add(orden)
    db.commit()
    db.refresh(umbral)

    mqtt_worker.publish_command(device.client_id_mqtt, payload)
    return umbral


@app.get("/api/commands", response_model=list[CommandOut])
def list_commands(
    device_id: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[OrdenControl]:
    device = _get_user_device(db, current_user, device_id)
    return list(
        db.scalars(
            select(OrdenControl)
            .where(OrdenControl.dispositivo_id == device.id)
            .order_by(desc(OrdenControl.creada_en))
            .limit(limit)
        )
    )


@app.post(
    "/api/commands",
    response_model=CommandOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_write_access)],
)
def send_control_command(
    body: ControlCommandRequest,
    device_id: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrdenControl:
    device = _get_user_device(db, current_user, device_id)
    if device.estado_conexion == "OFFLINE":
        raise HTTPException(
            status_code=422,
            detail="No se pueden enviar órdenes remotas: el dispositivo se encuentra OFFLINE.",
        )

    effective_mode = body.modo or device.modo_operacion
    if body.actuador is not None and effective_mode != "MANUAL":
        raise HTTPException(
            status_code=422,
            detail="Para cambiar el actuador manualmente, el dispositivo debe estar en modo MANUAL.",
        )

    cmd_id = str(uuid.uuid4())
    payload: dict[str, Any] = {"command_id": cmd_id}
    if body.modo is not None:
        payload["modo"] = body.modo
    if body.actuador is not None:
        payload["actuador"] = 1 if body.actuador else 0
    if body.simular_silencio is not None:
        payload["simular_silencio"] = body.simular_silencio

    tipo = (
        "CONTROL_ACTUADOR"
        if body.actuador is not None
        else ("SIMULAR_SILENCIO" if body.simular_silencio is not None else "CAMBIO_MODO")
    )

    orden = OrdenControl(
        dispositivo_id=device.id,
        command_id=cmd_id,
        tipo_orden=tipo,
        payload_json=payload,
        estado="ENVIADA",
        detalle_respuesta="Orden publicada en broker MQTT; esperando ordenes_ack.",
    )
    db.add(orden)
    db.commit()
    db.refresh(orden)

    mqtt_worker.publish_command(device.client_id_mqtt, payload)
    return orden


@app.post("/api/simulate/scenario", dependencies=[Depends(verify_write_access)])
def simulate_laboratory_scenario(
    body: SimulateScenarioRequest,
    device_id: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Ejecuta un escenario determinístico del Laboratorio sobre el dispositivo del usuario."""
    device = _get_user_device(db, current_user, device_id)
    dev_id = device.client_id_mqtt
    topic_tel = f"{settings.topic_prefix(dev_id)}/telemetria"
    now = utcnow()
    esc = body.escenario

    def _inject(
        ph: float, temp: float, oxigeno: float, actuador: bool, offset_s: int = 0
    ) -> dict[str, Any]:
        raw = json.dumps(
            {
                "device_id": dev_id,
                "ph": ph,
                "temperatura_c": temp,
                "oxigeno_mg_l": oxigeno,
                "actuador_estado": actuador,
                "modo_operacion": "AUTO",
            }
        ).encode("utf-8")
        return telemetry_processor.process_raw_telemetry(
            topic_tel, raw, dev_id, now=now + timedelta(seconds=offset_s)
        )

    if esc == "acidez_critica":
        res = _inject(5.15, 26.8, 6.8, False)
        return {"escenario": esc, "detalle": "Inyectada acidez crítica (pH 5.15) con DO estable y bomba aireadora OFF.", "resultado": res}
    if esc == "alcalinidad_alta":
        res = _inject(10.45, 28.4, 7.1, False)
        return {"escenario": esc, "detalle": "Inyectada alcalinidad alta (pH 10.45; riesgo NH3) con bomba OFF.", "resultado": res}
    if esc == "estres_termico":
        res = _inject(7.95, 33.8, 6.4, False)
        return {"escenario": esc, "detalle": "Inyectado estrés térmico (33.8 °C > 30.0 °C).", "resultado": res}
    if esc == "frio_extremo":
        res = _inject(7.75, 16.5, 7.5, False)
        return {"escenario": esc, "detalle": "Inyectado descenso térmico (16.5 °C < 20.0 °C).", "resultado": res}
    if esc == "hipoxia_critica":
        res = _inject(7.45, 28.2, 3.15, True)
        return {"escenario": esc, "detalle": "Inyectada hipoxia crítica (DO 3.15 mg/L < 5.0 mg/L) -> bomba aireadora ON.", "resultado": res}
    if esc == "sonda_congelada":
        last_res: dict[str, Any] = {}
        cycles = telemetry_processor.frozen_cycles
        for i in range(cycles):
            last_res = _inject(7.82, 26.4, 6.85, False, offset_s=i * 5)
        return {"escenario": esc, "detalle": f"Inyectados {cycles} ciclos idénticos; lectura marcada SOSPECHOSA.", "resultado": last_res}
    if esc == "salto_abrupto":
        _inject(7.80, 26.5, 6.9, False, offset_s=0)
        res = _inject(11.40, 26.7, 6.9, False, offset_s=5)
        return {"escenario": esc, "detalle": "Inyectado salto abrupto ΔpH=3.60 en 5 s; lectura marcada SOSPECHOSA.", "resultado": res}
    if esc == "trama_corrupta":
        bad = b'{"ph": 19.9, "temperatura_c": NaN, "broken": true'
        res = telemetry_processor.process_raw_telemetry(topic_tel, bad, dev_id, now=now)
        return {"escenario": esc, "detalle": "Trama corrupta rechazada y registrada en mensajes_rechazados.", "resultado": res}
    if esc == "silencio_sin_datos":
        connectivity_monitor.transition_device_state(
            db,
            device,
            "SIN_DATOS",
            "Silencio simulado desde Laboratorio Web (> 15 s sin telemetría).",
            now=now,
        )
        db.commit()
        return {"escenario": esc, "detalle": "Estado del dispositivo transicionado a SIN_DATOS."}
    if esc == "desconexion_offline":
        connectivity_monitor.handle_status_message(dev_id, b"OFFLINE", retain=False, now=now)
        return {"escenario": esc, "detalle": "Simulado Testamento LWT OFFLINE."}

    for i in range(telemetry_processor.resolve_cycles):
        res = _inject(7.85 + i * 0.02, 27.1 + i * 0.05, 6.95 + i * 0.05, False, offset_s=i * 5)
    return {
        "escenario": esc,
        "detalle": "Lecturas estables dentro de rango óptimo; enlace ONLINE y alertas resueltas por histéresis.",
        "resultado": res,
    }


@app.post("/api/simulate/custom", dependencies=[Depends(verify_write_access)])
def simulate_custom_telemetry(
    body: CustomTelemetrySimulateRequest,
    device_id: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Permite modificar manualmente pH, Temperatura y Oxígeno Disuelto y registrar la reacción real en el sistema."""
    device = _get_user_device(db, current_user, device_id)
    dev_id = device.client_id_mqtt
    topic_tel = f"{settings.topic_prefix(dev_id)}/telemetria"

    thresholds = list(
        db.scalars(
            select(UmbralParametro).where(
                UmbralParametro.estanque_id == device.estanque_id,
                UmbralParametro.parametro.in_(ACTIVE_PARAMETERS),
            )
        )
    )
    thr_map = {u.parametro: u for u in thresholds}
    u_do = thr_map.get("oxigeno")
    do_min = float(u_do.min_optimo) if u_do else 5.0

    modo = body.modo_operacion or device.modo_operacion
    if modo == "AUTO":
        actuador = round(float(body.oxigeno_mg_l), 2) < do_min
    else:
        actuador = bool(body.actuador_estado) if body.actuador_estado is not None else bool(device.actuador_activo)

    ph_val = round(float(body.ph), 2)
    temp_val = round(float(body.temperatura_c), 2)
    do_val = round(float(body.oxigeno_mg_l), 2)

    raw = json.dumps(
        {
            "device_id": dev_id,
            "ph": ph_val,
            "temperatura_c": temp_val,
            "oxigeno_mg_l": do_val,
            "actuador_estado": actuador,
            "modo_operacion": modo,
        }
    ).encode("utf-8")
    res = telemetry_processor.process_raw_telemetry(topic_tel, raw, dev_id, now=utcnow())

    active_alerts = list(
        db.scalars(
            select(Alerta).where(
                Alerta.dispositivo_id == device.id,
                Alerta.estado.in_(("ACTIVA", "RECONOCIDA")),
            )
        )
    )
    diag = compute_deterministic_diagnosis(ph_val, temp_val, do_val, thr_map)

    return {
        "status": res.get("status", "persisted"),
        "ph": ph_val,
        "temperatura_c": temp_val,
        "oxigeno_mg_l": do_val,
        "modo_operacion": modo,
        "actuador_estado": actuador,
        "calidad_dato": res.get("calidad_dato", "VALIDA"),
        "alertas_activas": len(active_alerts),
        "diagnostico": diag.model_dump(mode="json"),
    }


# ---------------------------------------------------------------------------
# Gestión de Reportes PDF por Usuario (Supabase Storage)
# ---------------------------------------------------------------------------
@app.get("/api/reports", response_model=list[PdfReportOut])
def list_pdf_reports(
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ReportePdf]:
    return list(
        db.scalars(
            select(ReportePdf)
            .where(ReportePdf.user_id == current_user.id)
            .order_by(desc(ReportePdf.creado_en))
            .limit(50)
        )
    )


@app.post("/api/reports/pdf", response_model=PdfReportOut, status_code=status.HTTP_201_CREATED)
def generate_and_store_pdf_report(
    range_preset: str = Query(default="7d", alias="range"),
    device_id: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ReportePdf:
    device = _get_user_device(db, current_user, device_id)
    estanque = db.get(Estanque, device.estanque_id)
    start_dt, end_dt = _resolve_range_window(range_preset, None, None)
    analytics = compute_descriptive_analytics(db, device, start_dt, end_dt)
    alerts = list(
        db.scalars(
            select(Alerta)
            .where(Alerta.dispositivo_id == device.id)
            .order_by(desc(Alerta.creada_en))
            .limit(20)
        )
    )
    pdf_bytes = build_aquaculture_pdf_bytes(
        estanque=estanque,
        device=device,
        analytics=analytics,
        alerts=alerts,
        owner_email=current_user.email,
        range_preset=range_preset,
    )
    ts_slug = utcnow().strftime("%Y%m%d_%H%M%S")
    uid_short = uuid.uuid4().hex[:6]
    filename = f"aquaweb_{device.client_id_mqtt}_{range_preset}_{ts_slug}.pdf"
    storage_path = f"{current_user.id}/{ts_slug}_{uid_short}_{range_preset}.pdf"

    try:
        upload_pdf_to_storage(storage_path, pdf_bytes, user_jwt=current_user.access_token)
    except Exception as err:
        logger.error("Error subiendo reporte PDF a Storage: %s", err)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"No se pudo guardar el PDF en Supabase Storage: {err}",
        ) from err

    record = ReportePdf(
        user_id=current_user.id,
        estanque_id=device.estanque_id,
        dispositivo_id=device.id,
        rango=range_preset,
        nombre_archivo=filename,
        storage_bucket=settings.supabase_storage_bucket,
        storage_path=storage_path,
        tamano_bytes=len(pdf_bytes),
        indice_salud_pct=analytics.indice_salud_pct,
        uptime_pct=analytics.uptime_pct,
        pearson_temp_ph=analytics.pearson_temp_ph,
        total_lecturas=analytics.total_lecturas,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


@app.get("/api/reports/{report_id}/download")
def download_pdf_report(
    report_id: int,
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    record = db.get(ReportePdf, report_id)
    if record is None or str(record.user_id) != current_user.id:
        raise HTTPException(status_code=404, detail="Reporte PDF no encontrado.")
    try:
        pdf_bytes = download_pdf_from_storage(record.storage_path, user_jwt=current_user.access_token)
    except FileNotFoundError as err:
        raise HTTPException(status_code=404, detail="Archivo PDF no encontrado en Storage.") from err
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{record.nombre_archivo}"'},
    )


@app.delete("/api/reports/{report_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_pdf_report(
    report_id: int,
    current_user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    record = db.get(ReportePdf, report_id)
    if record is None or str(record.user_id) != current_user.id:
        raise HTTPException(status_code=404, detail="Reporte PDF no encontrado.")
    delete_pdf_from_storage(record.storage_path, user_jwt=current_user.access_token)
    db.delete(record)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.websocket("/ws/live")
async def websocket_live(
    websocket: WebSocket,
    token: str | None = Query(default=None),
) -> None:
    user_id: str | None = None
    if settings.auth_required:
        if not token:
            await websocket.close(code=1008)
            return
        try:
            user = verify_supabase_jwt(token)
            user_id = user.id
        except HTTPException:
            await websocket.close(code=1008)
            return
    elif token:
        try:
            user_id = verify_supabase_jwt(token).id
        except HTTPException:
            user_id = None

    await ws_manager.connect(websocket, user_id=user_id)
    try:
        await websocket.send_json({"event": "connected", "timestamp": utcnow().isoformat()})
        while True:
            msg = await websocket.receive_text()
            if msg == "ping":
                await websocket.send_json({"event": "pong", "timestamp": utcnow().isoformat()})
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
    except Exception:
        ws_manager.disconnect(websocket)
