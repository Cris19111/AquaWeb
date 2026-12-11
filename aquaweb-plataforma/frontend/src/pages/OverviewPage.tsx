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
  const params: ParameterKey[] = ["ph", "temperatura"];
  const diag = overview.diagnostico;

  const diagStyle =
    diag?.nivel === "CRITICO"
      ? "border-rose-200 bg-rose-50 text-rose-900"
      : diag?.nivel === "ADVERTENCIA"
      ? "border-amber-200 bg-amber-50 text-amber-900"
      : "border-emerald-200 bg-emerald-50 text-emerald-900";

  const statusText =
    overview.dispositivo.estado_conexion === "ONLINE"
      ? "En línea"
      : overview.dispositivo.estado_conexion === "SIN_DATOS"
      ? "Sin lecturas recientes"
      : "Desconectado";

  return (
    <div className="space-y-6">
      {/* Encabezado del Estanque */}
      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:col-span-2">
          <div className="flex items-center gap-2 text-sky-700">
            <Waves className="h-5 w-5" />
            <h2 className="text-base font-bold text-slate-900">
              {overview.estanque?.nombre || "Estanque #1 - Chame"}
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {overview.estanque?.ubicacion || "Chame, Panamá Oeste, Panamá"} · Especie:{" "}
            <span className="font-medium text-slate-700">
              {overview.estanque?.especie || "Por definir"}
            </span>{" "}
            · Volumen: {overview.estanque?.volumen_m3?.toLocaleString("es-PA") || "4,500"} m³
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase text-slate-500">Alertas Activas</span>
            <AlertTriangle
              className={`h-4 w-4 ${overview.alertas_activas > 0 ? "text-amber-500" : "text-emerald-500"}`}
            />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">{overview.alertas_activas}</p>
          <p className="text-xs text-slate-500">Avisos pendientes por revisar</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase text-slate-500">Última Lectura</span>
            <Clock className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-sm font-bold text-slate-900">
            {latest ? new Date(latest.recibido_en).toLocaleString("es-PA") : "Sin lecturas"}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Estado: {statusText}</p>
        </div>
      </div>

      {/* Únicamente 2 medidores: pH y Temperatura */}
      {latest ? (
        <div className="grid gap-4 md:grid-cols-2">
          {params.map((key) => {
            const meta = PARAM_META[key];
            const thr = overview.umbrales.find((u) => u.parametro === key);
            const val = Number(latest[meta.field]);
            const prevVal = prev ? Number(prev[meta.field]) : undefined;
            const spark = overview.sparkline.map((r) => ({ v: Number(r[meta.field]) }));

            return (
              <GaugeCard
                key={key}
                label={meta.label}
                unit={thr?.unidad || meta.unit}
                value={val}
                prevValue={prevVal}
                minOptimal={thr?.min_optimo ?? (key === "ph" ? 6.5 : 20)}
                maxOptimal={thr?.max_optimo ?? (key === "ph" ? 9.5 : 30)}
                minPhysical={thr?.min_fisico ?? (key === "ph" ? 0 : -5)}
                maxPhysical={thr?.max_fisico ?? (key === "ph" ? 14 : 60)}
                color={meta.color}
                sparkline={spark}
              />
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-slate-500">
          Aún no se han recibido lecturas de pH y temperatura para este estanque.
        </div>
      )}

      {/* Diagnóstico legible + Resumen operativo de bomba */}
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

        <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Bomba y Control del Estanque</h3>
              <Droplets
                className={`h-5 w-5 ${
                  overview.dispositivo.actuador_activo ? "text-emerald-600" : "text-slate-400"
                }`}
              />
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Modo Actual</p>
                <p className="mt-1 font-bold text-slate-900">
                  {overview.dispositivo.modo_operacion === "AUTO" ? "Automático" : "Manual"}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Estado de la Bomba</p>
                <p
                  className={`mt-1 font-bold ${
                    overview.dispositivo.actuador_activo ? "text-emerald-700" : "text-slate-700"
                  }`}
                >
                  {overview.dispositivo.actuador_activo ? "Encendida" : "Apagada"}
                </p>
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <span className="text-xs text-slate-500">
              Ajusta rangos óptimos, especie o enciende/apaga la bomba manualmente.
            </span>
            <Link
              to="/control"
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-700"
            >
              <Sliders className="h-3.5 w-3.5" /> Ir a Control
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
