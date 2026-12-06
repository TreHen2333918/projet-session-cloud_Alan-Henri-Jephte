/**
 * AuthGate.tsx - Point d'entrée de l'interface : rien de l'application n'est affiché (ni chargé)
 * tant qu'une personne de l'équipe n'est pas connectée.
 *
 * Connexion -> installation de l'adaptateur Firestore (state/db.ts) -> chargement des données de
 * l'équipe -> écoute en temps réel des changements des collègues -> <App />.
 *
 * En développement seulement (`npm run dev`), un « mode local » permet d'ouvrir l'application sur
 * les données IndexedDB du navigateur, sans compte ni accès à Firebase : utile pour travailler sur
 * l'interface sans toucher aux données réelles. Il n'existe pas dans le build publié.
 */
import React, { useEffect, useState } from "react";
import type { User } from "firebase/auth";
import { App } from "../../App.tsx";
import { AuthShell } from "./AuthShell.tsx";
import { LoginScreen } from "./LoginScreen.tsx";
import { getFirebase } from "../../services/firebase/app.ts";
import { watchAuth, toSyncUser } from "../../services/firebase/auth.ts";
import { IS_DEV_BUILD, isLocalDevMode, enterLocalDevMode, endSession } from "../../services/firebase/session-mode.ts";
import { createFirestoreAdapter, CloudAccessError, type FirestoreCloudAdapter } from "../../services/firebase/cloud-adapter.ts";
import {
  loadDatabase,
  saveDatabase,
  setCloudAdapter,
  setLocalActivityRenamer,
  cloudShouldSkipActivity,
  resolveLocalIdCollision,
  applyRemoteSettings,
  applyRemoteActivities
} from "../../state/state.ts";
import { getTheme } from "../../state/settings-repository.ts";
import { updateSyncStatus } from "../../state/sync-status.ts";
import { applyTheme } from "../../navigation.ts";
import { showToast } from "../../utils/utils.ts";
import { renameOpenActivityInDrawer } from "../../activities-dom/rename-open-activity.ts";
import { setAttachmentBackendFactory } from "../../services/attachments.ts";


type Phase =
  | { kind: "checking" }
  | { kind: "signed-out" }
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "error"; message: string; canRetry: boolean };

// One session per signed-in user, shared by React StrictMode's double effects and retries.
let session: { uid: string; promise: Promise<void>; adapter: FirestoreCloudAdapter } | null = null;

function startCloudSession(user: User): Promise<void> {
  if (session && session.uid === user.uid) return session.promise;

  const syncUser = toSyncUser(user);
  const adapter = createFirestoreAdapter(getFirebase().db, syncUser, {
    shouldSkipActivity: cloudShouldSkipActivity,
    resolveIdCollision: (localId, remote) => resolveLocalIdCollision(localId, remote),
    onRemoteSettings: applyRemoteSettings,
    onRemoteActivities: applyRemoteActivities,
    requestSave: () => {
      void saveDatabase();
    },
    onBackgroundWriteError: message => {
      showToast(`Une modification n'a pas pu être enregistrée sur le serveur : ${message}`, "error", 10000);
    }
  });

  setCloudAdapter(adapter);
  setLocalActivityRenamer(renameOpenActivityInDrawer);
  // Pièces jointes (Supabase Storage) : chaque requête porte le jeton de cette connexion Firebase.
  setAttachmentBackendFactory(async () => {
    const { createSupabaseStorageBackend } = await import("../../services/supabase/storage-backend.ts");
    return createSupabaseStorageBackend(() => user.getIdToken());
  }, syncUser.email);
  updateSyncStatus({ mode: "cloud", user: syncUser, lastError: null });

  const promise = (async () => {
    await loadDatabase();
    applyTheme(getTheme() || "dark");
    adapter.startRealtime();
  })();

  const current = { uid: user.uid, promise, adapter };
  session = current;
  promise.catch(() => {
    if (session === current) {
      adapter.dispose();
      setCloudAdapter(null);
      session = null;
    }
  });
  return promise;
}

async function startLocalSession(): Promise<void> {
  updateSyncStatus({ mode: "local", user: null });
  await loadDatabase();
  applyTheme(getTheme() || "dark");
}

export const AuthGate: React.FC = () => {
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;

    if (isLocalDevMode()) {
      setPhase({ kind: "loading" });
      startLocalSession().then(
        () => !cancelled && setPhase({ kind: "ready" }),
        e => !cancelled && setPhase({ kind: "error", message: String(e?.message || e), canRetry: true })
      );
      return () => {
        cancelled = true;
      };
    }

    let unsubscribe: (() => void) | null = null;
    try {
      unsubscribe = watchAuth(user => {
        if (cancelled) return;
        if (!user) {
          // Signed out (here, in another tab, or the session expired) after the app was open:
          // reload so that no team data stays in memory.
          if (session) {
            window.location.reload();
            return;
          }
          setPhase({ kind: "signed-out" });
          return;
        }
        setPhase({ kind: "loading" });
        startCloudSession(user).then(
          () => !cancelled && setPhase({ kind: "ready" }),
          e => {
            if (cancelled) return;
            const message =
              e instanceof CloudAccessError ? e.message : "Le chargement des données a échoué. Vérifiez la connexion puis réessayez.";
            setPhase({ kind: "error", message, canRetry: !(e instanceof CloudAccessError && e.reason === "permission") });
          }
        );
      });
    } catch (e) {
      setPhase({ kind: "error", message: "Firebase n'a pas pu démarrer : " + String((e as Error)?.message || e), canRetry: true });
    }

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [attempt]);

  if (phase.kind === "ready") return <App />;

  if (phase.kind === "signed-out") {
    return (
      <LoginScreen
        onLocalMode={IS_DEV_BUILD ? enterLocalDevMode : undefined}
      />
    );
  }

  if (phase.kind === "error") {
    return (
      <AuthShell>
        <h1 className="auth-title">Données inaccessibles</h1>
        <p className="auth-message auth-message-error" role="alert">
          {phase.message}
        </p>
        <div className="auth-actions">
          {phase.canRetry && (
            <button type="button" className="auth-submit" onClick={() => setAttempt(a => a + 1)}>
              Réessayer
            </button>
          )}
          <button
            type="button"
            className="auth-secondary"
            onClick={() => void endSession()}
          >
            Se déconnecter
          </button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <div className="auth-status" role="status" aria-live="polite">
        <span className="auth-spinner auth-spinner-large" aria-hidden="true" />
        <p>{phase.kind === "checking" ? "Vérification de la session…" : "Chargement des données de l'équipe…"}</p>
      </div>
    </AuthShell>
  );
};
