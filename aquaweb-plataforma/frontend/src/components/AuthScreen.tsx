import { useState } from "react";
import { Building2, CheckCircle2, Lock, Mail, MapPin, Phone, RefreshCw, User, UserPlus, Waves } from "lucide-react";
import { supabase } from "../lib/supabase";

export function AuthScreen() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [emailSentTo, setEmailSentTo] = useState<string | null>(null);

  const [fullName, setFullName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    const cleanEmail = email.trim().toLowerCase();

    if (mode === "register") {
      if (password !== confirmPassword) {
        setError("Las contraseñas no coinciden.");
        return;
      }
      if (!companyName.trim() || !address.trim() || !fullName.trim() || !phone.trim()) {
        setError("Completa nombre, empresa, dirección y teléfono.");
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === "login") {
        const { error: err } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (err) throw err;
        return;
      }

      const { data, error: signUpErr } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          emailRedirectTo: `${window.location.origin}${window.location.pathname}`,
          data: {
            full_name: fullName.trim(),
            company_name: companyName.trim(),
            address: address.trim(),
            phone: phone.trim(),
          },
        },
      });
      if (signUpErr) throw signUpErr;
      if (!data.session) {
        setEmailSentTo(cleanEmail);
        setInfo(
          `Hemos enviado un enlace de verificación a ${cleanEmail}. Abre tu bandeja de correo y haz clic en el enlace para activar tu cuenta.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error de autenticación.");
    } finally {
      setLoading(false);
    }
  };

  const handleResendEmail = async () => {
    if (!emailSentTo) return;
    setError(null);
    setInfo(null);
    setResending(true);
    try {
      const { error: resendErr } = await supabase.auth.resend({
        type: "signup",
        email: emailSentTo,
        options: {
          emailRedirectTo: `${window.location.origin}${window.location.pathname}`,
        },
      });
      if (resendErr) throw resendErr;
      setInfo(`Reenviamos el correo de verificación a ${emailSentTo}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo reenviar el correo.");
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-sky-950 to-indigo-950 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-cyan-500/20 bg-white p-7 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-sky-600 to-cyan-600 text-white shadow-sm">
            <Waves className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">AquaWeb</h1>
            <p className="text-xs text-slate-500">Monitoreo de pH, Temperatura y Oxígeno Disuelto</p>
          </div>
        </div>

        {!emailSentTo && (
          <div className="mt-5 grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
                setInfo(null);
              }}
              className={`rounded-lg py-2 transition ${
                mode === "login" ? "bg-white text-sky-900 shadow-sm" : "text-slate-600"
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
                mode === "register" ? "bg-white text-sky-900 shadow-sm" : "text-slate-600"
              }`}
            >
              Crear Cuenta
            </button>
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-xl border border-sky-300 bg-slate-900 px-3 py-2 text-xs font-medium text-cyan-200">
            {error}
          </div>
        )}
        {info && (
          <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-medium text-teal-900">
            {info}
          </div>
        )}

        {emailSentTo ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-cyan-200 bg-cyan-50/70 p-4 text-xs text-slate-700">
              <div className="flex items-center gap-2 font-bold text-cyan-900">
                <CheckCircle2 className="h-4 w-4 text-teal-600" />
                <span>Revisa tu correo electrónico</span>
              </div>
              <p className="mt-2">
                Enviamos un mensaje de confirmación a <strong className="text-slate-900">{emailSentTo}</strong>.
                Una vez confirmado el enlace desde tu bandeja, inicia sesión para acceder a tu estanque.
              </p>
            </div>

            <button
              type="button"
              onClick={handleResendEmail}
              disabled={resending}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-60"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {resending ? "Reenviando..." : "Reenviar correo de verificación"}
            </button>

            <button
              type="button"
              onClick={() => {
                setEmailSentTo(null);
                setMode("login");
                setError(null);
              }}
              className="inline-flex w-full items-center justify-center rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-sky-700"
            >
              Ir a Iniciar Sesión
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
            {mode === "register" && (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold uppercase text-slate-600">
                      Nombre Completo
                    </label>
                    <div className="relative mt-1">
                      <User className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                      <input
                        type="text"
                        required
                        minLength={2}
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Carlos Pinto"
                        className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold uppercase text-slate-600">
                      Teléfono
                    </label>
                    <div className="relative mt-1">
                      <Phone className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                      <input
                        type="tel"
                        required
                        minLength={7}
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="+507 6000-0000"
                        className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase text-slate-600">
                    Nombre de la Empresa / Finca
                  </label>
                  <div className="relative mt-1">
                    <Building2 className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                    <input
                      type="text"
                      required
                      minLength={2}
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      placeholder="Acuícola Chame S.A."
                      className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase text-slate-600">
                    Dirección
                  </label>
                  <div className="relative mt-1">
                    <MapPin className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                    <input
                      type="text"
                      required
                      minLength={4}
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="Chame, Panamá Oeste, Panamá"
                      className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600">
                Correo Electrónico
              </label>
              <div className="relative mt-1">
                <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="usuario@empresa.com"
                  className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
                />
              </div>
            </div>

            <div className={mode === "register" ? "grid gap-3 sm:grid-cols-2" : ""}>
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600">
                  Contraseña
                </label>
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

              {mode === "register" && (
                <div>
                  <label className="block text-xs font-semibold uppercase text-slate-600">
                    Confirmar Contraseña
                  </label>
                  <div className="relative mt-1">
                    <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repite la contraseña"
                      className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-200"
                    />
                  </div>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-600 to-cyan-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:from-sky-700 hover:to-cyan-700 disabled:opacity-60"
            >
              {mode === "register" ? <UserPlus className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
              {loading
                ? "Procesando..."
                : mode === "login"
                ? "Entrar a mi Estanque"
                : "Registrar Cuenta"}
            </button>
          </form>
        )}

        <p className="mt-5 border-t border-slate-100 pt-4 text-center text-[11px] text-slate-500">
          Tus lecturas de pH, temperatura, oxígeno disuelto y reportes PDF son privados y exclusivos de tu cuenta.
        </p>
      </div>
    </div>
  );
}
