// Run with: node --test 'tests/frontend/*.test.mts'
import assert from "node:assert/strict";
import test from "node:test";

import { reconcilePluginOrder } from "../../frontend/src/pluginOrder.ts";

test("new plugin names are appended once at the end and keep their arrival order", () => {
  const first = reconcilePluginOrder(["A", "B"], ["A", "B", "New", "New"]);
  assert.deepEqual(first, ["A", "B", "New"]);
  assert.deepEqual(reconcilePluginOrder(first, ["A", "B", "New", "Second"]), [
    "A",
    "B",
    "New",
    "Second",
  ]);
});

test("existing positions and manual reorder are preserved", () => {
  assert.deepEqual(reconcilePluginOrder(["B", "A"], ["A", "B"]), ["B", "A"]);
  const order = ["A", "B"];
  assert.equal(reconcilePluginOrder(order, ["B", "A"]), order);
});

test("an update or removal does not move or re-add a name", () => {
  assert.deepEqual(reconcilePluginOrder(["A", "B", "C"], ["A", "C"]), [
    "A",
    "B",
    "C",
  ]);
  assert.deepEqual(reconcilePluginOrder(["A", "B"], ["A", "B"]), ["A", "B"]);
});
