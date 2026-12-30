// Run with: node --test 'tests/frontend/*.test.mts'
import assert from "node:assert/strict";
import test from "node:test";

import { findInstalledVersion } from "../../frontend/src/pluginReinstall.ts";

const version = (name: string) => ({
  name,
  hash: `hash-${name}`,
  artifact: null,
});
const lookup = (
  plugins: { name: string; versions: { name: string }[] }[],
  failed: string[] = [],
  stale = [],
) => ({
  plugins: plugins as never[],
  failed,
  stale,
});

test("reinstall uses the exact installed version and never another one", () => {
  const result = findInstalledVersion(
    lookup([
      { name: "Plugin", versions: [version("1.1.0"), version("1.0.1")] },
    ]),
    "Plugin",
    "1.0.1",
  );
  assert.deepEqual(result, { version: version("1.0.1") });

  assert.deepEqual(
    findInstalledVersion(
      lookup([{ name: "Plugin", versions: [version("1.1.0")] }]),
      "Plugin",
      "1.0.1",
    ),
    { error: "not_found" },
  );
});

test("a missing version is separate from an unanswered store", () => {
  const missing = lookup([{ name: "Plugin", versions: [version("1.0.0")] }]);
  assert.deepEqual(findInstalledVersion(missing, "LocalOnly", "1.0.1"), {
    error: "not_found",
  });
  assert.deepEqual(
    findInstalledVersion(
      { ...missing, failed: ["https://store"] },
      "LocalOnly",
      "1.0.1",
    ),
    {
      error: "store_unavailable",
    },
  );
  assert.deepEqual(
    findInstalledVersion(
      { ...missing, stale: [{ url: "https://store" }] },
      "Plugin",
      "1.0.1",
    ),
    {
      error: "store_unavailable",
    },
  );
  assert.deepEqual(
    findInstalledVersion(
      { ...missing, failed: ["https://store"] },
      "Plugin",
      "1.0.0",
    ),
    {
      version: version("1.0.0"),
    },
  );
});
