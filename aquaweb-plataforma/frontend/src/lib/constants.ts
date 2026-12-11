import type { ParameterKey, TelemetryReading } from "../types";

export const WOKWI_PROJECT_URL = "https://wokwi.com/projects/481675036093105153";

export const PARAM_META: Record<
  ParameterKey,
  {
    label: string;
    unit: string;
    color: string;
    badgeClass: string;
    field: keyof TelemetryReading;
    sensor: string;
  }
> = {
  ph: {
    label: "pH",
    unit: "pH",
    color: "#0284c7",
    badgeClass: "bg-sky-100 text-sky-800 border-sky-200",
    field: "ph",
    sensor: "PH0-14 BNC + ADS1115 (GPIO 34)",
  },
  temperatura: {
    label: "Temperatura",
    unit: "°C",
    color: "#4f46e5",
    badgeClass: "bg-indigo-100 text-indigo-800 border-indigo-200",
    field: "temperatura_c",
    sensor: "DROK DS18B20 / DHT22 (GPIO 15)",
  },
  oxigeno: {
    label: "Oxígeno Disuelto",
    unit: "mg/L",
    color: "#0d9488",
    badgeClass: "bg-teal-100 text-teal-800 border-teal-200",
    field: "oxigeno_mg_l",
    sensor: "Sonda DO / Potenciómetro (GPIO 35)",
  },
};
