import { useCallback, useEffect, useState } from "react";
import { CloudUpload, Download, HardDriveDownload, Printer, Trash2 } from "lucide-react";
import {
  deletePdfReport,
  downloadPdfReportBlob,
  fetchAlerts,
  fetchAnalytics,
  fetchPdfReports,
  fetchTelemetry,
  generateAndSavePdfReport,
} from "../lib/api";
import { PARAM_META } from "../lib/constants";
import { exportReadingsCSV } from "../lib/exportUtils";
import type {
  AlertItem,
  AnalyticsSummary,
  OverviewResponse,
  PdfReportRecord,
  ServerConfig,
  TelemetryReading,
} from "../types";

interface Props {
  config: ServerConfig;
  overview: OverviewResponse | null;
  onConnectionError: (msg: string | null) => void;
}

export function ReportPage({ config, overview, onConnectionError }: Props) {
  const [range, setRange] = useState("7d");
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [readings, setReadings] = useState<TelemetryReading[]>([]);
  const [savedReports, setSavedReports] = useState<PdfReportRecord[]>([]);
  const [savingPdf, setSavingPdf] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadReports = useCallback(() => {
    fetchPdfReports(config)
      .then(setSavedReports)
      .catch(() => setSavedReports([]));
  }, [config]);

  useEffect(() => {
    Promise.all([
      fetchAnalytics(config, range),
      fetchAlerts(config),
      fetchTelemetry(config, range, "hour"),
    ])
      .then(([an, al, tel]) => {
        setAnalytics(an);
        setAlerts(al);
        setReadings(tel);
        onConnectionError(null);
      })
      .catch((err) => {
        onConnectionError(err instanceof Error ? err.message : "No se pudieron cargar los datos del reporte.");
      });
    loadReports();
  }, [config, range, onConnectionError, loadReports]);

  const handleSavePdf = async () => {
    setFeedback(null);
    setSavingPdf(true);
    try {
      const rec = await generateAndSavePdfReport(config, range);
      setFeedback({
        type: "ok",
        text: `Reporte PDF guardado (${rec.nombre_archivo}, ${(rec.tamano_bytes / 1024).toFixed(1)} KB).`,
      });
      loadReports();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "No se pudo guardar el reporte PDF.",
      });
    } finally {
      setSavingPdf(false);
    }
  };

  const handleDownloadSaved = async (rep: PdfReportRecord) => {
    setFeedback(null);
    try {
      await downloadPdfReportBlob(config, rep.id, rep.nombre_archivo);
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Error descargando el PDF.",
      });
    }
  };

  const handleDeleteSaved = async (rep: PdfReportRecord) => {
    setFeedback(null);
    try {
      await deletePdfReport(config, rep.id);
      loadReports();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Error eliminando el PDF.",
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold text-slate-800">Periodo del Reporte:</span>
          {["24h", "7d", "30d"].map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                range === r ? "bg-sky-600 text-white" : "bg-slate-100 text-slate-600"
              }`}
            >
              {r}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={handleSavePdf}
            disabled={savingPdf}
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-sky-700 disabled:opacity-60"
          >
            <CloudUpload className="h-4 w-4" />
            {savingPdf ? "Guardando..." : "Guardar Reporte PDF"}
          </button>
          <button
            onClick={() => exportReadingsCSV(readings, `reporte_aquaweb_${range}.csv`)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-4 w-4" /> Exportar CSV
          </button>
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Printer className="h-4 w-4" /> Imprimir
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`no-print rounded-xl border px-4 py-3 text-xs font-semibold ${
            feedback.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Reportes Guardados */}
      <div className="no-print rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">Reportes PDF Guardados</h2>
            <p className="text-xs text-slate-500">
              Archivos privados disponibles únicamente para tu cuenta.
            </p>
          </div>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
            {savedReports.length} archivo(s)
          </span>
        </div>

        {savedReports.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
            Aún no hay reportes PDF guardados. Pulsa &quot;Guardar Reporte PDF&quot; para generar y almacenar uno.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">Fecha</th>
                  <th className="px-3 py-2">Archivo</th>
                  <th className="px-3 py-2">Periodo</th>
                  <th className="px-3 py-2">Estabilidad / Conexión</th>
                  <th className="px-3 py-2">Tamaño</th>
                  <th className="px-3 py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {savedReports.map((rep) => (
                  <tr key={rep.id}>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-500">
                      {new Date(rep.creado_en).toLocaleString("es-PA")}
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-800">{rep.nombre_archivo}</td>
                    <td className="px-3 py-2 font-semibold">{rep.rango}</td>
                    <td className="px-3 py-2">
                      {rep.indice_salud_pct ?? "—"}% / {rep.uptime_pct ?? "—"}%
                    </td>
                    <td className="px-3 py-2">{(rep.tamano_bytes / 1024).toFixed(1)} KB</td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex gap-2">
                        <button
                          onClick={() => handleDownloadSaved(rep)}
                          className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 font-semibold text-sky-700 hover:bg-sky-100"
                        >
                          <HardDriveDownload className="h-3.5 w-3.5" /> Descargar PDF
                        </button>
                        <button
                          onClick={() => handleDeleteSaved(rep)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 font-semibold text-rose-700 hover:bg-rose-100"
                          title="Eliminar reporte"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Documento Imprimible */}
      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="border-b-2 border-sky-700 pb-4">
          <p className="text-xs font-bold uppercase tracking-widest text-sky-700">
            AquaWeb — Reporte de Calidad del Agua (pH y Temperatura)
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            {overview?.estanque?.nombre || "Estanque #1 - Chame"}
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            Ubicación: {overview?.estanque?.ubicacion || "Chame, Panamá Oeste, Panamá"} · Especie:{" "}
            {overview?.estanque?.especie || "Por definir"} · Generado el{" "}
            {new Date().toLocaleString("es-PA")} · Periodo: Últimos {range}
          </p>
        </div>

        {analytics && (
          <>
            <div className="my-6 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-200 p-3">
                <p className="text-xs text-slate-500">Estabilidad del Agua</p>
                <p className="text-xl font-bold text-emerald-700">{analytics.indice_salud_pct}%</p>
              </div>
              <div className="rounded-xl border border-slate-200 p-3">
                <p className="text-xs text-slate-500">Tiempo Conectado</p>
                <p className="text-xl font-bold text-sky-700">{analytics.uptime_pct}%</p>
              </div>
              <div className="rounded-xl border border-slate-200 p-3">
                <p className="text-xs text-slate-500">Lecturas Analizadas</p>
                <p className="text-xl font-bold text-slate-900">{analytics.total_lecturas}</p>
              </div>
            </div>

            <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <h2 className="text-sm font-bold text-slate-900">
                Estado General ({analytics.diagnostico.nivel})
              </h2>
              <p className="mt-1 text-xs text-slate-700">{analytics.diagnostico.resumen}</p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-600">
                {analytics.diagnostico.recomendaciones.map((rec, idx) => (
                  <li key={idx}>{rec}</li>
                ))}
              </ul>
            </div>

            <h2 className="mb-2 text-sm font-bold uppercase text-slate-700">
              Resumen de pH y Temperatura
            </h2>
            <table className="mb-6 min-w-full divide-y divide-slate-200 border border-slate-200 text-xs">
              <thead className="bg-slate-100 text-left uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2">Parámetro</th>
                  <th className="px-3 py-2">Rango Óptimo</th>
                  <th className="px-3 py-2">Promedio</th>
                  <th className="px-3 py-2">Mediana</th>
                  <th className="px-3 py-2">Mín / Máx</th>
                  <th className="px-3 py-2">Cumplimiento</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {analytics.parametros.map((p) => (
                  <tr key={p.parametro}>
                    <td className="px-3 py-2 font-semibold">{PARAM_META[p.parametro].label}</td>
                    <td className="px-3 py-2">
                      {p.min_optimo} – {p.max_optimo} {p.unidad}
                    </td>
                    <td className="px-3 py-2">{p.promedio}</td>
                    <td className="px-3 py-2">{p.mediana}</td>
                    <td className="px-3 py-2">
                      {p.minimo} / {p.maximo}
                    </td>
                    <td className="px-3 py-2 font-semibold">{p.cumplimiento_pct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <h2 className="mb-2 text-sm font-bold uppercase text-slate-700">
              Últimas Alertas Registradas ({alerts.length})
            </h2>
            <table className="min-w-full divide-y divide-slate-200 border border-slate-200 text-xs">
              <thead className="bg-slate-100 text-left uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2">Fecha</th>
                  <th className="px-3 py-2">Parámetro</th>
                  <th className="px-3 py-2">Severidad</th>
                  <th className="px-3 py-2">Estado</th>
                  <th className="px-3 py-2">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {alerts.slice(0, 12).map((a) => (
                  <tr key={a.id}>
                    <td className="px-3 py-2 text-slate-500">{new Date(a.creada_en).toLocaleString("es-PA")}</td>
                    <td className="px-3 py-2 font-semibold">{a.parametro}</td>
                    <td className="px-3 py-2">{a.severidad}</td>
                    <td className="px-3 py-2">{a.estado}</td>
                    <td className="px-3 py-2">{a.mensaje}</td>
                  </tr>
                ))}
                {alerts.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-slate-400">
                      Sin alertas registradas.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </>
        )}
      </div>
    </div>
  );
}
