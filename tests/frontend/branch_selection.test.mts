// Run with: node --test 'tests/frontend/*.test.mts'
import assert from "node:assert/strict";
import test from "node:test";

import { applyBranch } from "../../frontend/src/branchSelection.ts";

test("a failed save keeps the saved channel and does not run the check", async () => {
  let checked = false;
  const result = await applyBranch(
    2,
    0,
    async () => {
      throw new Error("read-only");
    },
    async () => {
      checked = true;
    },
  );
  assert.deepEqual(result, { value: 0, saved: 0, error: "save" });
  assert.equal(checked, false);
});

test("a failed check keeps the saved channel and reports a check error", async () => {
  const result = await applyBranch(
    2,
    0,
    async () => {},
    async () => {
      throw new Error("no valid release branch found");
    },
  );
  assert.deepEqual(result, { value: 2, saved: 2, error: "check" });
});

test("a later retry succeeds without a stale error", async () => {
  let fail = true;
  const result = await applyBranch(
    2,
    0,
    async () => {},
    async () => {
      if (fail) throw new Error("offline");
    },
  );
  assert.equal(result.error, "check");
  fail = false;
  assert.deepEqual(
    await applyBranch(
      2,
      2,
      async () => {},
      async () => {},
    ),
    { value: 2, saved: 2 },
  );
});
