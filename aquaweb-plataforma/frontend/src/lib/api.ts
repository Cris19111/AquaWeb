import type {
  AlertItem,
  AnalyticsSummary,
  CommEvent,
  ControlCommand,
  Estanque,
  HealthResponse,
  LaboratoryScenario,
  OverviewResponse,
  ParameterKey,
  PdfReportRecord,
  RejectedMessage,
  ServerConfig,
  TelemetryReading,
  Threshold,
} from "../types";

const STORAGE_KEY = "aquaweb_server_config_v2";
let activeAccessToken: string | null = null;

export class ApiHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
  }
}

export function setApiAccessToken(token: string | null): void {
  activeAccessToken = token;
}

export function getDefaultApiUrl(): string {
  const envUrl = import.meta.env.VITE_API_URL as string | undefined;
  if (envUrl && envUrl.trim()) {
    return envUrl.trim();
  }
  if (
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
  ) {
    return "http://localhost:8000";
  }
  return "https://aquaweb-iot-api.onrender.com";
}

export function loadServerConfig(): ServerConfig {
  const defaultUrl = getDefaultApiUrl();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ServerConfig>;
      return {
        apiUrl: parsed.apiUrl?.trim() || defaultUrl,
        apiKey: parsed.apiKey || "",
      };
    }
  } catch {
    // ignorar errores de localStorage
  }
  return {
    apiUrl: defaultUrl,
    apiKey: "",
  };
}

export function saveServerConfig(cfg: ServerConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

export function buildWsUrl(apiUrl: string, token?: string | null): string {
  const clean = apiUrl.replace(/\/+$/, "");
  let baseWs = `ws://${clean}/ws/live`;
  if (clean.startsWith("https://")) baseWs = clean.replace("https://", "wss://") + "/ws/live";
  else if (clean.startsWith("http://")) baseWs = clean.replace("http://", "ws://") + "/ws/live";
  return token ? `${baseWs}?token=${encodeURIComponent(token)}` : baseWs;
}

function buildAuthHeaders(cfg: ServerConfig, extra?: HeadersInit): HeadersInit {
  return {
    "Content-Type": "application/json",
    ...(cfg.apiKey ? { "X-API-Key": cfg.apiKey } : {}),
    ...(activeAccessToken ? { Authorization: `Bearer ${activeAccessToken}` } : {}),
    ...(extra || {}),
  };
}

async function fetchJson<T>(
  cfg: ServerConfig,
  path: string,
  options?: RequestInit
): Promise<T> {
  const base = cfg.apiUrl.replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${base}${path}`, {
      ...options,
      signal: controller.signal,
      headers: buildAuthHeaders(cfg, options?.headers),
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errBody = await res.json();
        if (errBody?.detail) {
          detail = typeof errBody.detail === "string" ? errBody.detail : JSON.stringify(errBody.detail);
        }
      } catch {
        // sin detalle JSON
      }
      throw new ApiHttpError(res.status, detail);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchHealthApi(cfg: ServerConfig): Promise<HealthResponse> {
  return await fetchJson<HealthResponse>(cfg, "/api/health");
}

export async function fetchOverview(cfg: ServerConfig): Promise<OverviewResponse> {
  return await fetchJson<OverviewResponse>(cfg, "/api/overview");
}

export async function updatePondApi(
  cfg: ServerConfig,
  payload: Partial<Pick<Estanque, "nombre" | "ubicacion" | "volumen_m3">>
): Promise<Estanque> {
  return await fetchJson<Estanque>(cfg, "/api/pond", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function fetchTelemetry(
  cfg: ServerConfig,
  range: string,
  aggregation: "raw" | "minute" | "hour",
  start?: string,
  end?: string
): Promise<TelemetryReading[]> {
  const params = new URLSearchParams({ range, aggregation });
  if (start) params.set("start", new Date(start).toISOString());
  if (end) params.set("end", new Date(end).toISOString());
  const res = await fetchJson<{ items: TelemetryReading[] }>(cfg, `/api/telemetry?${params.toString()}`);
  return res.items;
}

export async function fetchAnalytics(
  cfg: ServerConfig,
  range: string,
  start?: string,
  end?: string
): Promise<AnalyticsSummary> {
  const params = new URLSearchParams({ range });
  if (start) params.set("start", new Date(start).toISOString());
  if (end) params.set("end", new Date(end).toISOString());
  return await fetchJson<AnalyticsSummary>(cfg, `/api/analytics?${params.toString()}`);
}

export async function fetchAlerts(cfg: ServerConfig): Promise<AlertItem[]> {
  return await fetchJson<AlertItem[]>(cfg, "/api/alerts");
}

export async function patchAlertStatus(
  cfg: ServerConfig,
  alertId: number,
  estado: "RECONOCIDA" | "RESUELTA"
): Promise<AlertItem> {
  return await fetchJson<AlertItem>(cfg, `/api/alerts/${alertId}`, {
    method: "PATCH",
    body: JSON.stringify({ estado }),
  });
}

export async function bulkUpdateAlertsApi(
  cfg: ServerConfig,
  estado: "RECONOCIDA" | "RESUELTA"
): Promise<{ updated: number; estado: string }> {
  return await fetchJson<{ updated: number; estado: string }>(cfg, "/api/alerts/bulk", {
    method: "POST",
    body: JSON.stringify({ estado }),
  });
}

export async function fetchConnectivity(
  cfg: ServerConfig
): Promise<{ estado_actual: string; uptime_pct: number; events: CommEvent[] }> {
  return await fetchJson<{ estado_actual: string; uptime_pct: number; events: CommEvent[] }>(
    cfg,
    "/api/connectivity/events"
  );
}

export async function fetchDataQuality(
  cfg: ServerConfig
): Promise<{ lecturas_sospechosas: TelemetryReading[]; mensajes_rechazados: RejectedMessage[] }> {
  return await fetchJson<{
    lecturas_sospechosas: TelemetryReading[];
    mensajes_rechazados: RejectedMessage[];
  }>(cfg, "/api/data-quality");
}

export async function fetchThresholds(cfg: ServerConfig): Promise<Threshold[]> {
  return await fetchJson<Threshold[]>(cfg, "/api/thresholds");
}

export async function updateThresholdApi(
  cfg: ServerConfig,
  parametro: ParameterKey,
  min_optimo: number,
  max_optimo: number
): Promise<Threshold> {
  return await fetchJson<Threshold>(cfg, "/api/thresholds", {
    method: "PUT",
    body: JSON.stringify({ parametro, min_optimo, max_optimo }),
  });
}

export async function fetchCommands(cfg: ServerConfig): Promise<ControlCommand[]> {
  return await fetchJson<ControlCommand[]>(cfg, "/api/commands");
}

export async function sendControlCommandApi(
  cfg: ServerConfig,
  payload: { modo?: "AUTO" | "MANUAL"; actuador?: boolean; simular_silencio?: boolean }
): Promise<ControlCommand> {
  return await fetchJson<ControlCommand>(cfg, "/api/commands", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function runLaboratoryScenarioApi(
  cfg: ServerConfig,
  escenario: LaboratoryScenario
): Promise<{ escenario: string; detalle: string; resultado?: Record<string, unknown> }> {
  return await fetchJson<{ escenario: string; detalle: string; resultado?: Record<string, unknown> }>(
    cfg,
    "/api/simulate/scenario",
    {
      method: "POST",
      body: JSON.stringify({ escenario }),
    }
  );
}

export async function fetchPdfReports(cfg: ServerConfig): Promise<PdfReportRecord[]> {
  return await fetchJson<PdfReportRecord[]>(cfg, "/api/reports");
}

export async function generateAndSavePdfReport(
  cfg: ServerConfig,
  range = "7d"
): Promise<PdfReportRecord> {
  return await fetchJson<PdfReportRecord>(cfg, `/api/reports/pdf?range=${encodeURIComponent(range)}`, {
    method: "POST",
  });
}

export async function downloadPdfReportBlob(
  cfg: ServerConfig,
  reportId: number,
  filename: string
): Promise<void> {
  const base = cfg.apiUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = {};
  if (cfg.apiKey) headers["X-API-Key"] = cfg.apiKey;
  if (activeAccessToken) headers["Authorization"] = `Bearer ${activeAccessToken}`;
  const res = await fetch(`${base}/api/reports/${reportId}/download`, { headers });
  if (!res.ok) {
    throw new Error(`No se pudo descargar el PDF (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function deletePdfReport(cfg: ServerConfig, reportId: number): Promise<void> {
  await fetchJson<void>(cfg, `/api/reports/${reportId}`, { method: "DELETE" });
}

export interface RegisterSimulatedOtpResponse {
  email: string;
  verification_mode: "simulated_supabase_otp";
  simulated_otp: string;
  message: string;
}

export async function registerAccountWithSimulatedOtp(
  cfg: ServerConfig,
  email: string,
  password: string
): Promise<RegisterSimulatedOtpResponse> {
  return await fetchJson<RegisterSimulatedOtpResponse>(cfg, "/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export interface CustomTelemetryResponse {
  status: string;
  ph: number;
  temperatura_c: number;
  oxigeno_mg_l: number;
  modo_operacion: "AUTO" | "MANUAL";
  actuador_estado: boolean;
  calidad_dato: string;
  alertas_activas: number;
  diagnostico: {
    nivel: "OPTIMO" | "ADVERTENCIA" | "CRITICO";
    resumen: string;
    recomendaciones: string[];
    reglas_activadas: string[];
  };
}

export async function injectCustomTelemetryApi(
  cfg: ServerConfig,
  payload: { ph: number; temperatura_c: number; oxigeno_mg_l: number }
): Promise<CustomTelemetryResponse> {
  return await fetchJson<CustomTelemetryResponse>(cfg, "/api/simulate/custom", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
