import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Cpu,
  Database,
  Download,
  ExternalLink,
  FileJson,
  FlaskConical,
  RefreshCw,
  RotateCcw,
  Send,
  Server,
  ShieldCheck,
  Sliders,
  Terminal,
  Wifi,
} from "lucide-react";
import { Link } from "react-router-dom";
import {
  fetchAnalytics,
  fetchCommands,
  fetchConnectivity,
  fetchDataQuality,
  fetchHealthApi,
  injectCustomTelemetryApi,
  runLaboratoryScenarioApi,
} from "../lib/api";
import type { CustomTelemetryResponse } from "../lib/api";
import { PARAM_META, WOKWI_PROJECT_URL } from "../lib/constants";
import { exportDataJSON, exportRejectedCSV } from "../lib/exportUtils";
import type {
  AnalyticsSummary,
  CommEvent,
  ControlCommand,
  HealthResponse,
  LaboratoryScenario,
  OverviewResponse,
  RejectedMessage,
  ServerConfig,
  TelemetryReading,
} from "../types";

interface Props {
  config: ServerConfig;
  overview: OverviewResponse | null;
  wsConnected: boolean;
  onSaveConfig: (next: ServerConfig) => void;
  onRefresh: () => void;
  onForceReconnect?: () => void;
  reconnecting?: boolean;
  liveTick?: number;
}

const LAB_SCENARIOS: Array<{ id: LaboratoryScenario; label: string; desc: string; tone: string }> = [
  {
    id: "hipoxia_critica",
    label: "Hipoxia Crítica (DO 3.15 mg/L)",
    desc: "Oxígeno < 5.0 mg/L -> Bomba Aireadora ON",
    tone: "border-teal-300 bg-teal-50 text-teal-900 hover:bg-teal-100",
  },
  {
    id: "acidez_critica",
    label: "Acidez Crítica (pH 5.15)",
    desc: "Alerta crítica de pH (bomba por DO)",
    tone: "border-indigo-200 bg-indigo-50 text-indigo-900 hover:bg-indigo-100",
  },
  {
    id: "alcalinidad_alta",
    label: "Alcalinidad Alta (pH 10.45)",
    desc: "Riesgo NH3 tóxico",
    tone: "border-indigo-200 bg-indigo-50 text-indigo-900 hover:bg-indigo-100",
  },
  {
    id: "estres_termico",
    label: "Estrés Térmico (33.8 °C)",
    desc: "Supera 30.0 °C óptimo",
    tone: "border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100",
  },
  {
    id: "frio_extremo",
    label: "Descenso Térmico (16.5 °C)",
    desc: "Por debajo de 20.0 °C óptimo",
    tone: "border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100",
  },
  {
    id: "sonda_congelada",
    label: "Sonda Congelada",
    desc: "5 lecturas idénticas -> SOSPECHOSA",
    tone: "border-slate-300 bg-slate-100 text-slate-800 hover:bg-slate-200",
  },
  {
    id: "salto_abrupto",
    label: "Salto Abrupto ΔpH",
    desc: "Salto > 2.5 pH en 5 s -> SOSPECHOSA",
    tone: "border-slate-300 bg-slate-100 text-slate-800 hover:bg-slate-200",
  },
  {
    id: "trama_corrupta",
    label: "Trama Corrupta / NaN",
    desc: "Audita en mensajes_rechazados",
    tone: "border-slate-300 bg-slate-100 text-slate-800 hover:bg-slate-200",
  },
  {
    id: "silencio_sin_datos",
    label: "Silencio (SIN_DATOS)",
    desc: "Transición a SIN_DATOS",
    tone: "border-cyan-200 bg-cyan-50 text-cyan-900 hover:bg-cyan-100",
  },
];

export function DeveloperPage({
  config,
  overview,
  wsConnected,
  onSaveConfig,
  onRefresh,
  onForceReconnect,
  reconnecting = false,
  liveTick = 0,
}: Props) {
  const [auditTab, setAuditTab] = useState<"conectividad" | "calidad" | "ordenes" | "analitica">(
    "conectividad"
  );
  const [apiUrlInput, setApiUrlInput] = useState(config.apiUrl);
  const [apiKeyInput, setApiKeyInput] = useState(config.apiKey);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [connData, setConnData] = useState<{
    estado_actual: string;
    uptime_pct: number;
    events: CommEvent[];
  }>({ estado_actual: "OFFLINE", uptime_pct: 0, events: [] });
  const [quality, setQuality] = useState<{
    lecturas_sospechosas: TelemetryReading[];
    mensajes_rechazados: RejectedMessage[];
  }>({ lecturas_sospechosas: [], mensajes_rechazados: [] });
  const [commands, setCommands] = useState<ControlCommand[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [simPh, setSimPh] = useState<string>("7.60");
  const [simTemp, setSimTemp] = useState<string>("26.8");
  const [simDo, setSimDo] = useState<string>("7.00");
  const [autoSendOnRelease, setAutoSendOnRelease] = useState(false);
  const [simSending, setSimSending] = useState(false);
  const [simReaction, setSimReaction] = useState<CustomTelemetryResponse | null>(null);
  const seededSlidersRef = useRef(false);

  useEffect(() => {
    if (!seededSlidersRef.current && overview?.ultima_lectura) {
      seededSlidersRef.current = true;
      setSimPh(overview.ultima_lectura.ph.toFixed(2));
      setSimTemp(overview.ultima_lectura.temperatura_c.toFixed(1));
      setSimDo(overview.ultima_lectura.oxigeno_mg_l.toFixed(2));
    }
  }, [overview?.ultima_lectura]);

  useEffect(() => {
    setApiUrlInput(config.apiUrl);
    setApiKeyInput(config.apiKey);
  }, [config]);

  const loadDevData = useCallback(() => {
    Promise.allSettled([
      fetchHealthApi(config),
      fetchConnectivity(config),
      fetchDataQuality(config),
      fetchCommands(config),
      fetchAnalytics(config, "7d"),
    ]).then(([hRes, cRes, qRes, cmdRes, aRes]) => {
      if (hRes.status === "fulfilled") setHealth(hRes.value);
      if (cRes.status === "fulfilled") setConnData(cRes.value);
      if (qRes.status === "fulfilled") setQuality(qRes.value);
      if (cmdRes.status === "fulfilled") setCommands(cmdRes.value);
      if (aRes.status === "fulfilled") setAnalytics(aRes.value);
    });
  }, [config]);

  useEffect(() => {
    loadDevData();
  }, [loadDevData, liveTick]);

  const handleSaveServer = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveConfig({
      apiUrl: apiUrlInput.trim() || "http://localhost:8000",
      apiKey: apiKeyInput.trim(),
    });
    setFeedback({ type: "ok", text: "Configuración de servidor guardada en localStorage." });
  };

  const handleCheckHealth = async () => {
    setFeedback(null);
    try {
      const res = await fetchHealthApi(config);
      setHealth(res);
      setFeedback({
        type: "ok",
        text: `/api/health OK — BD: ${res.db_engine}, MQTT: ${res.mqtt_connected ? "OK" : "Offline"}, Buffer: ${res.buffer_pending}.`,
      });
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "No se pudo consultar /api/health.",
      });
    }
  };

  const runScenario = async (escenario: LaboratoryScenario) => {
    setFeedback(null);
    try {
      const res = await runLaboratoryScenarioApi(config, escenario);
      setFeedback({ type: "ok", text: res.detalle });
      loadDevData();
      onRefresh();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Error ejecutando escenario.",
      });
    }
  };

  const applyCustomTelemetry = async (phVal?: number, tempVal?: number, doVal?: number) => {
    setFeedback(null);
    const ph = phVal ?? Number(simPh);
    const temperatura_c = tempVal ?? Number(simTemp);
    const oxigeno_mg_l = doVal ?? Number(simDo);
    if (![ph, temperatura_c, oxigeno_mg_l].every((n) => Number.isFinite(n))) {
      setFeedback({ type: "err", text: "Ingresa valores numéricos válidos para los 3 parámetros." });
      return;
    }
    setSimSending(true);
    try {
      const res = await injectCustomTelemetryApi(config, { ph, temperatura_c, oxigeno_mg_l });
      setSimReaction(res);
      setFeedback({
        type: "ok",
        text: `Lectura registrada en Dashboard: pH ${res.ph.toFixed(2)}, Temp ${res.temperatura_c.toFixed(1)} °C, DO ${res.oxigeno_mg_l.toFixed(2)} mg/L · Bomba ${res.actuador_estado ? "ENCENDIDA" : "APAGADA"}.`,
      });
      loadDevData();
      onRefresh();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "No se pudo registrar la lectura personalizada.",
      });
    } finally {
      setSimSending(false);
    }
  };

  const latest = overview?.ultima_lectura;
  const getThr = (p: "ph" | "temperatura" | "oxigeno") => overview?.umbrales.find((u) => u.parametro === p);

  return (
    <div className="space-y-6">
      {/* Encabezado exclusivo de desarrollador */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slate-900 p-5 text-white shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/20 text-sky-300">
            <Terminal className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold">Panel de Desarrollador — AquaWeb IoT</h2>
            <p className="text-xs text-slate-300">
              Telemetría MQTT, Motor BD, Gemelo Digital GPIO (Wokwi), Auditoría Forense y Laboratorio.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`rounded-full px-3 py-1 font-semibold ${
              wsConnected ? "bg-sky-500/20 text-sky-200" : "bg-slate-800 text-slate-300"
            }`}
          >
            {wsConnected ? "WS Live" : "HTTP Polling"}
          </span>
          <span className="rounded-full bg-slate-800 px-3 py-1 font-mono text-slate-200">
            BD: {overview?.db_engine || health?.db_engine || "—"}
          </span>
          <span className="rounded-full bg-slate-800 px-3 py-1 font-mono text-slate-200">
            Buffer: {overview?.buffer_pendiente ?? health?.buffer_pending ?? 0}
          </span>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 font-bold text-slate-900 hover:bg-slate-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Volver al Dashboard
          </Link>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-semibold ${
            feedback.type === "ok"
              ? "border-teal-200 bg-teal-50 text-teal-900"
              : "border-indigo-300 bg-indigo-50 text-indigo-950"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Simulador Interactivo de 3 Variables (Registro directo en Dashboard) */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 border-t-4 border-t-sky-600 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-sky-100 bg-sky-50/70 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-600 text-white">
              <Sliders className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Simulador Interactivo de Variables (Registro Directo en Dashboard)
              </h3>
              <p className="text-xs text-sky-900">
                Ajusta pH, Temperatura y Oxígeno Disuelto libremente y observa la reacción en vivo de la bomba aireadora, alertas y diagnóstico.
              </p>
            </div>
          </div>

          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-white px-3 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-50"
          >
            Ver en Dashboard Principal
          </Link>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            applyCustomTelemetry();
          }}
          className="space-y-4 p-5"
        >
          <div className="grid gap-4 md:grid-cols-3">
            {/* pH */}
            <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-4">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase text-sky-900">pH (0.00 – 14.00)</label>
                <span className="font-mono text-xs text-sky-700">
                  Óptimo: {getThr("ph")?.min_optimo ?? 6.5}–{getThr("ph")?.max_optimo ?? 9.5}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={14}
                step={0.05}
                value={Number(simPh) || 0}
                onChange={(e) => setSimPh(e.target.value)}
                onMouseUp={() => autoSendOnRelease && applyCustomTelemetry()}
                onTouchEnd={() => autoSendOnRelease && applyCustomTelemetry()}
                className="mt-3 w-full accent-sky-600"
                aria-label="Slider pH"
              />
              <input
                type="number"
                min={0}
                max={14}
                step={0.05}
                required
                value={simPh}
                onChange={(e) => setSimPh(e.target.value)}
                className="mt-2 w-full rounded-lg border border-sky-200 bg-white px-3 py-1.5 font-mono text-sm font-bold text-slate-900"
                aria-label="Valor pH personalizado"
              />
            </div>

            {/* Temperatura */}
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase text-indigo-900">Temperatura (°C)</label>
                <span className="font-mono text-xs text-indigo-700">
                  Óptimo: {getThr("temperatura")?.min_optimo ?? 20}–{getThr("temperatura")?.max_optimo ?? 30}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={50}
                step={0.1}
                value={Number(simTemp) || 0}
                onChange={(e) => setSimTemp(e.target.value)}
                onMouseUp={() => autoSendOnRelease && applyCustomTelemetry()}
                onTouchEnd={() => autoSendOnRelease && applyCustomTelemetry()}
                className="mt-3 w-full accent-indigo-600"
                aria-label="Slider Temperatura"
              />
              <input
                type="number"
                min={-5}
                max={60}
                step={0.1}
                required
                value={simTemp}
                onChange={(e) => setSimTemp(e.target.value)}
                className="mt-2 w-full rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-mono text-sm font-bold text-slate-900"
                aria-label="Valor Temperatura personalizado"
              />
            </div>

            {/* Oxígeno Disuelto */}
            <div className="rounded-xl border border-teal-200 bg-teal-50/40 p-4">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase text-teal-900">Oxígeno Disuelto (mg/L)</label>
                <span className="font-mono text-xs text-teal-700">
                  Óptimo: {getThr("oxigeno")?.min_optimo ?? 5}–{getThr("oxigeno")?.max_optimo ?? 9}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={15}
                step={0.1}
                value={Number(simDo) || 0}
                onChange={(e) => setSimDo(e.target.value)}
                onMouseUp={() => autoSendOnRelease && applyCustomTelemetry()}
                onTouchEnd={() => autoSendOnRelease && applyCustomTelemetry()}
                className="mt-3 w-full accent-teal-600"
                aria-label="Slider Oxígeno Disuelto"
              />
              <input
                type="number"
                min={0}
                max={20}
                step={0.1}
                required
                value={simDo}
                onChange={(e) => setSimDo(e.target.value)}
                className="mt-2 w-full rounded-lg border border-teal-200 bg-white px-3 py-1.5 font-mono text-sm font-bold text-slate-900"
                aria-label="Valor Oxígeno Disuelto personalizado"
              />
              <p className="mt-1 text-[11px] text-teal-800">
                En AUTO activa la bomba aireadora si baja de {getThr("oxigeno")?.min_optimo ?? 5} mg/L.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-600">
              <input
                type="checkbox"
                checked={autoSendOnRelease}
                onChange={(e) => setAutoSendOnRelease(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
              />
              Enviar automáticamente al soltar el deslizador
            </label>

            <button
              type="submit"
              disabled={simSending}
              className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-sky-700 disabled:opacity-60"
            >
              <Send className="h-3.5 w-3.5" />
              {simSending ? "Registrando..." : "Aplicar y Registrar Lectura"}
            </button>
          </div>

          {simReaction && (
            <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs md:grid-cols-3">
              <div>
                <p className="text-slate-500">Reacción Bomba Aireadora ({simReaction.modo_operacion})</p>
                <p className={`mt-0.5 font-bold ${simReaction.actuador_estado ? "text-teal-700" : "text-slate-700"}`}>
                  {simReaction.actuador_estado ? "ENCENDIDA" : "APAGADA"}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Alertas Activas / Calidad</p>
                <p className="mt-0.5 font-bold text-slate-900">
                  {simReaction.alertas_activas} activa(s) · {simReaction.calidad_dato}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Diagnóstico ({simReaction.diagnostico.nivel})</p>
                <p className="mt-0.5 font-medium text-slate-700">{simReaction.diagnostico.resumen}</p>
              </div>
            </div>
          )}
        </form>
      </div>

      {/* Infraestructura + Gemelo Digital Wokwi */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Server className="h-5 w-5 text-sky-600" />
              <h3 className="text-base font-bold text-slate-900">Conexión FastAPI &amp; Salud</h3>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onForceReconnect ?? onRefresh}
                disabled={reconnecting}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
              >
                <RefreshCw className={`h-3 w-3 ${reconnecting ? "animate-spin" : ""}`} />
                {reconnecting ? "Reconectando..." : "Forzar Reconexión"}
              </button>
              <button
                type="button"
                onClick={handleCheckHealth}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3 w-3" /> Probar /api/health
              </button>
            </div>
          </div>

          <form onSubmit={handleSaveServer} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500">
                URL del Backend FastAPI
              </label>
              <input
                type="url"
                value={apiUrlInput}
                onChange={(e) => setApiUrlInput(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500">
                X-API-Key Opcional (Clientes CLI / Tests)
              </label>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="Solo necesario sin sesión JWT"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-1.5 font-mono text-xs"
              />
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="font-mono text-xs text-slate-500">
                client_id_mqtt: {overview?.dispositivo.client_id_mqtt || "—"}
              </span>
              <button
                type="submit"
                className="rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Guardar Conexión
              </button>
            </div>
          </form>

          <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-xl bg-slate-50 p-2.5">
              <p className="text-slate-500">Base de Datos</p>
              <p className="font-mono font-bold text-slate-800">
                {health?.database_connected ? "Conectada" : "—"} ({health?.db_engine || overview?.db_engine || "—"})
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-2.5">
              <p className="text-slate-500">Broker MQTT / Calidad</p>
              <p className="font-mono font-bold text-slate-800">
                {(overview?.mqtt_conectado ?? health?.mqtt_connected) ? "MQTT OK" : "Offline"} ·{" "}
                {latest?.calidad_dato || "SIN LECTURA"}
              </p>
            </div>
          </div>
        </div>

        {/* Gemelo Digital ESP32 (Hardware + Wokwi) */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="h-5 w-5 text-sky-600" />
              <h3 className="text-base font-bold text-slate-900">Gemelo Digital ESP32 (GPIO &amp; Wokwi)</h3>
            </div>
            <a
              href={WOKWI_PROJECT_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-700"
            >
              Abrir en Wokwi <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <p className="font-mono font-bold text-sky-700">GPIO 34 (ADC pH)</p>
              <p className="text-slate-600">
                {PARAM_META.ph.sensor}: {latest ? `${latest.ph.toFixed(2)} pH` : "—"}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <p className="font-mono font-bold text-indigo-700">GPIO 15 (1-Wire / DHT22)</p>
              <p className="text-slate-600">
                {PARAM_META.temperatura.sensor}: {latest ? `${latest.temperatura_c.toFixed(2)} °C` : "—"}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <p className="font-mono font-bold text-teal-700">GPIO 35 (ADC Oxígeno DO)</p>
              <p className="text-slate-600">
                {PARAM_META.oxigeno.sensor}: {latest ? `${latest.oxigeno_mg_l.toFixed(2)} mg/L` : "—"}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <p className="font-mono font-bold text-cyan-700">GPIO 2 (Relé) / GPIO 5 &amp; 4</p>
              <p className="text-slate-600">
                Aireador (DO&lt;min): {overview?.dispositivo.actuador_activo ? "ACTIVO" : "INACTIVO"} ·{" "}
                {overview?.dispositivo.estado_conexion || "—"}
              </p>
            </div>
          </div>

          <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
            <ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-sky-600" />
            Hardware activo: AITRIP ESP32 + pH (GPIO 34) + Oxígeno Disuelto DO (GPIO 35, activa aireación en AUTO) + Temperatura (GPIO 15).
          </div>
        </div>
      </div>

      {/* Laboratorio de Simulación de Escenarios */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-5 w-5 text-indigo-600" />
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Laboratorio de Simulación de Escenarios (Pruebas E2E)
              </h3>
              <p className="text-xs text-slate-500">
                Inyecta eventos determinísticos sobre el pipeline MQTT -&gt; PostgreSQL/SQLite -&gt; WebSocket.
              </p>
            </div>
          </div>
          <button
            onClick={() => runScenario("normalizar")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Normalizar Estanque
          </button>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {LAB_SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              onClick={() => runScenario(sc.id)}
              className={`rounded-xl border p-3 text-left transition ${sc.tone}`}
            >
              <p className="text-xs font-bold">{sc.label}</p>
              <p className="mt-0.5 text-[11px] opacity-80">{sc.desc}</p>
            </button>
          ))}
        </div>
      </div>

      {/* Auditoría Técnica */}
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
          <button
            onClick={() => setAuditTab("conectividad")}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold ${
              auditTab === "conectividad"
                ? "bg-slate-900 text-white"
                : "border border-slate-200 bg-white text-slate-600"
            }`}
          >
            <Wifi className="h-3.5 w-3.5" /> Conectividad MQTT ({connData.uptime_pct}%)
          </button>
          <button
            onClick={() => setAuditTab("calidad")}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold ${
              auditTab === "calidad"
                ? "bg-slate-900 text-white"
                : "border border-slate-200 bg-white text-slate-600"
            }`}
          >
            <Database className="h-3.5 w-3.5" /> Calidad y Rechazados ({quality.mensajes_rechazados.length})
          </button>
          <button
            onClick={() => setAuditTab("ordenes")}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold ${
              auditTab === "ordenes"
                ? "bg-slate-900 text-white"
                : "border border-slate-200 bg-white text-slate-600"
            }`}
          >
            <Activity className="h-3.5 w-3.5" /> Órdenes MQTT / ACKs ({commands.length})
          </button>
          <button
            onClick={() => setAuditTab("analitica")}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold ${
              auditTab === "analitica"
                ? "bg-slate-900 text-white"
                : "border border-slate-200 bg-white text-slate-600"
            }`}
          >
            Pearson r y Reglas
          </button>
        </div>

        {auditTab === "conectividad" && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold uppercase text-slate-600">
                Línea de Tiempo de Conectividad ({connData.estado_actual})
              </h3>
              <span className="text-xs font-semibold text-emerald-700">
                Uptime 7d: {connData.uptime_pct}%
              </span>
            </div>
            <ol className="relative space-y-4 border-l-2 border-slate-200 pl-5">
              {connData.events.map((ev) => (
                <li key={ev.id} className="relative">
                  <span
                    className={`absolute -left-[27px] top-1 h-3 w-3 rounded-full border-2 border-white ${
                      ev.estado_nuevo === "ONLINE"
                        ? "bg-emerald-500"
                        : ev.estado_nuevo === "SIN_DATOS"
                        ? "bg-amber-500"
                        : "bg-rose-500"
                    }`}
                  />
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-bold text-slate-800">
                      {ev.estado_anterior} -&gt; {ev.estado_nuevo}
                    </span>
                    <span className="text-slate-400">
                      {new Date(ev.registrado_en).toLocaleString("es-PA")}
                    </span>
                  </div>
                  <p className="mt-0.5 text-sm text-slate-600">{ev.detalle}</p>
                </li>
              ))}
              {connData.events.length === 0 && (
                <p className="text-xs text-slate-400">Sin eventos de conectividad registrados.</p>
              )}
            </ol>
          </div>
        )}

        {auditTab === "calidad" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-600">
                Lecturas sospechosas (congelada / salto):{" "}
                <strong className="text-amber-700">{quality.lecturas_sospechosas.length}</strong> · Mensajes
                rechazados: <strong className="text-rose-700">{quality.mensajes_rechazados.length}</strong>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => exportRejectedCSV(quality.mensajes_rechazados)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700"
                >
                  <Download className="h-3.5 w-3.5" /> CSV Rechazados
                </button>
                <button
                  onClick={() => exportDataJSON(quality, "aquaweb_calidad_datos.json")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700"
                >
                  <FileJson className="h-3.5 w-3.5" /> JSON
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 text-left font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Recibido</th>
                    <th className="px-4 py-3">Tópico MQTT</th>
                    <th className="px-4 py-3">Motivo de Rechazo</th>
                    <th className="px-4 py-3">Payload Crudo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {quality.mensajes_rechazados.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="whitespace-nowrap px-4 py-3 text-slate-500">
                        {new Date(m.recibido_en).toLocaleString("es-PA")}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">{m.topico}</td>
                      <td className="px-4 py-3 font-medium text-rose-700">{m.motivo_rechazo}</td>
                      <td className="max-w-xs truncate px-4 py-3 font-mono text-slate-500" title={m.payload_crudo}>
                        {m.payload_crudo}
                      </td>
                    </tr>
                  ))}
                  {quality.mensajes_rechazados.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-slate-400">
                        No hay mensajes rechazados.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {auditTab === "ordenes" && (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="mb-3 text-sm font-bold uppercase text-slate-600">
              Historial de Órdenes Remotas (ordenes_control / ordenes_ack)
            </h3>
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">Fecha</th>
                  <th className="px-3 py-2">UUID</th>
                  <th className="px-3 py-2">Tipo</th>
                  <th className="px-3 py-2">Payload JSON</th>
                  <th className="px-3 py-2">Estado</th>
                  <th className="px-3 py-2">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {commands.map((c) => (
                  <tr key={c.id}>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-500">
                      {new Date(c.creada_en).toLocaleString("es-PA")}
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-600">{c.command_id.slice(0, 8)}…</td>
                    <td className="px-3 py-2 font-semibold">{c.tipo_orden}</td>
                    <td className="px-3 py-2 font-mono text-slate-500">{JSON.stringify(c.payload_json)}</td>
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
                        {c.estado}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-slate-600">{c.detalle_respuesta || "—"}</td>
                  </tr>
                ))}
                {commands.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-4 text-center text-slate-400">
                      Sin órdenes registradas.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {auditTab === "analitica" && analytics && (
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Estadísticos Técnicos (Determinísticos / Sin IA)
                </h3>
                <p className="text-xs text-slate-500">
                  Pearson r = {analytics.pearson_temp_ph.toFixed(4)} · Válidas: {analytics.lecturas_validas} ·
                  Sospechosas: {analytics.lecturas_sospechosas}
                </p>
              </div>
              <button
                onClick={() => exportDataJSON({ overview, analytics }, "aquaweb_tecnico.json")}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700"
              >
                <FileJson className="h-3.5 w-3.5" /> Exportar JSON Técnico
              </button>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 text-xs">
              <p className="font-semibold text-slate-700">
                Reglas activadas ({analytics.diagnostico.nivel}):{" "}
                <span className="font-mono">{analytics.diagnostico.reglas_activadas.join(", ")}</span>
              </p>
              {analytics.correlaciones[0] && (
                <p className="mt-1 text-slate-600">{analytics.correlaciones[0].interpretacion}</p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
