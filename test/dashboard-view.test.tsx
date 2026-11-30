import test from "node:test";
import assert from "node:assert/strict";
import { dom } from "./dom-mock.ts";
import "./indexeddb-mock.ts";

test.after(() => dom.window.close());

(globalThis as any).localStorage = {
  store: {} as Record<string, string>,
  getItem(key: string) { return this.store[key] || null; },
  setItem(key: string, value: string) { this.store[key] = String(value); },
  removeItem(key: string) { delete this.store[key]; },
  clear() { this.store = {}; }
};

import { render, cleanup, fireEvent, within } from "@testing-library/react";
import { setAppState } from "../src/state/state.ts";
import { reconciliationState } from "../src/services/reconciliation.ts";
import { DashboardView } from "../src/components/dashboard-view.tsx";

const YEAR = "2025-2026";
const ALL_QUARTERS = [1, 2, 3, 4];

function baseState(overrides: any = {}) {
  return {
    settings: {
      theme: "dark",
      rooms: [],
      departments: ["COMMUNICATION"],
      accounts: [],
      last_backup_date: "",
      backup_reminder_days: 7,
      salaries: [{ id: "tech", job: "Technicien", rate_versions: [] }],
      services: [],
      global_tasks: [],
      schedulable_tasks: []
    },
    activities: [],
    favorites: [],
    selected_year: YEAR,
    selected_quarters: ALL_QUARTERS,
    ...overrides
  };
}

function activity(overrides: any = {}) {
  return {
    id: "act-1",
    name: "Activité test",
    date_start: "2025-08-01",
    date_end: "2025-08-01",
    client_type: "externe",
    department: "CLIENT EXTERNE",
    state: "facturee",
    distributions: [],
    reservations: [{ room_name: "Salle A", slots: [{ date: "2025-08-01", start_time: "09:00", end_time: "12:00" }], staff: [], services: [], fees: [] }],
    deleted: false,
    ...overrides
  };
}

// An externe activity whose calculated subtotal is just its fee (no room configured → no room tariff).
function withFee(amount: number) {
  return [{ room_name: "Salle A", slots: [{ date: "2025-08-01", start_time: "18:00", end_time: "22:00" }], staff: [], services: [], fees: [{ amount }] }];
}

const kpiValues = (container: HTMLElement) => Array.from(container.querySelectorAll(".dash-kpis .stat-value")).map(el => el.textContent || "");

test.beforeEach(() => {
  (globalThis as any).localStorage.clear();
  setAppState(baseState());
  reconciliationState.results = [];
  document.body.innerHTML = "";
});

test.afterEach(() => cleanup());

test("KPIs separate billed revenue (GL distributions) from confirmed revenue (calculated subtotal)", () => {
  setAppState(
    baseState({
      activities: [
        activity({ id: "billed", distributions: [{ amount: 100 }, { amount: 50 }] }),
        activity({ id: "confirmed", state: "planifiee", date_start: "2026-05-01", date_end: "2026-05-01", reservations: withFee(250) }),
        activity({ id: "blank", name: " ", distributions: [{ amount: 999 }] })
      ]
    })
  );
  const { container } = render(<DashboardView />);
  const values = kpiValues(container);
  assert.match(values[0], /150,00/);
  assert.match(values[1], /250,00/);
  assert.equal(values[3], "7 h"); // 3 h morning + 4 h evening
});

test("the month filter narrows every KPI and is remembered", () => {
  setAppState(
    baseState({
      activities: [
        activity({ id: "aug", distributions: [{ amount: 100 }] }),
        activity({ id: "oct", date_start: "2025-10-03", date_end: "2025-10-03", distributions: [{ amount: 40 }] })
      ]
    })
  );
  const { container, getByLabelText } = render(<DashboardView />);
  assert.match(kpiValues(container)[0], /140,00/);

  fireEvent.change(getByLabelText("Mois"), { target: { value: "2025-10" } });
  assert.match(kpiValues(container)[0], /40,00/);
  assert.equal(JSON.parse(localStorage.getItem("outil_marie_dashboard_filters")!).month, "2025-10");
});

test("a saved month outside the selected period is ignored", () => {
  localStorage.setItem("outil_marie_dashboard_filters", JSON.stringify({ month: "2027-01" }));
  setAppState(baseState({ activities: [activity({ distributions: [{ amount: 100 }] })] }));
  const { container } = render(<DashboardView />);
  assert.match(kpiValues(container)[0], /100,00/);
});

test("client, department and moment filters combine, and the reset button clears them", () => {
  setAppState(
    baseState({
      activities: [
        activity({ id: "ext", distributions: [{ amount: 100 }] }),
        activity({ id: "com", client_type: "interne", department: "COMMUNICATION", distributions: [{ amount: 30 }] }),
        activity({ id: "soir", distributions: [{ amount: 7 }], reservations: withFee(7) })
      ]
    })
  );
  const { container, getByLabelText, getByText } = render(<DashboardView />);
  fireEvent.change(getByLabelText("Moment"), { target: { value: "soir" } });
  assert.match(kpiValues(container)[0], /7,00/);

  fireEvent.change(getByLabelText("Moment"), { target: { value: "" } });
  fireEvent.change(getByLabelText("Département"), { target: { value: "COMMUNICATION" } });
  assert.match(kpiValues(container)[0], /30,00/);

  fireEvent.click(getByText("Réinitialiser les filtres (1)"));
  assert.match(kpiValues(container)[0], /137,00/);
});

test("'À facturer' lists past approved or planned activities from every period, with a total", () => {
  setAppState(
    baseState({
      activities: [
        activity({ id: "old", name: "Gala passé", state: "planifiee", date_start: "2024-03-01", date_end: "2024-03-01", reservations: withFee(300) }),
        activity({ id: "future", name: "Gala futur", state: "planifiee", date_start: "2099-03-01", date_end: "2099-03-01", reservations: withFee(900) }),
        activity({ id: "done", name: "Déjà facturé", state: "facturee", distributions: [{ amount: 10 }] })
      ]
    })
  );
  const { container, getByText } = render(<DashboardView />);
  const table = container.querySelector("#dash-to-bill table") as HTMLElement;
  within(table).getByText("Gala passé");
  assert.equal(within(table).queryByText("Gala futur"), null);
  assert.equal(within(table).queryByText("Déjà facturé"), null);
  assert.match(kpiValues(container)[2], /300,00/);
  getByText("1 activité passée à facturer");
});

test("the analysis table regroups by department with a total row", () => {
  setAppState(
    baseState({
      activities: [
        activity({ id: "a", distributions: [{ amount: 100 }] }),
        activity({ id: "b", client_type: "interne", department: "COMMUNICATION", distributions: [{ amount: 30 }] })
      ]
    })
  );
  const { container, getByRole } = render(<DashboardView />);
  fireEvent.click(within(getByRole("group", { name: "Regrouper par" })).getByText("Département"));
  const table = container.querySelector("#dash-analysis table") as HTMLElement;
  const rows = Array.from(table.querySelectorAll("tbody tr")).map(tr => tr.querySelector("td")!.textContent);
  assert.deepEqual(rows, ["CLIENT EXTERNE", "COMMUNICATION"]);
  const total = Array.from(table.querySelectorAll("tfoot td")).map(td => td.textContent);
  assert.equal(total[1], "2");
  assert.match(total[5]!, /130,00/);
});

test("clicking a month in the analysis table filters the dashboard on that month", () => {
  setAppState(
    baseState({
      activities: [activity({ id: "aug", distributions: [{ amount: 100 }] }), activity({ id: "oct", date_start: "2025-10-03", distributions: [{ amount: 40 }] })]
    })
  );
  const { container, getByLabelText } = render(<DashboardView />);
  fireEvent.click(within(container.querySelector("#dash-analysis table") as HTMLElement).getByText("oct. 2025"));
  assert.equal((getByLabelText("Mois") as HTMLSelectElement).value, "2025-10");
  assert.match(kpiValues(container)[0], /40,00/);
});

test("draws the four charts when there is data, and empty states otherwise", () => {
  setAppState(
    baseState({
      activities: [activity({ distributions: [{ amount: 100 }], reservations: [{ room_name: "Salle A", slots: [{ start_time: "09:00", end_time: "12:00" }], staff: [{ salary_id: "tech", hours: 4, count: 1 }] }] })]
    })
  );
  const first = render(<DashboardView />);
  assert.equal(first.container.querySelectorAll("canvas").length, 4);
  cleanup();

  setAppState(baseState());
  const { container, getByText } = render(<DashboardView />);
  assert.equal(container.querySelectorAll("canvas").length, 0);
  getByText("Aucun revenu pour cette période et ces filtres.");
  getByText("Toutes les activités passées sont facturées.");
});

test("'À traiter' lists drafts and waiting submissions of the period and GL issues, hiding zero counts", () => {
  setAppState(
    baseState({
      activities: [
        activity({ id: "a1", state: "brouillon" }),
        activity({ id: "a2", state: "brouillon" }),
        activity({ id: "a3", state: "soumise" }),
        activity({ id: "a5", state: "brouillon", date_start: "2024-08-01" }) // other fiscal year
      ]
    })
  );
  reconciliationState.results = [{ status: "valid" }, { status: "diff" }];
  const { container, getByText } = render(<DashboardView />);
  getByText("2 brouillons à compléter");
  getByText("1 soumission en attente du client");
  getByText("1 écart de montant avec le GL");
  assert.equal(container.querySelectorAll(".attention-item").length, 3);
});

test("clicking a draft count opens the activity log filtered on drafts", () => {
  setAppState(baseState({ activities: [activity({ state: "brouillon" })] }));
  const { getByText } = render(<DashboardView />);
  fireEvent.click(getByText("1 brouillon à compléter"));
  const saved = JSON.parse(localStorage.getItem("outil_marie_ui_state")!);
  assert.deepEqual(saved.activities.filterStatuses, ["brouillon"]);
  assert.equal(saved.activities.page, 1);
});

test("shows 'Rien à traiter' when the GL is imported and nothing is pending", () => {
  reconciliationState.results = [{ status: "valid" }];
  const { getByText } = render(<DashboardView />);
  getByText("Rien à traiter pour cette période.");
});

test("a dashboard-only viewer gets plain KPI cards and no links to other views", () => {
  localStorage.setItem("outil_marie_role_override_debug", "dashboard_only");
  setAppState(baseState({ activities: [activity({ state: "brouillon" }), activity({ id: "b", distributions: [{ amount: 5 }] })] }));
  const { container, queryByText } = render(<DashboardView />);
  assert.equal(container.querySelectorAll(".dash-kpis button").length, 0);
  assert.equal(queryByText("1 brouillon à compléter"), null);
  assert.equal(queryByText("Importer le Grand Livre pour vérifier le rapprochement"), null);
});
