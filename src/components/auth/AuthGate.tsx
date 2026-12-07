/**
 * AuthGate.tsx - Point d'entrée de l'interface : rien de l'application n'est affiché (ni chargé)
 * tant qu'une personne de l'équipe n'est pas connectée.
 *
 * Connexion -> vérification du rôle (/members/{uid}) -> installation de l'adaptateur Firestore (state/db.ts) -> chargement des données de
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
import { watchAuth, toSyncUser, signOutKeepingLocalData } from "../../services/firebase/auth.ts";
import { fetchMemberRole, NotMemberError } from "../../services/firebase/members.ts";
import { IS_DEV_BUILD, isLocalDevMode, enterLocalDevMode, endSession } from "../../services/firebase/session-mode.ts";
import { createFirestoreAdapter, CloudAccessError, type FirestoreCloudAdapter } from "../../services/firebase/cloud-adapter.ts";
import {
  loadDatabase,
  EmptyCloudDatabaseError,
  type EmptyCloudChoice,
  saveDatabase,
  setCloudAdapter,
  setLocalActivityRenamer,
  cloudShouldSkipActivity,
  resolveLocalIdCollision,
  applyRemoteSettings,
  applyRemoteActivities
} from "../../state/state.ts";
import { getSignedInRole, setSignedInRole } from "../../state/permissions.ts";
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
  | { kind: "not-member"; email: string }
  | { kind: "empty"; user: User; localActivityCount: number; canFill: boolean }
  | { kind: "error"; message: string; canRetry: boolean };

// One session per signed-in user, shared by React StrictMode's double effects and retries.
let session: { uid: string; promise: Promise<void> } | null = null;

function startCloudSession(user: User, emptyCloud: EmptyCloudChoice = "ask"): Promise<void> {
  if (session && session.uid === user.uid) return session.promise;

  let adapter: FirestoreCloudAdapter | null = null;
  const promise = (async () => {
    const role = await fetchMemberRole(user.uid);
    setSignedInRole(role);

    const syncUser = toSyncUser(user);
    adapter = createFirestoreAdapter(
      getFirebase().db,
      syncUser,
      {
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
      },
      { readOnly: role !== "full_access" }
    );

    setCloudAdapter(adapter);
    setLocalActivityRenamer(renameOpenActivityInDrawer);
    // Pièces jointes (Supabase Storage) : chaque requête porte le jeton de cette connexion Firebase.
    setAttachmentBackendFactory(async () => {
      const { createSupabaseStorageBackend } = await import("../../services/supabase/storage-backend.ts");
      return createSupabaseStorageBackend(() => user.getIdToken());
    }, syncUser.email);
    updateSyncStatus({ mode: "cloud", user: syncUser, lastError: null });

    await loadDatabase({ emptyCloud });
    applyTheme(getTheme() || "dark");
    adapter.startRealtime();
  })();

  const current = { uid: user.uid, promise };
  session = current;
  promise.catch(() => {
    if (session === current) {
      adapter?.dispose();
      setCloudAdapter(null);
      session = null;
    }
  });
  return promise;
}

/** The screen to show when the session couldn't start. */
function phaseForError(e: unknown, user: User): Phase {
  if (e instanceof NotMemberError) return { kind: "not-member", email: user.email || "" };
  if (e instanceof EmptyCloudDatabaseError) {
    return { kind: "empty", user, localActivityCount: e.localActivityCount, canFill: getSignedInRole() === "full_access" };
  }
  const message =
    e instanceof CloudAccessError ? e.message : "Le chargement des données a échoué. Vérifiez la connexion puis réessayez.";
  return { kind: "error", message, canRetry: !(e instanceof CloudAccessError && e.reason === "permission") };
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
            if (!cancelled) setPhase(phaseForError(e, user));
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

  if (phase.kind === "not-member") {
    return (
      <AuthShell>
        <h1 className="auth-title">Accès non autorisé</h1>
        <p className="auth-intro">
          Le compte <strong>{phase.email}</strong> n'a pas encore accès à l'application. Demandez à la personne responsable de vous
          ajouter comme membre de l'équipe.
        </p>
        <div className="auth-actions">
          <button type="button" className="auth-secondary" onClick={() => void signOutKeepingLocalData()}>
            Se déconnecter
          </button>
        </div>
      </AuthShell>
    );
  }

  if (phase.kind === "empty") {
    const { user, localActivityCount, canFill } = phase;
    const fill = (choice: EmptyCloudChoice) => {
      setPhase({ kind: "loading" });
      startCloudSession(user, choice).then(
        () => setPhase({ kind: "ready" }),
        e => setPhase(phaseForError(e, user))
      );
    };
    const startEmpty = () => {
      if (confirm("Démarrer une base vide pour toute l'équipe ?\n\nLes données de ce navigateur ne seront pas copiées.")) fill("seed");
    };
    return (
      <AuthShell>
        <h1 className="auth-title">Première synchronisation</h1>
        <p className="auth-intro">La base de données de l'équipe ne contient encore aucune donnée.</p>
        {!canFill ? (
          <p className="auth-intro">Une personne qui a l'accès complet doit d'abord y copier les données.</p>
        ) : localActivityCount > 0 ? (
          <p className="auth-intro">
            Ce navigateur contient <strong>{localActivityCount > 1 ? `${localActivityCount} activités` : "1 activité"}</strong>. Si ce
            sont les vraies données, copiez-les : elles deviendront celles de toute l'équipe.
          </p>
        ) : (
          <p className="auth-intro">
            Ce navigateur ne contient aucune activité. Pour reprendre des données existantes, démarrez une base vide, puis importez une
            sauvegarde JSON dans Sauvegarde &amp; Export.
          </p>
        )}
        <div className="auth-actions">
          {canFill && localActivityCount > 0 && (
            <button type="button" className="auth-submit" onClick={() => fill("copy")}>
              Copier ces données pour l'équipe
            </button>
          )}
          {canFill && (
            <button type="button" className={localActivityCount > 0 ? "auth-secondary" : "auth-submit"} onClick={startEmpty}>
              Démarrer une base vide
            </button>
          )}
          <button type="button" className="auth-secondary" onClick={() => void signOutKeepingLocalData()}>
            Se déconnecter
          </button>
        </div>
      </AuthShell>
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
