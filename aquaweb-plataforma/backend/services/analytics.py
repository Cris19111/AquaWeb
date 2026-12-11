"""Analítica descriptiva, correlación de Pearson y diagnóstico determinístico (sin IA/ML)."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
import math
import statistics
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.models import Dispositivo, EventoComunicacion, LecturaTelemetria, UmbralParametro
from backend.schemas import (
    AnalyticsSummaryOut,
    CorrelationOut,
    DeterministicDiagnosisOut,
    ParameterStats,
)
from backend.services.telemetry_processor import PARAM_FIELD_MAP


def _as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _time_slot(dt: datetime) -> str:
    """Clasifica hora en franja horaria: manana (06-11), tarde (12-17), noche (18-05)."""
    hour = dt.hour
    if 6 <= hour < 12:
        return "manana"
    if 12 <= hour < 18:
        return "tarde"
    return "noche"


def _pearson_r(xs: list[float], ys: list[float]) -> float:
    """Calcula el coeficiente de correlación lineal r de Pearson de forma determinística."""
    if len(xs) < 2 or len(xs) != len(ys):
        return 0.0
    mx = sum(xs) / len(xs)
    my = sum(ys) / len(ys)
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    den = math.sqrt(sum((x - mx) ** 2 for x in xs) * sum((y - my) ** 2 for y in ys))
    return 0.0 if den <= 1e-9 else round(max(-1.0, min(1.0, num / den)), 4)


def _classify_pearson(r: float) -> tuple[str, str, str]:
    ar = abs(r)
    if ar >= 0.7:
        fuerza = "Fuerte"
    elif ar >= 0.4:
        fuerza = "Moderada"
    elif ar >= 0.2:
        fuerza = "Débil"
    else:
        fuerza = "Muy débil"

    if r > 0.05:
        direccion = "Positiva"
        interp = (
            "Al aumentar la temperatura superficial suele elevarse el pH por mayor actividad "
            "fotosintética diurna del fitoplancton."
        )
    elif r < -0.05:
        direccion = "Negativa"
        interp = (
            "Relación inversa observada: descensos de pH coinciden con mayor temperatura "
            "o demanda respiratoria nocturna."
        )
    else:
        direccion = "Neutra"
        interp = "No se aprecia dependencia lineal marcada entre Temperatura y pH en la ventana."
    return fuerza, direccion, interp


def compute_deterministic_diagnosis(
    ph: float | None,
    temp: float | None,
    oxigeno: float | None,
    umbrales: dict[str, UmbralParametro],
) -> DeterministicDiagnosisOut:
    """Genera diagnóstico determinístico de calidad de agua basado en pH, Temperatura y Oxígeno Disuelto."""
    if ph is None or temp is None or oxigeno is None:
        return DeterministicDiagnosisOut(
            nivel="ADVERTENCIA",
            resumen="Sin lecturas recientes suficientes para evaluar el estado del estanque.",
            recomendaciones=["Verificar que el equipo de monitoreo del estanque esté encendido y conectado."],
            reglas_activadas=["SIN_LECTURAS"],
        )

    u_ph = umbrales.get("ph")
    u_temp = umbrales.get("temperatura")
    u_do = umbrales.get("oxigeno")
    ph_min = float(u_ph.min_optimo) if u_ph else 6.5
    ph_max = float(u_ph.max_optimo) if u_ph else 9.5
    t_min = float(u_temp.min_optimo) if u_temp else 20.0
    t_max = float(u_temp.max_optimo) if u_temp else 30.0
    do_min = float(u_do.min_optimo) if u_do else 5.0
    do_max = float(u_do.max_optimo) if u_do else 9.0

    reglas: list[str] = []
    recomendaciones: list[str] = []
    nivel: str = "OPTIMO"

    def _escalate(target: str) -> None:
        nonlocal nivel
        if target == "CRITICO" or (target == "ADVERTENCIA" and nivel == "OPTIMO"):
            nivel = target

    ph_span = max(ph_max - ph_min, 0.1)
    t_span = max(t_max - t_min, 0.1)
    do_span = max(do_max - do_min, 0.1)

    if oxigeno < do_min:
        sev = "CRITICO" if (do_min - oxigeno) >= 0.15 * do_span else "ADVERTENCIA"
        _escalate(sev)
        reglas.append(f"HIPOXIA_OXIGENO ({oxigeno:.2f} < {do_min:.2f} mg/L)")
        recomendaciones.append(
            "Oxígeno disuelto bajo: activar la bomba aireadora para oxigenar el agua hasta recuperar el mínimo óptimo."
        )
    elif oxigeno > do_max:
        sev = "ADVERTENCIA"
        _escalate(sev)
        reglas.append(f"SOBRESATURACION_OXIGENO ({oxigeno:.2f} > {do_max:.2f} mg/L)")
        recomendaciones.append(
            "Sobresaturación de oxígeno detectada: revisar floración algal o calibración de la sonda de oxígeno disuelto."
        )

    if ph < ph_min:
        sev = "CRITICO" if (ph_min - ph) >= 0.15 * ph_span else "ADVERTENCIA"
        _escalate(sev)
        reglas.append(f"ACIDEZ_PH ({ph:.2f} < {ph_min:.2f})")
        recomendaciones.append(
            "Acidificación detectada: dosificar cal agrícola o bicarbonato para estabilizar la alcalinidad del estanque."
        )
    elif ph > ph_max:
        sev = "CRITICO" if (ph - ph_max) >= 0.15 * ph_span else "ADVERTENCIA"
        _escalate(sev)
        reglas.append(f"ALCALINIZACION_NH3 ({ph:.2f} > {ph_max:.2f})")
        recomendaciones.append(
            "Alcalinización fotosintética: riesgo elevado de amonio no ionizado (NH3) tóxico; ejecutar recambio parcial de agua."
        )

    if temp > t_max:
        sev = "CRITICO" if (temp - t_max) >= 0.15 * t_span else "ADVERTENCIA"
        _escalate(sev)
        reglas.append(f"ESTRES_TERMICO ({temp:.2f} > {t_max:.2f} °C)")
        recomendaciones.append(
            "Temperatura elevada: vigilar demanda de oxígeno y reducir ración de alimento en las horas de mayor radiación."
        )
    elif temp < t_min:
        sev = "CRITICO" if (t_min - temp) >= 0.15 * t_span else "ADVERTENCIA"
        _escalate(sev)
        reglas.append(f"DESCENSO_TERMICO ({temp:.2f} < {t_min:.2f} °C)")
        recomendaciones.append(
            "Descenso térmico detectado: ajustar la tasa de alimentación según la temperatura del agua."
        )

    if not reglas:
        reglas.append("RANGO_OPTIMO_ESTABLE")
        resumen = (
            f"Estanque estable dentro del rango óptimo configurado "
            f"(pH {ph:.2f}, Temp {temp:.2f} °C, Oxígeno {oxigeno:.2f} mg/L)."
        )
        recomendaciones.append(
            "Continuar con el monitoreo periódico y calibración preventiva de las sondas de pH, temperatura y oxígeno disuelto."
        )
    else:
        resumen = (
            f"Condición {nivel}: {', '.join(reglas)}. "
            f"Lectura actual pH={ph:.2f}, Temp={temp:.2f} °C, DO={oxigeno:.2f} mg/L."
        )

    return DeterministicDiagnosisOut(
        nivel=nivel,  # type: ignore[arg-type]
        resumen=resumen,
        recomendaciones=recomendaciones,
        reglas_activadas=reglas,
    )


def _build_histogram(values: list[float], bins: int = 8) -> list[dict[str, Any]]:
    if not values:
        return []
    vmin = min(values)
    vmax = max(values)
    if vmin == vmax:
        return [{"rango": f"{vmin:.2f}", "desde": vmin, "hasta": vmax, "conteo": len(values)}]

    step = (vmax - vmin) / bins
    counts = [0] * bins
    for v in values:
        idx = int((v - vmin) / step)
        if idx >= bins:
            idx = bins - 1
        counts[idx] += 1

    result: list[dict[str, Any]] = []
    for i in range(bins):
        lo = vmin + i * step
        hi = vmin + (i + 1) * step
        result.append(
            {
                "rango": f"{lo:.1f}–{hi:.1f}",
                "desde": round(lo, 2),
                "hasta": round(hi, 2),
                "conteo": counts[i],
            }
        )
    return result


def compute_uptime_pct(
    events: list[EventoComunicacion],
    device: Dispositivo,
    start_dt: datetime,
    end_dt: datetime,
) -> float:
    """Calcula porcentaje de disponibilidad (tiempo en estado ONLINE) en el rango."""
    total_sec = max((_as_utc(end_dt) - _as_utc(start_dt)).total_seconds(), 1.0)
    if not events:
        return 100.0 if device.estado_conexion == "ONLINE" else 0.0

    ordered = sorted(events, key=lambda e: _as_utc(e.registrado_en))
    start_utc = _as_utc(start_dt)
    end_utc = _as_utc(end_dt)

    current_state = ordered[0].estado_anterior if _as_utc(ordered[0].registrado_en) > start_utc else ordered[0].estado_nuevo
    if current_state == "INICIAL":
        current_state = ordered[0].estado_nuevo

    cursor = start_utc
    online_sec = 0.0
    for evt in ordered:
        evt_ts = _as_utc(evt.registrado_en)
        if evt_ts <= start_utc:
            current_state = evt.estado_nuevo
            continue
        if evt_ts > end_utc:
            break
        if current_state == "ONLINE":
            online_sec += max((evt_ts - cursor).total_seconds(), 0.0)
        cursor = evt_ts
        current_state = evt.estado_nuevo

    if current_state == "ONLINE" and end_utc > cursor:
        online_sec += (end_utc - cursor).total_seconds()

    return round(min(100.0, max(0.0, (online_sec / total_sec) * 100.0)), 2)


def aggregate_readings(
    readings: list[LecturaTelemetria],
    granularity: str = "raw",
) -> list[dict[str, Any]]:
    """Agrega lecturas en formato crudo, promedio por minuto o promedio por hora."""
    if granularity == "raw" or not readings:
        return [
            {
                "id": r.id,
                "dispositivo_id": r.dispositivo_id,
                "ph": round(float(r.ph), 2),
                "temperatura_c": round(float(r.temperatura_c), 2),
                "oxigeno_mg_l": round(float(r.oxigeno_mg_l), 2),
                "actuador_estado": bool(r.actuador_estado),
                "modo_operacion": r.modo_operacion,
                "calidad_dato": r.calidad_dato,
                "recibido_en": _as_utc(r.recibido_en).isoformat(),
            }
            for r in readings
        ]

    buckets: dict[datetime, list[LecturaTelemetria]] = defaultdict(list)
    for r in readings:
        ts = _as_utc(r.recibido_en)
        if granularity == "minute":
            key = ts.replace(second=0, microsecond=0)
        else:
            key = ts.replace(minute=0, second=0, microsecond=0)
        buckets[key].append(r)

    aggregated: list[dict[str, Any]] = []
    for bucket_ts in sorted(buckets.keys()):
        group = buckets[bucket_ts]
        n = len(group)
        aggregated.append(
            {
                "id": group[-1].id,
                "dispositivo_id": group[-1].dispositivo_id,
                "ph": round(sum(float(x.ph) for x in group) / n, 2),
                "temperatura_c": round(sum(float(x.temperatura_c) for x in group) / n, 2),
                "oxigeno_mg_l": round(sum(float(x.oxigeno_mg_l) for x in group) / n, 2),
                "actuador_estado": any(x.actuador_estado for x in group),
                "modo_operacion": group[-1].modo_operacion,
                "calidad_dato": "SOSPECHOSA" if any(x.calidad_dato == "SOSPECHOSA" for x in group) else "VALIDA",
                "recibido_en": bucket_ts.isoformat(),
                "muestras": n,
            }
        )
    return aggregated


def compute_descriptive_analytics(
    db: Session,
    device: Dispositivo,
    start_dt: datetime,
    end_dt: datetime,
) -> AnalyticsSummaryOut:
    """Genera resumen estadístico, correlación de Pearson, diagnóstico e histogramas."""
    readings = list(
        db.scalars(
            select(LecturaTelemetria)
            .where(
                LecturaTelemetria.dispositivo_id == device.id,
                LecturaTelemetria.recibido_en >= start_dt,
                LecturaTelemetria.recibido_en <= end_dt,
            )
            .order_by(LecturaTelemetria.recibido_en.asc())
        )
    )
    umbrales = {
        u.parametro: u
        for u in db.scalars(
            select(UmbralParametro).where(UmbralParametro.estanque_id == device.estanque_id)
        )
    }
    events = list(
        db.scalars(
            select(EventoComunicacion)
            .where(EventoComunicacion.dispositivo_id == device.id)
            .order_by(EventoComunicacion.registrado_en.asc())
        )
    )

    total = len(readings)
    validas = sum(1 for r in readings if r.calidad_dato == "VALIDA")
    sospechosas = total - validas
    violaciones_franja = {"manana": 0, "tarde": 0, "noche": 0}
    param_stats: list[ParameterStats] = []

    for param, field_name in PARAM_FIELD_MAP.items():
        u = umbrales.get(param)
        default_bounds = (
            (6.5, 9.5, "pH")
            if param == "ph"
            else ((20.0, 30.0, "°C") if param == "temperatura" else (5.0, 9.0, "mg/L"))
        )
        min_opt = float(u.min_optimo) if u else default_bounds[0]
        max_opt = float(u.max_optimo) if u else default_bounds[1]
        unidad = u.unidad if u else default_bounds[2]
        values = [float(getattr(r, field_name)) for r in readings]

        if not values:
            param_stats.append(
                ParameterStats(
                    parametro=param,
                    unidad=unidad,
                    count=0,
                    promedio=0.0,
                    mediana=0.0,
                    minimo=0.0,
                    maximo=0.0,
                    desviacion_std=0.0,
                    tasa_variacion=0.0,
                    cumplimiento_pct=100.0,
                    violaciones=0,
                    min_optimo=min_opt,
                    max_optimo=max_opt,
                    histograma=[],
                )
            )
            continue

        dentro = 0
        violaciones = 0
        for r, v in zip(readings, values):
            if min_opt <= v <= max_opt:
                dentro += 1
            else:
                violaciones += 1
                violaciones_franja[_time_slot(_as_utc(r.recibido_en))] += 1

        promedio = round(statistics.fmean(values), 2)
        mediana = round(statistics.median(values), 2)
        minimo = round(min(values), 2)
        maximo = round(max(values), 2)
        std_dev = round(statistics.pstdev(values), 2) if len(values) > 1 else 0.0
        base = values[0] if abs(values[0]) > 1e-6 else 1.0
        tasa_var = round(((values[-1] - values[0]) / abs(base)) * 100.0, 2)
        cumplimiento = round((dentro / len(values)) * 100.0, 2)

        param_stats.append(
            ParameterStats(
                parametro=param,
                unidad=unidad,
                count=len(values),
                promedio=promedio,
                mediana=mediana,
                minimo=minimo,
                maximo=maximo,
                desviacion_std=std_dev,
                tasa_variacion=tasa_var,
                cumplimiento_pct=cumplimiento,
                violaciones=violaciones,
                min_optimo=min_opt,
                max_optimo=max_opt,
                histograma=_build_histogram(values, bins=8),
            )
        )

    indice_salud = (
        round(sum(p.cumplimiento_pct for p in param_stats) / len(param_stats), 2)
        if param_stats
        else 100.0
    )
    uptime = compute_uptime_pct(events, device, start_dt, end_dt)

    temps = [float(r.temperatura_c) for r in readings]
    phs = [float(r.ph) for r in readings]
    r_val = _pearson_r(temps, phs)
    fuerza, direccion, interp = _classify_pearson(r_val)
    step = max(1, len(readings) // 180)
    scatter_points = [
        {"temperatura_c": round(float(r.temperatura_c), 2), "ph": round(float(r.ph), 2)}
        for r in readings[::step]
    ]
    correlaciones = [
        CorrelationOut(
            par="Temperatura (°C) vs. pH",
            pearson_r=r_val,
            fuerza=fuerza,
            direccion=direccion,
            muestras=len(readings),
            interpretacion=interp,
            puntos=scatter_points,
        )
    ]

    last_reading = readings[-1] if readings else None
    diagnostico = compute_deterministic_diagnosis(
        float(last_reading.ph) if last_reading else None,
        float(last_reading.temperatura_c) if last_reading else None,
        float(last_reading.oxigeno_mg_l) if last_reading else None,
        umbrales,
    )

    return AnalyticsSummaryOut(
        rango_inicio=start_dt,
        rango_fin=end_dt,
        total_lecturas=total,
        lecturas_validas=validas,
        lecturas_sospechosas=sospechosas,
        indice_salud_pct=indice_salud,
        uptime_pct=uptime,
        pearson_temp_ph=r_val,
        parametros=param_stats,
        correlaciones=correlaciones,
        diagnostico=diagnostico,
        violaciones_por_franja=violaciones_franja,
    )
