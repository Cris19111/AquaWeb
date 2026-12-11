"""Suite de pruebas automatizadas para AquaWeb IoT (8 pruebas pytest)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from typing import Generator

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from backend.config import settings
import backend.database as db_mod
from backend.database import Base, get_db
import backend.main as main_mod
from backend.main import app
from backend.models import (
    Alerta,
    Dispositivo,
    Estanque,
    EventoComunicacion,
    LecturaTelemetria,
    MensajeRechazado,
    OrdenControl,
    ReportePdf,
)
from backend.services.auth import AuthUser, get_current_user
from backend.services.buffer import LocalTelemetryBuffer
from backend.services.connectivity_monitor import ConnectivityMonitor
from backend.services.telemetry_processor import (
    TelemetryProcessor,
    ensure_default_entities,
    seed_demo_history_if_empty,
)


@pytest.fixture()
def test_session_factory() -> Generator[sessionmaker, None, None]:
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    yield factory
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


@pytest.fixture()
def api_client(test_session_factory: sessionmaker, tmp_path: Path) -> Generator[TestClient, None, None]:
    def _override_get_db() -> Generator[Session, None, None]:
        db = test_session_factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_get_db
    with test_session_factory() as db:
        dev = ensure_default_entities(db, settings.mqtt_device_id)
        dev.estado_conexion = "ONLINE"
        dev.ultimo_latido = datetime.now(timezone.utc)
        db.commit()

    prev_mqtt = settings.mqtt_enabled
    prev_db_url = settings.database_url
    prev_auth_req = settings.auth_required
    prev_sb_secret = settings.supabase_secret_key
    prev_reports_dir = settings.local_reports_dir
    prev_engine = db_mod.engine
    prev_bind = db_mod.SessionLocal.kw.get("bind")
    prev_engine_name = db_mod._active_db_engine_name
    prev_proc_sf = main_mod.telemetry_processor.session_factory
    prev_mon_sf = main_mod.connectivity_monitor.session_factory

    settings.mqtt_enabled = False
    settings.auth_required = False
    settings.supabase_secret_key = ""
    settings.local_reports_dir = str(tmp_path / "reports")
    settings.database_url = f"sqlite:///{(tmp_path / 'api_lifespan.db').as_posix()}"
    main_mod.telemetry_processor.session_factory = test_session_factory
    main_mod.connectivity_monitor.session_factory = test_session_factory

    try:
        with TestClient(app) as client:
            main_mod.telemetry_processor.session_factory = test_session_factory
            main_mod.connectivity_monitor.session_factory = test_session_factory
            yield client
    finally:
        settings.mqtt_enabled = prev_mqtt
        settings.database_url = prev_db_url
        settings.auth_required = prev_auth_req
        settings.supabase_secret_key = prev_sb_secret
        settings.local_reports_dir = prev_reports_dir
        db_mod.engine = prev_engine
        if prev_bind is not None:
            db_mod.SessionLocal.configure(bind=prev_bind)
        db_mod._active_db_engine_name = prev_engine_name
        main_mod.telemetry_processor.session_factory = prev_proc_sf
        main_mod.connectivity_monitor.session_factory = prev_mon_sf
        app.dependency_overrides.clear()


def _valid_payload(**overrides) -> bytes:
    base = {
        "device_id": "estanque-01",
        "ph": 7.85,
        "temperatura_c": 26.5,
        "oxigeno_mg_l": 6.8,
        "actuador_estado": False,
        "modo_operacion": "AUTO",
    }
    base.update(overrides)
    return json.dumps(base).encode("utf-8")


# ---------------------------------------------------------------------------
# 1. Validación estricta de telemetría válida, corrupta y fuera de rango físico
# ---------------------------------------------------------------------------
def test_telemetry_validation_valid_and_rejected(test_session_factory: sessionmaker, tmp_path: Path):
    buf = LocalTelemetryBuffer(tmp_path / "buffer_pendiente.jsonl")
    proc = TelemetryProcessor(test_session_factory, buf)
    topic = "utp/ds8/grupo/aquaweb/estanque-01/telemetria"

    res_ok = proc.process_raw_telemetry(topic, _valid_payload(), "estanque-01")
    assert res_ok["status"] == "persisted"
    assert res_ok["calidad_dato"] == "VALIDA"

    invalid_cases = [
        b"",
        b"{ph: 7.5, roto",
        b'{"ph": NaN, "temperatura_c": 26, "actuador_estado": false, "modo_operacion": "AUTO"}',
        _valid_payload(ph=-2.0),
        _valid_payload(ph=19.0),
        _valid_payload(temperatura_c=200.0),
        _valid_payload(oxigeno_mg_l=25.0),
        _valid_payload(ph=True),
    ]
    for bad in invalid_cases:
        res = proc.process_raw_telemetry(topic, bad, "estanque-01")
        assert res["status"] == "rejected"

    with test_session_factory() as db:
        lecturas = list(db.scalars(select(LecturaTelemetria)))
        rechazados = list(db.scalars(select(MensajeRechazado)))
        assert len(lecturas) == 1
        assert len(rechazados) == len(invalid_cases)


# ---------------------------------------------------------------------------
# 2. Sensor congelado, salto abrupto y alertas sin duplicados con auto-resolución
# ---------------------------------------------------------------------------
def test_frozen_sensor_abrupt_jump_and_alert_hysteresis(test_session_factory: sessionmaker, tmp_path: Path):
    buf = LocalTelemetryBuffer(tmp_path / "buffer_pendiente.jsonl")
    proc = TelemetryProcessor(test_session_factory, buf, frozen_cycles=3, resolve_cycles=2)
    topic = "utp/ds8/grupo/aquaweb/estanque-01/telemetria"
    t0 = datetime(2026, 11, 25, 10, 0, 0, tzinfo=timezone.utc)

    for i in range(3):
        res = proc.process_raw_telemetry(
            topic,
            _valid_payload(ph=10.2, temperatura_c=27.0),
            "estanque-01",
            now=t0 + timedelta(seconds=i * 5),
        )
        assert res["status"] == "persisted"
        if i == 2:
            assert res["calidad_dato"] == "SOSPECHOSA"

    with test_session_factory() as db:
        ph_alerts = list(db.scalars(select(Alerta).where(Alerta.parametro == "ph")))
        frozen_alerts = list(db.scalars(select(Alerta).where(Alerta.parametro == "sensor_congelado")))
        assert len(ph_alerts) == 1, "No debe crear alertas duplicadas en ciclos consecutivos"
        assert ph_alerts[0].estado == "ACTIVA"
        assert len(frozen_alerts) == 1

    res_jump = proc.process_raw_telemetry(
        topic,
        _valid_payload(ph=7.2, temperatura_c=27.1),
        "estanque-01",
        now=t0 + timedelta(seconds=15),
    )
    assert res_jump["calidad_dato"] == "SOSPECHOSA"

    proc.process_raw_telemetry(
        topic,
        _valid_payload(ph=7.3, temperatura_c=27.2),
        "estanque-01",
        now=t0 + timedelta(seconds=20),
    )

    with test_session_factory() as db:
        ph_alert = db.scalar(select(Alerta).where(Alerta.parametro == "ph"))
        jump_alert = db.scalar(select(Alerta).where(Alerta.parametro == "salto_ph"))
        assert ph_alert is not None and ph_alert.estado == "RESUELTA"
        assert ph_alert.resuelta_en is not None
        assert jump_alert is not None


# ---------------------------------------------------------------------------
# 3. Resiliencia ante caída de PostgreSQL: buffer_pendiente.jsonl + drenado
# ---------------------------------------------------------------------------
def test_postgres_outage_buffer_and_drain(test_session_factory: sessionmaker, tmp_path: Path):
    buf_file = tmp_path / "buffer_pendiente.jsonl"
    buf = LocalTelemetryBuffer(buf_file)

    class FailingSessionFactory:
        def __call__(self):
            raise OperationalError("SELECT 1", {}, Exception("connection refused"))

    proc_down = TelemetryProcessor(FailingSessionFactory(), buf)  # type: ignore[arg-type]
    topic = "utp/ds8/grupo/aquaweb/estanque-01/telemetria"

    r1 = proc_down.process_raw_telemetry(topic, _valid_payload(ph=7.5), "estanque-01")
    r2 = proc_down.process_raw_telemetry(topic, _valid_payload(ph=7.7), "estanque-01")
    assert r1["status"] == "buffered"
    assert r2["status"] == "buffered"
    assert buf_file.exists()
    assert buf.pending_count() == 2

    proc_up = TelemetryProcessor(test_session_factory, buf)
    drained = proc_up.drain_buffer()
    assert drained == 2
    assert buf.pending_count() == 0
    assert not buf_file.exists()

    with test_session_factory() as db:
        lecturas = list(db.scalars(select(LecturaTelemetria).order_by(LecturaTelemetria.id.asc())))
        assert len(lecturas) == 2
        assert lecturas[0].ph == 7.5
        assert lecturas[1].ph == 7.7


# ---------------------------------------------------------------------------
# 4. Transiciones ONLINE -> SIN_DATOS -> OFFLINE y expiración de órdenes
# ---------------------------------------------------------------------------
def test_connectivity_transitions_and_command_expiration(test_session_factory: sessionmaker):
    monitor = ConnectivityMonitor(test_session_factory, silence_multiplier=3, command_timeout_seg=15)
    t0 = datetime(2026, 11, 25, 12, 0, 0, tzinfo=timezone.utc)

    monitor.handle_status_message("estanque-01", b"ONLINE", retain=False, now=t0)
    monitor.handle_status_message("estanque-01", b"ONLINE", retain=False, now=t0 + timedelta(seconds=2))

    with test_session_factory() as db:
        dev = db.scalar(select(Dispositivo).where(Dispositivo.client_id_mqtt == "estanque-01"))
        assert dev is not None
        db.add(
            OrdenControl(
                dispositivo_id=dev.id,
                command_id="99999999-9999-4999-8999-999999999999",
                tipo_orden="CAMBIO_MODO",
                payload_json={"modo": "MANUAL"},
                estado="ENVIADA",
                creada_en=t0,
                actualizada_en=t0,
            )
        )
        db.commit()

    summary = monitor.evaluate_cycle(now=t0 + timedelta(seconds=18))
    assert summary["marked_silent"] == 1
    assert summary["expired_commands"] == 1

    monitor.handle_status_message("estanque-01", b"OFFLINE", retain=True, now=t0 + timedelta(seconds=25))

    with test_session_factory() as db:
        events = list(db.scalars(select(EventoComunicacion).order_by(EventoComunicacion.id.asc())))
        states = [e.estado_nuevo for e in events]
        assert states == ["ONLINE", "SIN_DATOS", "OFFLINE"]
        orden = db.scalar(select(OrdenControl))
        assert orden is not None and orden.estado == "EXPIRADA"


# ---------------------------------------------------------------------------
# 5. Endpoints FastAPI: REST, seguridad X-API-Key (401) y validación (422)
# ---------------------------------------------------------------------------
def test_fastapi_endpoints_auth_and_validation(api_client: TestClient, test_session_factory: sessionmaker):
    health = api_client.get("/api/health")
    assert health.status_code == 200
    assert "db_engine" in health.json()

    ov = api_client.get("/api/overview")
    assert ov.status_code == 200
    ov_json = ov.json()
    assert ov_json["dispositivo"]["client_id_mqtt"] == "estanque-01"
    assert "Chame" in ov_json["estanque"]["ubicacion"]
    assert len(ov_json["umbrales"]) == 3

    assert api_client.post("/api/commands", json={"modo": "MANUAL", "actuador": True}).status_code == 401
    assert (
        api_client.put(
            "/api/thresholds",
            headers={"X-API-Key": "wrong-key"},
            json={"parametro": "ph", "min_optimo": 6.8, "max_optimo": 9.0},
        ).status_code
        == 401
    )

    headers = {"X-API-Key": settings.api_key}

    assert (
        api_client.put(
            "/api/thresholds",
            headers=headers,
            json={"parametro": "ph", "min_optimo": 9.5, "max_optimo": 6.5},
        ).status_code
        == 422
    )
    assert (
        api_client.put(
            "/api/thresholds",
            headers=headers,
            json={"parametro": "ph", "min_optimo": 6.5, "max_optimo": 18.0},
        ).status_code
        == 422
    )

    r_ok_thr = api_client.put(
        "/api/thresholds",
        headers=headers,
        json={"parametro": "ph", "min_optimo": 6.8, "max_optimo": 9.2},
    )
    assert r_ok_thr.status_code == 200
    assert r_ok_thr.json()["min_optimo"] == 6.8

    r_cmd = api_client.post(
        "/api/commands",
        headers=headers,
        json={"modo": "MANUAL", "actuador": True},
    )
    assert r_cmd.status_code == 201
    assert r_cmd.json()["estado"] == "ENVIADA"

    with test_session_factory() as db:
        dev = db.scalar(select(Dispositivo))
        assert dev is not None
        dev.estado_conexion = "OFFLINE"
        db.commit()

    r_cmd_off = api_client.post(
        "/api/commands",
        headers=headers,
        json={"modo": "MANUAL", "actuador": False},
    )
    assert r_cmd_off.status_code == 422

    assert api_client.get("/api/analytics?range=7d").status_code == 200
    assert api_client.get("/api/data-quality").status_code == 200
    assert api_client.get("/api/connectivity/events").status_code == 200


# ---------------------------------------------------------------------------
# 6. Escenarios de laboratorio, correlaciones Pearson, diagnóstico y bulk alerts
# ---------------------------------------------------------------------------
def test_laboratory_scenarios_diagnosis_correlations_and_bulk_alerts(
    api_client: TestClient,
    test_session_factory: sessionmaker,
):
    headers = {"X-API-Key": settings.api_key}

    # Sin X-API-Key -> 401
    assert api_client.post("/api/simulate/scenario", json={"escenario": "acidez_critica"}).status_code == 401
    assert api_client.post("/api/alerts/bulk", json={"estado": "RECONOCIDA"}).status_code == 401

    # Inyectar acidez crítica y estrés térmico vía Laboratorio
    r_acid = api_client.post("/api/simulate/scenario", headers=headers, json={"escenario": "acidez_critica"})
    assert r_acid.status_code == 200

    r_heat = api_client.post("/api/simulate/scenario", headers=headers, json={"escenario": "estres_termico"})
    assert r_heat.status_code == 200

    r_hyp = api_client.post("/api/simulate/scenario", headers=headers, json={"escenario": "hipoxia_critica"})
    assert r_hyp.status_code == 200

    r_bad = api_client.post("/api/simulate/scenario", headers=headers, json={"escenario": "trama_corrupta"})
    assert r_bad.status_code == 200
    assert r_bad.json()["resultado"]["status"] == "rejected"

    ov = api_client.get("/api/overview").json()
    assert ov["diagnostico"]["nivel"] in ("ADVERTENCIA", "CRITICO")
    assert ov["alertas_activas"] >= 1

    an = api_client.get("/api/analytics?range=7d").json()
    assert "pearson_temp_ph" in an
    assert len(an["correlaciones"]) == 1
    assert an["diagnostico"]["nivel"] in ("OPTIMO", "ADVERTENCIA", "CRITICO")

    # Acción masiva de alertas
    r_bulk_rec = api_client.post("/api/alerts/bulk", headers=headers, json={"estado": "RECONOCIDA"})
    assert r_bulk_rec.status_code == 200
    assert r_bulk_rec.json()["updated"] >= 1

    r_bulk_res = api_client.post("/api/alerts/bulk", headers=headers, json={"estado": "RESUELTA"})
    assert r_bulk_res.status_code == 200
    assert r_bulk_res.json()["updated"] >= 1

    alerts_after = api_client.get("/api/alerts").json()
    assert all(a["estado"] == "RESUELTA" for a in alerts_after)


# ---------------------------------------------------------------------------
# 7. Semilla determinística idempotente de 7 días (168 lecturas)
# ---------------------------------------------------------------------------
def test_seed_demo_history_idempotent(test_session_factory: sessionmaker):
    with test_session_factory() as db:
        first = seed_demo_history_if_empty(db, "estanque-01")
        db.commit()
        assert first["seeded_readings"] == 168

        second = seed_demo_history_if_empty(db, "estanque-01")
        db.commit()
        assert second["seeded_readings"] == 0

        total = len(list(db.scalars(select(LecturaTelemetria))))
        assert total == 168


# ---------------------------------------------------------------------------
# 8. Activación automática de SQLite fallback cuando PostgreSQL no responde
# ---------------------------------------------------------------------------
def test_sqlite_fallback_engine_activation(tmp_path: Path):
    prev_engine = db_mod.engine
    prev_bind = db_mod.SessionLocal.kw.get("bind")
    prev_name = db_mod._active_db_engine_name
    prev_sqlite_path = settings.sqlite_fallback_path
    prev_allow = settings.allow_sqlite_fallback
    prev_timeout = settings.db_connect_timeout_seg

    settings.sqlite_fallback_path = str(tmp_path / "fallback_test.db")
    settings.allow_sqlite_fallback = True
    settings.db_connect_timeout_seg = 1

    try:
        eng, _, name = db_mod.init_active_engine("postgresql+psycopg://bad:bad@127.0.0.1:59999/nope")
        assert name == "sqlite_fallback"
        assert db_mod.check_db_connection(eng) is True
        eng.dispose()
    finally:
        settings.sqlite_fallback_path = prev_sqlite_path
        settings.allow_sqlite_fallback = prev_allow
        settings.db_connect_timeout_seg = prev_timeout
        db_mod.engine = prev_engine
        if prev_bind is not None:
            db_mod.SessionLocal.configure(bind=prev_bind)
        db_mod._active_db_engine_name = prev_name


# ---------------------------------------------------------------------------
# 9. Autenticación obligatoria rechaza peticiones sin Bearer JWT (HTTP 401)
# ---------------------------------------------------------------------------
def test_auth_required_rejects_unauthenticated_requests(api_client: TestClient):
    prev_auth = settings.auth_required
    settings.auth_required = True
    try:
        # /api/health sigue público para monitor de Render
        assert api_client.get("/api/health").status_code == 200
        # Rutas de negocio y reportes exigen JWT Bearer válido
        assert api_client.get("/api/overview").status_code == 401
        assert api_client.get("/api/reports").status_code == 401
        assert api_client.post("/api/reports/pdf").status_code == 401
        assert api_client.get("/api/overview", headers={"Authorization": "Bearer token.invalido.jwt"}).status_code == 401
    finally:
        settings.auth_required = prev_auth


# ---------------------------------------------------------------------------
# 10. Aislamiento estricto multi-usuario (Usuario A vs Usuario B)
# ---------------------------------------------------------------------------
def test_multi_user_data_isolation(api_client: TestClient):
    user_a = AuthUser(id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email="user_a@aquaweb.test")
    user_b = AuthUser(id="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", email="user_b@aquaweb.test")
    current = {"user": user_a}
    app.dependency_overrides[get_current_user] = lambda: current["user"]
    headers = {"X-API-Key": settings.api_key}

    # Usuario A reclama estanque-01 e inyecta alerta + genera reporte PDF
    ov_a = api_client.get("/api/overview")
    assert ov_a.status_code == 200
    assert ov_a.json()["dispositivo"]["client_id_mqtt"] == "estanque-01"

    assert api_client.post("/api/simulate/scenario", headers=headers, json={"escenario": "acidez_critica"}).status_code == 200
    alerts_a = api_client.get("/api/alerts").json()
    assert len(alerts_a) >= 1
    alert_id_a = alerts_a[0]["id"]

    rep_a = api_client.post("/api/reports/pdf?range=7d")
    assert rep_a.status_code == 201
    rep_id_a = rep_a.json()["id"]

    # Usuario B inicia sesión: recibe su propio estanque aislado y 0 acceso a datos de A
    current["user"] = user_b
    ov_b = api_client.get("/api/overview")
    assert ov_b.status_code == 200
    assert ov_b.json()["dispositivo"]["client_id_mqtt"] != "estanque-01"
    assert ov_b.json()["ultima_lectura"] is None
    assert api_client.get("/api/alerts").json() == []
    assert api_client.get("/api/reports").json() == []

    # Usuario B no puede modificar alerta ni descargar/eliminar reporte de Usuario A
    assert api_client.patch(f"/api/alerts/{alert_id_a}", json={"estado": "RESUELTA"}).status_code == 404
    assert api_client.get(f"/api/reports/{rep_id_a}/download").status_code == 404
    assert api_client.delete(f"/api/reports/{rep_id_a}").status_code == 404


# ---------------------------------------------------------------------------
# 11. Generación, almacenamiento, listado, descarga y borrado de Reportes PDF
# ---------------------------------------------------------------------------
def test_pdf_report_generation_storage_and_download(api_client: TestClient, test_session_factory: sessionmaker):
    user_a = AuthUser(id="cccccccc-cccc-4ccc-8ccc-cccccccccccc", email="pdf_owner@aquaweb.test")
    app.dependency_overrides[get_current_user] = lambda: user_a

    # Sembrar lecturas en estanque-01 antes de generar PDF
    with test_session_factory() as db:
        seed_demo_history_if_empty(db, "estanque-01")
        db.commit()

    res_create = api_client.post("/api/reports/pdf?range=7d")
    assert res_create.status_code == 201
    meta = res_create.json()
    assert meta["user_id"] == user_a.id
    assert meta["tamano_bytes"] > 500
    assert meta["storage_path"].startswith(user_a.id + "/")

    res_list = api_client.get("/api/reports")
    assert res_list.status_code == 200
    assert len(res_list.json()) == 1

    res_dl = api_client.get(f"/api/reports/{meta['id']}/download")
    assert res_dl.status_code == 200
    assert res_dl.headers["content-type"] == "application/pdf"
    assert res_dl.content.startswith(b"%PDF-")

    res_del = api_client.delete(f"/api/reports/{meta['id']}")
    assert res_del.status_code == 204
    assert api_client.get("/api/reports").json() == []
    assert api_client.get(f"/api/reports/{meta['id']}/download").status_code == 404


# ---------------------------------------------------------------------------
# 12. Edición de datos del estanque (PATCH /api/pond) sin columnas obsoletas
# ---------------------------------------------------------------------------
def test_update_pond_info_and_strict_two_parameters(api_client: TestClient):
    headers = {"X-API-Key": settings.api_key}
    ov_before = api_client.get("/api/overview").json()
    if ov_before["ultima_lectura"] is not None:
        for legacy_key in ("tds_ppm", "ec_ppm", "salinidad_ppm"):
            assert legacy_key not in ov_before["ultima_lectura"]

    assert api_client.patch("/api/pond", json={"nombre": "Otro"}).status_code == 401

    res_patch = api_client.patch(
        "/api/pond",
        headers=headers,
        json={
            "nombre": "Estanque Chame Norte",
            "ubicacion": "Chame, Panamá Oeste, Panamá",
            "volumen_m3": 5200.0,
        },
    )
    assert res_patch.status_code == 200
    body = res_patch.json()
    assert body["nombre"] == "Estanque Chame Norte"
    assert body["volumen_m3"] == 5200.0


# ---------------------------------------------------------------------------
# 13. Registro con verificación simulada por OTP de Supabase (/api/auth/register)
# ---------------------------------------------------------------------------
def test_simulated_email_verification_register_endpoint(
    api_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    # Sin SUPABASE_SECRET_KEY configurada -> 503
    res_no_secret = api_client.post(
        "/api/auth/register",
        json={"email": "nuevo@aquaweb.test", "password": "Password123!"},
    )
    assert res_no_secret.status_code == 503

    # Contraseña demasiado corta -> 422
    res_short = api_client.post(
        "/api/auth/register",
        json={"email": "nuevo@aquaweb.test", "password": "123"},
    )
    assert res_short.status_code == 422

    # Simulación con OTP real de Supabase generate_link
    monkeypatch.setattr(main_mod, "create_supabase_signup_otp", lambda email, password: "654321")
    res_ok = api_client.post(
        "/api/auth/register",
        json={"email": "  Nuevo@AquaWeb.test ", "password": "Password123!"},
    )
    assert res_ok.status_code == 201
    data = res_ok.json()
    assert data["email"] == "nuevo@aquaweb.test"
    assert data["verification_mode"] == "simulated_supabase_otp"
    assert data["simulated_otp"] == "654321"


# ---------------------------------------------------------------------------
# 14. Inyección manual de variables (POST /api/simulate/custom) y aireación AUTO
# ---------------------------------------------------------------------------
def test_custom_telemetry_simulation_triggers_aerator_and_alerts(api_client: TestClient):
    headers = {"X-API-Key": settings.api_key}

    assert (
        api_client.post(
            "/api/simulate/custom",
            json={"ph": 7.5, "temperatura_c": 27.0, "oxigeno_mg_l": 3.4},
        ).status_code
        == 401
    )

    # Oxígeno bajo -> activa bomba aireadora en AUTO y crea alerta
    res_low_do = api_client.post(
        "/api/simulate/custom",
        headers=headers,
        json={"ph": 7.5, "temperatura_c": 27.0, "oxigeno_mg_l": 3.4},
    )
    assert res_low_do.status_code == 200
    low_body = res_low_do.json()
    assert low_body["actuador_estado"] is True
    assert low_body["oxigeno_mg_l"] == 3.4
    assert low_body["alertas_activas"] >= 1

    ov1 = api_client.get("/api/overview").json()
    assert ov1["ultima_lectura"]["oxigeno_mg_l"] == 3.4
    assert ov1["dispositivo"]["actuador_activo"] is True

    # pH y Temp fuera de rango con DO óptimo -> bomba OFF en AUTO, pero sí alertas pH/Temp
    res_ph_temp = api_client.post(
        "/api/simulate/custom",
        headers=headers,
        json={"ph": 5.4, "temperatura_c": 33.5, "oxigeno_mg_l": 6.8},
    )
    assert res_ph_temp.status_code == 200
    pt_body = res_ph_temp.json()
    assert pt_body["actuador_estado"] is False
    assert pt_body["diagnostico"]["nivel"] == "CRITICO"

    # Valores normales persistidos
    res_norm = api_client.post(
        "/api/simulate/custom",
        headers=headers,
        json={"ph": 7.8, "temperatura_c": 26.5, "oxigeno_mg_l": 7.2},
    )
    assert res_norm.status_code == 200
    assert res_norm.json()["oxigeno_mg_l"] == 7.2
