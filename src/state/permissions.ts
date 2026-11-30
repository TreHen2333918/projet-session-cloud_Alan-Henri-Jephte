/**
 * permissions.ts - Role-based view access. The role comes from the signed-in user's
 * /members/{uid} document (see services/auth.ts and firestore.rules).
 *
 * This only decides which views the UI shows. Real enforcement of who may read or write data is
 * Firestore's security rules, once the data lives there.
 */
import { getSignedInRole } from "../services/auth.ts";

export type UserRole = "full_access" | "dashboard_only";

// Views each role may see, by the same view ids used in Sidebar.tsx's NAV_ITEMS / App.tsx's
// currentView. A role with no entry here (like "full_access") is treated as unrestricted — every
// current and future view — rather than requiring every role to enumerate the full view list, so
// adding a new view later can't silently lock existing "full_access" users out of it.
const RESTRICTED_VIEWS: Partial<Record<UserRole, string[]>> = {
  dashboard_only: ["dashboard"]
};

// Debug-only override for previewing the restricted role. Not surfaced in the UI: in the browser
// console run
//   localStorage.setItem("outil_marie_role_override_debug", "dashboard_only")
// then reload. It can only restrict: a signed-in "dashboard_only" user can't use it to get
// "full_access".
const ROLE_OVERRIDE_KEY = "outil_marie_role_override_debug";

function getDebugOverride(): UserRole | null {
  try {
    const override = typeof localStorage !== "undefined" ? localStorage.getItem(ROLE_OVERRIDE_KEY) : null;
    if (override === "dashboard_only" || override === "full_access") return override;
  } catch {
    // localStorage unavailable (e.g. the Node test environment).
  }
  return null;
}

// The signed-in user's role from /members/{uid} (services/auth.ts). With no signed-in user (the
// test environment — the real app never renders without one, see AuthGate.tsx) it falls back to
// the debug override or "full_access".
export function getCurrentUserRole(): UserRole {
  const signedIn = getSignedInRole();
  const override = getDebugOverride();
  if (signedIn === "dashboard_only") return "dashboard_only";
  if (signedIn === "full_access") return override === "dashboard_only" ? "dashboard_only" : "full_access";
  return override || "full_access";
}

export function canAccessView(viewId: string, role: UserRole = getCurrentUserRole()): boolean {
  const restrictedTo = RESTRICTED_VIEWS[role];
  return !restrictedTo || restrictedTo.includes(viewId);
}
