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
      departments: [],
      accounts: [],
      last_backup_date: "",
      backup_reminder_days: 7,
      salaries: [],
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
    client_type: "externe",
    distributions: [],
    reservations: [],
    deleted: false,
    ...overrides
  };
}

test.beforeEach(() => {
  (globalThis as any).localStorage.clear();
  setAppState(baseState());
  reconciliationState.results = [];
  document.body.innerHTML = "";
});

test.afterEach(() => cleanup());

test("shows a prompt instead of employee stats when no salary is configured", () => {
  const { container, getByText } = render(<DashboardView />);
  assert.equal(container.querySelector("#dashboard-employee-select")!.textContent, "Choisir un employé / emploi...");
  getByText("Veuillez sélectionner un employé ou emploi pour afficher les statistiques correspondantes.");
});

test("auto-selects the first configured salary and shows its stats by default", () => {
  setAppState(
    baseState({
      settings: {
        ...baseState().settings,
        salaries: [
          { id: "sal-1", job: "Technicien", rate_versions: [{ id: "rv-1", effective_date: "", rate: 25 }] },
          { id: "sal-2", job: "Régisseur", rate_versions: [{ id: "rv-2", effective_date: "", rate: 30 }] }
        ]
      },
      activities: [
        activity({
          reservations: [{ staff: [{ salary_id: "sal-1", tarif_id: "t1", hours: 4, count: 1, overtime_hours: 0 }] }]
        })
      ]
    })
  );

  const { container } = render(<DashboardView />);
  const select = container.querySelector("#dashboard-employee-select") as HTMLSelectElement;
  assert.equal(select.value, "sal-1");
  const figures = container.querySelectorAll("#dash-employee-figures dd");
  assert.match(figures[0].textContent!, /4.0 h/); // 4h x 1 count
});

test("switching the employee select updates the displayed stats", () => {
  setAppState(
    baseState({
      settings: {
        ...baseState().settings,
        salaries: [
          { id: "sal-1", job: "Technicien", rate_versions: [{ id: "rv-1", effective_date: "", rate: 25 }] },
          { id: "sal-2", job: "Régisseur", rate_versions: [{ id: "rv-2", effective_date: "", rate: 40 }] }
        ]
      },
      activities: [
        activity({
          id: "act-1",
          reservations: [{ staff: [{ salary_id: "sal-1", tarif_id: "t1", hours: 4, count: 1, overtime_hours: 0 }] }]
        }),
        activity({
          id: "act-2",
          reservations: [{ staff: [{ salary_id: "sal-2", tarif_id: "t1", hours: 2, count: 1, overtime_hours: 0 }] }]
        })
      ]
    })
  );

  const { container } = render(<DashboardView />);
  const select = container.querySelector("#dashboard-employee-select") as HTMLSelectElement;

  fireEvent.change(select, { target: { value: "sal-2" } });

  assert.equal(select.value, "sal-2");
  const amountCell = container.querySelectorAll("#dash-employee-figures dd")[2];
  assert.match(amountCell.textContent!, /80,00/); // 2h x 40$
});

test("shows 'Aucune activité facturée' when the selected employee has no contributing activities", () => {
  setAppState(
    baseState({
      settings: {
        ...baseState().settings,
        salaries: [{ id: "sal-1", job: "Technicien", rate_versions: [{ id: "rv-1", effective_date: "", rate: 25 }] }]
      },
      activities: []
    })
  );

  const { getByText } = render(<DashboardView />);
  getByText("Aucune activité facturée dans cette période.");
});

test("lists one row per selected quarter, with the correct hours/amount aggregated per quarter", () => {
  setAppState(
    baseState({
      settings: {
        ...baseState().settings,
        salaries: [{ id: "sal-1", job: "Technicien", rate_versions: [{ id: "rv-1", effective_date: "", rate: 10 }] }]
      },
      selected_quarters: [1, 2],
      activities: [
        activity({
          id: "act-q1",
          date_start: "2025-08-01", // Q1
          reservations: [{ staff: [{ salary_id: "sal-1", tarif_id: "t1", hours: 3, count: 1, overtime_hours: 0 }] }]
        }),
        activity({
          id: "act-q2",
          date_start: "2025-11-01", // Q2
          reservations: [{ staff: [{ salary_id: "sal-1", tarif_id: "t1", hours: 5, count: 1, overtime_hours: 1 }] }]
        })
      ]
    })
  );

  const { container } = render(<DashboardView />);
  const rows = container.querySelectorAll(".table-responsive")[1].querySelectorAll("tbody tr");
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent!, /Trimestre 1/);
  assert.match(rows[0].textContent!, /3.0 h/);
  assert.match(rows[1].textContent!, /Trimestre 2/);
  assert.match(rows[1].textContent!, /5.0 h/);
  assert.match(rows[1].textContent!, /1.0 h/);
});

test("lists the contributing activities detail table, most recent first", () => {
  setAppState(
    baseState({
      settings: {
        ...baseState().settings,
        salaries: [{ id: "sal-1", job: "Technicien", rate_versions: [{ id: "rv-1", effective_date: "", rate: 10 }] }]
      },
      activities: [
        activity({
          id: "act-early",
          name: "Activité de août",
          date_start: "2025-08-01",
          reservations: [{ staff: [{ salary_id: "sal-1", tarif_id: "t1", hours: 2, count: 1, overtime_hours: 0 }] }]
        }),
        activity({
          id: "act-late",
          name: "Activité de décembre",
          date_start: "2025-12-01",
          reservations: [{ staff: [{ salary_id: "sal-1", tarif_id: "t1", hours: 3, count: 1, overtime_hours: 0 }] }]
        })
      ]
    })
  );

  const { container } = render(<DashboardView />);
  const detailRows = container.querySelectorAll(".table-responsive")[2].querySelectorAll("tbody tr");
  assert.equal(detailRows.length, 2);
  assert.match(detailRows[0].textContent!, /Activité de décembre/);
  assert.match(detailRows[1].textContent!, /Activité de août/);
});

test("renders the yearly job hours summary table correctly", () => {
  setAppState(
    baseState({
      settings: {
        ...baseState().settings,
        salaries: [
          { id: "sal-1", job: "Technicien", rate_versions: [] },
          { id: "sal-2", job: "Hôte", rate_versions: [] }
        ]
      },
      activities: [
        activity({
          id: "act-1",
          date_start: "2025-08-01",
          reservations: [
            { staff: [{ salary_id: "sal-1", hours: 4, count: 2, overtime_hours: 1 }] }
          ]
        })
      ]
    })
  );

  const { container } = render(<DashboardView />);
  const table = container.querySelectorAll(".table-responsive")[0];
  const rows = table.querySelectorAll("tbody tr");

  assert.equal(rows.length, 2);

  // Row for Technicien: 4 * 2 = 8h reg, 1 * 2 = 2h sup. Total = 10h
  assert.match(rows[0].textContent!, /Technicien/);
  assert.match(rows[0].textContent!, /8.0 h/);
  assert.match(rows[0].textContent!, /2.0 h/);
  assert.match(rows[0].textContent!, /10.0 h/);

  // Row for Hôte: 0h
  assert.match(rows[1].textContent!, /Hôte/);
  assert.match(rows[1].textContent!, /0.0 h/);
});

const slot = (date: string, start_time: string, end_time: string) => ({ date, start_time, end_time });

function seasonState() {
  return baseState({
    settings: { ...baseState().settings, departments: ["Arts"], rooms: [{ name: "Salle A", pricing_grids: [] }, { name: "Salle B", pricing_grids: [] }] },
    activities: [
      activity({
        id: "concert",
        name: "Concert",
        date_start: "2025-09-12",
        billed_at: "2025-09-20",
        reservations: [{ room_name: "Salle A", slots: [slot("2025-09-12", "18:30", "22:30")] }],
        distributions: [{ account_code: "4100", amount: 800 }]
      }),
      activity({
        id: "reunion",
        name: "Réunion",
        date_start: "2025-10-15",
        state: "terminee",
        client_type: "interne",
        department: "Arts",
        reservations: [{ room_name: "Salle B", slots: [slot("2025-10-15", "09:00", "11:00")] }],
        distributions: []
      })
    ]
  });
}

const kpis = (container: HTMLElement) => Array.from(container.querySelectorAll(".dash-kpis .stat-value")).map(el => el.textContent!.replace(/\s/g, " "));
const change = (container: HTMLElement, id: string, value: string) => fireEvent.change(container.querySelector(id)!, { target: { value } });

test("KPIs: billed, confirmed, to bill, room hours, rooms lent to internal clients", () => {
  const state = seasonState();
  state.activities.push(
    activity({ id: "gala", name: "Gala", state: "planifiee", date_start: "2026-05-01", distributions: [{ amount: 250 }] }),
    activity({ id: "blank", name: " ", billed_at: "2025-09-20", distributions: [{ amount: 999 }] })
  );
  setAppState(state);
  const { container } = render(<DashboardView />);
  assert.match(kpis(container)[0], /^800,00/);
  assert.match(kpis(container)[1], /^250,00/);
  assert.equal(kpis(container)[3], "6 h");
  assert.match(container.querySelector(".dash-kpis")!.textContent!, /67 % en soirée/);
});

test("draws the four charts when there is data, and empty states otherwise", () => {
  const state = seasonState();
  state.activities[1].department = "Arts";
  (state.activities[0].reservations[0] as any).staff = [{ salary_id: "tech", hours: 4, count: 1 }];
  setAppState(state);
  assert.equal(render(<DashboardView />).container.querySelectorAll("canvas").length, 4);
  cleanup();

  setAppState(baseState());
  const { container, getByText } = render(<DashboardView />);
  assert.equal(container.querySelectorAll("canvas").length, 0);
  getByText("Aucun revenu pour cette période et ces filtres.");
  getByText("Toutes les activités passées sont facturées.");
});

test("the filters scope the figures, are remembered, and can be reset", () => {
  setAppState(seasonState());
  const first = render(<DashboardView />);
  change(first.container, "#dash-department", "Arts");
  assert.equal(kpis(first.container)[3], "2 h");
  cleanup();

  const { container, getByText } = render(<DashboardView />);
  assert.equal(kpis(container)[3], "2 h");
  fireEvent.click(getByText("Réinitialiser les filtres (1)"));
  assert.equal(kpis(container)[3], "6 h");

  change(container, "#dash-room", "Salle A");
  assert.equal(kpis(container)[3], "4 h");
  change(container, "#dash-room", "");
  change(container, "#dash-category", "Interne");
  assert.equal(kpis(container)[3], "2 h");
});

test("the evening threshold can be changed", () => {
  setAppState(seasonState());
  const { container } = render(<DashboardView />);
  change(container, "#dash-moment", "evening");
  assert.equal(kpis(container)[3], "4 h");
  change(container, "#dash-evening", "19:00");
  assert.equal(kpis(container)[3], "3,5 h");
});

test("period: one month, or precise dates; a saved month outside the period is ignored", () => {
  localStorage.setItem("outil_marie_dashboard_filters", JSON.stringify({ month: "2031-01" }));
  setAppState(seasonState());
  const { container } = render(<DashboardView />);
  assert.equal(kpis(container)[3], "6 h");
  change(container, "#dash-month", "2025-10");
  assert.equal(kpis(container)[3], "2 h");
  change(container, "#dash-month", "range");
  assert.equal((container.querySelector("#dash-from") as HTMLInputElement).value, "2025-07-01");
  change(container, "#dash-to", "2025-09-30");
  assert.equal(kpis(container)[3], "4 h");
});

test("the analysis table regroups with a total, and its rows filter the dashboard", () => {
  setAppState(seasonState());
  const { container, getByRole } = render(<DashboardView />);
  const table = () => container.querySelector("#dash-analysis table") as HTMLElement;
  const labels = () => Array.from(table().querySelectorAll("tbody th")).map(th => th.textContent);
  assert.deepEqual(labels(), ["sept. 2025", "oct. 2025"]);
  assert.match(table().querySelector("tfoot")!.textContent!.replace(/\s/g, " "), /^Total26 h4 h0 h800,00 \$/);

  fireEvent.click(within(table()).getByText("oct. 2025"));
  assert.equal((container.querySelector("#dash-month") as HTMLSelectElement).value, "2025-10");
  fireEvent.click(within(table()).getByText("oct. 2025"));
  assert.equal(labels().length, 2);

  fireEvent.click(within(getByRole("group", { name: "Regrouper par" })).getByText("Département"));
  assert.deepEqual(labels(), ["Sans département", "Arts"]);
});

test("'À traiter' shows pending work, or that there is none", () => {
  reconciliationState.results = [{ status: "valid" }];
  const first = render(<DashboardView />);
  first.getByText("Rien à traiter pour cette période.");
  cleanup();

  setAppState(baseState({ activities: [activity({ state: "brouillon" }), activity({ id: "s", state: "soumise" })] }));
  reconciliationState.results = [{ status: "diff" }];
  const { container, getByText } = render(<DashboardView />);
  getByText("1 soumission en attente du client");
  getByText("1 écart de montant avec le GL");
  assert.equal(container.querySelectorAll(".attention-item").length, 3);
  fireEvent.click(getByText("1 brouillon à compléter"));
  assert.deepEqual(JSON.parse(localStorage.getItem("outil_marie_ui_state")!).activities.filterStatuses, ["brouillon"]);
});

test("a dashboard-only viewer gets plain KPI cards and no links to other views", () => {
  localStorage.setItem("outil_marie_role_override_debug", "dashboard_only");
  setAppState(baseState({ activities: [activity({ state: "brouillon" })] }));
  const { container, queryByText } = render(<DashboardView />);
  assert.equal(container.querySelectorAll(".dash-kpis button").length, 0);
  assert.equal(queryByText("1 brouillon à compléter"), null);
  assert.equal(queryByText("Importer le Grand Livre pour vérifier le rapprochement"), null);
});

test("past confirmed activities are listed to bill, whatever the period and filters", () => {
  setAppState(
    baseState({
      activities: [
        activity({ id: "late", name: "Gala", state: "approuvee", date_start: "2020-02-01", distributions: [{ amount: 250 }] }),
        activity({ id: "billed", name: "Déjà facturée", date_start: "2020-02-01", billed_at: "2020-03-01", distributions: [{ amount: 1 }] })
      ]
    })
  );
  const { container, getByText } = render(<DashboardView />);
  const list = within(container.querySelector("#dash-to-bill") as HTMLElement);
  list.getByText("Gala");
  assert.equal(list.queryByText("Déjà facturée"), null);
  getByText("1 activité passée à facturer");
});

export {};
