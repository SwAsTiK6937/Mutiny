import { test } from "node:test";
import assert from "node:assert/strict";
import { translate, validateRule } from "./rules.js";
import { DEV, HELDOUT, describeResult } from "./translate.cases.js";

async function score(cases) {
  const failures = [];
  for (const [text, expected] of cases) {
    const result = await translate(text);
    assert.equal(result.source, "parser");
    if (result.ok) assert.deepEqual(validateRule(result.rule), { ok: true, rule: result.rule, error: null });
    else assert.equal(result.rule, null);
    const got = describeResult(result, expected);
    if (got !== expected) failures.push(`${JSON.stringify(text)}: expected ${expected}, got ${got}`);
  }
  return failures;
}

test("all 70 development sentences parse as expected, offline", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected network call"); });
  assert.equal(DEV.length, 70);
  assert.deepEqual(await score(DEV), []);
  assert.equal(fetch.mock.callCount(), 0);
});

// The held-out sentences were never tuned against, so they are reported, not required.
test("held-out accuracy (reported only)", async t => {
  assert.equal(HELDOUT.length, 30);
  const failures = await score(HELDOUT);
  t.diagnostic(`held-out: ${HELDOUT.length - failures.length}/${HELDOUT.length} correct`);
  for (const f of failures) t.diagnostic("held-out miss: " + f);
});

test("errors name the missing piece instead of guessing", async () => {
  const asks = [
    ["make everyone faster", /^When should this happen\?/],
    ["every 2 seconds get bigger", /^Who should this affect\?/],
    ["when you jump", /^What should happen\?/],
    ["when you jump you get launched", /^Which way should they launch/],
    ["every second gravity changes for you", /^Should gravity go up or down\?/],
    ["every 2 seconds everyone else gets faster", /^Everyone else than whom\?/],
    ["when the king jumps the loser gets faster", /^Rules can only affect/],
  ];
  for (const [text, error] of asks) {
    const result = await translate(text);
    assert.equal(result.ok, false, text);
    assert.match(result.error, error, text);
  }
});
