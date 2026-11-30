/**
 * dashboard-analytics.ts - The indicators behind the management dashboard (pure, no DOM).
 *
 * Built from the "Tableau de bord de gestion" needs: filter by month, department, client category
 * and day/evening; billed vs unbilled hours; horizontal bars; and a cross table so the team no
 * longer has to rebuild these figures in Excel.
 *
 * Money that depends on settings (an activity's pre-tax subtotal, its rooms' tariff value) is
 * passed in through a `Valuation` so this module stays free of the settings store and the DOM, and
 * can be unit tested with plain objects. dashboard-view.tsx passes the app's real calculations
 * (computeActivityFinancials and getRoomsTariffTotal).
 */
import { getQuarterNumber, isActivityInPeriod } from "./state/date-helpers.ts";

// A slot's hours from this time on count as evening ("soir"). Hours past midnight count as evening too.
export const EVENING_START = "17:00";

// Activity states, grouped by where the money stands.
export const BILLED_STATES = ["facturee", "terminee"];
export const CONFIRMED_STATES = ["approuvee", "planifiee"];
export const PENDING_STATES = ["soumise"];

export type Moment = "jour" | "soir";

export interface DashboardFilters {
  month: string; // "" for every month of the period, else "YYYY-MM"
  clientType: "" | "interne" | "externe";
  department: string; // "" for all
  moment: "" | Moment;
}

export const EMPTY_FILTERS: DashboardFilters = { month: "", clientType: "", department: "", moment: "" };

export interface Valuation {
  // What the client is charged before taxes (rooms are free for internal clients).
  subtotal: (act: any) => number;
  // Tariff value of the rooms booked, charged or not.
  roomValue: (act: any) => number;
}

export type GroupBy = "month" | "department" | "category";

const MONTH_LABELS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
// Fiscal year order: July (6) to June (5).
const FISCAL_MONTHS = [6, 7, 8, 9, 10, 11, 0, 1, 2, 3, 4, 5];

const round2 = (n: number) => Math.round(n * 100) / 100;

function toMinutes(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(time || "");
  if (!match) return null;
  return parseInt(match[1]) * 60 + parseInt(match[2]);
}

// Splits a slot's duration into day and evening hours at `eveningStart`.
export function splitSlotHours(start: string, end: string, eveningStart: string = EVENING_START): { day: number; evening: number } {
  const s = toMinutes(start);
  let e = toMinutes(end);
  const ev = toMinutes(eveningStart) ?? 17 * 60;
  if (s === null || e === null) return { day: 0, evening: 0 };
  if (e <= s) e += 24 * 60; // ends after midnight
  const eveningMinutes = Math.max(0, e - Math.max(s, ev));
  return { day: round2((e - s - eveningMinutes) / 60), evening: round2(eveningMinutes / 60) };
}

function roomLabel(r: any): string {
  if (r.room_name === "__other__") return r.room_other_details || "Autre";
  return r.room_name || "Salle non précisée";
}

// Room hours booked by an activity (every slot of every reservation), split day/evening.
export function activityRoomHours(act: any) {
  let day = 0;
  let evening = 0;
  const rooms: Record<string, { day: number; evening: number }> = {};
  (act.reservations || []).forEach((r: any) => {
    const label = roomLabel(r);
    (r.slots || []).forEach((slot: any) => {
      const h = splitSlotHours(slot.start_time, slot.end_time);
      day += h.day;
      evening += h.evening;
      rooms[label] = rooms[label] || { day: 0, evening: 0 };
      rooms[label].day += h.day;
      rooms[label].evening += h.evening;
    });
  });
  return { day: round2(day), evening: round2(evening), rooms };
}

// An activity is "soir" when most of its booked hours are in the evening.
export function activityMoment(act: any): Moment {
  const { day, evening } = activityRoomHours(act);
  return evening > day ? "soir" : "jour";
}

// Staff hours (regular + overtime) × number of people.
export function activityStaffHours(act: any): number {
  let total = 0;
  (act.reservations || []).forEach((r: any) =>
    (r.staff || []).forEach((s: any) => {
      const count = s.count !== undefined ? s.count : 1;
      total += ((s.hours || 0) + (s.overtime_hours || 0)) * count;
    })
  );
  return round2(total);
}

// Client category: the client type of the pricing grid used (e.g. "Interne", "Externe", or a
// custom one such as "OBNL"), else interne/externe.
export function clientCategory(act: any): string {
  const fromTariff = (act.reservations || []).map((r: any) => (r.tariff_description || "").trim()).find(Boolean);
  if (fromTariff) return fromTariff;
  if (act.client_type === "interne") return "Interne";
  if (act.client_type === "externe") return "Externe";
  return "Non précisée";
}

function activityDate(act: any): string {
  return (
    act.date_start ||
    (act.reservations || [])
      .flatMap((r: any) => (r.slots || []).map((s: any) => s.date))
      .filter(Boolean)
      .sort()[0] ||
    ""
  );
}

function activityEndDate(act: any): string {
  const slotDates = (act.reservations || []).flatMap((r: any) => (r.slots || []).map((s: any) => s.date)).filter(Boolean).sort();
  return act.date_end || slotDates[slotDates.length - 1] || act.date_start || "";
}

export function monthKey(dateStr: string): string {
  return /^\d{4}-\d{2}/.test(dateStr || "") ? dateStr.slice(0, 7) : "";
}

export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return m ? `${MONTH_LABELS[m - 1]} ${y}` : "Sans date";
}

export function previousFiscalYear(year: string): string {
  const match = /^(\d{4})-(\d{4})$/.exec(year || "");
  return match ? `${Number(match[1]) - 1}-${Number(match[2]) - 1}` : "";
}

// Months of the selected fiscal year and quarters, in fiscal order (July first).
export function monthsOfPeriod(year: string, quarters: number[]): { key: string; label: string }[] {
  const match = /^(\d{4})-(\d{4})$/.exec(year || "");
  if (!match) return [];
  return FISCAL_MONTHS.map(m => {
    const y = m >= 6 ? Number(match[1]) : Number(match[2]);
    const key = `${y}-${String(m + 1).padStart(2, "0")}`;
    return { key, label: monthLabel(key) };
  }).filter(({ key }) => quarters.includes(getQuarterNumber(`${key}-01`) ?? 0));
}

// Counted on the dashboard: not deleted and named (a blank draft is not an activity yet).
function isCounted(act: any): boolean {
  return !act.deleted && (act.name || "").trim() !== "";
}

// Activities of the period that match the dashboard filters. The period rule is the activity log's
// (isActivityInPeriod) so a dashboard count matches the list it links to.
export function filterActivities(activities: any[], year: string, quarters: number[], filters: DashboardFilters): any[] {
  return activities.filter(act => {
    if (!isCounted(act) || !isActivityInPeriod(act, year, quarters)) return false;
    if (filters.month && monthKey(activityDate(act)) !== filters.month) return false;
    if (filters.clientType && act.client_type !== filters.clientType) return false;
    if (filters.department && (act.department || "") !== filters.department) return false;
    if (filters.moment && activityMoment(act) !== filters.moment) return false;
    return true;
  });
}

// Money of an activity: once billed, what was actually distributed to the GL accounts (when
// entered), otherwise the calculated subtotal.
export function activityRevenue(act: any, val: Valuation): number {
  const distributed = (act.distributions || []).reduce((sum: number, d: any) => sum + (d.amount || 0), 0);
  if (BILLED_STATES.includes(act.state) && (act.distributions || []).length > 0) return distributed;
  return val.subtotal(act);
}

export function computeKpis(acts: any[], val: Valuation) {
  let billed = 0;
  let confirmed = 0;
  let pending = 0;
  let dayHours = 0;
  let eveningHours = 0;
  let internalRoomValue = 0;
  let internalCount = 0;

  acts.forEach(act => {
    if (BILLED_STATES.includes(act.state)) billed += activityRevenue(act, val);
    else if (CONFIRMED_STATES.includes(act.state)) confirmed += activityRevenue(act, val);
    else if (PENDING_STATES.includes(act.state)) pending += activityRevenue(act, val);

    const hours = activityRoomHours(act);
    dayHours += hours.day;
    eveningHours += hours.evening;

    if (act.client_type === "interne") {
      internalRoomValue += val.roomValue(act);
      internalCount++;
    }
  });

  const roomHours = round2(dayHours + eveningHours);
  return {
    count: acts.length,
    billed: round2(billed),
    confirmed: round2(confirmed),
    pending: round2(pending),
    roomHours,
    eveningHours: round2(eveningHours),
    eveningShare: roomHours > 0 ? Math.round((eveningHours / roomHours) * 100) : 0,
    internalRoomValue: round2(internalRoomValue),
    internalCount
  };
}

// Revenue per month of the period, stacked by where the money stands, with the same months of the
// previous fiscal year (billed + confirmed) for comparison. `acts` and `previousActs` are already
// filtered, but not by month: the chart is what picks a month.
export function computeMonthlyRevenue(acts: any[], previousActs: any[], year: string, quarters: number[], val: Valuation) {
  const months = monthsOfPeriod(year, quarters);
  const index = new Map(months.map((m, i) => [m.key, i]));
  const billed = months.map(() => 0);
  const confirmed = months.map(() => 0);
  const pending = months.map(() => 0);
  const previousYear = months.map(() => 0);

  acts.forEach(act => {
    const i = index.get(monthKey(activityDate(act)));
    if (i === undefined) return;
    if (BILLED_STATES.includes(act.state)) billed[i] += activityRevenue(act, val);
    else if (CONFIRMED_STATES.includes(act.state)) confirmed[i] += activityRevenue(act, val);
    else if (PENDING_STATES.includes(act.state)) pending[i] += activityRevenue(act, val);
  });

  previousActs.forEach(act => {
    const key = monthKey(activityDate(act));
    if (!key) return;
    const sameMonthThisYear = `${Number(key.slice(0, 4)) + 1}${key.slice(4)}`;
    const i = index.get(sameMonthThisYear);
    if (i === undefined) return;
    if (BILLED_STATES.includes(act.state) || CONFIRMED_STATES.includes(act.state)) previousYear[i] += activityRevenue(act, val);
  });

  return { months, billed: billed.map(round2), confirmed: confirmed.map(round2), pending: pending.map(round2), previousYear: previousYear.map(round2) };
}

// Room hours booked per room, split day/evening, busiest first.
export function computeRoomOccupancy(acts: any[]) {
  const rooms: Record<string, { day: number; evening: number }> = {};
  acts.forEach(act => {
    Object.entries(activityRoomHours(act).rooms).forEach(([room, h]) => {
      rooms[room] = rooms[room] || { day: 0, evening: 0 };
      rooms[room].day += h.day;
      rooms[room].evening += h.evening;
    });
  });
  return Object.entries(rooms)
    .map(([room, h]) => ({ room, day: round2(h.day), evening: round2(h.evening), total: round2(h.day + h.evening) }))
    .filter(r => r.total > 0)
    .sort((a, b) => b.total - a.total || a.room.localeCompare(b.room));
}

export interface BreakdownRow {
  key: string;
  label: string;
  count: number;
  roomHours: number;
  eveningHours: number;
  staffHours: number;
  billed: number;
  confirmed: number;
  internalValue: number;
}

function groupKey(act: any, groupBy: GroupBy): { key: string; label: string } {
  if (groupBy === "month") {
    const key = monthKey(activityDate(act));
    return { key: key || "~", label: key ? monthLabel(key) : "Sans date" };
  }
  if (groupBy === "department") {
    const dep = (act.department || "").trim();
    return { key: dep || "~", label: dep || "Sans département" };
  }
  const cat = clientCategory(act);
  return { key: cat, label: cat };
}

// The cross table: one row per month, department or client category, with hours and money.
export function computeBreakdown(acts: any[], groupBy: GroupBy, val: Valuation): { rows: BreakdownRow[]; total: BreakdownRow } {
  const rows = new Map<string, BreakdownRow>();
  const empty = (key: string, label: string): BreakdownRow => ({
    key,
    label,
    count: 0,
    roomHours: 0,
    eveningHours: 0,
    staffHours: 0,
    billed: 0,
    confirmed: 0,
    internalValue: 0
  });
  const total = empty("total", "Total");

  acts.forEach(act => {
    const { key, label } = groupKey(act, groupBy);
    const row = rows.get(key) || empty(key, label);
    rows.set(key, row);
    const hours = activityRoomHours(act);
    const add = (r: BreakdownRow) => {
      r.count++;
      r.roomHours += hours.day + hours.evening;
      r.eveningHours += hours.evening;
      r.staffHours += activityStaffHours(act);
      if (BILLED_STATES.includes(act.state)) r.billed += activityRevenue(act, val);
      else if (CONFIRMED_STATES.includes(act.state)) r.confirmed += activityRevenue(act, val);
      if (act.client_type === "interne") r.internalValue += val.roomValue(act);
    };
    add(row);
    add(total);
  });

  const tidy = (r: BreakdownRow): BreakdownRow => ({
    ...r,
    roomHours: round2(r.roomHours),
    eveningHours: round2(r.eveningHours),
    staffHours: round2(r.staffHours),
    billed: round2(r.billed),
    confirmed: round2(r.confirmed),
    internalValue: round2(r.internalValue)
  });

  const sorted = [...rows.values()].map(tidy);
  if (groupBy === "month") sorted.sort((a, b) => a.key.localeCompare(b.key));
  else sorted.sort((a, b) => b.billed + b.confirmed - (a.billed + a.confirmed) || b.roomHours - a.roomHours || a.label.localeCompare(b.label));
  return { rows: sorted, total: tidy(total) };
}

// Staff hours per job, split by whether the activity has been billed ("facturée" or "terminée").
export function computeStaffHoursByJob(acts: any[], salaries: any[]) {
  const jobs: Record<string, { jobId: string; job: string; billed: number; unbilled: number }> = {};
  acts.forEach(act => {
    const billed = BILLED_STATES.includes(act.state);
    (act.reservations || []).forEach((r: any) =>
      (r.staff || []).forEach((s: any) => {
        if (!s.salary_id) return;
        const count = s.count !== undefined ? s.count : 1;
        const hours = ((s.hours || 0) + (s.overtime_hours || 0)) * count;
        const job = jobs[s.salary_id] || {
          jobId: s.salary_id,
          job: salaries.find((sal: any) => sal.id === s.salary_id)?.job || s.salary_id,
          billed: 0,
          unbilled: 0
        };
        jobs[s.salary_id] = job;
        if (billed) job.billed += hours;
        else job.unbilled += hours;
      })
    );
  });
  return Object.values(jobs)
    .map(j => ({ ...j, billed: round2(j.billed), unbilled: round2(j.unbilled), total: round2(j.billed + j.unbilled) }))
    .filter(j => j.total > 0)
    .sort((a, b) => b.total - a.total || a.job.localeCompare(b.job));
}

// Activities that have taken place but aren't billed yet (approved or planned, end date before
// today), oldest first. Every period is included: unbilled work from a past quarter is exactly what
// must not be forgotten.
export function listToBill(activities: any[], today: string, val: Valuation) {
  return activities
    .filter(act => isCounted(act) && CONFIRMED_STATES.includes(act.state))
    .map(act => ({ act, end: activityEndDate(act) }))
    .filter(({ end }) => end && end < today)
    .map(({ act, end }) => ({
      id: act.id,
      name: act.name,
      dateEnd: end,
      client: act.activity_manager?.company_name || act.department || "",
      amount: round2(activityRevenue(act, val)),
      daysSince: Math.round((Date.parse(today) - Date.parse(end)) / 86400000)
    }))
    .sort((a, b) => a.dateEnd.localeCompare(b.dateEnd));
}

// Departments to offer in the filter: the configured list plus any found on activities.
export function departmentOptions(configured: string[], activities: any[]): string[] {
  const set = new Set<string>((configured || []).filter(Boolean));
  activities.forEach(act => act.department && set.add(act.department));
  return [...set].sort((a, b) => a.localeCompare(b, "fr"));
}
