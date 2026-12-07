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
  setAppState(baseState());
  reconciliationState.results = [];
  document.body.innerHTML = "";
});

test.afterEach(() => cleanup());

test("renders the headline figures: activities, hours, revenue, reconciliation", () => {
  setAppState(
    baseState({
      activities: [activity({ distributions: [{ amount: 100 }, { amount: 50 }] }), activity({ id: "act-2", name: "", distributions: [{ amount: 999 }] })]
    })
  );

  const { container } = render(<DashboardView />);

  const values = Array.from(container.querySelectorAll(".stat-value")).map(el => el.textContent);
  assert.equal(values[0], "1"); // blank activity excluded
  assert.match(values[2]!, /150,00/); // revenue formatted as currency
});

test("shows the reconciliation rate computed from reconciliationState.results", () => {
  reconciliationState.results = [
    { status: "valid" },
    { status: "valid" },
    { status: "diff" },
    { status: "unentered" } // excluded from the denominator
  ];

  const { container } = render(<DashboardView />);
  const values = Array.from(container.querySelectorAll(".stat-value")).map(el => el.textContent);
  assert.equal(values[3], "67%"); // 2 valid / 3 app-side records, rounded
});

test("renders the horizontal bar breakdowns (month, department, client category, room, account)", () => {
  setAppState(baseState({ activities: [activity({ distributions: [{ account_code: "4100", amount: 10 }] })] }));
  const { container } = render(<DashboardView />);
  assert.equal(container.querySelectorAll("canvas").length, 0);
  assert.deepEqual(
    Array.from(container.querySelectorAll(".dash-breakdown .dash-card-title")).map(el => el.textContent),
    ["Par mois", "Par département", "Par catégorie de client", "Par salle", "Revenus par compte du Grand Livre"]
  );
});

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

function splitRows(container: HTMLElement, titleId: string) {
  const card = container.querySelector(`#${titleId}`)!.closest("section")!;
  return Array.from(card.querySelectorAll(".dash-split-row")).map(row =>
    Array.from(row.querySelectorAll(".dash-split-name, .dash-split-hours, .dash-split-count")).map(el => el.textContent).join(" | ")
  );
}

test("billed and unbilled hours: billed, then the unbilled total and its three parts", () => {
  setAppState(seasonState());
  const { container } = render(<DashboardView />);
  assert.deepEqual(splitRows(container, "dash-billing-title"), [
    "Facturées | 4 h | 1 activité",
    "Non facturées | 2 h | 1 activité",
    "À facturer | 0 h | 0 activité",
    "Non confirmées | 0 h | 0 activité",
    "Sans frais | 2 h | 1 activité"
  ]);
});

test("day or evening: hours split by the evening threshold, which can be changed", () => {
  setAppState(seasonState());
  const { container } = render(<DashboardView />);
  assert.deepEqual(splitRows(container, "dash-moment-title"), ["Jour | 2 h | 1 activité", "Soir | 4 h | 1 activité"]);

  fireEvent.change(container.querySelector("#dash-evening")!, { target: { value: "19:00" } });
  assert.deepEqual(splitRows(container, "dash-moment-title"), ["Jour | 2,5 h | 2 activités", "Soir | 3,5 h | 1 activité"]);
  fireEvent.change(container.querySelector("#dash-evening")!, { target: { value: "17:00" } });
});

test("the department filter scopes every figure and can be reset", () => {
  setAppState(seasonState());
  const { container, getByText } = render(<DashboardView />);
  fireEvent.change(container.querySelector("#dash-department")!, { target: { value: "Arts" } });
  const values = Array.from(container.querySelectorAll(".stat-value")).map(el => el.textContent);
  assert.equal(values[0], "1");
  assert.equal(values[1], "2 h");
  assert.match(container.querySelector(".dash-scope")!.textContent!, /1 activité correspondant aux filtres/);

  fireEvent.click(getByText("Réinitialiser les filtres"));
  assert.equal(container.querySelector(".stat-value")!.textContent, "2");
});

test("one month: only that month's activities, and no month breakdown", () => {
  setAppState(seasonState());
  const { container } = render(<DashboardView />);
  fireEvent.click(Array.from(container.querySelectorAll(".dash-segment")).find(b => b.textContent === "Un mois")!);
  fireEvent.change(container.querySelector("#dash-month")!, { target: { value: "2025-10" } });
  assert.equal(container.querySelector(".stat-value")!.textContent, "1");
  assert.match(container.querySelector(".dash-scope")!.textContent!, /^Octobre 2025/);
  assert.equal(
    Array.from(container.querySelectorAll(".dash-breakdown .dash-card-title")).some(el => el.textContent === "Par mois"),
    false
  );
  fireEvent.click(Array.from(container.querySelectorAll(".dash-segment")).find(b => b.textContent === "Trimestres choisis")!);
});

test("breakdowns follow the chosen measure and offer a table with all three measures", () => {
  setAppState(seasonState());
  const { container } = render(<DashboardView />);
  const roomCard = container.querySelector("#dash-by-room-title")!.closest("section")!;
  const bars = () =>
    Array.from(roomCard.querySelectorAll(".dash-bar-row")).map(r =>
      `${r.querySelector(".dash-bar-label")!.textContent} ${r.querySelector(".dash-bar-value")!.textContent}`.replace(/\s/g, " ")
    );
  assert.deepEqual(bars(), ["Salle A 4 h", "Salle B 2 h"]);

  fireEvent.click(Array.from(container.querySelectorAll(".dash-segment")).find(b => b.textContent === "Revenus")!);
  assert.deepEqual(bars(), ["Salle A 800 $"], "rooms with no revenue are left out of the revenue bars");

  fireEvent.click(roomCard.querySelector(".dash-view-toggle")!);
  const headers = Array.from(roomCard.querySelectorAll("thead th")).map(th => th.textContent);
  assert.deepEqual(headers, ["Salle", "Heures", "Activités", "Revenus"]);
  fireEvent.click(Array.from(container.querySelectorAll(".dash-segment")).find(b => b.textContent === "Heures")!);
});

test("no matching activity: an empty state with a reset", () => {
  setAppState(seasonState());
  const { container, getByText } = render(<DashboardView />);
  fireEvent.change(container.querySelector("#dash-room")!, { target: { value: "__no_room__" } });
  getByText("Aucune activité ne correspond à cette période et à ces filtres.");
  assert.equal(container.querySelectorAll(".dash-breakdown").length, 0);
  fireEvent.click(container.querySelector(".dash-empty-state button")!);
  assert.equal(container.querySelectorAll(".dash-breakdown").length, 5);
});

test("clicking a bar filters on it, clicking again removes the filter", () => {
  setAppState(seasonState());
  const { container } = render(<DashboardView />);
  const row = () =>
    Array.from(container.querySelector("#dash-by-department-title")!.closest("section")!.querySelectorAll(".dash-bar-row")).find(r => /Arts/.test(r.textContent!))!;
  fireEvent.click(row());
  assert.equal((container.querySelector("#dash-department") as HTMLSelectElement).value, "Arts");
  assert.equal(container.querySelector(".stat-value")!.textContent, "1");
  fireEvent.keyDown(row(), { key: "Enter" });
  assert.equal(container.querySelector(".stat-value")!.textContent, "2");
});

test("revenue per month is compared with the previous year, and a month filters the dashboard", () => {
  const state = seasonState();
  state.activities.push(activity({ id: "old", name: "Concert 2024", date_start: "2024-09-10", billed_at: "2024-09-20", distributions: [{ amount: 500 }] }));
  setAppState(state);
  const { container } = render(<DashboardView />);
  const september = () =>
    Array.from(container.querySelectorAll(".dash-compare-row")).find(r => /Septembre 2025/.test(r.textContent!))!;
  assert.match(september().textContent!.replace(/\s/g, " "), /800 \$.*an dernier 500 \$/);
  fireEvent.click(september());
  assert.match(container.querySelector(".dash-scope")!.textContent!, /^Septembre 2025/);
  fireEvent.click(september());
  assert.match(container.querySelector(".dash-scope")!.textContent!, /^Année 2025-2026/);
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
