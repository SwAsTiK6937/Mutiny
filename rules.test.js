import test from "node:test";
import assert from "node:assert/strict";
import { PREWRITTEN, validateRule, addRule, runRules, translate } from "./rules.js";

const [heavy, wall, grow] = PREWRITTEN;
function game() {
  const players = [1, 2].map(id => ({
    id, name: String(id), x: 0, y: 0, vx: 5, vy: 0, onGround: true,
    hasCrown: id === 1, score: 0, gravity: 1, speed: 1, jumpPower: 1, size: 1
  }));
  return { players, rules: [], tick: 0, tickRate: 30 };
}

test("three valid presets and invalid inputs", () => {
  assert.equal(PREWRITTEN.length, 3);
  for (const rule of PREWRITTEN) assert.deepEqual(validateRule(rule).rule, rule);
  for (const patch of [{ name: "" }, { when: {} }, { when: { type: "every" } },
    { if: "loser" }, { do: { ...heavy.do, type: "score" } },
    { do: { ...heavy.do, target: "winner" } }, { do: { ...heavy.do, amount: NaN } },
    { do: { ...wall.do, vx: Infinity } }]) {
    assert.equal(validateRule({ ...heavy, ...patch }).ok, false);
  }
  assert.equal(validateRule(null).ok, false);
  for (const [seconds, expected] of [[0, 0.5], [50, 10]]) {
    assert.equal(validateRule({ ...heavy, when: { type: "every", seconds } }).rule.when.seconds, expected);
  }
});

test("Heavy Crown runs once per eligible player on interval", () => {
  const s = game();
  addRule(s, heavy);
  for (s.tick = 1; s.tick <= 60; s.tick++) {
    for (const p of s.players) runRules("tick", p, s);
    assert.deepEqual(s.players.map(p => p.gravity), [s.tick < 30 ? 1 : s.tick < 60 ? 1.2 : 1.4, 1]);
  }
});

test("launch clamps velocity and never triggers jump", () => {
  const s = game();
  const [p, other] = s.players;
  addRule(s, grow);
  addRule(s, { ...wall, do: { ...wall.do, vx: 5000, vy: -5000 } });
  runRules("touchWall", p, s);
  assert.deepEqual([p.vx, p.vy, p.onGround, p.size, other.onGround], [1200, -1200, false, 1, true]);
  runRules("jump", other, s);
  assert.deepEqual([p.size, other.size], [1.2, 1.2]);
});

test("conditions apply to trigger, signed effects clamp on recipient", () => {
  for (const [type, min, max] of [["gravity", .2, 3], ["speed", .3, 3], ["jumpPower", .3, 3], ["size", .5, 2.5]]) {
    for (const [target, amount, expected] of [["others", -100, min], ["crownHolder", 100, max]]) {
      const s = game();
      addRule(s, { ...grow, if: "noCrown", do: { type, target, amount } });
      for (const p of s.players) runRules("jump", p, s);
      assert.deepEqual(s.players.map(p => p[type]), [expected, 1]);
    }
  }
});

test("only a valid sixth rule evicts and resets", () => {
  const s = game();
  for (const rule of [heavy, wall, grow, grow, grow]) addRule(s, rule);
  for (const p of s.players) Object.assign(p, { gravity: 2, speed: 2, jumpPower: 2, size: 2 });
  assert.equal(addRule(s, {}).ok, false);
  assert.equal(s.players[0].speed, 2);
  addRule(s, wall);
  assert.deepEqual(s.rules, [wall, grow, grow, grow, wall]);
  assert.deepEqual(s.players, game().players);
});

test("translation uses local presets without a key and validates API responses", async t => {
  const original = process.env.ANTHROPIC_API_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  delete process.env.ANTHROPIC_API_KEY;
  for (const [text, rule] of [["heavier crown", heavy], ["wall launches you", wall], ["everyone grows when someone jumps", grow]]) {
    assert.deepEqual(await translate(text), { ok: true, rule, error: null, source: "prewritten" });
  }
  let reply = { ...wall, name: "Blast", do: { ...wall.do, vy: -5000 } };
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({
    stop_reason: "end_turn", content: [{ text: JSON.stringify({ rule: reply }) }]
  }));
  process.env.ANTHROPIC_API_KEY = "test";
  const result = await translate("blast upward");
  assert.equal(result.source, "ai");
  assert.equal(result.rule.do.vy, -1200);
  const request = JSON.parse(mock.mock.calls[0].arguments[1].body);
  assert.equal(request.model, "claude-haiku-5-5");
  assert.equal(request.output_config.format.type, "json_schema");
  assert.deepEqual(JSON.parse(request.messages[0].content), { text: "blast upward" });
  reply = { ...heavy, do: { ...heavy.do, amount: -20 } };
  const clipped = await translate("loser " + "x".repeat(150));
  assert.equal(clipped.rule.do.amount, -0.3);
  assert.equal(clipped.rule.if, "noCrown");
  const sent = JSON.parse(mock.mock.calls.at(-1).arguments[1].body);
  assert.equal(JSON.parse(sent.messages[0].content).text.length, 120);
  reply = null;
  assert.equal((await translate("turn invisible")).ok, false);
  reply = { ...heavy, do: { type: "score", target: "self", amount: 1000 } };
  assert.equal((await translate("heavier crown")).source, "prewritten");
  mock.mock.mockImplementation(async () => { throw new Error("timeout"); });
  assert.equal((await translate("wall launches you")).source, "prewritten");
});

test("summary follows validated fields and absent crown targets do nothing", () => {
  assert.equal(validateRule({ ...heavy, summary: "free points" }).rule.summary,
    "Every 1s, the crown holder gets heavier.");
  const s = game();
  s.players[0].hasCrown = false;
  addRule(s, { ...grow, do: { ...grow.do, target: "crownHolder" } });
  runRules("jump", s.players[0], s);
  assert.deepEqual(s.players.map(p => p.size), [1, 1]);
  assert.equal(validateRule({ ...grow, do: { ...grow.do, vx: NaN } }).ok, false);
});
