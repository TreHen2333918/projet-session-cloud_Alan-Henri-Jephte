import test from "node:test";
import assert from "node:assert/strict";

import {
  splitSlotHours,
  activityMoment,
  clientCategory,
  monthsOfPeriod,
  previousFiscalYear,
  filterActivities,
  computeKpis,
  computeMonthlyRevenue,
  computeRoomOccupancy,
  computeBreakdown,
  computeStaffHoursByJob,
  listToBill,
  EMPTY_FILTERS,
  type Valuation
} from "../src/dashboard-analytics.ts";

const YEAR = "2026-2027";
const ALL = [1, 2, 3, 4];
// Subtotal and room value stand-ins: each test activity carries its own numbers.
const val: Valuation = { subtotal: (a: any) => a._subtotal || 0, roomValue: (a: any) => a._roomValue || 0 };

function act(overrides: any = {}) {
  return {
    id: "a1",
    name: "Activité",
    date_start: "2026-09-10",
    date_end: "2026-09-10",
    client_type: "externe",
    department: "CLIENT EXTERNE",
    state: "planifiee",
    distributions: [],
    reservations: [{ room_name: "Salle A", tariff_description: "Externe", slots: [{ date: "2026-09-10", start_time: "09:00", end_time: "12:00" }], staff: [] }],
    ...overrides
  };
}

test("splits slot hours at 17:00, including slots that cross it or end after midnight", () => {
  assert.deepEqual(splitSlotHours("09:00", "12:00"), { day: 3, evening: 0 });
  assert.deepEqual(splitSlotHours("15:00", "19:30"), { day: 2, evening: 2.5 });
  assert.deepEqual(splitSlotHours("19:00", "01:00"), { day: 0, evening: 6 });
  assert.deepEqual(splitSlotHours("", "12:00"), { day: 0, evening: 0 });
});

test("an activity is 'soir' when most of its hours are in the evening", () => {
  const evening = act({ reservations: [{ room_name: "S", slots: [{ start_time: "16:00", end_time: "22:00" }] }] });
  assert.equal(activityMoment(evening), "soir");
  assert.equal(activityMoment(act()), "jour");
});

test("client category comes from the pricing grid's client type, else interne/externe", () => {
  assert.equal(clientCategory(act({ reservations: [{ tariff_description: "OBNL" }] })), "OBNL");
  assert.equal(clientCategory(act({ reservations: [], client_type: "interne" })), "Interne");
});

test("lists the months of the selected quarters in fiscal order", () => {
  assert.deepEqual(
    monthsOfPeriod(YEAR, [2, 3]).map(m => m.key),
    ["2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03"]
  );
  assert.equal(monthsOfPeriod(YEAR, ALL)[0].label, "juil. 2026");
  assert.equal(previousFiscalYear(YEAR), "2025-2026");
});

test("filters by month, client type, department and moment, and skips blank or deleted activities", () => {
  const acts = [
    act({ id: "sept" }),
    act({ id: "oct", date_start: "2026-10-05" }),
    act({ id: "interne", client_type: "interne", department: "COMMUNICATION" }),
    act({ id: "soir", reservations: [{ room_name: "S", slots: [{ start_time: "18:00", end_time: "22:00" }] }] }),
    act({ id: "blank", name: "  " }),
    act({ id: "deleted", deleted: true }),
    act({ id: "other-year", date_start: "2025-09-10" })
  ];
  const ids = (f: any) => filterActivities(acts, YEAR, ALL, { ...EMPTY_FILTERS, ...f }).map(a => a.id);
  assert.deepEqual(ids({}), ["sept", "oct", "interne", "soir"]);
  assert.deepEqual(ids({ month: "2026-10" }), ["oct"]);
  assert.deepEqual(ids({ clientType: "interne" }), ["interne"]);
  assert.deepEqual(ids({ department: "COMMUNICATION" }), ["interne"]);
  assert.deepEqual(ids({ moment: "soir" }), ["soir"]);
});

test("KPIs split money by state, use GL distributions once billed, and count room hours", () => {
  const acts = [
    act({ state: "facturee", distributions: [{ amount: 300 }, { amount: 200 }], _subtotal: 999 }),
    act({ state: "terminee", distributions: [], _subtotal: 100 }), // billed without distributions: subtotal
    act({ state: "planifiee", _subtotal: 250 }),
    act({ state: "soumise", _subtotal: 80 }),
    act({ state: "brouillon", _subtotal: 5000 }), // a draft is not money yet
    act({
      client_type: "interne",
      state: "planifiee",
      _subtotal: 0,
      _roomValue: 175,
      reservations: [{ room_name: "S", slots: [{ start_time: "18:00", end_time: "21:00" }] }]
    })
  ];
  const k = computeKpis(acts, val);
  assert.equal(k.billed, 600);
  assert.equal(k.confirmed, 250);
  assert.equal(k.pending, 80);
  assert.equal(k.internalRoomValue, 175);
  assert.equal(k.roomHours, 18); // five 3 h morning slots + one 3 h evening slot
  assert.equal(k.eveningHours, 3);
  assert.equal(k.eveningShare, 17);
});

test("monthly revenue stacks billed/confirmed/pending and lines up last year's same months", () => {
  const acts = [
    act({ date_start: "2026-07-15", state: "facturee", distributions: [{ amount: 100 }] }),
    act({ date_start: "2026-07-20", state: "approuvee", _subtotal: 40 }),
    act({ date_start: "2026-08-02", state: "soumise", _subtotal: 30 })
  ];
  const previous = [act({ date_start: "2025-07-03", state: "terminee", distributions: [{ amount: 70 }] }), act({ date_start: "2025-08-03", state: "soumise", _subtotal: 99 })];
  const m = computeMonthlyRevenue(acts, previous, YEAR, [1], val);
  assert.deepEqual(m.months.map(x => x.key), ["2026-07", "2026-08", "2026-09"]);
  assert.deepEqual(m.billed, [100, 0, 0]);
  assert.deepEqual(m.confirmed, [40, 0, 0]);
  assert.deepEqual(m.pending, [0, 30, 0]);
  assert.deepEqual(m.previousYear, [70, 0, 0]); // a pending submission last year isn't counted
});

test("room occupancy adds every slot of every reservation per room, busiest first", () => {
  const acts = [
    act({ reservations: [{ room_name: "A", slots: [{ start_time: "09:00", end_time: "11:00" }] }] }),
    act({
      reservations: [
        { room_name: "B", slots: [{ start_time: "18:00", end_time: "22:00" }, { start_time: "18:00", end_time: "22:00" }] },
        { room_name: "__other__", room_other_details: "Gymnase extérieur", slots: [{ start_time: "10:00", end_time: "11:00" }] }
      ]
    })
  ];
  assert.deepEqual(computeRoomOccupancy(acts), [
    { room: "B", day: 0, evening: 8, total: 8 },
    { room: "A", day: 2, evening: 0, total: 2 },
    { room: "Gymnase extérieur", day: 1, evening: 0, total: 1 }
  ]);
});

test("the cross table groups by department with a total row", () => {
  const acts = [
    act({ department: "COMMUNICATION", client_type: "interne", state: "facturee", distributions: [{ amount: 50 }], _roomValue: 100 }),
    act({ department: "COMMUNICATION", client_type: "interne", state: "planifiee", _subtotal: 20, _roomValue: 100 }),
    act({ department: "CLIENT EXTERNE", state: "facturee", distributions: [{ amount: 500 }] })
  ];
  const { rows, total } = computeBreakdown(acts, "department", val);
  assert.deepEqual(rows.map(r => [r.label, r.count, r.billed, r.confirmed, r.internalValue]), [
    ["CLIENT EXTERNE", 1, 500, 0, 0],
    ["COMMUNICATION", 2, 50, 20, 200]
  ]);
  assert.equal(total.count, 3);
  assert.equal(total.billed, 550);
  assert.equal(total.roomHours, 9);
});

test("the cross table by month is chronological", () => {
  const acts = [act({ date_start: "2026-10-01" }), act({ date_start: "2026-08-01" })];
  assert.deepEqual(computeBreakdown(acts, "month", val).rows.map(r => r.label), ["août 2026", "oct. 2026"]);
});

test("staff hours are split by whether the activity was billed", () => {
  const staff = (hours: number, count = 1, overtime = 0) => [{ room_name: "S", slots: [], staff: [{ salary_id: "tech", hours, count, overtime_hours: overtime }] }];
  const acts = [act({ state: "facturee", reservations: staff(4, 2) }), act({ state: "planifiee", reservations: staff(3, 1, 1) })];
  assert.deepEqual(computeStaffHoursByJob(acts, [{ id: "tech", job: "Technicien" }]), [
    { jobId: "tech", job: "Technicien", billed: 8, unbilled: 4, total: 12 }
  ]);
});

test("'à facturer' lists past approved/planned activities from any period, oldest first", () => {
  const acts = [
    act({ id: "recent", date_end: "2026-11-20", state: "planifiee", _subtotal: 120 }),
    act({ id: "old", date_start: "2025-03-01", date_end: "2025-03-02", state: "approuvee", _subtotal: 80, activity_manager: { company_name: "Club" } }),
    act({ id: "future", date_end: "2026-12-15", state: "planifiee" }),
    act({ id: "billed", date_end: "2026-10-01", state: "facturee" }),
    act({ id: "today", date_end: "2026-11-30", state: "planifiee" })
  ];
  const rows = listToBill(acts, "2026-11-30", val);
  assert.deepEqual(rows.map(r => r.id), ["old", "recent"]);
  assert.equal(rows[0].client, "Club");
  assert.equal(rows[1].amount, 120);
  assert.equal(rows[1].daysSince, 10);
});
