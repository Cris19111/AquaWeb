import type {
  AlertItem,
  AnalyticsSummary,
  CommEvent,
  ControlCommand,
  CorrelationInfo,
  DeterministicDiagnosis,
  LaboratoryScenario,
  OverviewResponse,
  ParameterKey,
  ParameterStats,
  RejectedMessage,
  TelemetryReading,
  Threshold,
} from "../types";

export const WOKWI_PROJECT_URL = "https://wokwi.com/projects/481675036093105153";

export const PARAM_META: Record<
  ParameterKey,
  { label: string; sensor: string; field: keyof TelemetryReading; unit: string; color: string }
> = {
  ph: { label: "pH", sensor: "PH0-14 + ADS1115", field: "ph", unit: "pH", color: "#0284c7" },
  temperatura: {
    label: "Temperatura",
    sensor: "DROK DS18B20",
    field: "temperatura_c",
    unit: "°C",
    color: "#ea580c",
  },
};

const initialThresholds: Threshold[] = [
  {
    id: 1,
    estanque_id: 1,
    parametro: "ph",
    min_optimo: 6.5,
    max_optimo: 9.5,
    min_fisico: 0,
    max_fisico: 14,
    unidad: "pH",
    actualizado_en: new Date().toISOString(),
  },
  {
    id: 2,
    estanque_id: 1,
    parametro: "temperatura",
    min_optimo: 20,
    max_optimo: 30,
    min_fisico: -5,
    max_fisico: 60,
    unidad: "°C",
    actualizado_en: new Date().toISOString(),
  },
];

function buildInitialReadings(): TelemetryReading[] {
  const now = Date.now();
  const totalPoints = 168; // 7 días cada 1 h
  const list: TelemetryReading[] = [];
  for (let i = 0; i < totalPoints; i++) {
    const ts = new Date(now - (totalPoints - 1 - i) * 3600 * 1000);
    const dayPhase = ((ts.getHours() + ts.getMinutes() / 60) / 24) * Math.PI * 2;

    let ph = 7.9 + 0.62 * Math.sin(dayPhase - 1.5) + ((i % 7) - 3) * 0.04;
    if (i >= 42 && i <= 44) ph += 1.35;
    if (i >= 118 && i <= 120) ph -= 1.45;

    let temp = 27.05 + 2.15 * Math.sin(dayPhase - 1.6) + ((i % 5) - 2) * 0.08;
    if (i >= 134 && i <= 136) temp += 1.95;

    const actuador = ph < 6.5 || ph > 9.5 || temp < 20 || temp > 30;

    list.push({
      id: i + 1,
      dispositivo_id: 1,
      ph: Number(ph.toFixed(2)),
      temperatura_c: Number(temp.toFixed(2)),
      tds_ppm: 0,
      ec_ppm: 0,
      salinidad_ppm: 0,
      actuador_estado: actuador,
      modo_operacion: "AUTO",
      calidad_dato: i === 90 || i === 91 ? "SOSPECHOSA" : "VALIDA",
      recibido_en: ts.toISOString(),
    });
  }
  return list;
}

function pearsonR(xs: number[], ys: number[]): number {
  if (xs.length < 2 || xs.length !== ys.length) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i++) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  if (den <= 1e-9) return 0;
  return Number(Math.max(-1, Math.min(1, num / den)).toFixed(4));
}

export function computeLocalDiagnosis(
  ph: number | undefined,
  temp: number | undefined,
  thresholds: Threshold[]
): DeterministicDiagnosis {
  if (ph === undefined || temp === undefined) {
    return {
      nivel: "ADVERTENCIA",
      resumen: "Sin lecturas recientes suficientes para diagnóstico.",
      recomendaciones: ["Verificar conectividad del nodo AITRIP ESP32."],
      reglas_activadas: ["SIN_LECTURAS"],
    };
  }
  const uPh = thresholds.find((t) => t.parametro === "ph");
  const uTemp = thresholds.find((t) => t.parametro === "temperatura");
  const phMin = uPh?.min_optimo ?? 6.5;
  const phMax = uPh?.max_optimo ?? 9.5;
  const tMin = uTemp?.min_optimo ?? 20;
  const tMax = uTemp?.max_optimo ?? 30;

  let nivel: "OPTIMO" | "ADVERTENCIA" | "CRITICO" = "OPTIMO";
  const escalate = (target: "ADVERTENCIA" | "CRITICO") => {
    if (target === "CRITICO" || nivel === "OPTIMO") nivel = target;
  };
  const reglas: string[] = [];
  const recs: string[] = [];

  if (ph < phMin) {
    escalate(phMin - ph >= 0.15 * Math.max(phMax - phMin, 0.1) ? "CRITICO" : "ADVERTENCIA");
    reglas.push(`ACIDEZ_PH (${ph.toFixed(2)} < ${phMin.toFixed(2)})`);
    recs.push("Acidificación detectada: activar bomba/aireador y dosificar cal agrícola o bicarbonato.");
  } else if (ph > phMax) {
    escalate(ph - phMax >= 0.15 * Math.max(phMax - phMin, 0.1) ? "CRITICO" : "ADVERTENCIA");
    reglas.push(`ALCALINIZACION_NH3 (${ph.toFixed(2)} > ${phMax.toFixed(2)})`);
    recs.push("Alcalinización fotosintética: riesgo de amonio no ionizado (NH3); ejecutar recambio parcial.");
  }

  if (temp > tMax) {
    escalate(temp - tMax >= 0.15 * Math.max(tMax - tMin, 0.1) ? "CRITICO" : "ADVERTENCIA");
    reglas.push(`ESTRES_TERMICO (${temp.toFixed(2)} > ${tMax.toFixed(2)} °C)`);
    recs.push("Estrés térmico superficial: mantener aireación activa y reducir ración alimenticia.");
  } else if (temp < tMin) {
    escalate(tMin - temp >= 0.15 * Math.max(tMax - tMin, 0.1) ? "CRITICO" : "ADVERTENCIA");
    reglas.push(`HIPOTERMIA_METABOLICA (${temp.toFixed(2)} < ${tMin.toFixed(2)} °C)`);
    recs.push("Descenso térmico: ajustar tasa de alimentación por menor metabolismo de L. vannamei.");
  }

  if (reglas.length === 0) {
    return {
      nivel: "OPTIMO",
      resumen: `Estanque estable en rango óptimo para L. vannamei (pH ${ph.toFixed(2)}, Temp ${temp.toFixed(2)} °C).`,
      recomendaciones: ["Mantener muestreo determinístico cada 5 s y verificación con buffers DuvinDD."],
      reglas_activadas: ["RANGO_OPTIMO_ESTABLE"],
    };
  }
  return {
    nivel,
    resumen: `Condición ${nivel}: ${reglas.join(", ")}. Lectura actual pH=${ph.toFixed(2)}, Temp=${temp.toFixed(2)} °C.`,
    recomendaciones: recs,
    reglas_activadas: reglas,
  };
}

class DemoStore {
  thresholds: Threshold[] = initialThresholds.map((t) => ({ ...t }));
  readings: TelemetryReading[] = buildInitialReadings();
  modo: "AUTO" | "MANUAL" = "AUTO";
  actuador = false;
  estadoConexion: "ONLINE" | "SIN_DATOS" | "OFFLINE" = "ONLINE";
  private simTick = 0;

  alerts: AlertItem[] = [
    {
      id: 101,
      dispositivo_id: 1,
      lectura_id: 91,
      parametro: "sensor_congelado",
      valor_detectado: 7.9,
      umbral_infringido: "mantenimiento_sensor",
      severidad: "ADVERTENCIA",
      mensaje: "Posible sonda pH congelada detectada en ciclos consecutivos; verificar calibración DuvinDD.",
      estado: "ACTIVA",
      creada_en: new Date(Date.now() - 4 * 3600 * 1000).toISOString(),
      resuelta_en: null,
    },
    {
      id: 102,
      dispositivo_id: 1,
      lectura_id: 119,
      parametro: "ph",
      valor_detectado: 6.18,
      umbral_infringido: "< 6.50 pH",
      severidad: "ADVERTENCIA",
      mensaje: "pH por debajo del rango óptimo en madrugada; aireador activado.",
      estado: "RECONOCIDA",
      creada_en: new Date(Date.now() - 28 * 3600 * 1000).toISOString(),
      resuelta_en: null,
    },
    {
      id: 103,
      dispositivo_id: 1,
      lectura_id: 135,
      parametro: "temperatura",
      valor_detectado: 31.35,
      umbral_infringido: "> 30.00 °C",
      severidad: "CRITICA",
      mensaje: "Temperatura superficial superó 30.0 °C en pico vespertino.",
      estado: "RESUELTA",
      creada_en: new Date(Date.now() - 78 * 3600 * 1000).toISOString(),
      resuelta_en: new Date(Date.now() - 75 * 3600 * 1000).toISOString(),
    },
  ];

  events: CommEvent[] = [
    {
      id: 1,
      dispositivo_id: 1,
      estado_anterior: "INICIAL",
      estado_nuevo: "ONLINE",
      gravedad: "INFO",
      detalle: "Nodo AITRIP ESP32 conectado al broker MQTT (ONLINE retenido).",
      registrado_en: new Date(Date.now() - 7 * 86400 * 1000).toISOString(),
    },
    {
      id: 2,
      dispositivo_id: 1,
      estado_anterior: "ONLINE",
      estado_nuevo: "SIN_DATOS",
      gravedad: "WARNING",
      detalle: "Sin telemetría durante 20.4 s (umbral 15 s).",
      registrado_en: new Date(Date.now() - 3 * 86400 * 1000).toISOString(),
    },
    {
      id: 3,
      dispositivo_id: 1,
      estado_anterior: "SIN_DATOS",
      estado_nuevo: "ONLINE",
      gravedad: "INFO",
      detalle: "Telemetría reanudada automáticamente.",
      registrado_en: new Date(Date.now() - (3 * 86400 - 120) * 1000).toISOString(),
    },
  ];

  commands: ControlCommand[] = [
    {
      id: 1,
      dispositivo_id: 1,
      command_id: "11111111-1111-4111-8111-111111111111",
      tipo_orden: "CONTROL_ACTUADOR",
      payload_json: { modo: "MANUAL", actuador: 1 },
      estado: "APLICADA",
      detalle_respuesta: "Relé JESSINIE / Bomba DaToo encendida en modo MANUAL.",
      creada_en: new Date(Date.now() - 2 * 86400 * 1000).toISOString(),
      actualizada_en: new Date(Date.now() - 2 * 86400 * 1000 + 2000).toISOString(),
    },
    {
      id: 2,
      dispositivo_id: 1,
      command_id: "22222222-2222-4222-8222-222222222222",
      tipo_orden: "CAMBIO_MODO",
      payload_json: { modo: "AUTO" },
      estado: "APLICADA",
      detalle_respuesta: "Modo AUTO restaurado correctamente.",
      creada_en: new Date(Date.now() - 1 * 86400 * 1000).toISOString(),
      actualizada_en: new Date(Date.now() - 1 * 86400 * 1000 + 1000).toISOString(),
    },
  ];

  rejectedMessages: RejectedMessage[] = [
    {
      id: 1,
      topico: "utp/ds8/grupo/aquaweb/estanque-01/telemetria",
      payload_crudo: '{"ph": 19.8, "temperatura_c": 27.1, "actuador_estado": false, "modo_operacion": "AUTO"}',
      motivo_rechazo: "'ph' fuera de rango físico [0.0, 14.0]: 19.8.",
      recibido_en: new Date(Date.now() - 30 * 3600 * 1000).toISOString(),
    },
    {
      id: 2,
      topico: "utp/ds8/grupo/aquaweb/estanque-01/telemetria",
      payload_crudo: "{ph: 7.6, temperatura_c: NaN",
      motivo_rechazo: "JSON corrupto o con NaN/Infinity.",
      recibido_en: new Date(Date.now() - 14 * 3600 * 1000).toISOString(),
    },
  ];

  private pushReading(ph: number, temp: number, calidad: "VALIDA" | "SOSPECHOSA" = "VALIDA"): void {
    const uPh = this.thresholds.find((t) => t.parametro === "ph");
    const uTemp = this.thresholds.find((t) => t.parametro === "temperatura");
    const act =
      this.modo === "MANUAL"
        ? this.actuador
        : ph < (uPh?.min_optimo ?? 6.5) ||
          ph > (uPh?.max_optimo ?? 9.5) ||
          temp < (uTemp?.min_optimo ?? 20) ||
          temp > (uTemp?.max_optimo ?? 30);
    if (this.modo === "AUTO") this.actuador = act;
    this.estadoConexion = "ONLINE";
    this.readings.push({
      id: (this.readings[this.readings.length - 1]?.id ?? 0) + 1,
      dispositivo_id: 1,
      ph: Number(ph.toFixed(2)),
      temperatura_c: Number(temp.toFixed(2)),
      tds_ppm: 0,
      ec_ppm: 0,
      salinidad_ppm: 0,
      actuador_estado: act,
      modo_operacion: this.modo,
      calidad_dato: calidad,
      recibido_en: new Date().toISOString(),
    });
    if (this.readings.length > 500) this.readings.shift();
  }

  stepSimulation(): void {
    this.simTick += 1;
    const ph = 7.85 + 0.35 * Math.sin(this.simTick * 0.45);
    const temp = 27.1 + 0.9 * Math.sin(this.simTick * 0.35);
    this.pushReading(ph, temp, "VALIDA");
  }

  bulkUpdateAlerts(estado: "RECONOCIDA" | "RESUELTA"): { updated: number; estado: string } {
    let updated = 0;
    const now = new Date().toISOString();
    this.alerts.forEach((a) => {
      if ((estado === "RECONOCIDA" && a.estado === "ACTIVA") || (estado === "RESUELTA" && a.estado !== "RESUELTA")) {
        a.estado = estado;
        if (estado === "RESUELTA") a.resuelta_en = now;
        updated += 1;
      }
    });
    return { updated, estado };
  }

  runScenario(esc: LaboratoryScenario): { escenario: string; detalle: string } {
    const now = new Date().toISOString();
    if (esc === "acidez_critica") {
      this.pushReading(5.15, 26.8);
      this.alerts.unshift({
        id: Date.now(),
        dispositivo_id: 1,
        lectura_id: null,
        parametro: "ph",
        valor_detectado: 5.15,
        umbral_infringido: "< 6.50 pH",
        severidad: "CRITICA",
        mensaje: "PH fuera de rango óptimo (5.15 pH; óptimo 6.50–9.50 pH).",
        estado: "ACTIVA",
        creada_en: now,
        resuelta_en: null,
      });
      return { escenario: esc, detalle: "Acidez crítica inyectada (pH 5.15) en Modo Demo." };
    }
    if (esc === "alcalinidad_alta") {
      this.pushReading(10.45, 28.4);
      this.alerts.unshift({
        id: Date.now(),
        dispositivo_id: 1,
        lectura_id: null,
        parametro: "ph",
        valor_detectado: 10.45,
        umbral_infringido: "> 9.50 pH",
        severidad: "CRITICA",
        mensaje: "PH fuera de rango óptimo (10.45 pH; riesgo amonio NH3).",
        estado: "ACTIVA",
        creada_en: now,
        resuelta_en: null,
      });
      return { escenario: esc, detalle: "Alcalinidad alta inyectada (pH 10.45) en Modo Demo." };
    }
    if (esc === "estres_termico") {
      this.pushReading(7.95, 33.8);
      this.alerts.unshift({
        id: Date.now(),
        dispositivo_id: 1,
        lectura_id: null,
        parametro: "temperatura",
        valor_detectado: 33.8,
        umbral_infringido: "> 30.00 °C",
        severidad: "CRITICA",
        mensaje: "TEMPERATURA fuera de rango óptimo (33.80 °C).",
        estado: "ACTIVA",
        creada_en: now,
        resuelta_en: null,
      });
      return { escenario: esc, detalle: "Estrés térmico inyectado (33.8 °C) en Modo Demo." };
    }
    if (esc === "frio_extremo") {
      this.pushReading(7.75, 16.5);
      this.alerts.unshift({
        id: Date.now(),
        dispositivo_id: 1,
        lectura_id: null,
        parametro: "temperatura",
        valor_detectado: 16.5,
        umbral_infringido: "< 20.00 °C",
        severidad: "CRITICA",
        mensaje: "TEMPERATURA fuera de rango óptimo (16.50 °C).",
        estado: "ACTIVA",
        creada_en: now,
        resuelta_en: null,
      });
      return { escenario: esc, detalle: "Descenso térmico inyectado (16.5 °C) en Modo Demo." };
    }
    if (esc === "sonda_congelada") {
      this.pushReading(7.82, 26.4, "SOSPECHOSA");
      return { escenario: esc, detalle: "Sonda congelada marcada SOSPECHOSA en Modo Demo." };
    }
    if (esc === "salto_abrupto") {
      this.pushReading(11.4, 26.7, "SOSPECHOSA");
      return { escenario: esc, detalle: "Salto abrupto ΔpH marcado SOSPECHOSA en Modo Demo." };
    }
    if (esc === "trama_corrupta") {
      this.rejectedMessages.unshift({
        id: Date.now(),
        topico: "utp/ds8/grupo/aquaweb/estanque-01/telemetria",
        payload_crudo: '{"ph": 19.9, "temperatura_c": NaN, "broken": true',
        motivo_rechazo: "JSON corrupto o con NaN/Infinity.",
        recibido_en: now,
      });
      return { escenario: esc, detalle: "Trama corrupta registrada en auditoría forense (Modo Demo)." };
    }
    if (esc === "silencio_sin_datos") {
      this.events.unshift({
        id: Date.now(),
        dispositivo_id: 1,
        estado_anterior: this.estadoConexion,
        estado_nuevo: "SIN_DATOS",
        gravedad: "WARNING",
        detalle: "Silencio simulado (> 15 s sin telemetría).",
        registrado_en: now,
      });
      this.estadoConexion = "SIN_DATOS";
      return { escenario: esc, detalle: "Estado cambiado a SIN_DATOS en Modo Demo." };
    }
    if (esc === "desconexion_offline") {
      this.events.unshift({
        id: Date.now(),
        dispositivo_id: 1,
        estado_anterior: this.estadoConexion,
        estado_nuevo: "OFFLINE",
        gravedad: "CRITICAL",
        detalle: "Desconexión abrupta simulada (LWT OFFLINE).",
        registrado_en: now,
      });
      this.estadoConexion = "OFFLINE";
      return { escenario: esc, detalle: "Estado cambiado a OFFLINE (LWT) en Modo Demo." };
    }

    this.pushReading(7.85, 27.1, "VALIDA");
    this.bulkUpdateAlerts("RESUELTA");
    return { escenario: esc, detalle: "Estanque normalizado a rango óptimo (Modo Demo)." };
  }

  getOverview(): OverviewResponse {
    const latest = this.readings[this.readings.length - 1] ?? null;
    const prev = this.readings[this.readings.length - 2] ?? null;
    const sparkline = this.readings.slice(-20);
    const activeAlerts = this.alerts.filter((a) => a.estado !== "RESUELTA").length;
    return {
      estanque: {
        id: 1,
        nombre: "Estanque Camaronero #1 - Aguadulce",
        ubicacion: "Aguadulce, Coclé, Panamá (Sector Salinero Norte)",
        especie: "Litopenaeus vannamei",
        volumen_m3: 4500,
      },
      dispositivo: {
        id: 1,
        estanque_id: 1,
        client_id_mqtt: "estanque-01",
        nombre: "Nodo AITRIP ESP32 Estanque #1",
        estado_conexion: this.estadoConexion,
        modo_operacion: this.modo,
        actuador_activo: this.actuador,
        intervalo_pub_seg: 5,
        ultimo_latido: latest?.recibido_en ?? new Date().toISOString(),
      },
      ultima_lectura: latest,
      lectura_anterior: prev,
      sparkline,
      umbrales: this.thresholds,
      diagnostico: computeLocalDiagnosis(latest?.ph, latest?.temperatura_c, this.thresholds),
      alertas_activas: activeAlerts,
      buffer_pendiente: 0,
      mqtt_conectado: false,
      db_engine: "demo_local",
    };
  }

  getFilteredReadings(
    range: string,
    aggregation: "raw" | "minute" | "hour",
    start?: string,
    end?: string
  ): TelemetryReading[] {
    const endMs = end ? new Date(end).getTime() : Date.now();
    const hoursMap: Record<string, number> = { "1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720 };
    const startMs = start ? new Date(start).getTime() : endMs - (hoursMap[range] ?? 24) * 3600 * 1000;
    const filtered = this.readings.filter((r) => {
      const t = new Date(r.recibido_en).getTime();
      return t >= startMs && t <= endMs;
    });
    if (aggregation === "raw" || filtered.length === 0) return filtered;

    const buckets = new Map<string, TelemetryReading[]>();
    filtered.forEach((r) => {
      const d = new Date(r.recibido_en);
      if (aggregation === "hour") d.setMinutes(0, 0, 0);
      else d.setSeconds(0, 0);
      const key = d.toISOString();
      const arr = buckets.get(key) ?? [];
      arr.push(r);
      buckets.set(key, arr);
    });

    return Array.from(buckets.entries()).map(([ts, grp]) => {
      const n = grp.length;
      const avg = (fn: (x: TelemetryReading) => number) =>
        Number((grp.reduce((s, x) => s + fn(x), 0) / n).toFixed(2));
      return {
        id: grp[grp.length - 1].id,
        dispositivo_id: 1,
        ph: avg((x) => x.ph),
        temperatura_c: avg((x) => x.temperatura_c),
        actuador_estado: grp.some((x) => x.actuador_estado),
        modo_operacion: grp[grp.length - 1].modo_operacion,
        calidad_dato: grp.some((x) => x.calidad_dato === "SOSPECHOSA") ? "SOSPECHOSA" : "VALIDA",
        recibido_en: ts,
        muestras: n,
      };
    });
  }

  getAnalytics(range: string, start?: string, end?: string): AnalyticsSummary {
    const list = this.getFilteredReadings(range, "raw", start, end);
    const validas = list.filter((r) => r.calidad_dato === "VALIDA").length;
    const slots = { manana: 0, tarde: 0, noche: 0 };

    const params: ParameterStats[] = (Object.keys(PARAM_META) as ParameterKey[]).map((key) => {
      const meta = PARAM_META[key];
      const thr = this.thresholds.find((t) => t.parametro === key)!;
      const vals = list.map((r) => Number(r[meta.field]));
      if (vals.length === 0) {
        return {
          parametro: key,
          unidad: thr.unidad,
          count: 0,
          promedio: 0,
          mediana: 0,
          minimo: 0,
          maximo: 0,
          desviacion_std: 0,
          tasa_variacion: 0,
          cumplimiento_pct: 100,
          violaciones: 0,
          min_optimo: thr.min_optimo,
          max_optimo: thr.max_optimo,
          histograma: [],
        };
      }

      let dentro = 0;
      let violaciones = 0;
      list.forEach((r, idx) => {
        const v = vals[idx];
        if (v >= thr.min_optimo && v <= thr.max_optimo) {
          dentro += 1;
        } else {
          violaciones += 1;
          const h = new Date(r.recibido_en).getHours();
          if (h >= 6 && h < 12) slots.manana += 1;
          else if (h >= 12 && h < 18) slots.tarde += 1;
          else slots.noche += 1;
        }
      });

      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const sorted = [...vals].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
      const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
      const vmin = sorted[0];
      const vmax = sorted[sorted.length - 1];
      const bins = 8;
      const step = (vmax - vmin) / bins || 1;
      const counts = new Array(bins).fill(0);
      vals.forEach((v) => {
        const i = Math.min(bins - 1, Math.floor((v - vmin) / step));
        counts[i] += 1;
      });
      const histograma = counts.map((conteo, i) => {
        const lo = vmin + i * step;
        const hi = vmin + (i + 1) * step;
        return {
          rango: `${lo.toFixed(1)}–${hi.toFixed(1)}`,
          desde: Number(lo.toFixed(2)),
          hasta: Number(hi.toFixed(2)),
          conteo,
        };
      });

      const base = Math.abs(vals[0]) > 1e-6 ? Math.abs(vals[0]) : 1;
      return {
        parametro: key,
        unidad: thr.unidad,
        count: vals.length,
        promedio: Number(mean.toFixed(2)),
        mediana: Number(median.toFixed(2)),
        minimo: Number(vmin.toFixed(2)),
        maximo: Number(vmax.toFixed(2)),
        desviacion_std: Number(Math.sqrt(variance).toFixed(2)),
        tasa_variacion: Number((((vals[vals.length - 1] - vals[0]) / base) * 100).toFixed(2)),
        cumplimiento_pct: Number(((dentro / vals.length) * 100).toFixed(2)),
        violaciones,
        min_optimo: thr.min_optimo,
        max_optimo: thr.max_optimo,
        histograma,
      };
    });

    const health = Number((params.reduce((s, p) => s + p.cumplimiento_pct, 0) / params.length).toFixed(2));
    const r = pearsonR(
      list.map((x) => x.temperatura_c),
      list.map((x) => x.ph)
    );
    const correlaciones: CorrelationInfo[] = [
      {
        par: "Temperatura (°C) vs. pH",
        pearson_r: r,
        fuerza: Math.abs(r) >= 0.7 ? "Fuerte" : Math.abs(r) >= 0.4 ? "Moderada" : "Débil",
        direccion: r > 0.05 ? "Positiva" : r < -0.05 ? "Negativa" : "Neutra",
        muestras: list.length,
        interpretacion:
          "Relación entre temperatura superficial y pH asociada a actividad fotosintética diurna.",
        puntos: list.map((x) => ({ temperatura_c: x.temperatura_c, ph: x.ph })),
      },
    ];
    const last = list[list.length - 1];

    return {
      rango_inicio: list[0]?.recibido_en ?? null,
      rango_fin: list[list.length - 1]?.recibido_en ?? null,
      total_lecturas: list.length,
      lecturas_validas: validas,
      lecturas_sospechosas: list.length - validas,
      indice_salud_pct: health,
      uptime_pct: 99.94,
      pearson_temp_ph: r,
      parametros: params,
      correlaciones,
      diagnostico: computeLocalDiagnosis(last?.ph, last?.temperatura_c, this.thresholds),
      violaciones_por_franja: slots,
    };
  }
}

export const demoStore = new DemoStore();
