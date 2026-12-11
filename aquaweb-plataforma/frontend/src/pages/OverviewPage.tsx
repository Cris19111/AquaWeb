import { AlertTriangle, CheckCircle2, Clock, Droplets, Sliders, Waves } from "lucide-react";
import { Link } from "react-router-dom";
import { GaugeCard } from "../components/GaugeCard";
import { PARAM_META } from "../lib/constants";
import type { OverviewResponse, ParameterKey } from "../types";

interface Props {
  overview: OverviewResponse | null;
}

export function OverviewPage({ overview }: Props) {
  if (!overview) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-slate-500">
        Cargando lecturas del estanque...
      </div>
    );
  }

  const latest = overview.ultima_lectura;
  const prev = overview.lectura_anterior;
  const params: ParameterKey[] = ["ph", "temperatura", "oxigeno"];
  const diag = overview.diagnostico;

  const diagStyle =
    diag?.nivel === "CRITICO"
      ? "border-indigo-300 bg-indigo-50 text-indigo-950"
      : diag?.nivel === "ADVERTENCIA"
      ? "border-sky-300 bg-sky-50 text-sky-950"
      : "border-teal-200 bg-teal-50/70 text-teal-950";

  const statusText =
    overview.dispositivo.estado_conexion === "ONLINE"
      ? "En línea"
      : overview.dispositivo.estado_conexion === "SIN_DATOS"
      ? "Sin lecturas recientes"
      : "Desconectado";

  return (
    <div className="space-y-6">
      {/* Encabezado del Estanque (sin especie) */}
      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 border-l-4 border-l-sky-600 bg-white p-4 shadow-sm md:col-span-2">
          <div className="flex items-center gap-2 text-sky-700">
            <Waves className="h-5 w-5" />
            <h2 className="text-base font-bold text-slate-900">
              {overview.estanque?.nombre || "Estanque #1 - Chame"}
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {overview.estanque?.ubicacion || "Chame, Panamá Oeste, Panamá"} · Volumen:{" "}
            {overview.estanque?.volumen_m3?.toLocaleString("es-PA") || "4,500"} m³
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 border-l-4 border-l-indigo-500 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase text-slate-500">Alertas Activas</span>
            <AlertTriangle
              className={`h-4 w-4 ${overview.alertas_activas > 0 ? "text-indigo-600" : "text-teal-600"}`}
            />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">{overview.alertas_activas}</p>
          <p className="text-xs text-slate-500">Avisos pendientes por revisar</p>
        </div>

        <div className="rounded-2xl border border-slate-200 border-l-4 border-l-teal-500 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase text-slate-500">Última Lectura</span>
            <Clock className="h-4 w-4 text-teal-600" />
          </div>
          <p className="mt-2 text-sm font-bold text-slate-900">
            {latest ? new Date(latest.recibido_en).toLocaleString("es-PA") : "Sin lecturas"}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Estado: {statusText}</p>
        </div>
      </div>

      {/* 3 medidores: pH, Temperatura y Oxígeno Disuelto */}
      {latest ? (
        <div className="grid gap-4 md:grid-cols-3">
          {params.map((key) => {
            const meta = PARAM_META[key];
            const thr = overview.umbrales.find((u) => u.parametro === key);
            const fallbackBounds =
              key === "ph"
                ? { minO: 6.5, maxO: 9.5, minF: 0, maxF: 14 }
                : key === "temperatura"
                ? { minO: 20, maxO: 30, minF: -5, maxF: 60 }
                : { minO: 5, maxO: 9, minF: 0, maxF: 20 };
            const val = Number(latest[meta.field] ?? 0);
            const prevVal = prev ? Number(prev[meta.field] ?? 0) : undefined;
            const spark = overview.sparkline.map((r) => ({ v: Number(r[meta.field] ?? 0) }));

            return (
              <GaugeCard
                key={key}
                label={meta.label}
                unit={thr?.unidad || meta.unit}
                value={val}
                prevValue={prevVal}
                minOptimal={thr?.min_optimo ?? fallbackBounds.minO}
                maxOptimal={thr?.max_optimo ?? fallbackBounds.maxO}
                minPhysical={thr?.min_fisico ?? fallbackBounds.minF}
                maxPhysical={thr?.max_fisico ?? fallbackBounds.maxF}
                color={meta.color}
                sparkline={spark}
              />
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-slate-500">
          Aún no se han recibido lecturas de pH, temperatura y oxígeno disuelto para este estanque.
        </div>
      )}

      {/* Diagnóstico legible + Bomba Aireadora */}
      <div className="grid gap-4 lg:grid-cols-2">
        {diag && (
          <div className={`rounded-2xl border p-5 shadow-sm ${diagStyle}`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5" />
                <h3 className="text-base font-bold">Estado General del Agua</h3>
              </div>
              <span className="rounded-full bg-white/80 px-3 py-0.5 text-xs font-bold">{diag.nivel}</span>
            </div>
            <p className="mt-2 text-sm font-medium">{diag.resumen}</p>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs">
              {diag.recomendaciones.map((rec, i) => (
                <li key={i}>{rec}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-col justify-between rounded-2xl bg-gradient-to-br from-slate-900 via-sky-950 to-cyan-950 p-5 text-white shadow-sm">
          <div>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Bomba Aireadora del Estanque</h3>
              <Droplets
                className={`h-5 w-5 ${
                  overview.dispositivo.actuador_activo ? "text-teal-300" : "text-slate-400"
                }`}
              />
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl bg-white/10 p-3">
                <p className="text-xs text-cyan-200/80">Modo Actual</p>
                <p className="mt-1 font-bold text-white">
                  {overview.dispositivo.modo_operacion === "AUTO" ? "Automático" : "Manual"}
                </p>
              </div>
              <div className="rounded-xl bg-white/10 p-3">
                <p className="text-xs text-cyan-200/80">Aireación</p>
                <p
                  className={`mt-1 font-bold ${
                    overview.dispositivo.actuador_activo ? "text-teal-300" : "text-slate-200"
                  }`}
                >
                  {overview.dispositivo.actuador_activo ? "Encendida" : "Apagada"}
                </p>
              </div>
            </div>
            <p className="mt-3 text-xs text-cyan-100/75">
              En modo Automático, la bomba aireadora se activa cuando el Oxígeno Disuelto cae por debajo del mínimo configurado.
            </p>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-end border-t border-white/10 pt-3">
            <Link
              to="/control"
              className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
            >
              <Sliders className="h-3.5 w-3.5" /> Ir a Panel de Control
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
