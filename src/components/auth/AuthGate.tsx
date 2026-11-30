/**
 * AuthGate.tsx - Shows the app only to a signed-in team member, once the team's data is loaded.
 * Otherwise: the login screen, an "access not authorized" screen (signed in but no
 * /members/{uid} document), a loading state, or an error with a retry.
 */
import React, { useEffect, useState } from "react";
import { useAuthStatus, signIn, resetPassword, signOut, retryAuthCheck, authErrorMessage } from "../../services/auth.ts";
import { startCloudSync, confirmInitialUpload, continueWithoutSync, type CloudStartResult } from "../../services/cloud-sync.ts";
import { showToast } from "../../utils/utils.ts";
import { logError } from "../../utils/logger.ts";
import logoUrl from "../../assets/logo.png";

function AuthLayout({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <img src={logoUrl} alt="" className="auth-logo" />
          <span>Gestion des services communautaires</span>
        </div>
        <h1 className="auth-title">{title}</h1>
        {children}
      </div>
    </main>
  );
}

function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    if (!email.trim() || !password) {
      setError("Entrez votre courriel et votre mot de passe.");
      return;
    }
    setBusy(true);
    try {
      await signIn(email, password);
      // AuthGate re-renders on its own once Firebase reports the signed-in user.
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setError("");
    setInfo("");
    if (!email.trim()) {
      setError("Entrez votre courriel ci-dessus, puis cliquez de nouveau sur « Mot de passe oublié ».");
      return;
    }
    try {
      await resetPassword(email);
      setInfo(`Si un compte existe pour ${email.trim()}, un courriel de réinitialisation vient d'y être envoyé.`);
    } catch (err) {
      setError(authErrorMessage(err));
    }
  };

  return (
    <AuthLayout title="Connexion">
      <form onSubmit={handleSubmit} noValidate>
        <div className="form-group">
          <label htmlFor="login-email">Courriel</label>
          <input
            id="login-email"
            type="email"
            className="form-input"
            autoComplete="username"
            autoFocus
            required
            value={email}
            onChange={e => setEmail(e.target.value)}
          />
        </div>
        <div className="form-group">
          <label htmlFor="login-password">Mot de passe</label>
          <input
            id="login-password"
            type="password"
            className="form-input"
            autoComplete="current-password"
            required
            value={password}
            onChange={e => setPassword(e.target.value)}
          />
        </div>

        {error && (
          <p className="auth-message auth-error" role="alert">
            {error}
          </p>
        )}
        {info && (
          <p className="auth-message auth-info" role="status">
            {info}
          </p>
        )}

        <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
          {busy ? "Connexion…" : "Se connecter"}
        </button>
        <button type="button" className="auth-link" onClick={handleReset}>
          Mot de passe oublié
        </button>
      </form>
    </AuthLayout>
  );
}

export function AuthGate({ children }: { children: React.ReactNode }) {
  const status = useAuthStatus();

  if (status.kind === "loading") {
    return (
      <main className="auth-page" aria-busy="true">
        <p className="auth-loading" role="status">
          Chargement…
        </p>
      </main>
    );
  }

  if (status.kind === "signed_out") return <LoginForm />;

  if (status.kind === "no_access") {
    return (
      <AuthLayout title="Accès non autorisé">
        <p className="auth-text">
          Le compte <strong>{status.user.email}</strong> n'a pas encore accès à l'application. Demandez à la coordonnatrice de
          vous ajouter comme membre de l'équipe.
        </p>
        <button type="button" className="btn btn-secondary auth-submit" onClick={() => void signOut()}>
          Se déconnecter
        </button>
      </AuthLayout>
    );
  }

  if (status.kind === "error") {
    return (
      <AuthLayout title="Vérification impossible">
        <p className="auth-message auth-error" role="alert">
          {status.message}
        </p>
        <button type="button" className="btn btn-primary auth-submit" onClick={retryAuthCheck}>
          Réessayer
        </button>
        <button type="button" className="auth-link" onClick={() => void signOut()}>
          Se déconnecter
        </button>
      </AuthLayout>
    );
  }

  return <CloudDataGate>{children}</CloudDataGate>;
}

// Loads the team's data from Firestore before the app renders (see services/cloud-sync.ts).
// Module-level so React StrictMode's double effect run in development starts the sync only once.
let cloudStart: Promise<CloudStartResult> | null = null;

function CloudDataGate({ children }: { children: React.ReactNode }) {
  const [phase, setPhase] = useState<"loading" | "ready" | "error" | "needs_upload">("loading");
  const [localCount, setLocalCount] = useState(0);

  useEffect(() => {
    if (phase !== "loading") return;
    let cancelled = false;
    cloudStart ??= startCloudSync();
    cloudStart
      .then(result => {
        if (cancelled) return;
        if (result.kind === "needs_upload") {
          setLocalCount(result.activityCount);
          setPhase("needs_upload");
          return;
        }
        setPhase("ready");
      })
      .catch(e => {
        logError("cloud-sync", "chargement des données de l'équipe", e);
        cloudStart = null;
        if (!cancelled) setPhase("error");
      });
    return () => {
      cancelled = true;
    };
  }, [phase]);

  if (phase === "ready") return <>{children}</>;

  if (phase === "needs_upload") {
    return (
      <AuthLayout title="Première synchronisation">
        <p className="auth-text">
          Le serveur de l'équipe ne contient encore aucune donnée. Ce navigateur contient{" "}
          <strong>
            {localCount} activité{localCount > 1 ? "s" : ""}
          </strong>{" "}
          et sa configuration (salles, personnel, tarifs…).
        </p>
        <p className="auth-text">
          Faites cette étape depuis l'ordinateur qui contient les vraies données : ce que vous copiez ici deviendra les données de
          toute l'équipe.
        </p>
        <button
          type="button"
          className="btn btn-primary auth-submit"
          onClick={() => {
            confirmInitialUpload();
            showToast("Les données de ce navigateur ont été copiées sur le serveur : toute l'équipe y a maintenant accès.", "success", 8000);
            setPhase("ready");
          }}
        >
          Copier ces données pour l'équipe
        </button>
        <button
          type="button"
          className="auth-link"
          onClick={() => {
            continueWithoutSync();
            setPhase("ready");
          }}
        >
          Pas maintenant (travailler sur ce navigateur seulement)
        </button>
      </AuthLayout>
    );
  }

  if (phase === "error") {
    return (
      <AuthLayout title="Données inaccessibles">
        <p className="auth-message auth-error" role="alert">
          Impossible de charger les données de l'équipe. Vérifiez votre connexion Internet, puis réessayez.
        </p>
        <button type="button" className="btn btn-primary auth-submit" onClick={() => setPhase("loading")}>
          Réessayer
        </button>
        <button type="button" className="auth-link" onClick={() => void signOut()}>
          Se déconnecter
        </button>
      </AuthLayout>
    );
  }

  return (
    <main className="auth-page" aria-busy="true">
      <p className="auth-loading" role="status">
        Chargement des données de l'équipe…
      </p>
    </main>
  );
}
