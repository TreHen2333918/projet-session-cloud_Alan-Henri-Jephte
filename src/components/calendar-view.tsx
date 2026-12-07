/**
 * calendar-view.tsx - Activities calendar modal (day/week/month views of activities, colored by
 * the room(s) they're booked in).
 *
 * Activities are placed on the days their rooms are booked (reservation slots), and the room chips
 * above the grid filter the calendar on one or several rooms (choice remembered on this computer):
 * see services/calendar-entries.ts. Views: day, week, month and a list (default on phones).
 *
 * <CalendarModal> is rendered directly by App.tsx's own tree (same pattern as settings/mount.ts's
 * useSettingsCommand/<SettingsView command={...}>), not mounted as a second, detached React root —
 * that used to createRoot() into a #calendar-modal-root div nobody but this module cared about.
 *
 * External entry points called from outside this module:
 * - main.ts's DOMContentLoaded bootstrap calls initCalendarModal()/initViewCalendarButtons() once
 * - src/activities-dom/form.ts calls reopenCalendarModal(calendarReturn) ("back to calendar" button),
 *   via a dynamic import() since this is a .tsx file and that module must stay importable by
 *   plain `node --test` (Node can't load .tsx)
 * These go through a plain command store (useSyncExternalStore, same pattern as
 * src/components/settings/mount.ts) that the live <CalendarModal> instance in App.tsx reads via
 * useCalendarCommand().
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { parseLocalDateStr, useAppState } from "../state/state.ts";
import { getActivities } from "../state/activities-repository.ts";
import { getRooms } from "../state/settings-repository.ts";
import { getRoomColor, getReservationRoomLabel } from "../utils/utils.ts";
import {
  buildCalendarIndex,
  roomFilterOptions,
  sanitizeRoomFilter,
  formatTimeRange,
  NO_ROOM_KEY,
  type CalendarEntry
} from "../services/calendar-entries.ts";
import { openActivityDrawer, openActivityDetailModal } from "../activities-dom/financials.ts";
import { createDraftActivity } from "../activities-dom/form.ts";

const MONTH_NAMES_FR = [
  "Janvier",
  "Février",
  "Mars",
  "Avril",
  "Mai",
  "Juin",
  "Juillet",
  "Août",
  "Septembre",
  "Octobre",
  "Novembre",
  "Décembre"
];
const DAY_NAMES_FR = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
const MAX_EVENTS_PER_DAY = 3;
const ROOM_FILTER_KEY = "outil_marie_calendar_rooms";
const PHONE_QUERY = "(max-width: 39.99rem)";

type ViewMode = "day" | "week" | "month" | "list";

const VIEW_LABELS: Record<ViewMode, string> = { day: "Jour", week: "Semaine", month: "Mois", list: "Liste" };

// ---------------------------------------------------------------------------
// Pure helpers (no DOM)
// ---------------------------------------------------------------------------

function getWeekStart(date: Date) {
  const start = new Date(date);
  start.setDate(start.getDate() - start.getDay());
  return start;
}

function toDateStr(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function longDateLabel(dateStr: string) {
  const d = parseLocalDateStr(dateStr);
  return `${DAY_NAMES_FR[d.getDay()]} ${d.getDate()} ${MONTH_NAMES_FR[d.getMonth()].toLowerCase()}`;
}

function loadRoomFilter(): string[] {
  try {
    return sanitizeRoomFilter(JSON.parse(localStorage.getItem(ROOM_FILTER_KEY) || "[]"), getRoomNames());
  } catch {
    return [];
  }
}

function saveRoomFilter(keys: string[]) {
  try {
    localStorage.setItem(ROOM_FILTER_KEY, JSON.stringify(keys));
  } catch {
    // Storage unavailable: the filter just isn't remembered.
  }
}

function getRoomNames(): string[] {
  return (getRooms() || []).map((r: { name: string }) => r.name).filter(Boolean);
}

function isPhoneScreen(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.(PHONE_QUERY).matches;
}

/** Colour of an entry: its first (filtered) room's colour. */
function entryColor(entry: CalendarEntry) {
  const first = entry.bookings[0];
  if (!first) return getRoomColor("");
  return getRoomColor(first.key === NO_ROOM_KEY ? first.label : first.key);
}

/** "Salle A, Salle B" or, when the rooms have different hours, "Salle A (18:00 - 22:00), ...". */
function entryRoomsLabel(entry: CalendarEntry) {
  if (entry.bookings.length === 0) return "";
  const sameHours = entry.bookings.every(b => b.start === entry.bookings[0].start && b.end === entry.bookings[0].end);
  return entry.bookings
    .map(b => {
      const hours = formatTimeRange(b.start, b.end);
      return !sameHours && hours ? `${b.label} (${hours})` : b.label;
    })
    .filter(Boolean)
    .join(", ");
}

// ---------------------------------------------------------------------------
// Hover preview (measured after render via useLayoutEffect, clamped to the viewport)
// ---------------------------------------------------------------------------

interface HoverState {
  act: any;
  anchorRect: DOMRect;
}

function EventHoverPreview({ hover }: { hover: HoverState | null }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!hover || !ref.current) return;
    const popover = ref.current;
    const popoverWidth = popover.offsetWidth;
    const popoverHeight = popover.offsetHeight;
    let left = hover.anchorRect.right + 8;
    if (left + popoverWidth > window.innerWidth) left = hover.anchorRect.left - popoverWidth - 8;
    let top = hover.anchorRect.top;
    if (top + popoverHeight > window.innerHeight) top = window.innerHeight - popoverHeight - 8;
    popover.style.left = `${Math.max(8, left)}px`;
    popover.style.top = `${Math.max(8, top)}px`;
  }, [hover]);

  if (!hover) return <div id="event-calendar-hover-preview" className="event-calendar-hover-preview" ref={ref} />;

  const act = hover.act;
  const roomsLabel = (act.reservations || []).map(getReservationRoomLabel).filter(Boolean).join(", ") || "-";
  const dateLabel = act.date_start
    ? act.date_end && act.date_end !== act.date_start
      ? `${act.date_start} → ${act.date_end}`
      : act.date_start
    : "-";

  return (
    <div id="event-calendar-hover-preview" className="event-calendar-hover-preview active" ref={ref}>
      <div className="event-calendar-hover-preview-title">{act.name || "(Sans nom)"}</div>
      <div className="event-calendar-hover-preview-row">Salle(s) : {roomsLabel}</div>
      <div className="event-calendar-hover-preview-row">Dates : {dateLabel}</div>
      {act.responsable && <div className="event-calendar-hover-preview-row">Responsable : {act.responsable}</div>}
      {act.department && <div className="event-calendar-hover-preview-row">Département : {act.department}</div>}
      <div className="event-calendar-hover-preview-row">Client : {act.client_type === "interne" ? "Interne" : "Externe"}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Day cell (month/week views) and list item (day/list views)
// ---------------------------------------------------------------------------

interface EventHandlers {
  onOpenDay: (dateStr: string) => void;
  onQuickAdd: (dateStr: string) => void;
  onEventClick: (id: string) => void;
  onHover: (act: any, e: React.MouseEvent | React.FocusEvent) => void;
  onUnhover: () => void;
}

function DayCell({
  dateStr,
  dayNum,
  isToday,
  tall,
  entries,
  handlers
}: {
  dateStr: string;
  dayNum: number | null;
  isToday: boolean;
  tall?: boolean;
  entries: CalendarEntry[];
  handlers: EventHandlers;
}) {
  const displayNum = dayNum !== null ? dayNum : parseLocalDateStr(dateStr).getDate();
  const maxVisible = tall ? MAX_EVENTS_PER_DAY + 2 : MAX_EVENTS_PER_DAY;
  const visible = entries.slice(0, maxVisible);
  const remaining = entries.slice(maxVisible);
  const dayLabel = longDateLabel(dateStr);

  return (
    <div
      className={`event-calendar-cell${isToday ? " today" : ""}${tall ? " tall" : ""}`}
      data-date={dateStr}
      onClick={e => {
        const target = e.target as HTMLElement;
        if (target.closest(".event-calendar-event") || target.closest(".event-calendar-quick-add-btn") || target.closest(".event-calendar-cell-daynum")) {
          return;
        }
        handlers.onOpenDay(dateStr);
      }}
    >
      <button
        type="button"
        className="event-calendar-quick-add-btn"
        title="Créer une activité à cette date"
        aria-label={`Créer une activité le ${dayLabel}`}
        onClick={e => {
          e.stopPropagation();
          handlers.onQuickAdd(dateStr);
        }}
      >
        +
      </button>
      <button
        type="button"
        className="event-calendar-cell-daynum"
        aria-label={`${dayLabel}${isToday ? " (aujourd'hui)" : ""}, ${entries.length} activité${entries.length > 1 ? "s" : ""}`}
        onClick={() => handlers.onOpenDay(dateStr)}
      >
        {displayNum}
      </button>
      {visible.map(entry => {
        const act = entry.act;
        const roomsLabel = entryRoomsLabel(entry);
        return (
          <button
            type="button"
            key={act.id}
            className="event-calendar-event"
            style={{ backgroundColor: entryColor(entry) }}
            title={`${act.name}${roomsLabel ? ` (${roomsLabel})` : ""}`}
            onClick={e => {
              e.stopPropagation();
              handlers.onEventClick(act.id);
            }}
            onMouseEnter={e => handlers.onHover(act, e)}
            onMouseLeave={handlers.onUnhover}
            onFocus={e => handlers.onHover(act, e)}
            onBlur={handlers.onUnhover}
          >
            {tall && entry.start && <span className="event-calendar-event-time">{entry.start}</span>}
            {act.name}
          </button>
        );
      })}
      {remaining.length > 0 && (
        <div className="event-calendar-more" title={remaining.map(e => e.act.name).join(", ")}>
          +{remaining.length} de plus
        </div>
      )}
    </div>
  );
}

function EntryItem({ entry, handlers }: { entry: CalendarEntry; handlers: EventHandlers }) {
  const act = entry.act;
  const color = entryColor(entry);
  const roomsLabel = entryRoomsLabel(entry) || "Sans salle";
  const timeLabel = formatTimeRange(entry.start, entry.end);
  return (
    <button
      type="button"
      className="event-calendar-day-item"
      style={{ borderLeftColor: color }}
      onClick={() => handlers.onEventClick(act.id)}
      onMouseEnter={e => handlers.onHover(act, e)}
      onMouseLeave={handlers.onUnhover}
    >
      <span className="event-calendar-day-item-time">{timeLabel || "Horaire à préciser"}</span>
      <span className="event-calendar-day-item-info">
        <span className="event-calendar-day-item-name">{act.name}</span>
        <span className="event-calendar-day-item-meta">
          <span>{roomsLabel}</span>
          {act.responsable && (
            <span>
              <span className="sr-only">, </span>
              {act.responsable}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Room filter
// ---------------------------------------------------------------------------

function RoomFilter({
  selected,
  open,
  onToggleOpen,
  onToggle,
  onShowAll
}: {
  selected: string[];
  open: boolean;
  onToggleOpen: () => void;
  onToggle: (key: string) => void;
  onShowAll: () => void;
}) {
  const options = roomFilterOptions(getRoomNames());
  const allShown = selected.length === 0;
  const summary = allShown
    ? "toutes"
    : selected.length === 1
      ? options.find(o => o.key === selected[0])?.label || "1 salle"
      : `${selected.length} choisies`;
  return (
    <div className={`event-calendar-room-filter${open ? " open" : ""}`}>
      <button
        type="button"
        className="event-calendar-room-toggle"
        aria-expanded={open}
        aria-controls="calendar-room-chips"
        onClick={onToggleOpen}
      >
        <span className="event-calendar-room-filter-label">Salles :</span>
        <span className="event-calendar-room-summary">{summary}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true" className="event-calendar-room-chevron">
          <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" />
        </svg>
      </button>
      <div id="calendar-room-chips" className="event-calendar-legend" role="group" aria-label="Salles affichées" hidden={!open}>
        <button type="button" className="event-calendar-room-chip" aria-pressed={allShown} onClick={onShowAll}>
          Toutes
        </button>
        {options.map(option => (
          <button
            type="button"
            key={option.key}
            className="event-calendar-room-chip"
            aria-pressed={selected.includes(option.key)}
            onClick={() => onToggle(option.key)}
          >
            {option.key !== NO_ROOM_KEY && <span className="room-color-swatch" style={{ backgroundColor: getRoomColor(option.key) }} aria-hidden="true" />}
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Top-level modal
// ---------------------------------------------------------------------------

interface Command {
  seq: number;
  refDate: Date;
  viewMode: ViewMode;
}

export function CalendarModal({ command }: { command: Command | null }) {
  const [isOpen, setIsOpen] = useState(false);
  const [refDate, setRefDate] = useState(new Date());
  const [viewMode, setViewMode] = useState<ViewMode>("month");
  const [roomFilter, setRoomFilter] = useState<string[]>(() => loadRoomFilter());
  // The chips double as the room legend; with many rooms they start folded (one line).
  const [roomsOpen, setRoomsOpen] = useState(() => getRoomNames().length <= 6);
  const [hover, setHover] = useState<HoverState | null>(null);
  // Re-render when activities or rooms are replaced (a colleague's edit arriving while it's open).
  useAppState(s => s.activities);
  useAppState(s => s.settings.rooms);

  const lastSeqRef = useRef(0);
  useEffect(() => {
    if (!command || command.seq === lastSeqRef.current) return;
    lastSeqRef.current = command.seq;
    setRefDate(command.refDate);
    // The month grid is too dense for a phone: the list of the month shows the same activities.
    setViewMode(command.viewMode === "month" && isPhoneScreen() ? "list" : command.viewMode);
    setRoomFilter(loadRoomFilter());
    setRoomsOpen(getRoomNames().length <= 6);
    setIsOpen(true);
  }, [command]);

  // Clicking the shared modal-backdrop (used by every modal in the app) closes this one, same as
  // the original's static listener — only attached while open.
  useEffect(() => {
    if (!isOpen) return;
    const backdrop = document.getElementById("modal-backdrop");
    const handler = () => setIsOpen(false);
    if (backdrop) {
      backdrop.addEventListener("click", handler);
      backdrop.classList.add("active");
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
        setHover(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);

    return () => {
      if (backdrop) {
        backdrop.removeEventListener("click", handler);
        backdrop.classList.remove("active");
      }
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen]);

  const close = () => {
    setIsOpen(false);
    setHover(null);
  };

  const goToDay = (dateStr: string) => {
    setRefDate(parseLocalDateStr(dateStr));
    setViewMode("day");
  };

  const openEvent = (id: string) => {
    const calendarReturn = { refDate: new Date(refDate), viewMode };
    close();
    openActivityDetailModal(id, calendarReturn);
  };

  const quickAdd = (dateStr: string) => {
    const id = createDraftActivity("");
    close();
    openActivityDrawer(id);

    const dateInput = document.querySelector<HTMLInputElement>("#form-activity-reservations .reservation-card .slot-date-input");
    if (dateInput) {
      dateInput.value = dateStr;
      dateInput.dispatchEvent(new Event("input", { bubbles: true }));
      dateInput.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };

  const handlers: EventHandlers = {
    onOpenDay: goToDay,
    onQuickAdd: quickAdd,
    onEventClick: openEvent,
    onHover: (act, e) => setHover({ act, anchorRect: (e.currentTarget as HTMLElement).getBoundingClientRect() }),
    onUnhover: () => setHover(null)
  };

  const navigate = (direction: number) => {
    const d = new Date(refDate);
    if (viewMode === "month" || viewMode === "list") d.setMonth(d.getMonth() + direction, 1);
    else if (viewMode === "week") d.setDate(d.getDate() + direction * 7);
    else d.setDate(d.getDate() + direction);
    setRefDate(d);
  };

  const toggleRoom = (key: string) => {
    const next = roomFilter.includes(key) ? roomFilter.filter(k => k !== key) : [...roomFilter, key];
    setRoomFilter(next);
    saveRoomFilter(next);
  };

  const showAllRooms = () => {
    setRoomFilter([]);
    saveRoomFilter([]);
  };

  // Rebuilt on every render, like the previous per-render parse: cheap, and never stale after an
  // in-place edit of an activity.
  const index = buildCalendarIndex(getActivities(), roomFilter.length > 0 ? new Set(roomFilter) : null);
  const entriesFor = (dateStr: string) => index.get(dateStr) || [];
  const filterNote = roomFilter.length > 0 ? " pour les salles choisies" : "";

  let monthLabel = "";
  let gridClass = "event-calendar-grid-month";
  let body: React.ReactNode = null;
  const today = new Date();

  if (viewMode === "month") {
    const year = refDate.getFullYear();
    const month = refDate.getMonth();
    monthLabel = `${MONTH_NAMES_FR[month]} ${year}`;

    const firstDayIndex = new Date(year, month, 1).getDay();
    const lastDay = new Date(year, month + 1, 0).getDate();
    const prevLastDay = new Date(year, month, 0).getDate();
    const isCurrentMonth = today.getFullYear() === year && today.getMonth() === month;

    const cells: React.ReactNode[] = [];
    for (let x = firstDayIndex; x > 0; x--) {
      cells.push(
        <div key={`prev-${x}`} className="event-calendar-cell other-month" aria-hidden="true">
          <div className="event-calendar-cell-daynum">{prevLastDay - x + 1}</div>
        </div>
      );
    }
    for (let i = 1; i <= lastDay; i++) {
      const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(i).padStart(2, "0")}`;
      cells.push(
        <DayCell
          key={dateStr}
          dateStr={dateStr}
          dayNum={i}
          isToday={isCurrentMonth && today.getDate() === i}
          entries={entriesFor(dateStr)}
          handlers={handlers}
        />
      );
    }
    const totalCells = firstDayIndex + lastDay;
    const nextMonthPadding = (7 - (totalCells % 7)) % 7;
    for (let j = 1; j <= nextMonthPadding; j++) {
      cells.push(
        <div key={`next-${j}`} className="event-calendar-cell other-month" aria-hidden="true">
          <div className="event-calendar-cell-daynum">{j}</div>
        </div>
      );
    }

    body = (
      <>
        {["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"].map(d => (
          <div key={d} className="event-calendar-day-header">
            {d}
          </div>
        ))}
        {cells}
      </>
    );
  } else if (viewMode === "week") {
    const weekStart = getWeekStart(refDate);
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekEnd.getDate() + 6);
    monthLabel = `${weekStart.getDate()} ${MONTH_NAMES_FR[weekStart.getMonth()]} - ${weekEnd.getDate()} ${MONTH_NAMES_FR[weekEnd.getMonth()]} ${weekEnd.getFullYear()}`;

    const headers: React.ReactNode[] = [];
    const cells: React.ReactNode[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(weekStart);
      d.setDate(d.getDate() + i);
      const dateStr = toDateStr(d);
      headers.push(
        <div key={dateStr} className="event-calendar-day-header">
          {DAY_NAMES_FR[d.getDay()].substring(0, 3)} {d.getDate()}
        </div>
      );
      cells.push(
        <DayCell
          key={dateStr}
          dateStr={dateStr}
          dayNum={null}
          isToday={toDateStr(today) === dateStr}
          tall
          entries={entriesFor(dateStr)}
          handlers={handlers}
        />
      );
    }
    body = (
      <>
        {headers}
        {cells}
      </>
    );
  } else if (viewMode === "list") {
    const year = refDate.getFullYear();
    const month = refDate.getMonth();
    monthLabel = `${MONTH_NAMES_FR[month]} ${year}`;
    gridClass = "event-calendar-grid-list";
    const lastDay = new Date(year, month + 1, 0).getDate();
    const days: { dateStr: string; entries: CalendarEntry[] }[] = [];
    for (let i = 1; i <= lastDay; i++) {
      const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(i).padStart(2, "0")}`;
      const entries = entriesFor(dateStr);
      if (entries.length > 0) days.push({ dateStr, entries });
    }
    body =
      days.length === 0 ? (
        <div className="event-calendar-day-empty">Aucune activité ce mois-ci{filterNote}.</div>
      ) : (
        days.map(({ dateStr, entries }) => (
          <section key={dateStr} className="event-calendar-list-day" aria-labelledby={`calendar-list-${dateStr}`}>
            <h4 id={`calendar-list-${dateStr}`} className={`event-calendar-list-date${toDateStr(today) === dateStr ? " today" : ""}`}>
              {longDateLabel(dateStr)}
              {toDateStr(today) === dateStr && <span className="event-calendar-list-today"> (aujourd'hui)</span>}
            </h4>
            {entries.map(entry => (
              <EntryItem key={entry.act.id} entry={entry} handlers={handlers} />
            ))}
          </section>
        ))
      );
  } else {
    const dateStr = toDateStr(refDate);
    monthLabel = `${DAY_NAMES_FR[refDate.getDay()]} ${refDate.getDate()} ${MONTH_NAMES_FR[refDate.getMonth()]} ${refDate.getFullYear()}`;
    gridClass = "event-calendar-grid-day";
    const dayEntries = entriesFor(dateStr);

    body = (
      <>
        {dayEntries.length === 0 ? (
          <div className="event-calendar-day-empty">Aucune activité prévue cette journée{filterNote}.</div>
        ) : (
          dayEntries.map(entry => <EntryItem key={entry.act.id} entry={entry} handlers={handlers} />)
        )}
        <button type="button" className="event-calendar-add-day-btn" onClick={() => quickAdd(dateStr)}>
          Créer une activité ce jour
        </button>
      </>
    );
  }

  const isShowingToday =
    viewMode === "day"
      ? toDateStr(refDate) === toDateStr(today)
      : viewMode === "week"
        ? toDateStr(getWeekStart(refDate)) === toDateStr(getWeekStart(today))
        : refDate.getFullYear() === today.getFullYear() && refDate.getMonth() === today.getMonth();
  const previousLabel = viewMode === "day" ? "Jour précédent" : viewMode === "week" ? "Semaine précédente" : "Mois précédent";
  const nextLabel = viewMode === "day" ? "Jour suivant" : viewMode === "week" ? "Semaine suivante" : "Mois suivant";

  return (
    <>
      <div
        id="calendar-modal"
        className={`modal calendar-modal${isOpen ? " active" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="calendar-modal-title"
      >
        <div className="modal-header">
          <h3 className="modal-title" id="calendar-modal-title">
            Calendrier des activités
          </h3>
          <button className="btn-icon" aria-label="Fermer" onClick={close}>
            <svg viewBox="0 0 24 24">
              <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
            </svg>
          </button>
        </div>
        <div className="modal-content">
          <div className="event-calendar-toolbar">
            <div className="event-calendar-header">
              <button type="button" className="calendar-nav-btn" aria-label={previousLabel} onClick={() => navigate(-1)}>
                &lt;
              </button>
              <span className="event-calendar-month-label" aria-live="polite">
                {monthLabel}
              </span>
              <button type="button" className="calendar-nav-btn" aria-label={nextLabel} onClick={() => navigate(1)}>
                &gt;
              </button>
              <button type="button" className="event-calendar-today-btn" disabled={isShowingToday} onClick={() => setRefDate(new Date())}>
                Aujourd'hui
              </button>
            </div>
            <div className="event-calendar-view-switch" role="group" aria-label="Affichage">
              {(["day", "week", "month", "list"] as ViewMode[]).map(v => (
                <button
                  key={v}
                  type="button"
                  className={`event-calendar-view-btn${viewMode === v ? " active" : ""}`}
                  aria-pressed={viewMode === v}
                  onClick={() => setViewMode(v)}
                >
                  {VIEW_LABELS[v]}
                </button>
              ))}
            </div>
          </div>
          <RoomFilter
            selected={roomFilter}
            open={roomsOpen}
            onToggleOpen={() => setRoomsOpen(o => !o)}
            onToggle={toggleRoom}
            onShowAll={showAllRooms}
          />
          <div className={`event-calendar-grid ${gridClass}`}>{body}</div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={close}>
            Fermer
          </button>
        </div>
        <EventHoverPreview hover={hover} />
      </div>
    </>
  );
}

let pendingCommand: Command | null = null;
let seqCounter = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCalendarCommand(): Command | null {
  return useSyncExternalStore(subscribe, () => pendingCommand);
}

function pushCommand(refDate: Date, viewMode: ViewMode) {
  pendingCommand = { seq: ++seqCounter, refDate, viewMode };
  listeners.forEach(listener => listener());
}

function openCalendarModal() {
  pushCommand(new Date(), "month");
}

function openCalendarAtDate(dateStr: string) {
  const parsed = dateStr ? parseLocalDateStr(dateStr) : null;
  if (parsed && !isNaN(parsed.getTime())) {
    pushCommand(parsed, "day");
  } else {
    openCalendarModal();
  }
}

function reopenCalendarModal(calendarReturn: { refDate: string | Date; viewMode: ViewMode }) {
  pushCommand(new Date(calendarReturn.refDate), calendarReturn.viewMode);
}

// Wires the top-bar "open calendar" button. Kept as its own function (rather than inlined at
// module load) so it's called at the same point in the bootstrap sequence as before — see main.js.
function initCalendarModal() {
  document.getElementById("open-calendar-btn")?.addEventListener("click", openCalendarModal);
}

// Wires the "view in calendar" buttons placed next to date fields in the activity form.
// Delegated on the document so buttons added later (e.g. per-room schedule cards) work without
// needing to be individually re-wired — same as the original.
function initViewCalendarButtons() {
  document.addEventListener("click", e => {
    const btn = (e.target as HTMLElement).closest(".view-calendar-btn");
    if (!btn) return;
    const targetId = btn.getAttribute("data-target");
    const input = targetId ? (document.getElementById(targetId) as HTMLInputElement | null) : null;
    openCalendarAtDate(input ? input.value.trim() : "");
  });
}

export { initCalendarModal, initViewCalendarButtons, openCalendarModal, openCalendarAtDate, reopenCalendarModal };
export type { Command };
