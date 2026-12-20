import { test } from "node:test";
import assert from "node:assert/strict";
import { translate, validateRule } from "./rules.js";
import { DEV, HELDOUT, HELDOUT2, describeResult } from "./translate.cases.js";

async function score(cases) {
  const failures = [];
  for (const [text, expected] of cases) {
    const result = await translate(text);
    assert.equal(result.source, "parser");
    if (result.ok) assert.deepEqual(validateRule(result.rule), { ok: true, rule: result.rule, error: null });
    else assert.equal(result.rule, null);
    const got = describeResult(result, expected);
    if (got !== expected) failures.push(`${result.ok ? "SILENT " : ""}${JSON.stringify(text)}: expected ${expected}, got ${got}`);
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
for (const [label, cases] of [["held-out 1", HELDOUT], ["held-out 2", HELDOUT2]]) {
  test(`${label} accuracy (reported only)`, async t => {
    assert.equal(cases.length, 30);
    const failures = await score(cases);
    t.diagnostic(`${label}: ${cases.length - failures.length}/${cases.length} correct, ${failures.filter((f) => f.startsWith("SILENT")).length} silent wrong rules`);
    for (const f of failures) t.diagnostic(`${label} miss: ${f}`);
  });
}

test("words that would change the rule are named, never dropped", async () => {
  const unknown = [
    ["when you jump you do not get faster", "not"],
    ["every second the player who is not the king gets faster", "not"],
    ["every second the king gets less fast", "less"],
    ["when the king gets near a wall he gets faster", "near"],
    ["every second the player who isn't the king gets faster", "isn't"],
    ["Every second the player who ISN’T the king gets faster", "ISN’T"],
    ["only the king gets heavier every second", "only"],
    ["every second the king gets faster twice", "twice"],
    ["every second everyone under the king gets faster", "under"],
    ["the king gets faster once he jumps", "once"],
    ["you get faster before you land", "before"],
    ["after you land you get faster", "after"],
    ["every second the king gets faster until the end", "until"],
    ["you get heavier while the king jumps", "while"],
  ];
  for (const [text, word] of unknown) {
    const result = await translate(text);
    assert.equal(result.ok, false, text);
    assert.equal(result.error, `I don't understand '${word}'. Try saying it another way.`, text);
  }
});

test("a player named in the trigger is the condition or the touched player, never the target", async () => {
  // Named before the trigger verb (active or passive): the condition.
  const rules = [
    ["when the loser jumps the king gets heavier", "jump isLast gravity+ crownHolder"],
    ["when the loser jumps he gets heavier", "jump isLast gravity+ self"],
    ["when the king gets bumped he shrinks", "touchPlayer hasCrown size- self"],
    ["when the king bumps into someone he teleports", "touchPlayer hasCrown teleport self"],
    ["when you get hit you freeze", "touchPlayer always freeze self"],
  ];
  for (const [text, expected] of rules) assert.equal(describeResult(await translate(text), expected), expected, text);
  // The player being touched can't be checked: an error, never a rule about them.
  for (const text of ["bumping the king teleports you", "touching the loser makes you faster",
    "when the king bumps the loser he grows", "jab koi raja se takraye to use gayab kar do"]) {
    const result = await translate(text);
    assert.equal(result.ok, false, text);
    assert.match(result.error, /^Rules can't check who gets touched/, text);
  }
});

test("jumping over a wall is not touching it: it gives an error, not a rule", async () => {
  for (const text of ["jump over a wall", "when you jump over a wall you get faster", "jumping over a wall makes you faster"]) {
    const result = await translate(text);
    assert.equal(result.ok, false, text);
    assert.equal(result.rule, null, text);
  }
});

test("intensity words, chat shorthand, Hinglish pronouns and synonyms", async () => {
  const cases = [
    ["the queen jumps very much higher every 2 seconds", "every:2 hasCrown jumpPower+0.5 self"],
    ["when u land ur speed goes up", "land always speed+ self"],
    ["jab raja jump kare to use upar uda do", "jump hasCrown launch:up self"],
    ["jab koi takraye usko freeze kar do", "touchPlayer always freeze self"],
    ["every 3 seconds all players except the loser get bigger", "every:3 isLast size+ others"],
    ["every 2 seconds everyone but not the king gets lighter", "every:2 hasCrown gravity- others"],
    ["sab ko king ke alawa har second tez kar do", "every:1 hasCrown speed+ others"],
    ["every 2 seconds the losing player gets bigger", "every:2 isLast size+ self"],
    ["crownless players grow every second", "every:1 noCrown size+ self"],
    ["when you jump you get stuck", "jump always freeze self"],
    ["when someone lands you are frozen for 2 seconds", "land always freeze:2 self"],
    ["when you get bumped you teleport", "touchPlayer always teleport self"],
    ["make the king super fast every second", "every:1 hasCrown speed+0.5 self"],
    ["everyone gets a super jump when the king lands", "land hasCrown jumpPower+ everyone"],
  ];
  for (const [text, expected] of cases) assert.equal(describeResult(await translate(text), expected), expected, text);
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
