import test from "node:test";
import assert from "node:assert/strict";

import { computeAttentionCounts, formatPeriodLabel } from "../src/dashboard.ts";

const YEAR = "2025-2026";
const ALL_QUARTERS = [1, 2, 3, 4];

test("attention counts drafts and waiting submissions of the period, and GL issues by status", () => {
  const activities = [
    { name: "A", date_start: "2025-08-01", state: "brouillon" },
    { name: "B", date_start: "2025-08-01", state: "soumise" },
    { name: "C", date_start: "2025-08-01", state: "brouillon", deleted: true },
    { name: "D", date_start: "2024-08-01", state: "brouillon" } // other fiscal year
  ];
  const counts = computeAttentionCounts(activities, YEAR, ALL_QUARTERS, [{ status: "diff" }, { status: "unlogged" }, { status: "unlogged" }, { status: "valid" }]);
  assert.deepEqual(counts, { drafts: 1, awaitingClient: 1, glDiff: 1, glUnlogged: 2, glUnentered: 0 });
});

test("formats the period label", () => {
  assert.equal(formatPeriodLabel(YEAR, ALL_QUARTERS), "Année 2025-2026");
  assert.equal(formatPeriodLabel(YEAR, [2, 1]), "T1–T2 2025-2026");
  assert.equal(formatPeriodLabel(YEAR, [1, 3]), "T1, T3 2025-2026");
  assert.equal(formatPeriodLabel(YEAR, []), "Aucun trimestre · 2025-2026");
});
