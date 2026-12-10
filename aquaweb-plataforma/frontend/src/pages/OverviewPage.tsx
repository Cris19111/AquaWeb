import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  Droplets,
  ExternalLink,
  Gauge,
  ShieldCheck,
  Waves,
} from "lucide-react";
import { GaugeCard } from "../components/GaugeCard";
import { PARAM_META, WOKWI_PROJECT_URL } from "../lib/demoData";
import type { OverviewResponse, ParameterKey } from "../types";

interface Props {
  overview: OverviewResponse | null;
}

export function OverviewPage({ overview }: Props) {
  if (!overview) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-slate-500">
        Cargando telemetría en tiempo real...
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

  return (
    <div className="space-y-6">
      {/* Encabezado del Estanque */}
      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:col-span-2">
          <div className="flex items-center gap-2 text-sky-700">
            <Waves className="h-5 w-5" />
            <h2 className="text-base font-bold text-slate-900">
              {overview.estanque?.nombre || "Estanque Camaronero #1 - Aguadulce"}
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {overview.estanque?.ubicacion || "Panamá"} · Especie:{" "}
            <span className="font-medium italic text-slate-700">
              {overview.estanque?.especie || "Litopenaeus vannamei"}
            </span>{" "}
            · Volumen: {overview.estanque?.volumen_m3?.toLocaleString("es-PA") || "4,500"} m³
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase text-slate-500">Alertas Activas</span>
            <AlertTriangle className={`h-4 w-4 ${overview.alertas_activas > 0 ? "text-amber-500" : "text-emerald-500"}`} />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">{overview.alertas_activas}</p>
          <p className="text-xs text-slate-500">Histéresis determinística + sonda</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase text-slate-500">Calidad / Motor BD</span>
            <Database className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-lg font-bold text-slate-900">
            {latest?.calidad_dato || "SIN LECTURA"}
          </p>
          <p className="text-xs text-slate-500">
            BD: <span className="font-mono font-semibold">{overview.db_engine || "postgresql"}</span> · Buffer:{" "}
            {overview.buffer_pendiente}
          </p>
        </div>
      </div>

      {/* 2 Gauges Semafóricos Activos (pH y Temperatura) */}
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
                label={`${meta.label} (${meta.sensor})`}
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
          Aún no se han recibido lecturas de telemetría para este dispositivo.
        </div>
      )}

      {/* Estado Operativo + Instrumentación Física + Diagnóstico + Gemelo Digital GPIO */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Estado Operativo */}
        <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-900 to-sky-950 p-5 text-white shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-sky-300">
              Estado Operativo del Nodo (AITRIP ESP32)
            </span>
            <Gauge className="h-5 w-5 text-sky-300" />
          </div>
          <div className="my-4 space-y-2.5 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-slate-300">Dispositivo MQTT</span>
              <span className="font-mono font-semibold">{overview.dispositivo.client_id_mqtt}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-300">Modo de Operación</span>
              <span className="rounded-md bg-white/10 px-2 py-0.5 font-semibold">
                {overview.dispositivo.modo_operacion}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-300">Relé JESSINIE 5V / Bomba DaToo</span>
              <span
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-semibold ${
                  overview.dispositivo.actuador_activo
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-slate-700 text-slate-300"
                }`}
              >
                <Droplets className="h-3.5 w-3.5" />
                {overview.dispositivo.actuador_activo ? "ENCENDIDO" : "APAGADO"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-300">Motor BD / Broker MQTT</span>
              <span className="font-mono text-xs text-sky-200">
                {overview.db_engine || "postgresql"} · {overview.mqtt_conectado ? "MQTT OK" : "Offline/Demo"}
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-400">
            Muestreo cada {overview.dispositivo.intervalo_pub_seg} s · Calibración DuvinDD (4.00 / 6.86 / 9.18) · Sin IA/ML.
          </p>
        </div>

        {/* Resumen de Instrumentación Física */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-sky-600" />
            <h3 className="text-base font-bold text-slate-900">Resumen de Instrumentación Física Activa</h3>
          </div>
          <ul className="space-y-2 text-xs text-slate-700">
            <li className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
              <span className="font-semibold">Microcontrolador</span>
              <span>AITRIP Type-C ESP32 (ESP-WROOM-32, 240 MHz)</span>
            </li>
            <li className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
              <span className="font-semibold">Sensor pH</span>
              <span>Módulo PH0-14 BNC + ADS1115 16-bit I2C (DuvinDD)</span>
            </li>
            <li className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
              <span className="font-semibold">Sensor Temperatura</span>
              <span>Sonda impermeable DROK DS18B20 (1-Wire + 4.7 kΩ)</span>
            </li>
            <li className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
              <span className="font-semibold">Etapa de Potencia</span>
              <span>Relé JESSINIE 5V + Bomba DaToo DC 5V USB + Kit ELEGOO</span>
            </li>
          </ul>
        </div>

        {/* Diagnóstico Determinístico */}
        {diag && (
          <div className={`rounded-2xl border p-5 shadow-sm ${diagStyle}`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5" />
                <h3 className="text-base font-bold">Diagnóstico Determinístico (L. vannamei)</h3>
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

        {/* Gemelo Digital ESP32 (Hardware Real + Wokwi) */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="h-5 w-5 text-sky-600" />
              <h3 className="text-base font-bold text-slate-900">Gemelo Digital ESP32 (GPIO en Vivo)</h3>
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
              <p className="font-mono font-bold text-sky-700">GPIO 21/22 (Wokwi: 34)</p>
              <p className="text-slate-600">pH PH0-14 + ADS1115: {latest ? `${latest.ph.toFixed(2)} pH` : "—"}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <p className="font-mono font-bold text-orange-700">GPIO 15 (1-Wire)</p>
              <p className="text-slate-600">
                DROK DS18B20 / DHT22: {latest ? `${latest.temperatura_c.toFixed(2)} °C` : "—"}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <p className="font-mono font-bold text-rose-700">GPIO 2 (Relé + LED Rojo)</p>
              <p className="text-slate-600">
                Bomba DaToo:{" "}
                <span className="font-bold">{overview.dispositivo.actuador_activo ? "ACTIVA (HIGH)" : "INACTIVA (LOW)"}</span>
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <p className="font-mono font-bold text-blue-700">GPIO 5 (LED Azul) / GPIO 4</p>
              <p className="text-slate-600">
                Enlace: {overview.dispositivo.estado_conexion} · IRQ Bypass 250 ms
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
