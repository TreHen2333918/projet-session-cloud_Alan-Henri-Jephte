import React, { useEffect } from "react";
import { Sidebar } from "./components/layout/Sidebar.tsx";
import { Header } from "./components/layout/Header.tsx";
import { HelpCenterModal } from "./components/layout/HelpCenterModal.tsx";
import { DashboardView } from "./components/dashboard-view.tsx";
import { ActivitiesView } from "./components/activities/ActivitiesView.tsx";
import { ActivityDrawer } from "./components/activities/ActivityDrawer.tsx";
import { ReconciliationView } from "./components/reconciliation-view.tsx";
import { SettingsView } from "./components/settings/view.tsx";
import { useSettingsCommand } from "./components/settings/mount.ts";
import { CalendarModal, useCalendarCommand, initCalendarModal, initViewCalendarButtons } from "./components/calendar-view.tsx";
import { AccountReportView } from "./components/account-report/AccountReportView.tsx";
import { BackupView } from "./components/backup/BackupView.tsx";
import { GlobalModals } from "./components/modals/GlobalModals.tsx";
import { checkBackupReminder } from "./services/backup/reminder.ts";
import { initAutoBackup } from "./services/backup/auto-backup.ts";
import { initBackupHandlers } from "./services/backup/index.ts";
import { openActivityDrawer, initActivityDetailsModal, initTaxOverrideModal } from "./activities-dom/financials.ts";
import { getSavedDrawerUiState } from "./activities-dom/financials.ts";
import { initFormHandlers, initNewActivityModal } from "./activities-dom/form.ts";
import { initReconciliationHandlers } from "./components/reconciliation-mount.ts";
import { initCustomDatepickers } from "./activities-dom/datepicker.ts";
import { initActivitiesSort } from "./activities-dom/history/index.ts";
import { logError } from "./utils/logger.ts";
import { restoreUiState, wasCloudDatabaseEmptyOnLoad } from "./state/state.ts";
import { getActivities } from "./state/activities-repository.ts";
import { populateDropdowns } from "./navigation.ts";
import { useCurrentView, setCurrentView } from "./state/view-state.ts";
import { getCurrentUserRole, canAccessView } from "./state/permissions.ts";

// Below this width the sidebar becomes a slide-in panel (styles/_responsive.scss uses the same value).
const COMPACT_NAV_QUERY = "(max-width: 59.99rem)";

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = React.useState(() => typeof window !== "undefined" && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mql = window.matchMedia?.(query);
    if (!mql) return;
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

// Fire-and-forget: not needed for the app to be usable, so it doesn't block mounting.
async function requestPersistentStorage() {
  try {
    if (!navigator.storage?.persist) return;
    const alreadyPersisted = await navigator.storage.persisted?.();
    if (alreadyPersisted) return;
    await navigator.storage.persist();
  } catch (e) {
    logError("main", "demande de stockage persistant", e);
  }
}

// Shown once after the first sign-in on an empty team database: the data entered so far lives
// in each person's browser, and a JSON backup made from there brings it into the shared database.
const EmptyCloudBanner: React.FC<{ onSelectView: (view: string) => void }> = ({ onSelectView }) => {
  const [visible, setVisible] = React.useState(() => wasCloudDatabaseEmptyOnLoad());
  if (!visible) return null;
  return (
    <div className="backup-alert-banner" role="status">
      <div className="backup-alert-message">
        <svg viewBox="0 0 24 24" className="alert-icon" aria-hidden="true">
          <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z" />
        </svg>
        <span>
          La base de données de l'équipe est vide. Pour reprendre les activités déjà saisies, importez une sauvegarde JSON faite
          depuis l'ancienne version de l'application.
        </span>
      </div>
      <div style={{ display: "flex", gap: "8px", flexShrink: 0 }}>
        <button
          type="button"
          className="btn-warning-outline"
          style={{ whiteSpace: "nowrap" }}
          onClick={() => {
            setVisible(false);
            onSelectView("backup");
          }}
        >
          Importer une sauvegarde
        </button>
        <button type="button" className="btn-warning-outline" onClick={() => setVisible(false)}>
          Masquer
        </button>
      </div>
    </div>
  );
};

export const App: React.FC = () => {
  const currentView = useCurrentView();
  // Guards against the persisted/restored view (localStorage, a search/quick-access jump, a
  // keyboard shortcut) being one the current role can't see — falls back to the dashboard rather
  // than rendering nothing. Doesn't touch currentView/view-state.ts itself, just what gets
  // rendered/highlighted.
  const effectiveView = canAccessView(currentView, getCurrentUserRole()) ? currentView : "dashboard";
  const settingsCommand = useSettingsCommand();
  const calendarCommand = useCalendarCommand();
  const [isHelpOpen, setIsHelpOpen] = React.useState(false);
  const [navOpen, setNavOpen] = React.useState(false);
  const isCompactNav = useMediaQuery(COMPACT_NAV_QUERY);
  const navIsModal = navOpen && isCompactNav;

  // Closing the slide-in menu puts the focus back on the button that opened it, when the focus
  // was inside the menu (otherwise it would be lost on a hidden element).
  const closeNav = React.useCallback(() => {
    const focusWasInMenu = !!document.activeElement && !!document.getElementById("app-sidebar")?.contains(document.activeElement);
    setNavOpen(false);
    // After the commit: until then the page behind the menu is still inert and can't take focus.
    if (focusWasInMenu) setTimeout(() => document.querySelector<HTMLButtonElement>(".nav-toggle")?.focus({ preventScroll: true }), 0);
  }, []);

  const handleSelectView = (view: string) => {
    setCurrentView(view);
    closeNav();
  };

  useEffect(() => {
    if (!navIsModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeNav();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navIsModal, closeNav]);

  // One-time wiring for the legacy (non-React) modules still driving the activity drawer,
  // reconciliation, backup, calendar and datepicker DOM handlers — moved here from main.tsx so
  // that entry point can stay a plain createRoot().render(). Runs once after this first commit,
  // same order main.tsx used to call them in. Unlike main.tsx's ad-hoc "call right after
  // root.render()" ordering (which happened to work because React's initial commit is normally
  // synchronous, not because it's guaranteed to be), a useEffect here is guaranteed to run after
  // the DOM has actually committed.
  useEffect(() => {
    void requestPersistentStorage();
    initFormHandlers();
    initNewActivityModal();
    initActivityDetailsModal();
    initTaxOverrideModal();
    initReconciliationHandlers();
    initBackupHandlers();
    initCustomDatepickers();
    initCalendarModal();
    initViewCalendarButtons();

    populateDropdowns();
    restoreUiState();
    initActivitiesSort();
  }, []);

  // The scrolling containers outlive the views: without this, leaving a scrolled dashboard for
  // Activités (whose container can't be scrolled back by hand) shows an empty page.
  React.useLayoutEffect(() => {
    document.querySelectorAll(".main-content, .view-container").forEach(el => {
      el.scrollTop = 0;
    });
  }, [effectiveView]);

  useEffect(() => {
    // Read-only accounts can't open the backup page the reminders point to.
    if (!canAccessView("backup")) return;
    checkBackupReminder();
    initAutoBackup();
  }, [currentView]);

  useEffect(() => {
    if (!canAccessView("activities")) return;
    const activityId = new URLSearchParams(window.location.search).get("activity");
    // setCurrentView, not handleSelectView: the menu is closed on first render anyway.
    if (activityId && getActivities().some(a => a.id === activityId && !a.deleted)) {
      setCurrentView("activities");
      openActivityDrawer(activityId);
    } else {
      const savedDrawer = getSavedDrawerUiState();
      if (savedDrawer && getActivities().some(a => a.id === savedDrawer.id && !a.deleted)) {
        setCurrentView("activities");
        openActivityDrawer(savedDrawer.id, null, savedDrawer.tab);
      }
    }
  }, []);

  return (
    <div className={`app-container${navOpen ? " nav-open" : ""}`}>
      <Sidebar
        currentView={effectiveView}
        onSelectView={handleSelectView}
        onOpenHelp={() => {
          closeNav();
          setIsHelpOpen(true);
        }}
        isOpen={navIsModal}
        onClose={closeNav}
      />
      <div className="nav-backdrop" aria-hidden="true" onClick={closeNav} />

      <main className="main-content" inert={navIsModal ? true : undefined}>
        <Header
          currentView={effectiveView}
          onSelectView={handleSelectView}
          navOpen={navIsModal}
          onToggleNav={() => (navOpen ? closeNav() : setNavOpen(true))}
        />

        <EmptyCloudBanner onSelectView={handleSelectView} />

        {/* Global Backup Banners */}
        <div
          id="backup-reminder-banner"
          className="backup-alert-banner"
          style={{ display: "none" }}
        >
          <div id="backup-alert-text" className="backup-alert-message"></div>
          <button
            id="backup-banner-action-btn"
            className="btn-warning-outline"
            style={{ whiteSpace: "nowrap" }}
            onClick={() => handleSelectView("backup")}
          >
            Sauvegarder maintenant
          </button>
        </div>

        <div
          id="auto-backup-reminder-banner"
          className="backup-alert-banner"
          style={{ display: "none" }}
        >
          <div className="backup-alert-message">
            <svg viewBox="0 0 24 24" className="alert-icon" style={{ fill: "var(--warning-text)" }}>
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
            </svg>
            <span id="auto-backup-reminder-text"></span>
          </div>
          <button id="auto-backup-reminder-btn" className="btn-warning-outline" style={{ whiteSpace: "nowrap" }}></button>
        </div>

        <div className="view-container">
          {effectiveView === "dashboard" && <DashboardView />}
          {effectiveView === "activities" && <ActivitiesView />}
          {effectiveView === "validation" && <ReconciliationView />}
          {effectiveView === "account-report" && <AccountReportView onSelectView={handleSelectView} />}
          {effectiveView === "settings" && <SettingsView command={settingsCommand} />}
          {effectiveView === "backup" && <BackupView />}
        </div>
      </main>

      {/* Global Modals & Notifications */}
      <HelpCenterModal isOpen={isHelpOpen} onClose={() => setIsHelpOpen(false)} />
      <GlobalModals />
      <ActivityDrawer />
      <CalendarModal command={calendarCommand} />
    </div>
  );
};
