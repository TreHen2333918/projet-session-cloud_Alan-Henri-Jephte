import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCalendarIndex,
  roomFilterOptions,
  sanitizeRoomFilter,
  formatTimeRange,
  reservationRoomKey,
  NO_ROOM_KEY
} from "../src/services/calendar-entries.ts";

const act = (overrides: any = {}) => ({ id: "1", name: "Activité", date_start: "2026-09-10", date_end: "2026-09-10", reservations: [], ...overrides });
const names = (index: Map<string, any[]>, date: string) => (index.get(date) || []).map(e => e.act.name);

test("slots place an activity on each booked day, with every room booked that day", () => {
  const index = buildCalendarIndex(
    [
      act({
        reservations: [
          { room_name: "Salle A", slots: [{ date: "2026-09-10", start_time: "18:00", end_time: "22:00" }] },
          { room_name: "Salle B", slots: [{ date: "2026-09-10", start_time: "17:00", end_time: "21:00" }, { date: "2026-09-12", start_time: "", end_time: "" }] }
        ]
      })
    ],
    null
  );
  assert.deepEqual([...index.keys()].sort(), ["2026-09-10", "2026-09-12"]);
  const entry = index.get("2026-09-10")![0];
  assert.deepEqual(
    entry.bookings.map((b: any) => b.key),
    ["Salle A", "Salle B"]
  );
  assert.equal(entry.start, "17:00");
  assert.equal(entry.end, "22:00");
});

test("the room filter keeps only the selected rooms' bookings and days", () => {
  const activities = [
    act({
      id: "1",
      name: "Deux salles",
      reservations: [
        { room_name: "Salle A", slots: [{ date: "2026-09-10", start_time: "18:00", end_time: "22:00" }] },
        { room_name: "Salle B", slots: [{ date: "2026-09-11", start_time: "09:00", end_time: "10:00" }] }
      ]
    }),
    act({ id: "2", name: "Ailleurs", reservations: [{ room_name: "__other__", room_other_details: "Parc", slots: [{ date: "2026-09-10", start_time: "", end_time: "" }] }] }),
    act({ id: "3", name: "Sans salle" })
  ];
  const onlyA = buildCalendarIndex(activities, new Set(["Salle A"]));
  assert.deepEqual(names(onlyA, "2026-09-10"), ["Deux salles"]);
  assert.deepEqual(names(onlyA, "2026-09-11"), []);

  const others = buildCalendarIndex(activities, new Set([NO_ROOM_KEY]));
  assert.deepEqual(names(others, "2026-09-10"), ["Ailleurs", "Sans salle"]);
  assert.equal(others.get("2026-09-10")![0].bookings[0].label, "Parc");
});

test("without dated slots, the activity covers its whole date range (capped) and keeps its hours", () => {
  const index = buildCalendarIndex(
    [act({ date_start: "2026-12-30", date_end: "2027-01-02", start_time: "10:00", end_time: "12:00", reservations: [{ room_name: "Salle A" }] })],
    null
  );
  assert.deepEqual([...index.keys()], ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  assert.equal(index.get("2027-01-01")![0].start, "10:00");

  const runaway = buildCalendarIndex([act({ date_start: "2026-01-01", date_end: "2096-01-01" })], null);
  assert.ok(runaway.size <= 400);
});

test("deleted, unnamed and undated activities are left out; a day is sorted by start time then name", () => {
  const index = buildCalendarIndex(
    [
      act({ id: "1", name: "Zeta", start_time: "", reservations: [] }),
      act({ id: "2", name: "Beta", reservations: [{ room_name: "Salle A", slots: [{ date: "2026-09-10", start_time: "08:00", end_time: "" }] }] }),
      act({ id: "3", name: "Alpha" }),
      act({ id: "4", name: "Supprimée", deleted: true }),
      act({ id: "5", name: "  " }),
      act({ id: "6", name: "Sans date", date_start: "" })
    ],
    null
  );
  assert.deepEqual(names(index, "2026-09-10"), ["Beta", "Alpha", "Zeta"]);
});

test("filter options, saved choices and time labels", () => {
  assert.deepEqual(
    roomFilterOptions(["Salle A"]).map(o => o.key),
    ["Salle A", NO_ROOM_KEY]
  );
  assert.deepEqual(sanitizeRoomFilter(["Salle A", "Ancienne salle", NO_ROOM_KEY, 3], ["Salle A"]), ["Salle A", NO_ROOM_KEY]);
  assert.deepEqual(sanitizeRoomFilter("oops", ["Salle A"]), []);
  assert.equal(formatTimeRange("18:00", "22:00"), "18:00 - 22:00");
  assert.equal(formatTimeRange("18:00", ""), "dès 18:00");
  assert.equal(formatTimeRange("", ""), "");
  assert.equal(reservationRoomKey({ room_name: "" }), NO_ROOM_KEY);
  assert.equal(reservationRoomKey({ room_name: "__other__" }), NO_ROOM_KEY);
});
