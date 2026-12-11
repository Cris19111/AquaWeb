"""Esquemas Pydantic v2 con validación estricta de telemetría, órdenes y API REST."""

from __future__ import annotations

from datetime import datetime
import math
from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from backend.config import PHYSICAL_LIMITS


def _validate_strict_finite_number(value: Any, field_name: str, lo: float, hi: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"'{field_name}' debe ser numérico (no booleano ni texto).")
    fval = float(value)
    if not math.isfinite(fval):
        raise ValueError(f"'{field_name}' contiene NaN o Infinity.")
    if not (lo <= fval <= hi):
        raise ValueError(f"'{field_name}' fuera de rango físico [{lo}, {hi}]: {fval}.")
    return round(fval, 2)


class TelemetryPayloadIn(BaseModel):
    """Valida tramas MQTT entrantes (pH, Temperatura y Oxígeno Disuelto)."""

    model_config = ConfigDict(extra="ignore")

    device_id: str | None = None
    ph: Any
    temperatura_c: Any
    oxigeno_mg_l: Any = 6.5
    actuador_estado: bool
    modo_operacion: Literal["AUTO", "MANUAL"]
    timestamp_dispositivo: datetime | None = None

    @field_validator("ph")
    @classmethod
    def check_ph(cls, v: Any) -> float:
        return _validate_strict_finite_number(v, "ph", *PHYSICAL_LIMITS["ph"])

    @field_validator("temperatura_c")
    @classmethod
    def check_temp(cls, v: Any) -> float:
        return _validate_strict_finite_number(v, "temperatura_c", *PHYSICAL_LIMITS["temperatura"])

    @field_validator("oxigeno_mg_l")
    @classmethod
    def check_oxigeno(cls, v: Any) -> float:
        if v is None:
            return 6.5
        return _validate_strict_finite_number(v, "oxigeno_mg_l", *PHYSICAL_LIMITS["oxigeno"])

    @field_validator("actuador_estado", mode="before")
    @classmethod
    def check_actuador(cls, v: Any) -> bool:
        if isinstance(v, bool):
            return v
        if isinstance(v, int) and v in (0, 1):
            return bool(v)
        raise ValueError("'actuador_estado' debe ser booleano o entero 0/1.")


class CommandAckIn(BaseModel):
    command_id: str
    device_id: str | None = None
    estado: Literal["APLICADA", "RECHAZADA"]
    detalle: str = ""


class ControlCommandRequest(BaseModel):
    """Solicitud de orden remota hacia el actuador/modo del ESP32."""

    modo: Literal["AUTO", "MANUAL"] | None = None
    actuador: bool | None = None
    simular_silencio: bool | None = None

    @model_validator(mode="after")
    def validate_combinations(self) -> "ControlCommandRequest":
        if self.modo is None and self.actuador is None and self.simular_silencio is None:
            raise ValueError("Debe especificar al menos 'modo', 'actuador' o 'simular_silencio'.")
        if self.modo == "AUTO" and self.actuador is not None:
            raise ValueError("No se puede fijar 'actuador' al solicitar modo AUTO.")
        return self


class ThresholdUpdateRequest(BaseModel):
    """Actualización de umbrales óptimos para pH, Temperatura o Oxígeno Disuelto."""

    parametro: Literal["ph", "temperatura", "oxigeno"]
    min_optimo: float
    max_optimo: float

    @model_validator(mode="after")
    def validate_bounds(self) -> "ThresholdUpdateRequest":
        if not (math.isfinite(self.min_optimo) and math.isfinite(self.max_optimo)):
            raise ValueError("Los umbrales deben ser números finitos.")
        if self.min_optimo >= self.max_optimo:
            raise ValueError("min_optimo debe ser estrictamente menor que max_optimo.")
        lo, hi = PHYSICAL_LIMITS[self.parametro]
        if self.min_optimo < lo or self.max_optimo > hi:
            raise ValueError(
                f"Los umbrales para '{self.parametro}' deben estar dentro del rango físico [{lo}, {hi}]."
            )
        return self


class AlertActionRequest(BaseModel):
    estado: Literal["RECONOCIDA", "RESUELTA"]


class BulkAlertActionRequest(BaseModel):
    estado: Literal["RECONOCIDA", "RESUELTA"]


class SimulateScenarioRequest(BaseModel):
    escenario: Literal[
        "acidez_critica",
        "alcalinidad_alta",
        "estres_termico",
        "frio_extremo",
        "hipoxia_critica",
        "sonda_congelada",
        "salto_abrupto",
        "trama_corrupta",
        "silencio_sin_datos",
        "desconexion_offline",
        "normalizar",
    ]


class CustomTelemetrySimulateRequest(BaseModel):
    """Inyección manual de lecturas personalizadas (pH, Temperatura y Oxígeno Disuelto)."""

    ph: float = Field(ge=0.0, le=14.0)
    temperatura_c: float = Field(ge=-5.0, le=60.0)
    oxigeno_mg_l: float = Field(ge=0.0, le=20.0)
    modo_operacion: Literal["AUTO", "MANUAL"] | None = None
    actuador_estado: bool | None = None


class ThresholdOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    estanque_id: int
    parametro: str
    min_optimo: float
    max_optimo: float
    min_fisico: float
    max_fisico: float
    unidad: str
    actualizado_en: datetime


class DeviceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    estanque_id: int
    client_id_mqtt: str
    nombre: str
    estado_conexion: str
    modo_operacion: str
    actuador_activo: bool
    intervalo_pub_seg: int
    ultimo_latido: datetime | None


class TelemetryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    dispositivo_id: int
    ph: float
    temperatura_c: float
    oxigeno_mg_l: float
    actuador_estado: bool
    modo_operacion: str
    calidad_dato: str
    timestamp_dispositivo: datetime | None
    recibido_en: datetime


class PondUpdateIn(BaseModel):
    nombre: str | None = Field(default=None, min_length=2, max_length=120)
    ubicacion: str | None = Field(default=None, min_length=2, max_length=180)
    volumen_m3: float | None = Field(default=None, gt=0, le=1000000)


class EstanqueOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nombre: str
    ubicacion: str
    especie: str
    volumen_m3: float


class AlertOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    dispositivo_id: int
    lectura_id: int | None
    parametro: str
    valor_detectado: float | None
    umbral_infringido: str
    severidad: str
    mensaje: str
    estado: str
    creada_en: datetime
    resuelta_en: datetime | None


class CommEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    dispositivo_id: int
    estado_anterior: str
    estado_nuevo: str
    gravedad: str
    detalle: str
    registrado_en: datetime


class CommandOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    dispositivo_id: int
    command_id: str
    tipo_orden: str
    payload_json: dict[str, Any]
    estado: str
    detalle_respuesta: str | None
    creada_en: datetime
    actualizada_en: datetime

    @field_validator("command_id", mode="before")
    @classmethod
    def coerce_command_id(cls, v: Any) -> str:
        return str(v)


class RejectedMessageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    topico: str
    payload_crudo: str
    motivo_rechazo: str
    recibido_en: datetime


class DeterministicDiagnosisOut(BaseModel):
    nivel: Literal["OPTIMO", "ADVERTENCIA", "CRITICO"]
    resumen: str
    recomendaciones: list[str] = Field(default_factory=list)
    reglas_activadas: list[str] = Field(default_factory=list)


class CorrelationOut(BaseModel):
    par: str
    pearson_r: float
    fuerza: str
    direccion: str
    muestras: int
    interpretacion: str
    puntos: list[dict[str, float]] = Field(default_factory=list)


class ParameterStats(BaseModel):
    parametro: str
    unidad: str
    count: int
    promedio: float
    mediana: float
    minimo: float
    maximo: float
    desviacion_std: float
    tasa_variacion: float
    cumplimiento_pct: float
    violaciones: int
    min_optimo: float
    max_optimo: float
    histograma: list[dict[str, Any]] = Field(default_factory=list)


class AnalyticsSummaryOut(BaseModel):
    rango_inicio: datetime | None
    rango_fin: datetime | None
    total_lecturas: int
    lecturas_validas: int
    lecturas_sospechosas: int
    indice_salud_pct: float
    uptime_pct: float
    pearson_temp_ph: float
    parametros: list[ParameterStats]
    correlaciones: list[CorrelationOut] = Field(default_factory=list)
    diagnostico: DeterministicDiagnosisOut
    violaciones_por_franja: dict[str, int]


class AuthUserOut(BaseModel):
    id: str
    email: str | None = None


class RegisterRequest(BaseModel):
    email: str = Field(min_length=5, max_length=254)
    password: str = Field(min_length=6, max_length=128)

    @field_validator("email")
    @classmethod
    def validate_email(cls, v: str) -> str:
        clean = v.strip().lower()
        if "@" not in clean or "." not in clean.split("@", 1)[-1]:
            raise ValueError("Correo electrónico inválido.")
        return clean


class RegisterResponse(BaseModel):
    email: str
    verification_mode: Literal["simulated_supabase_otp"] = "simulated_supabase_otp"
    simulated_otp: str
    message: str


class PdfReportOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: str
    estanque_id: int
    dispositivo_id: int
    rango: str
    nombre_archivo: str
    storage_bucket: str
    storage_path: str
    tamano_bytes: int
    indice_salud_pct: float | None = None
    uptime_pct: float | None = None
    pearson_temp_ph: float | None = None
    total_lecturas: int
    creado_en: datetime

    @field_validator("user_id", mode="before")
    @classmethod
    def coerce_user_id(cls, v: Any) -> str:
        return str(v)
