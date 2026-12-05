/**
 * SyncStatusPill.tsx - État de la synchronisation avec le serveur, dans la barre du haut :
 * « Synchronisé », « Enregistrement… », « Hors ligne », « Erreur de synchronisation » (ou
 * « Données locales » en mode local de développement). L'icône double le texte, jamais seule.
 */
import React from "react";
import { useSyncStatus, describeSyncStatus } from "../../state/sync-status.ts";

const CLOUD = "M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z";

const ICONS: Record<string, string> = {
  ok: CLOUD + "M10 17l-3.5-3.5 1.41-1.41L10 14.17 15.18 9l1.41 1.41L10 17z",
  busy: CLOUD + "M14 13v4h-4v-4H7l5-5 5 5h-3z",
  offline:
    "M19.35 10.04C18.67 6.59 15.64 4 12 4c-1.48 0-2.85.43-4.01 1.17l1.46 1.46C10.21 6.23 11.08 6 12 6c3.04 0 5.5 2.46 5.5 5.5v.5H19c1.66 0 3 1.34 3 3 0 1.13-.64 2.11-1.56 2.62l1.45 1.45C23.16 18.16 24 16.68 24 15c0-2.64-2.05-4.78-4.65-4.96zM3 5.27l2.75 2.74C2.56 8.15 0 10.77 0 14c0 3.31 2.69 6 6 6h11.73l2 2L21 20.73 4.27 4 3 5.27zM7.73 10l8 8H6c-2.21 0-4-1.79-4-4s1.79-4 4-4h1.73z",
  error: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z",
  local: "M20 18c1.1 0 1.99-.9 1.99-2L22 6c0-1.1-.9-2-2-2H4c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2H0v2h24v-2h-4zM4 6h16v10H4V6z"
};

function formatTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit" });
}

export const SyncStatusPill: React.FC = () => {
  const status = useSyncStatus();
  const { tone, label } = describeSyncStatus(status);

  let detail: string;
  if (tone === "local") detail = "Mode local : les données restent dans ce navigateur, sans compte ni partage.";
  else if (tone === "error") detail = status.lastError || label;
  else if (tone === "offline")
    detail = "Pas de connexion. Vos modifications sont gardées sur cet ordinateur et seront envoyées au retour du réseau.";
  else if (tone === "busy") detail = "Envoi des modifications au serveur.";
  else {
    const time = formatTime(status.lastSyncedAt);
    detail = time ? `Toutes les modifications sont enregistrées (dernier échange à ${time}).` : "Toutes les modifications sont enregistrées.";
  }

  return (
    <p className={`sync-pill sync-pill-${tone}`} role="status" aria-live="polite" title={detail}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={ICONS[tone]} />
      </svg>
      <span className="sync-pill-label">{label}</span>
    </p>
  );
};
