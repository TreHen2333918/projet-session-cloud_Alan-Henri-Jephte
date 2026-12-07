import test from "node:test";
import assert from "node:assert/strict";
import {
  activitySegments,
  slotMoment,
  normalizeTime,
  billingStatus,
  clientCategory,
  departmentKey,
  isInPeriod,
  periodMonths,
  computeDashboardSummary,
  analyzeActivities,
  roomOccupancy,
  staffHoursByJob,
  listToBill,
  billedStaffHours,
  previousYearPeriod,
  compareMonths,
  rankRows,
  NO_ROOM_KEY,
  NO_DEPARTMENT_KEY,
  NO_CATEGORY_KEY,
  type DashboardFilters
} from "../src/services/dashboard-insights.ts";

const ROOMS = [
  {
    name: "Salle A",
    pricing_grids: [
      { id: "g-old", client_types: [{ id: "ct-int", name: "Interne" }] },
      { id: "g-new", client_types: [{ id: "ct-obnl", name: "OBNL" }, { id: "ct-ext", name: "Externe" }] }
    ]
  },
  { name: "Salle B", pricing_grids: [] }
];

function filters(overrides: Partial<DashboardFilters> = {}): DashboardFilters {
  return {
    period: { mode: "quarters", fiscalYear: "2026-2027", quarters: [1, 2, 3, 4] },
    moment: "all",
    eveningStart: "17:00",
    department: "",
    category: "",
    room: "",
    ...overrides
  };
}

const slot = (date: string, start_time: string, end_time: string) => ({ date, start_time, end_time });

function activity(overrides: Record<string, unknown> = {}) {
  return {
    id: "2627-001",
    name: "Activité",
    date_start: "2026-09-10",
    date_end: "2026-09-10",
    state: "approuvee",
    client_type: "externe",
    department: "",
    distributions: [] as any[],
    reservations: [] as any[],
    ...overrides
  };
}

test("normalizeTime pads hours and rejects non-times", () => {
  assert.equal(normalizeTime("9:30"), "09:30");
  assert.equal(normalizeTime("18:00"), "18:00");
  assert.equal(normalizeTime(""), "");
  assert.equal(normalizeTime(undefined), "");
});

test("slotMoment: a slot starting at or after the threshold is an evening slot", () => {
  assert.equal(slotMoment("16:59", "17:00"), "day");
  assert.equal(slotMoment("17:00", "17:00"), "evening");
  assert.equal(slotMoment("19:30", "18:00"), "evening");
  assert.equal(slotMoment("", "17:00"), null);
});

test("activitySegments: one segment per booked slot, room by room, with hours and moment", () => {
  const segments = activitySegments(
    activity({
      reservations: [
        { room_name: "Salle A", slots: [slot("2026-09-10", "09:00", "12:00"), slot("2026-09-10", "18:00", "22:30")] },
        { room_name: "__other__", room_other_details: "Parc", slots: [slot("2026-09-11", "", "")] }
      ]
    })
  );
  assert.deepEqual(
    segments.map(s => [s.roomKey, s.roomLabel, s.date, s.hours, s.moment]),
    [
      ["Salle A", "Salle A", "2026-09-10", 3, "day"],
      ["Salle A", "Salle A", "2026-09-10", 4.5, "evening"],
      [NO_ROOM_KEY, "Parc", "2026-09-11", 0, null]
    ]
  );
});

test("activitySegments: without dated slots, every day of the activity for each booked room", () => {
  const segments = activitySegments(
    activity({
      date_start: "2026-09-10",
      date_end: "2026-09-11",
      start_time: "19:00",
      end_time: "21:00",
      reservations: [{ room_name: "Salle A" }, { room_name: "Salle B" }]
    })
  );
  assert.deepEqual(
    segments.map(s => `${s.date} ${s.roomKey} ${s.hours} ${s.moment}`),
    ["2026-09-10 Salle A 2 evening", "2026-09-10 Salle B 2 evening", "2026-09-11 Salle A 2 evening", "2026-09-11 Salle B 2 evening"]
  );
  assert.deepEqual(
    activitySegments(activity({ reservations: [] })).map(s => s.roomKey),
    [NO_ROOM_KEY]
  );
});

test("billingStatus: billed, to bill (confirmed), unconfirmed quote, or free", () => {
  const paid = [{ amount: 100 }];
  assert.equal(billingStatus(activity({ billed_at: "2026-09-20", distributions: paid })), "billed");
  assert.equal(billingStatus(activity({ state: "facturee" })), "billed");
  assert.equal(billingStatus(activity({ state: "planifiee", distributions: paid })), "to_bill");
  assert.equal(billingStatus(activity({ state: "terminee", distributions: paid })), "to_bill");
  assert.equal(billingStatus(activity({ state: "soumise", distributions: paid })), "unconfirmed");
  assert.equal(billingStatus(activity({ state: "brouillon", distributions: paid })), "unconfirmed");
  assert.equal(billingStatus(activity({ state: "terminee", distributions: [] })), "free");
});

test("clientCategory: the pricing-grid client type of the first priced booking, else the client type", () => {
  const priced = (tariff_id: string, tariff_description = "") => activity({ reservations: [{ room_name: "Salle A", tariff_id, tariff_description }] });
  assert.equal(clientCategory(priced("p1::ct-obnl"), ROOMS), "OBNL");
  assert.equal(clientCategory(priced("p1::ct-int"), ROOMS), "Interne", "older grid versions still name their client types");
  assert.equal(clientCategory(priced("p1::ct-gone", "Soirée - Partenaire"), ROOMS), "Partenaire", "deleted client type: saved description");
  assert.equal(clientCategory(priced("__custom__", "Prix spécial"), ROOMS), "Externe", "custom tariff: falls back to the client type");
  assert.equal(clientCategory(activity({ client_type: "interne" }), ROOMS), "Interne");
  assert.equal(clientCategory(activity({ client_type: "" }), ROOMS), NO_CATEGORY_KEY);
});

test("departmentKey trims and groups the empty department", () => {
  assert.equal(departmentKey(activity({ department: " Arts " })), "Arts");
  assert.equal(departmentKey(activity({ department: "" })), NO_DEPARTMENT_KEY);
});

test("isInPeriod: fiscal quarters, one month, or an open or closed date range", () => {
  const quarters = { mode: "quarters" as const, fiscalYear: "2026-2027", quarters: [2, 3] };
  assert.equal(isInPeriod("2026-10-01", quarters), true);
  assert.equal(isInPeriod("2027-03-31", quarters), true);
  assert.equal(isInPeriod("2026-09-30", quarters), false);
  assert.equal(isInPeriod("2027-10-01", quarters), false, "same quarter, other fiscal year");
  assert.equal(isInPeriod("2026-12-05", { mode: "month", month: "2026-12" }), true);
  assert.equal(isInPeriod("2026-11-30", { mode: "month", month: "2026-12" }), false);
  assert.equal(isInPeriod("2026-12-05", { mode: "range", from: "2026-12-01", to: "2026-12-05" }), true);
  assert.equal(isInPeriod("2026-12-06", { mode: "range", from: "2026-12-01", to: "2026-12-05" }), false);
  assert.equal(isInPeriod("2020-01-01", { mode: "range", from: "", to: "" }), true);
  assert.equal(isInPeriod("", { mode: "range", from: "", to: "" }), false);
});

test("periodMonths lists the months a period covers, in order", () => {
  assert.deepEqual(periodMonths({ mode: "quarters", fiscalYear: "2026-2027", quarters: [3, 2] }), [
    "2026-10",
    "2026-11",
    "2026-12",
    "2027-01",
    "2027-02",
    "2027-03"
  ]);
  assert.deepEqual(periodMonths({ mode: "month", month: "2026-12" }), ["2026-12"]);
  assert.deepEqual(periodMonths({ mode: "range", from: "2026-11-15", to: "2027-01-02" }), ["2026-11", "2026-12", "2027-01"]);
  assert.deepEqual(periodMonths({ mode: "range", from: "", to: "2027-01-02" }), []);
});

// A small season: an evening concert billed, a day-and-evening show to bill, an internal free
// meeting, an unconfirmed quote, plus records the dashboard must ignore.
function season() {
  return [
    activity({
      id: "concert",
      name: "Concert",
      date_start: "2026-09-12",
      billed_at: "2026-09-20",
      department: "",
      reservations: [{ room_name: "Salle A", tariff_id: "p::ct-ext", slots: [slot("2026-09-12", "19:00", "23:00")] }],
      distributions: [{ account_code: "4100", amount: 800 }],
      bar_revenue_lines: [{ account_code: "4200", amount: 150 }]
    }),
    activity({
      id: "spectacle",
      name: "Spectacle",
      date_start: "2026-10-03",
      state: "planifiee",
      reservations: [
        { room_name: "Salle A", tariff_id: "p::ct-obnl", slots: [slot("2026-10-03", "13:00", "16:00")] },
        { room_name: "Salle B", slots: [slot("2026-10-03", "19:00", "22:00")] }
      ],
      distributions: [{ account_code: "4100", amount: 600 }]
    }),
    activity({
      id: "reunion",
      name: "Réunion",
      date_start: "2026-10-15",
      state: "terminee",
      client_type: "interne",
      department: "Arts",
      reservations: [{ room_name: "Salle B", slots: [slot("2026-10-15", "09:00", "11:00")] }],
      distributions: []
    }),
    activity({
      id: "soumission",
      name: "Soumission",
      date_start: "2026-10-20",
      state: "soumise",
      department: "Arts",
      reservations: [{ room_name: "Salle B", slots: [slot("2026-10-20", "", "")] }],
      distributions: [{ account_code: "4300", amount: 50 }]
    }),
    activity({ id: "deleted", name: "Supprimée", deleted: true, distributions: [{ amount: 999 }] }),
    activity({ id: "blank", name: "  ", distributions: [{ amount: 999 }] }),
    activity({ id: "other-year", name: "Autre année", date_start: "2025-09-12", distributions: [{ amount: 999 }] })
  ];
}

test("computeDashboardSummary: totals, billing split and day/evening split", () => {
  const summary = computeDashboardSummary({ activities: season(), rooms: ROOMS, filters: filters(), roomValue: () => 300 });
  assert.deepEqual(
    summary.activities.map(f => f.act.id),
    ["concert", "spectacle", "reunion", "soumission"]
  );
  assert.deepEqual(summary.totals, { activities: 4, hours: 12, revenue: 1450, internalFreeValue: 300 });
  assert.deepEqual(summary.billing.billed, { hours: 4, activities: 1, revenue: 800 });
  assert.deepEqual(summary.billing.to_bill, { hours: 6, activities: 1, revenue: 600 });
  assert.deepEqual(summary.billing.unconfirmed, { hours: 0, activities: 1, revenue: 50 });
  assert.deepEqual(summary.billing.free, { hours: 2, activities: 1, revenue: 0 });

  // Spectacle: 3 h of day and 3 h of evening, its revenue split in half.
  assert.deepEqual(summary.moments.day, { hours: 5, activities: 2, revenue: 300 });
  assert.deepEqual(summary.moments.evening, { hours: 7, activities: 2, revenue: 1100 });
  assert.equal(summary.moments.both, 1);
  assert.equal(summary.moments.untimed, 1);
});

test("computeDashboardSummary: breakdowns by month, department, category, room and account", () => {
  const summary = computeDashboardSummary({
    activities: season(),
    rooms: ROOMS,
    filters: filters({ period: { mode: "quarters", fiscalYear: "2026-2027", quarters: [1, 2] } })
  });
  assert.deepEqual(
    summary.byMonth.map(r => `${r.key}:${r.activities}:${r.hours}`),
    ["2026-07:0:0", "2026-08:0:0", "2026-09:1:4", "2026-10:3:8", "2026-11:0:0", "2026-12:0:0"]
  );
  assert.deepEqual(Object.fromEntries(summary.byDepartment.map(r => [r.key, r.activities])), { [NO_DEPARTMENT_KEY]: 2, Arts: 2 });
  assert.deepEqual(
    rankRows(summary.byCategory, "revenue").map(r => `${r.key}:${r.revenue}`),
    ["Externe:850", "OBNL:600", "Interne:0"]
  );
  // Spectacle's revenue split by the hours of each room (3 h + 3 h).
  assert.deepEqual(
    rankRows(summary.byRoom, "hours").map(r => `${r.key}:${r.hours}:${r.activities}:${r.revenue}`),
    ["Salle A:7:2:1100", "Salle B:5:3:350"]
  );
  assert.deepEqual(summary.byAccount, [
    { key: "4100", revenue: 1400 },
    { key: "4200", revenue: 150 },
    { key: "4300", revenue: 50 }
  ]);
});

test("computeDashboardSummary: a room filter keeps that room's hours and its share of the revenue", () => {
  const summary = computeDashboardSummary({ activities: season(), rooms: ROOMS, filters: filters({ room: "Salle B" }) });
  assert.deepEqual(
    summary.activities.map(f => [f.act.id, f.hours, f.revenue]),
    [
      ["spectacle", 3, 300],
      ["reunion", 2, 0],
      ["soumission", 0, 50]
    ]
  );
  assert.equal(summary.totals.hours, 5);
  assert.deepEqual(summary.byAccount, [
    { key: "4100", revenue: 300 },
    { key: "4300", revenue: 50 }
  ]);
});

test("computeDashboardSummary: the moment filter keeps the evening slots only", () => {
  const summary = computeDashboardSummary({ activities: season(), rooms: ROOMS, filters: filters({ moment: "evening" }) });
  assert.deepEqual(
    summary.activities.map(f => [f.act.id, f.hours]),
    [
      ["concert", 4],
      ["spectacle", 3]
    ]
  );
  assert.equal(summary.moments.day.hours, 0);
  assert.equal(summary.moments.evening.hours, 7);
  assert.equal(summary.totals.revenue, 1100);
});

test("computeDashboardSummary: department, category and month filters", () => {
  const byDepartment = computeDashboardSummary({ activities: season(), rooms: ROOMS, filters: filters({ department: "Arts" }) });
  assert.deepEqual(
    byDepartment.activities.map(f => f.act.id),
    ["reunion", "soumission"]
  );
  const noDepartment = computeDashboardSummary({ activities: season(), rooms: ROOMS, filters: filters({ department: NO_DEPARTMENT_KEY }) });
  assert.deepEqual(
    noDepartment.activities.map(f => f.act.id),
    ["concert", "spectacle"]
  );
  const obnl = computeDashboardSummary({ activities: season(), rooms: ROOMS, filters: filters({ category: "OBNL" }) });
  assert.deepEqual(
    obnl.activities.map(f => f.act.id),
    ["spectacle"]
  );
  const october = computeDashboardSummary({ activities: season(), rooms: ROOMS, filters: filters({ period: { mode: "month", month: "2026-10" } }) });
  assert.equal(october.totals.activities, 3);
  assert.deepEqual(
    october.byMonth.map(r => r.key),
    ["2026-10"]
  );
});

test("computeDashboardSummary: the internal free value only counts internal clients", () => {
  const summary = computeDashboardSummary({ activities: season(), rooms: ROOMS, filters: filters(), roomValue: act => (act.id === "concert" ? 1000 : 300) });
  assert.equal(summary.totals.internalFreeValue, 300);
});

test("activitySegments: a slot spanning the evening threshold is split into day and evening hours", () => {
  const split = (start: string, end: string) =>
    activitySegments(activity({ reservations: [{ room_name: "Salle A", slots: [slot("2026-09-10", start, end)] }] })).map(s => [s.start, s.end, s.hours, s.moment]);
  assert.deepEqual(split("15:00", "22:00"), [
    ["15:00", "22:00", 2, "day"],
    ["15:00", "22:00", 5, "evening"]
  ]);
  assert.deepEqual(split("16:00", "02:00"), [
    ["16:00", "02:00", 1, "day"],
    ["16:00", "02:00", 9, "evening"]
  ]);
  assert.deepEqual(split("09:00", "17:00"), [["09:00", "17:00", 8, "day"]]);
});

test("the revenue can be injected, and decides the billing status", () => {
  const summary = computeDashboardSummary({ activities: [activity()], rooms: ROOMS, filters: filters(), revenue: () => 120 });
  assert.equal(summary.totals.revenue, 120);
  assert.equal(summary.billing.to_bill.activities, 1);
});

test("previousYearPeriod shifts quarters, months and dates by one year", () => {
  assert.deepEqual(previousYearPeriod({ mode: "quarters", fiscalYear: "2026-2027", quarters: [1] }), { mode: "quarters", fiscalYear: "2025-2026", quarters: [1] });
  assert.deepEqual(previousYearPeriod({ mode: "month", month: "2027-01" }), { mode: "month", month: "2026-01" });
  assert.deepEqual(previousYearPeriod({ mode: "range", from: "2026-11-15", to: "" }), { mode: "range", from: "2025-11-15", to: "" });
});

test("compareMonths: revenue by billing status beside the previous year's confirmed revenue", () => {
  const acts = season();
  const current = computeDashboardSummary({ activities: acts, rooms: ROOMS, filters: filters() });
  const previous = computeDashboardSummary({ activities: acts, rooms: ROOMS, filters: filters({ period: previousYearPeriod(filters().period) }) });
  const rows = compareMonths(current, previous);
  assert.equal(rows.length, 12);
  assert.deepEqual(rows[2], { key: "2026-09", billed: 800, toBill: 0, unconfirmed: 0, total: 800, previous: 999 });
  assert.deepEqual(rows[3], { key: "2026-10", billed: 0, toBill: 600, unconfirmed: 50, total: 650, previous: 0 });
});

test("listToBill: past, confirmed, unbilled activities, oldest first", () => {
  const spectacle = listToBill([activity({ id: "s", date_end: "2026-10-03", distributions: [{ amount: 600 }] })], "2026-10-13");
  assert.deepEqual(spectacle.map(r => [r.id, r.amount, r.daysSince]), [["s", 600, 10]]);
  assert.deepEqual(listToBill([activity({ date_end: "2026-10-13", distributions: [{ amount: 600 }] })], "2026-10-13"), []);
});

test("billedStaffHours: hours of billed activities of the year, per job", () => {
  const staff = [{ staff: [{ salary_id: "tech", hours: 4, overtime_hours: 1, count: 2 }] }];
  const hours = billedStaffHours([activity({ billed_at: "2026-09-20", reservations: staff }), activity({ reservations: staff })], "2026-2027");
  assert.deepEqual([...hours], [["tech", 10]]);
});

test("roomOccupancy, staffHoursByJob and analyzeActivities regroup the filtered figures", () => {
  const staff = (hours: number) => [{ salary_id: "tech", hours, count: 2 }];
  const acts = [
    activity({ id: "a", state: "facturee", department: "Arts", distributions: [{ amount: 300 }], reservations: [{ room_name: "Salle A", slots: [slot("2026-09-10", "15:00", "20:00")], staff: staff(3) }] }),
    activity({ id: "b", date_start: "2026-10-02", distributions: [{ amount: 100 }], reservations: [{ room_name: "Salle B", slots: [slot("2026-10-02", "09:00", "10:00")], staff: staff(1) }] }),
    activity({ id: "c", state: "brouillon", date_start: "2026-10-03", distributions: [{ amount: 50 }] })
  ];
  const { activities } = computeDashboardSummary({ activities: acts, rooms: ROOMS, filters: filters() });
  assert.deepEqual(roomOccupancy(activities), [
    { key: "Salle A", day: 2, evening: 3 },
    { key: "Salle B", day: 1, evening: 0 }
  ]);
  assert.deepEqual(staffHoursByJob(activities), [{ jobId: "tech", billed: 6, unbilled: 2 }]);

  const byMonth = analyzeActivities(activities, "month");
  assert.deepEqual(byMonth.rows, [
    { key: "2026-09", activities: 1, hours: 5, eveningHours: 3, staffHours: 6, billed: 300, confirmed: 0, internalValue: 0 },
    { key: "2026-10", activities: 2, hours: 1, eveningHours: 0, staffHours: 2, billed: 0, confirmed: 100, internalValue: 0 }
  ]);
  assert.deepEqual(byMonth.total, { key: "total", activities: 3, hours: 6, eveningHours: 3, staffHours: 8, billed: 300, confirmed: 100, internalValue: 0 });
  assert.deepEqual(analyzeActivities(activities, "department").rows.map(r => r.key), ["Arts", NO_DEPARTMENT_KEY]);

  // A room or moment filter keeps the matching share of the staff hours and revenue.
  const evening = computeDashboardSummary({ activities: acts, rooms: ROOMS, filters: filters({ moment: "evening" }) }).activities;
  assert.deepEqual(staffHoursByJob(evening), [{ jobId: "tech", billed: 3.6, unbilled: 0 }]);
  assert.equal(analyzeActivities(evening, "month").total.billed, 180);
});
