import type { ParameterKey, TelemetryReading } from "../types";

export const WOKWI_PROJECT_URL = "https://wokwi.com/projects/481675036093105153";

export const PARAM_META: Record<
  ParameterKey,
  { label: string; unit: string; color: string; field: keyof TelemetryReading; sensor: string }
> = {
  ph: {
    label: "pH",
    unit: "pH",
    color: "#0284c7",
    field: "ph",
    sensor: "PH0-14 BNC + ADS1115 (GPIO 34)",
  },
  temperatura: {
    label: "Temperatura",
    unit: "°C",
    color: "#ea580c",
    field: "temperatura_c",
    sensor: "DROK DS18B20 / DHT22 (GPIO 15)",
  },
};
