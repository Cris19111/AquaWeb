import { useCallback, useEffect, useState } from "react";
import { CheckCheck, CheckCircle2, Eye, ShieldAlert } from "lucide-react";
import { bulkUpdateAlertsApi, fetchAlerts, patchAlertStatus } from "../lib/api";
import type { AlertItem, ServerConfig } from "../types";

interface Props {
  config: ServerConfig;
  onConnectionError: (msg: string | null) => void;
  liveTick?: number;
}

export function AlertsAuditPage({ config, onConnectionError, liveTick = 0 }: Props) {
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [filterEstado, setFilterEstado] = useState<string>("TODOS");
  const [filterSev, setFilterSev] = useState<string>("TODOS");
  const [filterParam, setFilterParam] = useState<string>("TODOS");
  const [bulkFeedback, setBulkFeedback] = useState<string | null>(null);

  const loadAlerts = useCallback(() => {
    fetchAlerts(config)
      .then((list) => {
        setAlerts(list);
        onConnectionError(null);
      })
      .catch((err) => {
        onConnectionError(err instanceof Error ? err.message : "No se pudieron cargar las alertas.");
      });
  }, [config, onConnectionError]);

  useEffect(() => {
    loadAlerts();
  }, [loadAlerts, liveTick]);

  const handleAction = async (id: number, estado: "RECONOCIDA" | "RESUELTA") => {
    try {
      await patchAlertStatus(config, id, estado);
      loadAlerts();
    } catch (err) {
      setBulkFeedback(err instanceof Error ? err.message : "Error actualizando alerta.");
    }
  };

  const handleBulk = async (estado: "RECONOCIDA" | "RESUELTA") => {
    setBulkFeedback(null);
    try {
      const res = await bulkUpdateAlertsApi(config, estado);
      setBulkFeedback(`${res.updated} alerta(s) marcadas como ${res.estado}.`);
      loadAlerts();
    } catch (err) {
      setBulkFeedback(err instanceof Error ? err.message : "Error en acción masiva.");
    }
  };

  const filteredAlerts = alerts.filter((a) => {
    if (filterEstado !== "TODOS" && a.estado !== filterEstado) return false;
    if (filterSev !== "TODOS" && a.severidad !== filterSev) return false;
    if (filterParam !== "TODOS" && a.parametro !== filterParam) return false;
    return true;
  });

  const uniqueParams = Array.from(new Set(alerts.map((a) => a.parametro)));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-sky-600" />
          <h2 className="text-lg font-bold text-slate-900">
            Alertas del Estanque ({alerts.filter((a) => a.estado !== "RESUELTA").length} pendientes)
          </h2>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap gap-2">
          <select
            value={filterEstado}
            onChange={(e) => setFilterEstado(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
          >
            <option value="TODOS">Estado: Todos</option>
            <option value="ACTIVA">ACTIVA</option>
            <option value="RECONOCIDA">RECONOCIDA</option>
            <option value="RESUELTA">RESUELTA</option>
          </select>
          <select
            value={filterSev}
            onChange={(e) => setFilterSev(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
          >
            <option value="TODOS">Severidad: Todas</option>
            <option value="CRITICA">CRÍTICA</option>
            <option value="ADVERTENCIA">ADVERTENCIA</option>
          </select>
          <select
            value={filterParam}
            onChange={(e) => setFilterParam(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
          >
            <option value="TODOS">Tipo: Todos</option>
            {uniqueParams.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => handleBulk("RECONOCIDA")}
            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
          >
            <Eye className="h-3.5 w-3.5" /> Reconocer Todas
          </button>
          <button
            onClick={() => handleBulk("RESUELTA")}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
          >
            <CheckCheck className="h-3.5 w-3.5" /> Resolver Activas
          </button>
        </div>
      </div>

      {bulkFeedback && (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-xs font-semibold text-sky-800">
          {bulkFeedback}
        </div>
      )}

      <div className="space-y-3">
        {filteredAlerts.map((a) => (
          <div
            key={a.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                        a.severidad === "CRITICA" ? "bg-indigo-100 text-indigo-800" : "bg-sky-100 text-sky-800"
                      }`}
                    >
                      {a.severidad}
                    </span>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                  {a.parametro}
                </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      a.estado === "ACTIVA"
                        ? "bg-indigo-50 text-indigo-700"
                        : a.estado === "RECONOCIDA"
                        ? "bg-sky-50 text-sky-700"
                        : "bg-teal-50 text-teal-700"
                    }`}
                  >
                    {a.estado}
                  </span>
                <span className="text-xs text-slate-400">
                  {new Date(a.creada_en).toLocaleString("es-PA")}
                </span>
              </div>
              <p className="text-sm font-medium text-slate-800">{a.mensaje}</p>
              <p className="text-xs text-slate-500">
                Valor registrado: {a.valor_detectado ?? "—"} · Referencia: {a.umbral_infringido}
              </p>
            </div>

            {a.estado !== "RESUELTA" && (
              <div className="flex gap-2">
                {a.estado === "ACTIVA" && (
                  <button
                    onClick={() => handleAction(a.id, "RECONOCIDA")}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                  >
                    <Eye className="h-3.5 w-3.5" /> Reconocer
                  </button>
                )}
                <button
                  onClick={() => handleAction(a.id, "RESUELTA")}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Resolver
                </button>
              </div>
            )}
          </div>
        ))}
        {filteredAlerts.length === 0 && (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
            No hay alertas para los filtros seleccionados.
          </div>
        )}
      </div>
    </div>
  );
}
