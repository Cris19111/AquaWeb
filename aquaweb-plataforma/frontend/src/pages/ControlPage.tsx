import { useCallback, useEffect, useState } from "react";
import { MapPin, Power, Save, SlidersHorizontal } from "lucide-react";
import {
  fetchCommands,
  fetchThresholds,
  sendControlCommandApi,
  updatePondApi,
  updateThresholdApi,
} from "../lib/api";
import { PARAM_META } from "../lib/constants";
import type { ControlCommand, OverviewResponse, ParameterKey, ServerConfig, Threshold } from "../types";

interface Props {
  config: ServerConfig;
  overview: OverviewResponse | null;
  onRefresh: () => void;
  onConnectionError: (msg: string | null) => void;
  liveTick?: number;
}

export function ControlPage({ config, overview, onRefresh, onConnectionError, liveTick = 0 }: Props) {
  const [thresholds, setThresholds] = useState<Threshold[]>([]);
  const [edits, setEdits] = useState<Record<string, { min: string; max: string }>>({});
  const [commands, setCommands] = useState<ControlCommand[]>([]);
  const [pondForm, setPondForm] = useState({
    nombre: overview?.estanque?.nombre || "Estanque #1 - Chame",
    ubicacion: overview?.estanque?.ubicacion || "Chame, Panamá Oeste, Panamá",
    especie: overview?.estanque?.especie || "Por definir",
    volumen_m3: String(overview?.estanque?.volumen_m3 || 4500),
  });
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    detail: string;
    run: () => Promise<void>;
  } | null>(null);

  useEffect(() => {
    if (overview?.estanque) {
      setPondForm({
        nombre: overview.estanque.nombre,
        ubicacion: overview.estanque.ubicacion,
        especie: overview.estanque.especie,
        volumen_m3: String(overview.estanque.volumen_m3),
      });
    }
  }, [overview?.estanque]);

  const load = useCallback(() => {
    Promise.all([fetchThresholds(config), fetchCommands(config)])
      .then(([thrData, cmdData]) => {
        setThresholds(thrData);
        const map: Record<string, { min: string; max: string }> = {};
        thrData.forEach((u) => {
          map[u.parametro] = { min: String(u.min_optimo), max: String(u.max_optimo) };
        });
        setEdits(map);
        setCommands(cmdData);
        onConnectionError(null);
      })
      .catch((err) => {
        onConnectionError(err instanceof Error ? err.message : "No se pudieron cargar los controles.");
      });
  }, [config, onConnectionError]);

  useEffect(() => {
    load();
  }, [load, liveTick]);

  const askAndRun = (title: string, detail: string, run: () => Promise<void>) => {
    setConfirmAction({ title, detail, run });
  };

  const executeConfirmed = async () => {
    if (!confirmAction) return;
    const fn = confirmAction.run;
    setConfirmAction(null);
    setFeedback(null);
    try {
      await fn();
      load();
      onRefresh();
    } catch (err) {
      setFeedback({ type: "err", text: err instanceof Error ? err.message : "Error ejecutando acción." });
    }
  };

  const handleSavePond = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const vol = Number(pondForm.volumen_m3);
    if (!Number.isFinite(vol) || vol <= 0) {
      setFeedback({ type: "err", text: "El volumen del estanque debe ser mayor a 0." });
      return;
    }
    try {
      await updatePondApi(config, {
        nombre: pondForm.nombre.trim(),
        ubicacion: pondForm.ubicacion.trim(),
        especie: pondForm.especie.trim() || "Por definir",
        volumen_m3: vol,
      });
      setFeedback({ type: "ok", text: "Datos del estanque actualizados correctamente." });
      onRefresh();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "No se pudieron guardar los datos del estanque.",
      });
    }
  };

  const modoActual = overview?.dispositivo.modo_operacion || "AUTO";
  const actuadorActual = Boolean(overview?.dispositivo.actuador_activo);

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            feedback.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Control de Bomba + Rangos Óptimos */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2">
            <Power className="h-5 w-5 text-sky-600" />
            <h3 className="text-base font-bold text-slate-900">Control de Bomba</h3>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3">
            <button
              onClick={() =>
                askAndRun(
                  "Cambiar a modo Automático",
                  "La bomba se encenderá o apagará automáticamente según los rangos óptimos configurados.",
                  async () => {
                    await sendControlCommandApi(config, { modo: "AUTO" });
                    setFeedback({ type: "ok", text: "Solicitud de modo Automático enviada." });
                  }
                )
              }
              className={`rounded-xl border px-4 py-3 text-sm font-bold transition ${
                modoActual === "AUTO"
                  ? "border-sky-600 bg-sky-600 text-white"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              Modo Automático
            </button>
            <button
              onClick={() =>
                askAndRun(
                  "Cambiar a modo Manual",
                  "Permite encender o apagar la bomba directamente desde esta pantalla.",
                  async () => {
                    await sendControlCommandApi(config, { modo: "MANUAL" });
                    setFeedback({ type: "ok", text: "Solicitud de modo Manual enviada." });
                  }
                )
              }
              className={`rounded-xl border px-4 py-3 text-sm font-bold transition ${
                modoActual === "MANUAL"
                  ? "border-amber-500 bg-amber-500 text-white"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              Modo Manual
            </button>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase text-slate-500">Acción Directa sobre la Bomba</p>
            <div className="mt-3 flex gap-3">
              <button
                onClick={() =>
                  askAndRun(
                    "Encender Bomba",
                    "Se activará el modo Manual y se encenderá la bomba del estanque.",
                    async () => {
                      await sendControlCommandApi(config, { modo: "MANUAL", actuador: true });
                      setFeedback({ type: "ok", text: "Orden para encender la bomba enviada." });
                    }
                  )
                }
                className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-bold text-white transition ${
                  actuadorActual ? "bg-emerald-700" : "bg-emerald-600 hover:bg-emerald-700"
                }`}
              >
                Encender Bomba
              </button>
              <button
                onClick={() =>
                  askAndRun(
                    "Apagar Bomba",
                    "Se activará el modo Manual y se apagará la bomba del estanque.",
                    async () => {
                      await sendControlCommandApi(config, { modo: "MANUAL", actuador: false });
                      setFeedback({ type: "ok", text: "Orden para apagar la bomba enviada." });
                    }
                  )
                }
                className="flex-1 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-rose-700"
              >
                Apagar Bomba
              </button>
            </div>
          </div>
        </div>

        {/* Editor de Umbrales (pH y Temperatura) */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <SlidersHorizontal className="h-5 w-5 text-sky-600" />
            <h3 className="text-base font-bold text-slate-900">Rangos Óptimos (pH y Temperatura)</h3>
          </div>
          <div className="space-y-3">
            {thresholds.map((t) => (
              <div
                key={t.parametro}
                className="grid grid-cols-12 items-center gap-2 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs"
              >
                <div className="col-span-4 font-semibold text-slate-800">
                  {PARAM_META[t.parametro].label} ({t.unidad})
                </div>
                <input
                  type="number"
                  step="any"
                  value={edits[t.parametro]?.min ?? t.min_optimo}
                  onChange={(e) =>
                    setEdits((prev) => ({
                      ...prev,
                      [t.parametro]: { min: e.target.value, max: prev[t.parametro]?.max ?? String(t.max_optimo) },
                    }))
                  }
                  className="col-span-3 rounded-lg border border-slate-300 bg-white px-2 py-1.5"
                  aria-label={`Min ${t.parametro}`}
                />
                <input
                  type="number"
                  step="any"
                  value={edits[t.parametro]?.max ?? t.max_optimo}
                  onChange={(e) =>
                    setEdits((prev) => ({
                      ...prev,
                      [t.parametro]: { min: prev[t.parametro]?.min ?? String(t.min_optimo), max: e.target.value },
                    }))
                  }
                  className="col-span-3 rounded-lg border border-slate-300 bg-white px-2 py-1.5"
                  aria-label={`Max ${t.parametro}`}
                />
                <button
                  onClick={() => {
                    const minVal = Number(edits[t.parametro]?.min);
                    const maxVal = Number(edits[t.parametro]?.max);
                    askAndRun(
                      `Guardar rango óptimo de ${PARAM_META[t.parametro].label}`,
                      `Nuevo rango: ${minVal} a ${maxVal} ${t.unidad}.`,
                      async () => {
                        await updateThresholdApi(config, t.parametro as ParameterKey, minVal, maxVal);
                        setFeedback({
                          type: "ok",
                          text: `Rango de ${PARAM_META[t.parametro].label} actualizado.`,
                        });
                      }
                    );
                  }}
                  className="col-span-2 inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-2 py-1.5 font-semibold text-white hover:bg-slate-800"
                >
                  <Save className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Rango físico permitido: pH 0.0–14.0 y Temperatura -5.0–60.0 °C.
          </p>
        </div>
      </div>

      {/* Datos del Estanque (especie configurable, ubicación Chame) */}
      <form onSubmit={handleSavePond} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex items-center gap-2">
          <MapPin className="h-5 w-5 text-sky-600" />
          <div>
            <h3 className="text-base font-bold text-slate-900">Datos del Estanque</h3>
            <p className="text-xs text-slate-500">
              Personaliza el nombre, ubicación, especie cultivada y volumen del estanque.
            </p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-500">Nombre</label>
            <input
              type="text"
              required
              minLength={2}
              value={pondForm.nombre}
              onChange={(e) => setPondForm((f) => ({ ...f, nombre: e.target.value }))}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-500">Ubicación</label>
            <input
              type="text"
              required
              minLength={2}
              value={pondForm.ubicacion}
              onChange={(e) => setPondForm((f) => ({ ...f, ubicacion: e.target.value }))}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-500">Especie</label>
            <input
              type="text"
              required
              minLength={2}
              value={pondForm.especie}
              onChange={(e) => setPondForm((f) => ({ ...f, especie: e.target.value }))}
              placeholder="Por definir"
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-500">Volumen (m³)</label>
            <input
              type="number"
              required
              step="any"
              min={1}
              value={pondForm.volumen_m3}
              onChange={(e) => setPondForm((f) => ({ ...f, volumen_m3: e.target.value }))}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-bold text-white hover:bg-sky-700"
          >
            <Save className="h-3.5 w-3.5" /> Guardar Datos del Estanque
          </button>
        </div>
      </form>

      {/* Historial de acciones del operador */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="mb-3 text-base font-bold text-slate-900">Últimas Acciones Enviadas</h3>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-left uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Fecha</th>
                <th className="px-3 py-2">Acción</th>
                <th className="px-3 py-2">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {commands.slice(0, 10).map((c) => (
                <tr key={c.id}>
                  <td className="px-3 py-2 text-slate-500">{new Date(c.creada_en).toLocaleString("es-PA")}</td>
                  <td className="px-3 py-2 font-semibold text-slate-700">
                    {c.tipo_orden === "ACTUALIZAR_UMBRALES"
                      ? "Actualización de rango óptimo"
                      : c.tipo_orden === "CONTROL_ACTUADOR"
                      ? "Control de bomba"
                      : "Cambio de modo"}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`rounded-full px-2 py-0.5 font-bold ${
                        c.estado === "APLICADA"
                          ? "bg-emerald-100 text-emerald-700"
                          : c.estado === "ENVIADA"
                          ? "bg-sky-100 text-sky-700"
                          : "bg-rose-100 text-rose-700"
                      }`}
                    >
                      {c.estado === "APLICADA"
                        ? "Confirmada"
                        : c.estado === "ENVIADA"
                        ? "Enviada"
                        : c.estado}
                    </span>
                  </td>
                </tr>
              ))}
              {commands.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-3 py-4 text-center text-slate-400">
                    Sin acciones recientes.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Confirmación */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h4 className="text-base font-bold text-slate-900">{confirmAction.title}</h4>
            <p className="mt-2 text-sm text-slate-600">{confirmAction.detail}</p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setConfirmAction(null)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
              >
                Cancelar
              </button>
              <button
                onClick={executeConfirmed}
                className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
