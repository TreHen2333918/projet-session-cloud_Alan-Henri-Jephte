import React from "react";
import { createRoot } from "react-dom/client";
// Inter Tight, the font of the design system (styles/_variables.scss), bundled locally.
import "@fontsource-variable/inter-tight";
import { AuthGate } from "./components/auth/AuthGate.tsx";
import { logError } from "./utils/logger.ts";
import { showToast } from "./utils/utils.ts";
import { applyTheme } from "./navigation.ts";
import { LOCAL_THEME_KEY } from "./services/firebase/cloud-adapter.ts";

window.addEventListener("error", e => {
  logError("main", "erreur non gérée", e.error || e.message);
  showToast("Une erreur inattendue est survenue. Voir la console pour les détails.", "error");
});

window.addEventListener("unhandledrejection", e => {
  logError("main", "promesse rejetée non gérée", e.reason);
  showToast("Une erreur inattendue est survenue. Voir la console pour les détails.", "error");
});

function readSavedTheme(): string {
  try {
    return localStorage.getItem(LOCAL_THEME_KEY) || "dark";
  } catch {
    return "dark";
  }
}

document.addEventListener("DOMContentLoaded", () => {
  // The theme is a per-user preference stored with the account; until the account is known, the
  // last theme used on this computer avoids flashing the wrong one on the sign-in screen.
  applyTheme(readSavedTheme());

  // AuthGate shows the sign-in screen, then loads the team's data (appState must hold real data,
  // not defaults, before <App /> first renders) and only then mounts the application.
  const rootElement = document.getElementById("root");
  if (rootElement) {
    createRoot(rootElement).render(
      <React.StrictMode>
        <AuthGate />
      </React.StrictMode>
    );
  }
});
