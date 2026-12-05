/**
 * LoginScreen.tsx - Connexion par courriel et mot de passe, et demande de réinitialisation.
 *
 * Pas d'inscription : les comptes sont créés par l'administration du projet Firebase. Une fois la
 * connexion réussie, AuthGate (qui écoute l'état d'authentification) remplace cet écran par
 * l'application ; le bouton reste donc en état « Connexion… » jusque-là.
 */
import React, { useRef, useState } from "react";
import { AuthShell } from "./AuthShell.tsx";
import { signIn, sendPasswordReset, authErrorMessage } from "../../services/firebase/auth.ts";

type Field = "email" | "password" | null;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const LoginScreen: React.FC<{ onLocalMode?: () => void }> = ({ onLocalMode }) => {
  const [mode, setMode] = useState<"signin" | "reset">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<Field>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const fail = (message: string, field: Field) => {
    setError(message);
    setErrorField(field);
    if (field === "email") emailRef.current?.focus();
    if (field === "password") passwordRef.current?.focus();
  };

  const switchMode = (next: "signin" | "reset") => {
    setMode(next);
    setError(null);
    setErrorField(null);
    setNotice(null);
    setBusy(false);
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    if (!EMAIL_PATTERN.test(email.trim())) return fail("Entrez une adresse courriel valide.", "email");
    if (!password) return fail("Entrez votre mot de passe.", "password");
    setError(null);
    setErrorField(null);
    setBusy(true);
    try {
      await signIn(email, password, remember);
    } catch (err) {
      setBusy(false);
      const code = (err as { code?: string })?.code || "";
      fail(authErrorMessage(err), code === "auth/invalid-email" ? "email" : "password");
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!EMAIL_PATTERN.test(email.trim())) return fail("Entrez une adresse courriel valide.", "email");
    setError(null);
    setErrorField(null);
    setBusy(true);
    try {
      await sendPasswordReset(email);
      setNotice("Si un compte existe pour cette adresse, un courriel de réinitialisation vient d'être envoyé.");
    } catch (err) {
      const code = (err as { code?: string })?.code || "";
      // Ne pas révéler si l'adresse a un compte : seule une erreur de format ou de réseau s'affiche.
      if (code === "auth/user-not-found") {
        setNotice("Si un compte existe pour cette adresse, un courriel de réinitialisation vient d'être envoyé.");
      } else {
        fail(authErrorMessage(err), code === "auth/invalid-email" ? "email" : null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      <h1 className="auth-title">{mode === "signin" ? "Connexion" : "Mot de passe oublié"}</h1>
      {mode === "reset" && <p className="auth-intro">Entrez votre adresse : vous recevrez un lien pour choisir un nouveau mot de passe.</p>}

      <form className="auth-form" noValidate onSubmit={mode === "signin" ? handleSignIn : handleReset}>
        <div className="auth-field">
          <label htmlFor="auth-email">Adresse courriel</label>
          <input
            ref={emailRef}
            id="auth-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={email}
            aria-invalid={errorField === "email"}
            aria-describedby={error ? "auth-error" : undefined}
            onChange={e => setEmail(e.target.value)}
          />
        </div>

        {mode === "signin" && (
          <>
            <div className="auth-field">
              <div className="auth-field-row">
                <label htmlFor="auth-password">Mot de passe</label>
                <button type="button" className="auth-link" onClick={() => switchMode("reset")}>
                  Mot de passe oublié ?
                </button>
              </div>
              <div className="auth-password">
                <input
                  ref={passwordRef}
                  id="auth-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  aria-invalid={errorField === "password"}
                  aria-describedby={error ? "auth-error" : undefined}
                  onChange={e => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="auth-reveal"
                  aria-controls="auth-password"
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword(v => !v)}
                >
                  {showPassword ? "Masquer" : "Afficher"}
                </button>
              </div>
            </div>

            <label className="auth-check">
              <input type="checkbox" name="remember" checked={remember} onChange={e => setRemember(e.target.checked)} />
              <span>Rester connecté sur cet ordinateur</span>
            </label>
          </>
        )}

        <p id="auth-error" className="auth-message auth-message-error" role="alert">
          {error}
        </p>
        {notice && (
          <p className="auth-message auth-message-success" role="status">
            {notice}
          </p>
        )}

        <button type="submit" className="auth-submit" disabled={busy} aria-busy={busy}>
          {busy && <span className="auth-spinner" aria-hidden="true" />}
          {mode === "signin" ? (busy ? "Connexion…" : "Se connecter") : busy ? "Envoi…" : "Envoyer le lien"}
        </button>

        {mode === "reset" && (
          <button type="button" className="auth-link auth-back" onClick={() => switchMode("signin")}>
            Retour à la connexion
          </button>
        )}
      </form>

      <p className="auth-help">Pas encore de compte ? Demandez-le à la coordination des services communautaires.</p>
      <p className="auth-privacy">
        Accès réservé à l'équipe. Les renseignements personnels des clients sont protégés conformément à la Loi 25.
      </p>

      {onLocalMode && (
        <button type="button" className="auth-link auth-dev" onClick={onLocalMode}>
          Mode local sans compte (développement seulement)
        </button>
      )}
    </AuthShell>
  );
};
