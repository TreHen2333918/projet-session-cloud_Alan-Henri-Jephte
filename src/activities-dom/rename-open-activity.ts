/**
 * rename-open-activity.ts - Follows an activity that changed number while it was open.
 *
 * When two people create an activity at the same time, both can be given the same sequential
 * number; the one saved first keeps it and the other one is renumbered (renameLocalActivity in
 * state/state.ts). If that activity is open in the drawer, everything that refers to it by id —
 * the drawer's own state, the undo/redo snapshots, the visible "Numéro" field, the selection in
 * the list — is moved to the new id here, so the user can keep typing without losing anything.
 */
import { activitiesState } from "./activities-table-state.ts";
import { triggerRenameOpenActivity } from "../components/activities/ActivityDrawer.tsx";
import { getRecentlyViewedActivityIds } from "../state/state.ts";

const RECENT_ACTIVITIES_KEY = "outil_marie_recent_activities";

export function renameOpenActivityInDrawer(oldId: string, newId: string): void {
  const snapshot = activitiesState.openedActivitySnapshot;
  if (snapshot && snapshot.id === oldId) snapshot.id = newId;
  [...activitiesState.undoStack, ...activitiesState.redoStack].forEach(s => {
    if (s && s.id === oldId) s.id = newId;
  });
  if (activitiesState.selectedIds.has(oldId)) {
    activitiesState.selectedIds.delete(oldId);
    activitiesState.selectedIds.add(newId);
  }

  const internalInput = document.getElementById("form-activity-internal-id") as HTMLInputElement | null;
  if (internalInput && internalInput.value === oldId) {
    const visibleInput = document.getElementById("form-activity-id") as HTMLInputElement | null;
    if (visibleInput && visibleInput.value === oldId) visibleInput.value = newId;
    triggerRenameOpenActivity(oldId, newId);
  }

  try {
    const recent = getRecentlyViewedActivityIds();
    if (recent.includes(oldId)) {
      localStorage.setItem(RECENT_ACTIVITIES_KEY, JSON.stringify(recent.map(id => (id === oldId ? newId : id))));
    }
  } catch {
    // localStorage unavailable: the "recently viewed" list just keeps the old number.
  }
}
