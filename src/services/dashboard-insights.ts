/**
 * dashboard-insights.ts - The management dashboard's figures: which activities fall in the chosen
 * period and filters, their booked hours split by day/evening and by billing status, and the
 * breakdowns by month, department, client category, room and ledger account.
 *
 * Definitions (also explained in the dashboard's help text):
 * - Hours are the activity's booked time slots, room by room (two rooms booked 4 h = 8 h), without
 *   set-up and tear-down. An activity without dated slots uses its own dates and hours.
 * - A slot's hours before the evening threshold (17:00 by default) are day hours, the others evening
 *   hours: a slot from 15:00 to 22:00 counts 2 h of day and 5 h of evening.
 * - Billing status: "billed" once marked as billed; otherwise "to_bill" when it has revenue and is
 *   confirmed (approved or later), "unconfirmed" when it has revenue but is still a draft or a
 *   quote sent to the client, "free" when it has no revenue (rooms lent free to internal clients).
 * - An activity belongs to the period of its start date, like everywhere else in the app.
 * - With a room or moment filter, only that part of the activity is kept: its hours exactly, and
 *   its revenue in proportion to the hours kept.
 *
 * Pure (no DOM, no appState) so every rule can be unit-tested; the view passes the activities, the
 * rooms (for the client categories) and the room-tariff valuation in.
 */
import { calculateHoursFromTimes } from "../utils/format.ts";
import { getFiscalYear, getQuarterNumber } from "../state/date-helpers.ts";
import { NO_ROOM_KEY, reservationRoomKey, reservationRoomLabel } from "./calendar-entries.ts";

export { NO_ROOM_KEY };
export const NO_DEPARTMENT_KEY = "__no_department__";
export const NO_CATEGORY_KEY = "__no_category__";
export const DEFAULT_EVENING_START = "17:00";
/** localStorage key of the evening threshold chosen on the dashboard (also used by the Excel export). */
export const EVENING_START_PREF_KEY = "outil_marie_dashboard_evening";
const MAX_FALLBACK_DAYS = 400; // same guard as the calendar: a mistyped year must not explode one record
const CONFIRMED_STATES = new Set(["approuvee", "planifiee", "terminee"]);

export type Moment = "day" | "evening";
export type MomentFilter = "all" | Moment;
export type BillingStatus = "billed" | "to_bill" | "unconfirmed" | "free";
export type DashboardMetric = "hours" | "activities" | "revenue";

export const BILLING_STATUSES: BillingStatus[] = ["billed", "to_bill", "unconfirmed", "free"];

export type DashboardPeriod =
  | { mode: "quarters"; fiscalYear: string; quarters: number[] }
  | { mode: "month"; month: string } // "YYYY-MM"
  | { mode: "range"; from: string; to: string }; // "YYYY-MM-DD", either may be empty (open-ended)

export interface DashboardFilters {
  period: DashboardPeriod;
  moment: MomentFilter;
  /** "HH:MM": slots starting at or after this time are evening slots. */
  eveningStart: string;
  /** "" for all, NO_DEPARTMENT_KEY, or a department name. */
  department: string;
  /** "" for all, NO_CATEGORY_KEY, or a client category name. */
  category: string;
  /** "" for all, NO_ROOM_KEY, or a room name. */
  room: string;
}

/** A booked slot, or its day or evening part when it spans the evening threshold. */
export interface Segment {
  roomKey: string;
  roomLabel: string;
  date: string;
  /** Times of the whole slot, also on each part of a split one. */
  start: string;
  end: string;
  /** Hours of this part. */
  hours: number;
  /** null when the start time is unknown. */
  moment: Moment | null;
}

export interface ActivityFigures {
  act: any;
  /** "YYYY-MM" of the start date. */
  month: string;
  department: string;
  category: string;
  billing: BillingStatus;
  /** The slots kept by the room and moment filters. */
  segments: Segment[];
  hours: number;
  /** Part of the activity kept by the room and moment filters (1 without those filters). */
  share: number;
  /** Revenue (see DashboardInput.revenue) times share. */
  revenue: number;
  /** Theoretical room value lent free to an internal client, times share. */
  internalFreeValue: number;
}

export interface Measures {
  hours: number;
  activities: number;
  revenue: number;
}

export interface BreakdownRow extends Measures {
  key: string;
  label: string;
}

export interface DashboardSummary {
  activities: ActivityFigures[];
  totals: Measures & { internalFreeValue: number };
  billing: Record<BillingStatus, Measures>;
  moments: {
    day: Measures;
    evening: Measures;
    /** Activities with both day and evening slots (counted in both above). */
    both: number;
    /** Activities with no slot start time at all (in neither above). */
    untimed: number;
  };
  byMonth: BreakdownRow[];
  byDepartment: BreakdownRow[];
  byCategory: BreakdownRow[];
  byRoom: BreakdownRow[];
  /** Positive revenue per ledger account code (billing lines and bar revenue), largest first. */
  byAccount: { key: string; revenue: number }[];
}

export interface DashboardInput {
  activities: any[];
  /** settings.rooms: their pricing grids name the client categories. */
  rooms: any[];
  filters: DashboardFilters;
  /** Theoretical room tariff of an activity (getRoomsTariffTotal), used for internal free loans. */
  roomValue?: (act: any) => number;
  /** Revenue of an activity; by default the sum of its billing lines. */
  revenue?: (act: any) => number;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isDateStr(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(y, m - 1, d + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** "9:30" -> "09:30"; anything that is not a time -> "". */
export function normalizeTime(value: unknown): string {
  const match = typeof value === "string" ? /^(\d{1,2}):(\d{2})/.exec(value.trim()) : null;
  return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
}

export function slotMoment(start: string, eveningStart: string): Moment | null {
  const time = normalizeTime(start);
  if (!time) return null;
  return time >= (normalizeTime(eveningStart) || DEFAULT_EVENING_START) ? "evening" : "day";
}

function emptyMeasures(): Measures {
  return { hours: 0, activities: 0, revenue: 0 };
}

/** Rounds away floating-point noise (0.1 + 0.2) without losing real decimals. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function activityRevenue(act: any): number {
  return (Array.isArray(act?.distributions) ? act.distributions : []).reduce((sum: number, d: any) => sum + (Number(d?.amount) || 0), 0);
}

// ---------------------------------------------------------------------------
// Per-activity attributes
// ---------------------------------------------------------------------------

/** The booked slots of an activity, room by room. */
export function activitySegments(act: any, eveningStart: string = DEFAULT_EVENING_START): Segment[] {
  const reservations: any[] = Array.isArray(act?.reservations) ? act.reservations : [];
  const segments: Segment[] = [];
  const make = (res: any | null, date: string, start: string, end: string): Segment[] => {
    const whole: Segment = {
      roomKey: res ? reservationRoomKey(res) : NO_ROOM_KEY,
      roomLabel: res ? reservationRoomLabel(res) : "",
      date,
      start: normalizeTime(start),
      end: normalizeTime(end),
      hours: calculateHoursFromTimes(normalizeTime(start), normalizeTime(end)),
      moment: slotMoment(start, eveningStart)
    };
    if (whole.moment !== "day") return [whole];
    const dayHours = calculateHoursFromTimes(whole.start, normalizeTime(eveningStart) || DEFAULT_EVENING_START);
    if (whole.hours <= dayHours) return [whole];
    return [
      { ...whole, hours: dayHours },
      { ...whole, hours: round2(whole.hours - dayHours), moment: "evening" }
    ];
  };

  reservations.forEach(res => {
    (Array.isArray(res?.slots) ? res.slots : []).forEach((slot: any) => {
      if (isDateStr(slot?.date)) segments.push(...make(res, slot.date, slot.start_time, slot.end_time));
    });
  });
  if (segments.length > 0) return segments;

  // No dated slot (older records, or entered without a schedule): every day of the activity, for
  // each booked room, with the activity's own hours.
  if (!isDateStr(act?.date_start)) return [];
  const end = isDateStr(act.date_end) && act.date_end >= act.date_start ? act.date_end : act.date_start;
  const places = reservations.length > 0 ? reservations : [null];
  let date = act.date_start;
  for (let i = 0; i < MAX_FALLBACK_DAYS && date <= end; i++) {
    places.forEach(res => segments.push(...make(res, date, act.start_time, act.end_time)));
    date = addDays(date, 1);
  }
  return segments;
}

export function billingStatus(act: any, revenue: number = activityRevenue(act)): BillingStatus {
  if (act?.billed_at || act?.state === "facturee") return "billed";
  if (revenue <= 0) return "free";
  return CONFIRMED_STATES.has(act?.state) ? "to_bill" : "unconfirmed";
}

export function departmentKey(act: any): string {
  const name = typeof act?.department === "string" ? act.department.trim() : "";
  return name || NO_DEPARTMENT_KEY;
}

/** Name of the pricing-grid client type ("Interne", "OBNL"...) picked on one booking, or "". */
function bookingClientCategory(res: any, rooms: any[]): string {
  const tariffId = typeof res?.tariff_id === "string" ? res.tariff_id : "";
  const sep = tariffId.indexOf("::");
  if (sep < 0) return ""; // no tariff, or a custom one
  const clientTypeId = tariffId.slice(sep + 2);
  const room = (rooms || []).find(r => r?.name === res.room_name);
  for (const grid of room?.pricing_grids || []) {
    const found = (grid?.client_types || []).find((ct: any) => ct?.id === clientTypeId);
    const name = typeof found?.name === "string" ? found.name.trim() : "";
    if (name) return name;
  }
  // The grid was edited since: the description saved with the booking ends with the client type
  // ("Tarif - OBNL" when the grid has several parameters, "OBNL" otherwise).
  const description = typeof res.tariff_description === "string" ? res.tariff_description.trim() : "";
  const dash = description.lastIndexOf(" - ");
  return dash >= 0 ? description.slice(dash + 3).trim() : description;
}

/**
 * The activity's client category: the pricing-grid client type picked on its first priced booking
 * (Paramètres > Salles > grille tarifaire: "Interne", "Externe", "OBNL"...), else its client type,
 * else NO_CATEGORY_KEY.
 */
export function clientCategory(act: any, rooms: any[]): string {
  for (const res of Array.isArray(act?.reservations) ? act.reservations : []) {
    const name = bookingClientCategory(res, rooms);
    if (name) return name;
  }
  if (act?.client_type === "interne") return "Interne";
  if (act?.client_type === "externe") return "Externe";
  return NO_CATEGORY_KEY;
}

export function isInPeriod(dateStart: unknown, period: DashboardPeriod): boolean {
  if (!isDateStr(dateStart)) return false;
  if (period.mode === "quarters") {
    const quarter = getQuarterNumber(dateStart);
    return getFiscalYear(dateStart) === period.fiscalYear && quarter !== null && period.quarters.includes(quarter);
  }
  if (period.mode === "month") return dateStart.slice(0, 7) === period.month;
  return (!period.from || dateStart >= period.from) && (!period.to || dateStart <= period.to);
}

// ---------------------------------------------------------------------------
// Months of a period (for the month breakdown)
// ---------------------------------------------------------------------------

function monthsBetween(from: string, to: string, max = 36): string[] {
  const months: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [endY, endM] = to.split("-").map(Number);
  while ((y < endY || (y === endY && m <= endM)) && months.length < max) {
    months.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return months;
}

/** The months a period covers, in order ("YYYY-MM"); empty when it has no fixed bounds. */
export function periodMonths(period: DashboardPeriod): string[] {
  if (period.mode === "month") return [period.month];
  if (period.mode === "range") {
    if (!isDateStr(period.from) || !isDateStr(period.to) || period.from > period.to) return [];
    return monthsBetween(period.from.slice(0, 7), period.to.slice(0, 7));
  }
  const match = /^(\d{4})-(\d{4})$/.exec(period.fiscalYear);
  if (!match) return [];
  const startYear = Number(match[1]);
  const quarterMonths: Record<number, [number, number][]> = {
    1: [[startYear, 7], [startYear, 8], [startYear, 9]],
    2: [[startYear, 10], [startYear, 11], [startYear, 12]],
    3: [[startYear + 1, 1], [startYear + 1, 2], [startYear + 1, 3]],
    4: [[startYear + 1, 4], [startYear + 1, 5], [startYear + 1, 6]]
  };
  return [1, 2, 3, 4]
    .filter(q => period.quarters.includes(q))
    .flatMap(q => quarterMonths[q].map(([y, m]) => `${y}-${String(m).padStart(2, "0")}`));
}

// ---------------------------------------------------------------------------
// The summary
// ---------------------------------------------------------------------------

/** One activity's figures under the filters, or null when the filters exclude it. */
export function activityFigures(act: any, input: Omit<DashboardInput, "activities">): ActivityFigures | null {
  const { filters, rooms } = input;
  if (!act || act.deleted || typeof act.name !== "string" || !act.name.trim()) return null;
  if (!isInPeriod(act.date_start, filters.period)) return null;

  const department = departmentKey(act);
  if (filters.department && filters.department !== department) return null;
  const category = clientCategory(act, rooms);
  if (filters.category && filters.category !== category) return null;

  const all = activitySegments(act, filters.eveningStart);
  const kept = all.filter(s => (!filters.room || s.roomKey === filters.room) && (filters.moment === "all" || s.moment === filters.moment));
  const narrowed = Boolean(filters.room) || filters.moment !== "all";
  if (narrowed && kept.length === 0) return null;

  const allHours = all.reduce((sum, s) => sum + s.hours, 0);
  const keptHours = kept.reduce((sum, s) => sum + s.hours, 0);
  let share = 1;
  if (narrowed) share = allHours > 0 ? keptHours / allHours : kept.length / all.length;

  const fullRevenue = (input.revenue || activityRevenue)(act);
  const roomValue = act.client_type === "interne" && input.roomValue ? Number(input.roomValue(act)) || 0 : 0;
  return {
    act,
    month: act.date_start.slice(0, 7),
    department,
    category,
    billing: billingStatus(act, fullRevenue),
    segments: kept,
    hours: keptHours,
    share,
    revenue: fullRevenue * share,
    internalFreeValue: roomValue * share
  };
}

function addTo(map: Map<string, BreakdownRow>, key: string, label: string, hours: number, revenue: number, countActivity: boolean) {
  let row = map.get(key);
  if (!row) {
    row = { key, label, hours: 0, activities: 0, revenue: 0 };
    map.set(key, row);
  }
  row.hours += hours;
  row.revenue += revenue;
  if (countActivity) row.activities += 1;
}

function finishRows(map: Map<string, BreakdownRow>): BreakdownRow[] {
  return [...map.values()].map(row => ({ ...row, hours: round2(row.hours), revenue: round2(row.revenue) }));
}

/** Rows sorted by the metric, largest first, ties by label. */
export function rankRows(rows: BreakdownRow[], metric: DashboardMetric): BreakdownRow[] {
  return [...rows].sort((a, b) => b[metric] - a[metric] || a.label.localeCompare(b.label, "fr"));
}

export function computeDashboardSummary(input: DashboardInput): DashboardSummary {
  const figures = (input.activities || []).map(act => activityFigures(act, input)).filter((f): f is ActivityFigures => f !== null);

  const totals = { ...emptyMeasures(), internalFreeValue: 0 };
  const billing = Object.fromEntries(BILLING_STATUSES.map(s => [s, emptyMeasures()])) as Record<BillingStatus, Measures>;
  const moments = { day: emptyMeasures(), evening: emptyMeasures(), both: 0, untimed: 0 };
  const months = new Map<string, BreakdownRow>();
  const departments = new Map<string, BreakdownRow>();
  const categories = new Map<string, BreakdownRow>();
  const roomsMap = new Map<string, BreakdownRow>();
  const accounts = new Map<string, number>();

  periodMonths(input.filters.period).forEach(month => months.set(month, { key: month, label: month, hours: 0, activities: 0, revenue: 0 }));

  figures.forEach(f => {
    totals.activities += 1;
    totals.hours += f.hours;
    totals.revenue += f.revenue;
    totals.internalFreeValue += f.internalFreeValue;

    const status = billing[f.billing];
    status.activities += 1;
    status.hours += f.hours;
    status.revenue += f.revenue;

    // Day / evening: hours exactly per slot, revenue in proportion to the hours of each moment.
    const momentHours = { day: 0, evening: 0 };
    const momentSlots = { day: 0, evening: 0 };
    f.segments.forEach(s => {
      if (s.moment) {
        momentHours[s.moment] += s.hours;
        momentSlots[s.moment] += 1;
      }
    });
    const timedSlots = momentSlots.day + momentSlots.evening;
    (["day", "evening"] as Moment[]).forEach(moment => {
      if (momentSlots[moment] === 0) return;
      const part = f.hours > 0 ? momentHours[moment] / f.hours : momentSlots[moment] / timedSlots;
      moments[moment].activities += 1;
      moments[moment].hours += momentHours[moment];
      moments[moment].revenue += f.revenue * part;
    });
    if (momentSlots.day > 0 && momentSlots.evening > 0) moments.both += 1;
    if (timedSlots === 0) moments.untimed += 1;

    addTo(months, f.month, f.month, f.hours, f.revenue, true);
    addTo(departments, f.department, f.department, f.hours, f.revenue, true);
    addTo(categories, f.category, f.category, f.hours, f.revenue, true);

    // Rooms: hours per room exactly, revenue split by hours, the activity counted in each room.
    const perRoom = new Map<string, { label: string; hours: number; slots: number }>();
    f.segments.forEach(s => {
      const entry = perRoom.get(s.roomKey) || { label: s.roomKey === NO_ROOM_KEY ? "" : s.roomLabel || s.roomKey, hours: 0, slots: 0 };
      entry.hours += s.hours;
      entry.slots += 1;
      perRoom.set(s.roomKey, entry);
    });
    perRoom.forEach((entry, key) => {
      const part = f.hours > 0 ? entry.hours / f.hours : entry.slots / f.segments.length;
      addTo(roomsMap, key, entry.label || key, entry.hours, f.revenue * part, true);
    });

    // Ledger accounts: positive billing lines, plus bar revenue (kept out of the client's bill but
    // counted per budget code, like the "Grand Livre local" report).
    const lines = [...(Array.isArray(f.act.distributions) ? f.act.distributions : []), ...(Array.isArray(f.act.bar_revenue_lines) ? f.act.bar_revenue_lines : [])];
    lines.forEach((line: any) => {
      const amount = Number(line?.amount) || 0;
      if (line?.account_code && amount > 0) accounts.set(line.account_code, (accounts.get(line.account_code) || 0) + amount * f.share);
    });
  });

  const roundMeasures = (m: Measures): Measures => ({ ...m, hours: round2(m.hours), revenue: round2(m.revenue) });
  return {
    activities: figures,
    totals: { ...roundMeasures(totals), internalFreeValue: round2(totals.internalFreeValue) },
    billing: Object.fromEntries(BILLING_STATUSES.map(s => [s, roundMeasures(billing[s])])) as Record<BillingStatus, Measures>,
    moments: { day: roundMeasures(moments.day), evening: roundMeasures(moments.evening), both: moments.both, untimed: moments.untimed },
    byMonth: finishRows(months).sort((a, b) => a.key.localeCompare(b.key)),
    byDepartment: finishRows(departments),
    byCategory: finishRows(categories),
    byRoom: finishRows(roomsMap),
    byAccount: [...accounts.entries()].map(([key, revenue]) => ({ key, revenue: round2(revenue) })).sort((a, b) => b.revenue - a.revenue || a.key.localeCompare(b.key))
  };
}

/** The evening threshold chosen on the dashboard, or the default. */
export function readEveningStartPref(): string {
  try {
    return normalizeTime(globalThis.localStorage?.getItem(EVENING_START_PREF_KEY)) || DEFAULT_EVENING_START;
  } catch {
    return DEFAULT_EVENING_START;
  }
}

export const BILLING_STATUS_LABELS: Record<BillingStatus, string> = {
  billed: "Facturée",
  to_bill: "À facturer",
  unconfirmed: "Non confirmée",
  free: "Sans frais"
};

/** "Jour", "Soir", "Jour et soir", or "" when no slot has a start time. */
export function momentLabel(segments: Segment[]): string {
  const day = segments.some(s => s.moment === "day");
  const evening = segments.some(s => s.moment === "evening");
  return day && evening ? "Jour et soir" : day ? "Jour" : evening ? "Soir" : "";
}

// ---------------------------------------------------------------------------
// Comparison with the previous year
// ---------------------------------------------------------------------------

function shiftYear(value: string, years: number): string {
  return value ? `${Number(value.slice(0, 4)) + years}${value.slice(4)}` : "";
}

/** The same period one year earlier. */
export function previousYearPeriod(period: DashboardPeriod): DashboardPeriod {
  if (period.mode === "month") return { mode: "month", month: shiftYear(period.month, -1) };
  if (period.mode === "range") return { mode: "range", from: shiftYear(period.from, -1), to: shiftYear(period.to, -1) };
  const match = /^(\d{4})-(\d{4})$/.exec(period.fiscalYear);
  return { ...period, fiscalYear: match ? `${Number(match[1]) - 1}-${Number(match[2]) - 1}` : "" };
}

export interface MonthRevenue {
  /** "YYYY-MM" */
  key: string;
  billed: number;
  toBill: number;
  unconfirmed: number;
  total: number;
  /** Billed and confirmed revenue of the same month one year earlier. */
  previous: number;
}

/** Revenue per month by billing status, beside the same month of the previous year. */
export function compareMonths(summary: DashboardSummary, previous: DashboardSummary): MonthRevenue[] {
  const rows = new Map<string, MonthRevenue>(
    summary.byMonth.map(m => [m.key, { key: m.key, billed: 0, toBill: 0, unconfirmed: 0, total: 0, previous: 0 }])
  );
  summary.activities.forEach(f => {
    const row = rows.get(f.month);
    if (!row) return;
    if (f.billing === "billed") row.billed += f.revenue;
    else if (f.billing === "to_bill") row.toBill += f.revenue;
    else if (f.billing === "unconfirmed") row.unconfirmed += f.revenue;
  });
  previous.activities.forEach(f => {
    const row = rows.get(shiftYear(f.month, 1));
    if (row && f.billing !== "unconfirmed") row.previous += f.revenue;
  });
  return [...rows.values()].map(r => ({
    key: r.key,
    billed: round2(r.billed),
    toBill: round2(r.toBill),
    unconfirmed: round2(r.unconfirmed),
    total: round2(r.billed + r.toBill + r.unconfirmed),
    previous: round2(r.previous)
  }));
}

// ---------------------------------------------------------------------------
// Activities to bill, staff hours
// ---------------------------------------------------------------------------

function lastDate(act: any): string {
  const slotDates = (act.reservations || [])
    .flatMap((r: any) => (r.slots || []).map((s: any) => s.date))
    .filter(isDateStr)
    .sort();
  return act.date_end || slotDates[slotDates.length - 1] || act.date_start || "";
}

/**
 * Confirmed activities that have taken place and aren't billed yet, oldest first. Every period is
 * included: unbilled work from a past quarter is exactly what must not be forgotten.
 */
export function listToBill(activities: any[], today: string, revenue: (act: any) => number = activityRevenue) {
  return (activities || [])
    .filter(act => act && !act.deleted && typeof act.name === "string" && act.name.trim())
    .map(act => ({ act, end: lastDate(act), amount: revenue(act) }))
    .filter(({ act, end, amount }) => isDateStr(end) && end < today && billingStatus(act, amount) === "to_bill")
    .map(({ act, end, amount }) => ({
      id: act.id as string,
      name: act.name as string,
      dateEnd: end,
      client: (act.activity_manager?.company_name || act.department || "") as string,
      amount: round2(amount),
      daysSince: Math.round((Date.parse(today) - Date.parse(end)) / 86400000)
    }))
    .sort((a, b) => a.dateEnd.localeCompare(b.dateEnd));
}

/** Regular and overtime hours of one staff line, for all its people. */
function staffHours(s: any): number {
  return ((s.hours || 0) + (s.overtime_hours || 0)) * (s.count !== undefined ? s.count : 1);
}

/** Staff hours (regular and overtime) of billed activities in a fiscal year, per job id. */
export function billedStaffHours(activities: any[], fiscalYear: string): Map<string, number> {
  const hours = new Map<string, number>();
  (activities || []).forEach(act => {
    if (!act || act.deleted || !act.name?.trim() || getFiscalYear(act.date_start) !== fiscalYear) return;
    if (billingStatus(act) !== "billed") return;
    (act.reservations || []).forEach((r: any) =>
      (r.staff || []).forEach((s: any) => {
        if (!s.salary_id) return;
        hours.set(s.salary_id, (hours.get(s.salary_id) || 0) + staffHours(s));
      })
    );
  });
  return hours;
}

/** Staff hours per job id, split by whether the activity is billed; busiest job first. */
export function staffHoursByJob(figures: ActivityFigures[]) {
  const jobs = new Map<string, { jobId: string; billed: number; unbilled: number }>();
  figures.forEach(f =>
    (f.act.reservations || []).forEach((r: any) =>
      (r.staff || []).forEach((s: any) => {
        if (!s.salary_id) return;
        const job = jobs.get(s.salary_id) || { jobId: s.salary_id as string, billed: 0, unbilled: 0 };
        job[f.billing === "billed" ? "billed" : "unbilled"] += staffHours(s) * f.share;
        jobs.set(s.salary_id, job);
      })
    )
  );
  return [...jobs.values()]
    .map(j => ({ ...j, billed: round2(j.billed), unbilled: round2(j.unbilled) }))
    .filter(j => j.billed + j.unbilled > 0)
    .sort((a, b) => b.billed + b.unbilled - (a.billed + a.unbilled) || a.jobId.localeCompare(b.jobId));
}

// ---------------------------------------------------------------------------
// Room occupancy and the analysis table
// ---------------------------------------------------------------------------

/** Booked hours per room, split day/evening, busiest room first. */
export function roomOccupancy(figures: ActivityFigures[]) {
  const rooms = new Map<string, { key: string; day: number; evening: number }>();
  figures.forEach(f =>
    f.segments.forEach(s => {
      if (!s.moment) return;
      const room = rooms.get(s.roomKey) || { key: s.roomKey, day: 0, evening: 0 };
      room[s.moment] += s.hours;
      rooms.set(s.roomKey, room);
    })
  );
  return [...rooms.values()]
    .map(r => ({ ...r, day: round2(r.day), evening: round2(r.evening) }))
    .filter(r => r.day + r.evening > 0)
    .sort((a, b) => b.day + b.evening - (a.day + a.evening) || a.key.localeCompare(b.key, "fr"));
}

export type AnalysisGroup = "month" | "department" | "category";

export interface AnalysisRow {
  key: string;
  activities: number;
  hours: number;
  eveningHours: number;
  staffHours: number;
  billed: number;
  /** Confirmed but not billed yet. */
  confirmed: number;
  /** Value of the rooms lent free to internal clients. */
  internalValue: number;
}

/** The cross table: one row per month, department or client category, with hours and money. */
export function analyzeActivities(figures: ActivityFigures[], groupBy: AnalysisGroup): { rows: AnalysisRow[]; total: AnalysisRow } {
  const empty = (key: string): AnalysisRow => ({ key, activities: 0, hours: 0, eveningHours: 0, staffHours: 0, billed: 0, confirmed: 0, internalValue: 0 });
  const rows = new Map<string, AnalysisRow>();
  const total = empty("total");

  figures.forEach(f => {
    const row = rows.get(f[groupBy]) || empty(f[groupBy]);
    rows.set(row.key, row);
    const evening = f.segments.reduce((sum, s) => sum + (s.moment === "evening" ? s.hours : 0), 0);
    const staff = (f.act.reservations || []).flatMap((r: any) => r.staff || []).reduce((sum: number, s: any) => sum + staffHours(s), 0) * f.share;
    [row, total].forEach(r => {
      r.activities += 1;
      r.hours += f.hours;
      r.eveningHours += evening;
      r.staffHours += staff;
      if (f.billing === "billed") r.billed += f.revenue;
      else if (f.billing === "to_bill") r.confirmed += f.revenue;
      r.internalValue += f.internalFreeValue;
    });
  });

  const tidy = (r: AnalysisRow): AnalysisRow => ({
    ...r,
    hours: round2(r.hours),
    eveningHours: round2(r.eveningHours),
    staffHours: round2(r.staffHours),
    billed: round2(r.billed),
    confirmed: round2(r.confirmed),
    internalValue: round2(r.internalValue)
  });
  const sorted = [...rows.values()].map(tidy);
  if (groupBy === "month") sorted.sort((a, b) => a.key.localeCompare(b.key));
  else sorted.sort((a, b) => b.billed + b.confirmed - (a.billed + a.confirmed) || b.hours - a.hours || a.key.localeCompare(b.key, "fr"));
  return { rows: sorted, total: tidy(total) };
}
