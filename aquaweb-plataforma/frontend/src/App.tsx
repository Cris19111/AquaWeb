import { useCallback, useEffect, useRef, useState } from "react";
import { HashRouter, Link, NavLink, Route, Routes } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import {
  Activity,
  BarChart3,
  Clock,
  FileText,
  LogOut,
  Radio,
  RefreshCw,
  ShieldAlert,
  Sliders,
  User,
  Waves,
} from "lucide-react";
import { AuthScreen } from "./components/AuthScreen";
import {
  buildWsUrl,
  fetchOverview,
  loadServerConfig,
  saveServerConfig,
  setApiAccessToken,
} from "./lib/api";
import { supabase } from "./lib/supabase";
import { AlertsAuditPage } from "./pages/AlertsAuditPage";
import { AnalyticsPage } from "./pages/AnalyticsPage";
import { ControlPage } from "./pages/ControlPage";
import { DeveloperPage } from "./pages/DeveloperPage";
import { HistoryPage } from "./pages/HistoryPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ReportPage } from "./pages/ReportPage";
import type { OverviewResponse, ServerConfig } from "./types";

export default function App() {
  const [config, setConfig] = useState<ServerConfig>(() => loadServerConfig());
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [wsReconnectEpoch, setWsReconnectEpoch] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [liveTick, setLiveTick] = useState(0);
  const fetchEpochRef = useRef(0);

  // Gestión de sesión con Supabase Auth
  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      setApiAccessToken(data.session?.access_token ?? null);
      setSession(data.session);
      setAuthLoading(false);
    });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      fetchEpochRef.current += 1;
      setApiAccessToken(nextSession?.access_token ?? null);
      setOverview(null);
      setConnectionError(null);
      setSession(nextSession);
    });
    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const currentUserId = session?.user?.id ?? null;
  const canLoadDashboard = Boolean(session);

  const refreshOverview = useCallback(() => {
    if (!canLoadDashboard) return;
    const epoch = fetchEpochRef.current;
    fetchOverview(config)
      .then((data) => {
        if (epoch !== fetchEpochRef.current) return;
        setOverview(data);
        setConnectionError(null);
      })
      .catch((err) => {
        if (epoch !== fetchEpochRef.current) return;
        setConnectionError(
          err instanceof Error ? err.message : "No se pudo conectar con el servidor."
        );
      });
  }, [config, canLoadDashboard, currentUserId]);

  useEffect(() => {
    if (!canLoadDashboard) return;
    refreshOverview();
    const poll = setInterval(refreshOverview, 10000);
    return () => clearInterval(poll);
  }, [canLoadDashboard, refreshOverview]);

  useEffect(() => {
    if (!session?.access_token) {
      setWsConnected(false);
      return;
    }
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let unmounted = false;

    const connectWs = () => {
      if (unmounted) return;
      try {
        ws = new WebSocket(buildWsUrl(config.apiUrl, session.access_token));
        ws.onopen = () => setWsConnected(true);
        ws.onclose = () => {
          setWsConnected(false);
          if (!unmounted) {
            reconnectTimer = setTimeout(connectWs, 3000);
          }
        };
        ws.onerror = () => {
          setWsConnected(false);
          ws?.close();
        };
        ws.onmessage = () => {
          refreshOverview();
          setLiveTick((t) => t + 1);
        };
      } catch {
        setWsConnected(false);
      }
    };

    connectWs();
    return () => {
      unmounted = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [config.apiUrl, session?.access_token, refreshOverview, wsReconnectEpoch]);

  const handleForceReconnect = useCallback(async () => {
    if (!canLoadDashboard) return;
    const epoch = fetchEpochRef.current;
    setReconnecting(true);
    setConnectionError(null);
    setWsReconnectEpoch((prev) => prev + 1);
    try {
      const data = await fetchOverview(config);
      if (epoch !== fetchEpochRef.current) return;
      setOverview(data);
      setLiveTick((t) => t + 1);
    } catch (err) {
      if (epoch !== fetchEpochRef.current) return;
      setConnectionError(
        err instanceof Error ? err.message : "No se pudo conectar con el servidor."
      );
    } finally {
      setReconnecting(false);
    }
  }, [canLoadDashboard, config]);

  const handleSaveConfig = (next: ServerConfig) => {
    saveServerConfig(next);
    setConfig(next);
    setConnectionError(null);
  };

  const handleSignOut = async () => {
    fetchEpochRef.current += 1;
    setApiAccessToken(null);
    setOverview(null);
    setConnectionError(null);
    try {
      await supabase.auth.signOut({ scope: "local" });
    } catch {
      // ignorar errores de red al cerrar sesión
    }
    setSession(null);
    window.location.hash = "#/";
  };

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-900 text-sm font-medium text-slate-200">
        Verificando sesión...
      </div>
    );
  }

  if (!session) {
    return <AuthScreen />;
  }

  const companyName =
    typeof session.user.user_metadata?.company_name === "string"
      ? session.user.user_metadata.company_name
      : "";

  const deviceStatus = overview?.dispositivo.estado_conexion || "OFFLINE";
  const statusBadge = {
    ONLINE: "bg-teal-400/20 text-teal-200 ring-teal-400/40",
    SIN_DATOS: "bg-indigo-400/20 text-indigo-200 ring-indigo-300/40",
    OFFLINE: "bg-slate-700 text-slate-200 ring-slate-500",
  }[deviceStatus];
  const statusLabel = {
    ONLINE: "En línea",
    SIN_DATOS: "Sin señal",
    OFFLINE: "Desconectado",
  }[deviceStatus];

  const navItems = [
    { to: "/", label: "Inicio", icon: Activity },
    { to: "/historico", label: "Histórico", icon: Clock },
    { to: "/analitica", label: "Estadísticas", icon: BarChart3 },
    { to: "/alertas", label: "Alertas", icon: ShieldAlert },
    { to: "/control", label: "Control", icon: Sliders },
    { to: "/reporte", label: "Reportes PDF", icon: FileText },
  ];

  return (
    <HashRouter key={currentUserId ?? "anon"}>
      <div className="flex min-h-screen flex-col bg-slate-100">
        <header className="no-print sticky top-0 z-30 border-b border-slate-800 bg-slate-900 text-white shadow-sm">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-500 text-slate-950 shadow-sm">
                <Waves className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-bold leading-tight text-white">AquaWeb</h1>
                <p className="text-[11px] text-cyan-200/80">
                  pH, Temperatura y Oxígeno Disuelto
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-bold ring-1 ${statusBadge}`}
              >
                <Radio className="h-3.5 w-3.5" />
                {statusLabel}
              </span>

              <button
                type="button"
                onClick={handleForceReconnect}
                disabled={reconnecting}
                className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/40 bg-sky-600 px-3 py-1 font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
                title="Forzar reconexión HTTP y WebSocket con el servidor FastAPI"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${reconnecting ? "animate-spin" : ""}`} />
                {reconnecting ? "Conectando..." : "Reconectar"}
              </button>

              <span className="rounded-full bg-white/10 px-3 py-1 font-semibold text-sky-100">
                Modo: {overview?.dispositivo.modo_operacion === "MANUAL" ? "Manual" : "Automático"}
              </span>

              <span
                className={`rounded-full px-3 py-1 font-semibold ${
                  overview?.dispositivo.actuador_activo
                    ? "bg-teal-400/20 text-teal-200 ring-1 ring-teal-400/40"
                    : "bg-white/10 text-slate-200"
                }`}
              >
                Bomba Aireadora: {overview?.dispositivo.actuador_activo ? "Encendida" : "Apagada"}
              </span>

              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 font-medium text-sky-100">
                <User className="h-3.5 w-3.5 text-cyan-300" />
                {companyName ? `${companyName} · ${session.user.email}` : session.user.email}
              </span>
              <button
                onClick={handleSignOut}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-white/10 px-2.5 py-1.5 font-semibold text-white hover:bg-white/20"
                title="Cerrar sesión"
              >
                <LogOut className="h-3.5 w-3.5" /> Salir
              </button>
            </div>
          </div>

          <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === "/"}
                  className={({ isActive }) =>
                    `inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                      isActive ? "bg-sky-500 text-white shadow-sm" : "text-slate-300 hover:bg-white/10 hover:text-white"
                    }`
                  }
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </NavLink>
              );
            })}
          </nav>
        </header>

        {connectionError && (
          <div className="no-print border-b border-indigo-200 bg-indigo-50 px-4 py-2 text-xs text-indigo-900">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
              <span>
                No se pudo conectar con el servidor ({connectionError}). Si el servicio estaba en reposo, espera unos segundos y pulsa Reintentar.
              </span>
              <button
                onClick={handleForceReconnect}
                disabled={reconnecting}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-700 px-2.5 py-1 font-semibold text-white hover:bg-indigo-800 disabled:opacity-60"
              >
                <RefreshCw className={`h-3 w-3 ${reconnecting ? "animate-spin" : ""}`} /> Reintentar
              </button>
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6">
          <Routes>
            <Route path="/" element={<OverviewPage overview={overview} />} />
            <Route
              path="/historico"
              element={<HistoryPage config={config} onConnectionError={setConnectionError} />}
            />
            <Route
              path="/analitica"
              element={<AnalyticsPage config={config} onConnectionError={setConnectionError} />}
            />
            <Route
              path="/alertas"
              element={
                <AlertsAuditPage
                  config={config}
                  onConnectionError={setConnectionError}
                  liveTick={liveTick}
                />
              }
            />
            <Route
              path="/control"
              element={
                <ControlPage
                  config={config}
                  overview={overview}
                  onRefresh={refreshOverview}
                  onConnectionError={setConnectionError}
                  liveTick={liveTick}
                />
              }
            />
            <Route
              path="/reporte"
              element={
                <ReportPage
                  config={config}
                  overview={overview}
                  onConnectionError={setConnectionError}
                />
              }
            />
            <Route
              path="/dev"
              element={
                <DeveloperPage
                  config={config}
                  overview={overview}
                  wsConnected={wsConnected}
                  onSaveConfig={handleSaveConfig}
                  onRefresh={refreshOverview}
                  onForceReconnect={handleForceReconnect}
                  reconnecting={reconnecting}
                  liveTick={liveTick}
                />
              }
            />
          </Routes>
        </main>

        <footer className="no-print border-t border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
            <span>AquaWeb — Monitoreo de pH, Temperatura y Oxígeno Disuelto</span>
            <Link to="/dev" className="text-slate-400 underline-offset-2 hover:text-slate-700 hover:underline">
              Panel de Desarrollador
            </Link>
          </div>
        </footer>
      </div>
    </HashRouter>
  );
}
