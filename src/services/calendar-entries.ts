/**
 * calendar-entries.ts - What the activities calendar shows on each day, with the room filter.
 *
 * An activity is placed on the days its rooms are actually booked (the dates of its reservation
 * slots), with the room and hours of each booking: filtering on a room then shows exactly when
 * that room is occupied. Activities without dated slots (older records, or entered without a
 * schedule) keep the previous behaviour: every day from date_start to date_end.
 *
 * Pure (no DOM, no appState) so it can be unit-tested; the room colours and labels are passed in.
 */

/** Filter key for bookings outside the configured rooms ("Autre" lieu) or with no room at all. */
export const NO_ROOM_KEY = "__no_room__";
const OTHER_ROOM_VALUE = "__other__"; // same value as utils/activity-helpers.ts
const MAX_FALLBACK_DAYS = 400; // guards against a mistyped year turning one record into thousands of days

export interface CalendarBooking {
  /** Room filter key: the configured room's name, or NO_ROOM_KEY. */
  key: string;
  /** Display label (room name, or the free-text "other place" details). */
  label: string;
  start: string;
  end: string;
}

export interface CalendarEntry {
  act: any;
  date: string;
  /** Bookings of this activity on this date that pass the filter (several rooms possible). */
  bookings: CalendarBooking[];
  /** Earliest start time of the day ("" when unknown), used for sorting and display. */
  start: string;
  end: string;
}

function isDateStr(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function reservationRoomKey(reservation: any): string {
  const name = reservation?.room_name;
  return !name || name === OTHER_ROOM_VALUE ? NO_ROOM_KEY : String(name);
}

/** Display label of a booking's place: the room's name, or the free-text "other place" details. */
export function reservationRoomLabel(reservation: any): string {
  if (!reservation) return "";
  if (reservation.room_name === OTHER_ROOM_VALUE) return reservation.room_other_details || "Autre";
  return reservation.room_name || "";
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(y, m - 1, d + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function earliest(times: string[]): string {
  return times.filter(Boolean).sort()[0] || "";
}

function latest(times: string[]): string {
  const sorted = times.filter(Boolean).sort();
  return sorted[sorted.length - 1] || "";
}

/**
 * Day -> entries, for every activity that passes the room filter. `roomFilter` is the set of
 * selected room keys, or null/empty for "all rooms".
 */
export function buildCalendarIndex(activities: any[], roomFilter: ReadonlySet<string> | null): Map<string, CalendarEntry[]> {
  const filter = roomFilter && roomFilter.size > 0 ? roomFilter : null;
  const index = new Map<string, CalendarEntry[]>();
  const push = (entry: CalendarEntry) => {
    const list = index.get(entry.date);
    if (list) list.push(entry);
    else index.set(entry.date, [entry]);
  };

  (activities || []).forEach(act => {
    if (!act || act.deleted || !act.name || !String(act.name).trim()) return;
    const reservations: any[] = Array.isArray(act.reservations) ? act.reservations : [];

    // Bookings from the reservation slots, grouped by date.
    const byDate = new Map<string, CalendarBooking[]>();
    reservations.forEach(res => {
      (Array.isArray(res?.slots) ? res.slots : []).forEach((slot: any) => {
        if (!isDateStr(slot?.date)) return;
        const booking = { key: reservationRoomKey(res), label: reservationRoomLabel(res), start: slot.start_time || "", end: slot.end_time || "" };
        const list = byDate.get(slot.date);
        if (list) list.push(booking);
        else byDate.set(slot.date, [booking]);
      });
    });

    if (byDate.size > 0) {
      byDate.forEach((bookings, date) => {
        const kept = filter ? bookings.filter(b => filter.has(b.key)) : bookings;
        if (kept.length === 0) return;
        push({ act, date, bookings: kept, start: earliest(kept.map(b => b.start)), end: latest(kept.map(b => b.end)) });
      });
      return;
    }

    // No dated slot: the whole date range, with the activity's rooms and hours.
    if (!isDateStr(act.date_start)) return;
    const end = isDateStr(act.date_end) && act.date_end >= act.date_start ? act.date_end : act.date_start;
    const bookings: CalendarBooking[] = reservations.map(res => ({
      key: reservationRoomKey(res),
      label: reservationRoomLabel(res),
      start: act.start_time || "",
      end: act.end_time || ""
    }));
    if (filter) {
      const matches = bookings.length > 0 ? bookings.some(b => filter.has(b.key)) : filter.has(NO_ROOM_KEY);
      if (!matches) return;
    }
    const shown = filter && bookings.length > 0 ? bookings.filter(b => filter.has(b.key)) : bookings;
    let date = act.date_start;
    for (let i = 0; i < MAX_FALLBACK_DAYS && date <= end; i++) {
      push({ act, date, bookings: shown, start: act.start_time || "", end: act.end_time || "" });
      date = addDays(date, 1);
    }
  });

  index.forEach(list =>
    list.sort((a, b) => (a.start || "99:99").localeCompare(b.start || "99:99") || String(a.act.name).localeCompare(String(b.act.name), "fr"))
  );
  return index;
}

/** Room keys offered by the filter: the configured rooms, then "other places / no room". */
export function roomFilterOptions(roomNames: string[]): { key: string; label: string }[] {
  return [...roomNames.map(name => ({ key: name, label: name })), { key: NO_ROOM_KEY, label: "Autres lieux et sans salle" }];
}

/** Keeps only keys that still exist (a room renamed or deleted since the filter was saved). */
export function sanitizeRoomFilter(saved: unknown, roomNames: string[]): string[] {
  if (!Array.isArray(saved)) return [];
  const valid = new Set([...roomNames, NO_ROOM_KEY]);
  return saved.filter((k): k is string => typeof k === "string" && valid.has(k));
}

/** "18:00 - 22:00", "dès 18:00", or "" when no hour is known. */
export function formatTimeRange(start: string, end: string): string {
  if (start && end) return `${start} - ${end}`;
  if (start) return `dès ${start}`;
  if (end) return `jusqu'à ${end}`;
  return "";
}
