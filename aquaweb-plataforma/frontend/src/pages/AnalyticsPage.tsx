import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { fetchAnalytics } from "../lib/api";
import { PARAM_META } from "../lib/constants";
import type { AnalyticsSummary, ParameterKey, ServerConfig } from "../types";

interface Props {
  config: ServerConfig;
  onConnectionError: (msg: string | null) => void;
}

export function AnalyticsPage({ config, onConnectionError }: Props) {
  const [range, setRange] = useState("7d");
  const [histParam, setHistParam] = useState<ParameterKey>("ph");
  const [data, setData] = useState<AnalyticsSummary | null>(null);

  useEffect(() => {
    let active = true;
    fetchAnalytics(config, range)
      .then((res) => {
        if (!active) return;
        setData(res);
        onConnectionError(null);
      })
      .catch((err) => {
        if (!active) return;
        onConnectionError(err instanceof Error ? err.message : "No se pudieron cargar las estadísticas.");
      });
    return () => {
      active = false;
    };
  }, [config, range, onConnectionError]);

  if (!data) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-slate-500">
        Calculando estadísticas del estanque...
      </div>
    );
  }

  const slotChart = [
    { franja: "Mañana (06–12h)", violaciones: data.violaciones_por_franja.manana },
    { franja: "Tarde (12–18h)", violaciones: data.violaciones_por_franja.tarde },
    { franja: "Noche (18–06h)", violaciones: data.violaciones_por_franja.noche },
  ];

  const selectedHist = data.parametros.find((p) => p.parametro === histParam);
  const corr = data.correlaciones?.[0];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Estadísticas del Estanque</h2>
          <p className="text-xs text-slate-500">
            Resumen de pH, Temperatura y Oxígeno Disuelto, horarios con más variaciones y distribución de valores.
          </p>
        </div>
        <div className="flex gap-1.5">
          {["24h", "7d", "30d"].map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                range === r ? "bg-sky-600 text-white" : "border border-slate-200 bg-white text-slate-600"
              }`}
            >
              Últimos {r}
            </button>
          ))}
        </div>
      </div>

      {/* KPIs en tonos fríos */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 border-t-4 border-t-teal-600 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase text-slate-500">Estabilidad del Agua</p>
          <p className="mt-2 text-3xl font-bold text-teal-700">{data.indice_salud_pct}%</p>
          <p className="text-xs text-slate-500">Tiempo dentro del rango óptimo</p>
        </div>
        <div className="rounded-2xl border border-slate-200 border-t-4 border-t-sky-600 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase text-slate-500">Tiempo Conectado</p>
          <p className="mt-2 text-3xl font-bold text-sky-700">{data.uptime_pct}%</p>
          <p className="text-xs text-slate-500">Disponibilidad del monitoreo</p>
        </div>
        <div className="rounded-2xl border border-slate-200 border-t-4 border-t-indigo-600 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase text-slate-500">Lecturas Analizadas</p>
          <p className="mt-2 text-3xl font-bold text-slate-900">{data.total_lecturas}</p>
          <p className="text-xs text-slate-500">Registros del periodo seleccionado</p>
        </div>
      </div>

      {/* Tabla Estadística */}
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">Parámetro</th>
              <th className="px-4 py-3">Promedio</th>
              <th className="px-4 py-3">Mediana</th>
              <th className="px-4 py-3">Mínimo</th>
              <th className="px-4 py-3">Máximo</th>
              <th className="px-4 py-3">Cumplimiento</th>
              <th className="px-4 py-3">Eventos fuera de rango</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.parametros.map((p) => (
              <tr key={p.parametro} className="hover:bg-slate-50">
                <td className="px-4 py-3 font-semibold text-slate-900">
                  {PARAM_META[p.parametro].label}{" "}
                  <span className="text-xs font-normal text-slate-500">({p.unidad})</span>
                </td>
                <td className="px-4 py-3">{p.promedio}</td>
                <td className="px-4 py-3">{p.mediana}</td>
                <td className="px-4 py-3">{p.minimo}</td>
                <td className="px-4 py-3">{p.maximo}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <div className="h-2 w-20 overflow-hidden rounded-full bg-slate-200">
                      <div
                        className={`h-full ${
                          p.cumplimiento_pct >= 90 ? "bg-teal-600" : p.cumplimiento_pct >= 75 ? "bg-sky-600" : "bg-indigo-600"
                        }`}
                        style={{ width: `${p.cumplimiento_pct}%` }}
                      />
                    </div>
                    <span className="text-xs font-semibold">{p.cumplimiento_pct}%</span>
                  </div>
                </td>
                <td className="px-4 py-3 font-medium text-slate-700">{p.violaciones}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Relación pH vs Temperatura + Horarios con más alertas */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="text-base font-bold text-slate-900">Relación entre Temperatura y pH</h3>
          <p className="mb-3 text-xs text-slate-500">
            Visualización conjunta de las mediciones de temperatura del agua respecto al pH.
          </p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 10, right: 20, left: 0, bottom: 10 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  type="number"
                  dataKey="temperatura_c"
                  name="Temperatura"
                  unit=" °C"
                  domain={["auto", "auto"]}
                  tick={{ fontSize: 11 }}
                />
                <YAxis type="number" dataKey="ph" name="pH" domain={["auto", "auto"]} tick={{ fontSize: 11 }} />
                <ZAxis range={[45, 45]} />
                <Tooltip cursor={{ strokeDasharray: "3 3" }} />
                <Scatter name="Lecturas" data={corr?.puntos || []} fill="#0284c7" />
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="text-base font-bold text-slate-900">Salidas de Rango por Horario del Día</h3>
          <p className="mb-4 text-xs text-slate-500">
            Muestra en qué momento del día ocurren más variaciones fuera del rango óptimo.
          </p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={slotChart}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="franja" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="violaciones" name="Eventos" fill="#4f46e5" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Histograma */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-slate-900">Distribución de Valores</h3>
            <p className="text-xs text-slate-500">Frecuencia de lecturas registradas según rango de medición.</p>
          </div>
          <select
            value={histParam}
            onChange={(e) => setHistParam(e.target.value as ParameterKey)}
            className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold"
          >
            {(Object.keys(PARAM_META) as ParameterKey[]).map((k) => (
              <option key={k} value={k}>
                {PARAM_META[k].label}
              </option>
            ))}
          </select>
        </div>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={selectedHist?.histograma || []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="rango" tick={{ fontSize: 10 }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
              <Tooltip />
              <Bar dataKey="conteo" name="Lecturas" fill={PARAM_META[histParam].color} radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
