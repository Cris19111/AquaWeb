import { useState } from "react";
import { ArrowLeft, CheckCircle2, KeyRound, Lock, Mail, UserPlus, Waves } from "lucide-react";
import { ApiHttpError, registerAccountWithSimulatedOtp } from "../lib/api";
import { supabase } from "../lib/supabase";
import type { ServerConfig } from "../types";

interface Props {
  config: ServerConfig;
}

export function AuthScreen({ config }: Props) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [step, setStep] = useState<"form" | "verify">("form");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pendingEmail, setPendingEmail] = useState("");
  const [simulatedOtp, setSimulatedOtp] = useState("");
  const [otpInput, setOtpInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    const cleanEmail = email.trim().toLowerCase();

    try {
      if (mode === "login") {
        const { error: err } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (err) throw err;
        return;
      }

      try {
        const reg = await registerAccountWithSimulatedOtp(config, cleanEmail, password);
        setPendingEmail(reg.email);
        setSimulatedOtp(reg.simulated_otp);
        setOtpInput("");
        setStep("verify");
        setInfo("Simulación de correo generada en Supabase. Ingresa el código para confirmar tu cuenta.");
      } catch (regErr) {
        if (regErr instanceof ApiHttpError && regErr.status === 503) {
          const { data, error: signUpErr } = await supabase.auth.signUp({
            email: cleanEmail,
            password,
            options: {
              emailRedirectTo: `${window.location.origin}${window.location.pathname}`,
            },
          });
          if (signUpErr) throw signUpErr;
          if (!data.session) {
            setInfo(
              "El servidor aún no tiene configurada SUPABASE_SECRET_KEY para OTP simulado. Se envió un correo real de confirmación a tu dirección; revísalo y luego inicia sesión."
            );
            setMode("login");
          }
        } else {
          throw regErr;
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error de autenticación.");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const { data, error: verifyErr } = await supabase.auth.verifyOtp({
        email: pendingEmail,
        token: otpInput.trim(),
        type: "signup",
      });
      if (verifyErr) throw verifyErr;
      if (!data.session) {
        setInfo("Correo verificado correctamente. Ahora puedes iniciar sesión.");
        setStep("form");
        setMode("login");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Código de verificación inválido o expirado.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-sky-950 to-slate-900 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200/20 bg-white p-7 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-600 text-white shadow-sm">
            <Waves className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">AquaWeb</h1>
            <p className="text-xs text-slate-500">Monitoreo de calidad de agua (pH y Temperatura)</p>
          </div>
        </div>

        {step === "form" && (
          <div className="mt-5 grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
                setInfo(null);
              }}
              className={`rounded-lg py-2 transition ${
                mode === "login" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
              }`}
            >
              Iniciar Sesión
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError(null);
                setInfo(null);
              }}
              className={`rounded-lg py-2 transition ${
                mode === "register" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
              }`}
            >
              Crear Cuenta
            </button>
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
            {error}
          </div>
        )}
        {info && (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            {info}
          </div>
        )}

        {step === "verify" ? (
          <form onSubmit={handleVerifyOtp} className="mt-4 space-y-4">
            <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-xs text-sky-950">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold uppercase tracking-wide text-sky-800">
                  Simulación de Correo de Verificación
                </span>
                <button
                  type="button"
                  onClick={() => setOtpInput(simulatedOtp)}
                  className="rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-sky-700"
                >
                  Usar código
                </button>
              </div>
              <p className="mt-1.5 text-slate-600">
                Para: <span className="font-semibold text-slate-900">{pendingEmail}</span>
              </p>
              <div className="mt-2.5 flex items-center justify-between rounded-lg border border-sky-200 bg-white px-3 py-2">
                <span className="text-[11px] text-slate-500">Código OTP de Supabase:</span>
                <span className="font-mono text-lg font-extrabold tracking-widest text-sky-700">
                  {simulatedOtp}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600">
                Código de Verificación
              </label>
              <div className="relative mt-1">
                <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  required
                  minLength={6}
                  maxLength={12}
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value)}
                  placeholder="Ingresa el código OTP"
                  className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3 font-mono text-sm tracking-widest focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-60"
            >
              <CheckCircle2 className="h-4 w-4" />
              {loading ? "Confirmando correo..." : "Verificar Correo y Entrar"}
            </button>

            <button
              type="button"
              onClick={() => {
                setStep("form");
                setError(null);
                setInfo(null);
              }}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Volver
            </button>
          </form>
        ) : (
          <form onSubmit={handleSubmitForm} className="mt-4 space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600">Correo Electrónico</label>
              <div className="relative mt-1">
                <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="usuario@correo.com"
                  className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600">Contraseña</label>
              <div className="relative mt-1">
                <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Mínimo 6 caracteres"
                  className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-sky-700 disabled:opacity-60"
            >
              {mode === "register" ? <UserPlus className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
              {loading
                ? "Verificando..."
                : mode === "login"
                ? "Entrar a mi Estanque"
                : "Registrar Cuenta"}
            </button>
          </form>
        )}

        <p className="mt-5 border-t border-slate-100 pt-4 text-center text-[11px] text-slate-500">
          Tus datos de pH, temperatura, alertas y reportes PDF son privados y exclusivos de tu cuenta.
        </p>
      </div>
    </div>
  );
}
