// Checks the fictional demo data set (demo/donnees-fictives.json, from
// scripts/generate-demo-data.ts) with the app's own code: it must pass the backup validator, and
// every activity's distributions must add up to the subtotal the app itself computes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dom } from "./dom-mock.ts";
import "./indexeddb-mock.ts";

test.after(() => dom.window.close());

import { validateBackupSchema } from "../src/services/backup/validation.ts";
import { setAppState } from "../src/state/state.ts";
import { computeActivityFinancials } from "../src/activities-dom/financial-summary.ts";

const data = JSON.parse(readFileSync(new URL("../demo/donnees-fictives.json", import.meta.url), "utf8"));

test("the demo data passes the app's backup validation", () => {
  const result = validateBackupSchema(data);
  assert.equal(result.valid, true, result.error ?? "");
});

test("every demo activity's distributions match the app's computed subtotal", () => {
  setAppState(data);
  for (const act of data.activities) {
    if (act.distributions.length === 0) continue;
    const { subtotal } = computeActivityFinancials(act);
    const distributed = act.distributions.reduce((sum: number, d: any) => sum + d.amount, 0);
    assert.ok(Math.abs(subtotal - distributed) < 0.01, `${act.id} (${act.name}): sous-total ${subtotal} ≠ distribué ${distributed}`);
  }
});

test("demo activity states follow their dates and billed ones carry an invoice reference", () => {
  for (const act of data.activities) {
    assert.ok(act.id.startsWith("demo-"));
    assert.ok(act.date_start <= act.date_end);
    if (act.state === "facturee" || act.state === "terminee") {
      assert.ok(act.date_end < "2026-11-30", `${act.id} facturée avant d'avoir eu lieu`);
      assert.ok(act.distributions.every((d: any) => /^RI\d{6}$/.test(d.reference)), `${act.id} sans référence de facture`);
    }
    if (act.state === "brouillon" || act.state === "soumise") assert.equal(act.distributions.length, 0);
  }
});
