"""Generación de reportes técnicos PDF y almacenamiento en Supabase Storage."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterable
from urllib.parse import quote

from fpdf import FPDF, XPos, YPos
import httpx

from backend.config import settings
from backend.models import Alerta, Dispositivo, Estanque
from backend.schemas import AnalyticsSummaryOut


def _latin1_safe(text: str) -> str:
    """Normaliza símbolos Unicode comunes para fuentes Helvetica/Courier de fpdf2."""
    replacements = {
        "—": "-",
        "–": "-",
        "•": "*",
        "“": '"',
        "”": '"',
        "‘": "'",
        "’": "'",
        "°": " deg",
    }
    out = text
    for k, v in replacements.items():
        out = out.replace(k, v)
    return out.encode("latin-1", errors="replace").decode("latin-1")


def build_aquaculture_pdf_bytes(
    estanque: Estanque | None,
    device: Dispositivo,
    analytics: AnalyticsSummaryOut,
    alerts: Iterable[Alerta],
    owner_email: str | None,
    range_preset: str,
) -> bytes:
    """Construye un reporte PDF determinístico de calidad de agua (pH y Temperatura)."""
    pdf = FPDF(orientation="P", unit="mm", format="A4")
    pdf.set_auto_page_break(auto=True, margin=15)
    pdf.add_page()

    # Encabezado
    pdf.set_fill_color(2, 132, 199)
    pdf.rect(10, 10, 190, 22, "F")
    pdf.set_xy(14, 13)
    pdf.set_text_color(255, 255, 255)
    pdf.set_font("Helvetica", "B", 15)
    pdf.cell(0, 7, _latin1_safe("AquaWeb IoT - Reporte Tecnico Acuicola"), new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.set_x(14)
    pdf.set_font("Helvetica", "", 9)
    pond_name = estanque.nombre if estanque else "Estanque #1 - Chame"
    ubicacion = estanque.ubicacion if estanque else "Chame, Panamá Oeste, Panamá"
    especie = estanque.especie if estanque else "Por definir"
    pdf.cell(
        0,
        5,
        _latin1_safe(f"{pond_name} | {ubicacion} | Especie: {especie}"),
        new_x=XPos.LMARGIN,
        new_y=YPos.NEXT,
    )

    pdf.set_xy(pdf.l_margin, 36)
    pdf.set_text_color(30, 41, 59)
    pdf.set_font("Helvetica", "", 9)
    now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    pdf.cell(
        0,
        5,
        _latin1_safe(
            f"Usuario: {owner_email or 'Operador'} | Dispositivo: {device.client_id_mqtt} "
            f"| Periodo: {range_preset} | Generado: {now_str}"
        ),
        new_x=XPos.LMARGIN,
        new_y=YPos.NEXT,
    )
    pdf.ln(3)

    # KPIs
    pdf.set_font("Helvetica", "B", 11)
    pdf.cell(0, 6, _latin1_safe("1. Indicadores Clave del Periodo"), new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    kpis = [
        ("Indice de Salud", f"{analytics.indice_salud_pct:.2f}%"),
        ("Disponibilidad", f"{analytics.uptime_pct:.2f}%"),
        ("Pearson r (T-pH)", f"{analytics.pearson_temp_ph:.4f}"),
        ("Lecturas", f"{analytics.total_lecturas} ({analytics.lecturas_sospechosas} sosp.)"),
    ]
    col_w = 47.5
    row_y = pdf.get_y()
    for idx, (title, val) in enumerate(kpis):
        x = pdf.l_margin + idx * col_w
        pdf.set_fill_color(241, 245, 249)
        pdf.rect(x, row_y, col_w - 2, 14, "F")
        pdf.set_xy(x + 2, row_y + 2)
        pdf.set_font("Helvetica", "", 8)
        pdf.cell(col_w - 6, 4, _latin1_safe(title))
        pdf.set_xy(x + 2, row_y + 6.5)
        pdf.set_font("Helvetica", "B", 10.5)
        pdf.cell(col_w - 6, 6, _latin1_safe(val))
    pdf.set_xy(pdf.l_margin, row_y + 18)

    # Diagnostico deterministico
    pdf.set_font("Helvetica", "B", 11)
    pdf.cell(
        0,
        6,
        _latin1_safe(f"2. Diagnostico Deterministico ({analytics.diagnostico.nivel})"),
        new_x=XPos.LMARGIN,
        new_y=YPos.NEXT,
    )
    pdf.set_font("Helvetica", "", 9)
    pdf.set_x(pdf.l_margin)
    pdf.multi_cell(190, 5, _latin1_safe(analytics.diagnostico.resumen))
    for rec in analytics.diagnostico.recomendaciones[:4]:
        pdf.set_x(pdf.l_margin)
        pdf.multi_cell(190, 4.5, _latin1_safe(f"* {rec}"))
    pdf.ln(3)

    # Tabla estadistica
    pdf.set_x(pdf.l_margin)
    pdf.set_font("Helvetica", "B", 11)
    pdf.cell(0, 6, _latin1_safe("3. Resumen Estadistico (pH y Temperatura)"), new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    headers = ["Parametro", "Optimo", "Prom.", "Med.", "Min / Max", "Desv.", "Cumpl."]
    widths = [34, 28, 22, 22, 34, 22, 28]
    pdf.set_fill_color(226, 232, 240)
    pdf.set_font("Helvetica", "B", 8.5)
    for h, w in zip(headers, widths):
        pdf.cell(w, 7, _latin1_safe(h), border=1, fill=True)
    pdf.ln()

    pdf.set_font("Helvetica", "", 8.5)
    for p in analytics.parametros:
        row = [
            f"{p.parametro} ({p.unidad})",
            f"{p.min_optimo}-{p.max_optimo}",
            f"{p.promedio:.2f}",
            f"{p.mediana:.2f}",
            f"{p.minimo:.2f} / {p.maximo:.2f}",
            f"{p.desviacion_std:.2f}",
            f"{p.cumplimiento_pct:.2f}%",
        ]
        for val, w in zip(row, widths):
            pdf.cell(w, 6, _latin1_safe(val), border=1)
        pdf.ln()
    pdf.ln(4)

    # Alertas recientes
    pdf.set_x(pdf.l_margin)
    pdf.set_font("Helvetica", "B", 11)
    pdf.cell(0, 6, _latin1_safe("4. Alertas Recientes del Periodo"), new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    a_headers = ["Parametro", "Severidad", "Estado", "Detalle"]
    a_widths = [30, 26, 26, 108]
    pdf.set_fill_color(226, 232, 240)
    pdf.set_font("Helvetica", "B", 8)
    for h, w in zip(a_headers, a_widths):
        pdf.cell(w, 6, _latin1_safe(h), border=1, fill=True)
    pdf.ln()

    pdf.set_font("Helvetica", "", 8)
    alert_list = list(alerts)[:12]
    if not alert_list:
        pdf.cell(190, 6, _latin1_safe("Sin alertas registradas en este dispositivo."), border=1, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    else:
        for al in alert_list:
            msg = (al.mensaje or "")[:72]
            pdf.cell(a_widths[0], 6, _latin1_safe(al.parametro), border=1)
            pdf.cell(a_widths[1], 6, _latin1_safe(al.severidad), border=1)
            pdf.cell(a_widths[2], 6, _latin1_safe(al.estado), border=1)
            pdf.cell(a_widths[3], 6, _latin1_safe(msg), border=1)
            pdf.ln()

    return bytes(pdf.output())


def _storage_headers(user_jwt: str | None = None, content_type: str | None = None) -> dict[str, str] | None:
    if not settings.supabase_url:
        return None
    if settings.supabase_secret_key:
        headers = {
            "apikey": settings.supabase_secret_key,
            "Authorization": f"Bearer {settings.supabase_secret_key}",
        }
    elif user_jwt and settings.supabase_publishable_key:
        headers = {
            "apikey": settings.supabase_publishable_key,
            "Authorization": f"Bearer {user_jwt}",
        }
    else:
        return None
    if content_type:
        headers["Content-Type"] = content_type
    return headers


def upload_pdf_to_storage(storage_path: str, pdf_bytes: bytes, user_jwt: str | None = None) -> None:
    """Sube el PDF al bucket privado de Supabase Storage (o respaldo local en tests)."""
    headers = _storage_headers(user_jwt=user_jwt, content_type="application/pdf")
    if headers is None:
        target = settings.reports_dir / storage_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(pdf_bytes)
        return

    encoded = quote(storage_path, safe="/")
    url = f"{settings.supabase_url.rstrip('/')}/storage/v1/object/{settings.supabase_storage_bucket}/{encoded}"
    headers["x-upsert"] = "true"
    with httpx.Client(timeout=20.0) as client:
        resp = client.post(url, headers=headers, content=pdf_bytes)
        if resp.status_code not in (200, 201):
            raise RuntimeError(f"Error subiendo PDF a Supabase Storage ({resp.status_code}): {resp.text}")


def download_pdf_from_storage(storage_path: str, user_jwt: str | None = None) -> bytes:
    """Descarga el PDF desde Supabase Storage (o respaldo local en tests)."""
    headers = _storage_headers(user_jwt=user_jwt)
    if headers is None:
        target = settings.reports_dir / storage_path
        if not target.exists():
            raise FileNotFoundError("Archivo PDF no encontrado.")
        return target.read_bytes()

    encoded = quote(storage_path, safe="/")
    url = f"{settings.supabase_url.rstrip('/')}/storage/v1/object/{settings.supabase_storage_bucket}/{encoded}"
    with httpx.Client(timeout=20.0) as client:
        resp = client.get(url, headers=headers)
        if resp.status_code != 200:
            raise FileNotFoundError(f"PDF no encontrado en Supabase Storage ({resp.status_code}).")
        return resp.content


def delete_pdf_from_storage(storage_path: str, user_jwt: str | None = None) -> None:
    """Elimina el PDF de Supabase Storage (o respaldo local en tests)."""
    headers = _storage_headers(user_jwt=user_jwt)
    if headers is None:
        target = settings.reports_dir / storage_path
        target.unlink(missing_ok=True)
        return

    encoded = quote(storage_path, safe="/")
    url = f"{settings.supabase_url.rstrip('/')}/storage/v1/object/{settings.supabase_storage_bucket}/{encoded}"
    with httpx.Client(timeout=20.0) as client:
        client.delete(url, headers=headers)
