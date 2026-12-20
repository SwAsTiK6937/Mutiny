import test from "node:test";
import assert from "node:assert/strict";
import { addRule } from "./rules.js";
import { createState, W, WALL, FLOOR, PLATFORMS, BASE } from "./physics.js";
import {
  createCrown, markLast, safeSpot, swapPlaces, carryOutEvents, tickMatch, stepCrown, updateCrown,
  CROWN_H, DROP_BLOCK_TICKS,
} from "./match.js";

const room = (count) => ({ state: createState(count), crown: createCrown(), inputs: new Map() });
const add = (r, when, condition, action) => {
  when = typeof when === "string" ? { type: when } : when;
  const result = addRule(r.state, { name: "Test", summary: "Test", when, if: condition, do: action });
  assert.ok(result.ok, result.error);
};
const ticks = (r, n, inputs = {}) => {
  const fx = [];
  for (let i = 0; i < n; i++) {
    r.inputs = new Map(Object.entries(inputs).map(([id, v]) => [Number(id), v]));
    fx.push(...tickMatch(r));
  }
  return fx;
};
const bottom = (p) => p.y + BASE * p.size;
const box = (p) => ({ x: p.x, y: p.y, w: BASE * p.size, h: BASE * p.size });
const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
// Seeded random numbers, so failures can be replayed.
const seeded = (seed) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const giveCrownTo = (r, p) => { for (const q of r.state.players) q.hasCrown = q === p; r.crown.holderId = p.id; };

test("the engine caps bounce at 0.8: a +1 rule gives 0.8, and two of them stay at 0.8", () => {
  const r = room(2);
  add(r, "jump", "always", { type: "bounce", target: "self", amount: 1 });
  assert.equal(r.state.rules[0].do.amount, 0.8, "the rule's amount is clamped to the range");
  const [p] = r.state.players;
  for (let i = 0; i < 2; i++) { ticks(r, 1, { [p.id]: { jump: true } }); ticks(r, 120); }
  assert.equal(p.bounce, 0.8);
  assert.equal(p.onGround, true);
  assert.equal(p.vy, 0, "and the player came to rest");
});

test("isLast marks every player on the lowest score, ties included, with 2 to 4 players", () => {
  for (const count of [2, 3, 4]) {
    const r = room(count);
    markLast(r.state);
    assert.ok(r.state.players.every((p) => p.isLast), "everyone ties at 0");
    r.state.players.forEach((p, i) => { p.score = 5 - (i % 2 ? 0 : 3); });
    markLast(r.state);
    assert.deepEqual(r.state.players.map((p) => p.isLast), r.state.players.map((_, i) => i % 2 === 0));
  }
  // The server tick keeps it up to date as the crown holder scores.
  const r = room(3);
  giveCrownTo(r, r.state.players[0]);
  ticks(r, 30);
  assert.deepEqual(r.state.players.map((p) => [p.score, p.isLast]), [[1, false], [0, true], [0, true]]);
});

test("teleport spots stand on the floor or a platform, clear of platforms and other players", () => {
  const rand = seeded(17);
  for (const count of [2, 3, 4]) {
    for (let trial = 0; trial < 500; trial++) {
      const r = room(count);
      for (const p of r.state.players) {
        p.size = 0.5 + rand() * 2;
        const s = BASE * p.size;
        Object.assign(p, { x: WALL + rand() * (W - 2 * WALL - s), y: rand() * (FLOOR - s) });
      }
      const p = r.state.players[0], s = BASE * p.size;
      const spot = safeSpot(r.state, p, rand);
      if (!spot) continue;
      const b = { x: spot.x, y: spot.y, w: s, h: s };
      assert.ok(b.x >= WALL && b.x + s <= W - WALL && b.y >= 0, "inside the arena");
      const feet = b.y + s;
      const surface = feet === FLOOR || PLATFORMS.some((pl) => feet === pl.y && b.x >= pl.x && b.x + s <= pl.x + pl.w);
      assert.ok(surface, "standing fully on the floor or a platform");
      assert.ok(!PLATFORMS.some((pl) => hit(b, pl)), "not inside a platform");
      assert.ok(r.state.players.every((q) => q === p || !hit(b, box(q))), "not inside another player");
    }
  }
});

test("teleport and swap events move players, return flashes and empty the list", () => {
  for (const count of [2, 3, 4]) {
    const r = room(count);
    const [a, b] = r.state.players;
    a.x = 100; b.x = 700; b.size = 2;
    const fa = { x: a.x + BASE / 2, y: bottom(a) }, fb = { x: b.x + BASE, y: bottom(b) };
    r.state.events = [{ type: "swap", playerId: a.id, otherId: b.id }];
    let fx = carryOutEvents(r, seeded(3));
    assert.deepEqual([a.x + BASE / 2, bottom(a)], [fb.x, fb.y], "a stands where b stood");
    assert.deepEqual([b.x + BASE, bottom(b)], [fa.x, fa.y], "b stands where a stood");
    assert.equal(fx[0].type, "swap");
    assert.deepEqual(fx[0].ids, [a.id, b.id]);
    assert.deepEqual(r.state.events, []);

    const before = { x: a.x, y: a.y };
    r.state.events = [{ type: "teleport", playerId: a.id }];
    fx = carryOutEvents(r, seeded(5));
    assert.equal(fx[0].type, "teleport");
    assert.ok(Math.hypot(a.x - before.x, a.y - before.y) >= 200, "far enough to see");
    assert.equal(a.onGround, true);
    assert.deepEqual(r.state.events, []);
  }
  // A swapped pair keeps their sizes and both stay on their feet.
  const [p, q] = room(2).state.players;
  Object.assign(q, { size: 1.5, x: 500, y: 380 - BASE * 1.5 });
  swapPlaces(p, q);
  assert.equal(bottom(p), 380);
  assert.equal(bottom(q), FLOOR);
});

test("a dropped crown pops off the holder's head, falls to the ground, and the holder can't grab it back for 2 s", () => {
  for (const count of [2, 3, 4]) {
    const r = room(count);
    const [holder, other] = r.state.players;
    holder.x = 400; other.x = 700;
    giveCrownTo(r, holder);
    r.state.events = [{ type: "dropCrown" }];
    const fx = carryOutEvents(r);
    assert.equal(fx[0].type, "dropCrown");
    assert.equal(r.crown.holderId, null);
    assert.ok(r.state.players.every((p) => !p.hasCrown));
    assert.equal(r.crown.x, holder.x + BASE / 2, "dropped where the holder is");
    assert.ok(r.crown.y < holder.y, "starts at the holder's head");
    assert.ok(r.crown.falling && r.crown.vy < 0, "pops up first");
    const ys = [];
    for (let i = 0; i < 40; i++) { ticks(r, 1); ys.push(r.crown.y); }
    assert.ok(Math.min(...ys) < ys[0], "rises");
    assert.equal(r.crown.falling, false, "comes to rest");
    assert.equal(r.crown.y + CROWN_H / 2, FLOOR, "on the floor");
    assert.equal(r.crown.holderId, null, "the dropper stood on it for 40 ticks and couldn't take it");
    ticks(r, DROP_BLOCK_TICKS - 40);
    assert.equal(r.crown.holderId, holder.id, "after 2 s the holder may take it again");
  }
  // Anyone else may grab it straight away, and it lands on a platform if it falls onto one.
  const r = room(2);
  const [holder, other] = r.state.players;
  const [left] = PLATFORMS;
  Object.assign(holder, { x: left.x + 80, y: left.y - BASE });
  giveCrownTo(r, holder);
  r.state.events = [{ type: "dropCrown" }];
  carryOutEvents(r);
  for (let i = 0; i < 40; i++) stepCrown(r.crown, 1 / 30);
  assert.equal(r.crown.y + CROWN_H / 2, left.y, "rests on the platform");
  Object.assign(other, { x: r.crown.x - BASE / 2, y: r.crown.y - BASE / 2 });
  r.state.tick++;
  updateCrown(r);
  assert.equal(r.crown.holderId, other.id);
});

test("every new trigger and effect works through real rules and the match tick, with 2, 3 and 4 players", () => {
  for (const count of [2, 3, 4]) {
    // land -> freeze: jump, land, then can't move.
    let r = room(count);
    add(r, "land", "always", { type: "freeze", target: "self", amount: 1 });
    let [p] = r.state.players;
    p.x = 400;
    ticks(r, 1, { [p.id]: { jump: true } });
    for (let i = 0; i < 60 && !(p.frozenUntil > r.state.tick); i++) ticks(r, 1);
    assert.ok(p.frozenUntil > r.state.tick, "landing froze the player");
    const x0 = p.x;
    ticks(r, 10, { [p.id]: { right: true, jump: true } });
    assert.equal(p.x, x0, "frozen players don't move");
    assert.equal(p.onGround, true, "or jump");

    // touchPlayer -> swap: run into another player.
    r = room(count);
    add(r, "touchPlayer", "always", { type: "swap", target: "self" });
    let [a, b] = r.state.players;
    a.x = 300; b.x = 360;
    let fx = [];
    for (let i = 0; i < 30 && !fx.length; i++) fx = ticks(r, 1, { [a.id]: { right: true } });
    assert.equal(fx[0]?.type, "swap", "touching swapped");
    assert.deepEqual([...fx[0].ids].sort(), [a.id, b.id].sort());

    // isLast -> speed: only players on the lowest score speed up; ties count.
    r = room(count);
    add(r, { type: "every", seconds: 1 }, "isLast", { type: "speed", target: "self", amount: 0.2 });
    r.state.players[0].score = 3;
    ticks(r, 30);
    assert.deepEqual(r.state.players.map((q) => q.speed), r.state.players.map((_, i) => (i === 0 ? 1 : 1.2)));

    // every -> teleport: positions change to safe spots.
    r = room(count);
    add(r, { type: "every", seconds: 0.5 }, "always", { type: "teleport", target: "self" });
    const starts = r.state.players.map((q) => [q.x, q.y]);
    fx = ticks(r, 15);
    assert.equal(fx.filter((f) => f.type === "teleport").length, count);
    r.state.players.forEach((q, i) => assert.notDeepEqual([q.x, q.y], starts[i]));
    for (const q of r.state.players) assert.ok(!PLATFORMS.some((pl) => hit(box(q), pl)));

    // jump + hasCrown -> dropCrown: the crown falls.
    r = room(count);
    add(r, "jump", "hasCrown", { type: "dropCrown", target: "self" });
    [a] = r.state.players;
    a.x = 400;
    giveCrownTo(r, a);
    fx = ticks(r, 1, { [a.id]: { jump: true } });
    assert.equal(fx[0]?.type, "dropCrown");
    assert.equal(r.crown.holderId, null);
    assert.equal(r.crown.falling, true);

    // touchWall -> bounce: the next landing rebounds.
    r = room(count);
    add(r, "touchWall", "always", { type: "bounce", target: "self", amount: 0.6 });
    [a] = r.state.players;
    ticks(r, 30, { [a.id]: { left: true } });
    assert.equal(a.bounce, 0.6);
    ticks(r, 1, { [a.id]: { jump: true } });
    let rebounds = 0;
    for (let i = 0; i < 60; i++) { ticks(r, 1); if (a.onGround && a.vy < 0) rebounds++; }
    assert.ok(rebounds >= 1, "bounced on landing");

    // isAirborne + land is false at landing; isAirborne + every applies mid-jump.
    r = room(count);
    add(r, { type: "every", seconds: 0.5 }, "isAirborne", { type: "size", target: "self", amount: 0.2 });
    [a] = r.state.players;
    a.x = 400;
    ticks(r, 1, { [a.id]: { jump: true } });
    ticks(r, 14);
    assert.equal(a.size, 1.2);
    assert.ok(r.state.players.slice(1).every((q) => q.size === 1));
  }
});

test("random rules with every trigger, condition and effect keep 2-4 player matches valid", () => {
  const rand = seeded(2024);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const effects = ["gravity", "speed", "jumpPower", "size", "bounce", "launch", "freeze", "teleport", "swap", "dropCrown"];
  const seenFx = new Set();
  for (const count of [2, 3, 4]) {
    for (let match = 0; match < 15; match++) {
      const r = room(count);
      for (let i = 0; i < 5; i++) {
        const type = pick(effects);
        const action = { type, target: pick(["self", "others", "everyone", "crownHolder"]) };
        if (type === "launch") Object.assign(action, { vx: pick([-800, 0, 800]), vy: pick([-800, 0, 800]) });
        else if (type === "freeze") action.amount = 0.5;
        else if (!["teleport", "swap", "dropCrown"].includes(type)) action.amount = pick([-0.4, 0.4]);
        const event = pick(["every", "jump", "land", "touchWall", "touchPlayer"]);
        add(r, event === "every" ? { type: event, seconds: pick([0.5, 1]) } : event,
          pick(["always", "hasCrown", "noCrown", "isLast", "isAirborne"]), action);
      }
      for (let t = 0; t < 600; t++) {
        const inputs = {};
        for (const p of r.state.players) inputs[p.id] = { left: rand() < 0.4, right: rand() < 0.5, jump: rand() < 0.15 };
        for (const f of ticks(r, 1, inputs)) seenFx.add(f.type);
        const { players, events } = r.state;
        assert.deepEqual(events, [], "events are cleared every tick");
        const holders = players.filter((p) => p.hasCrown);
        assert.ok(holders.length <= 1);
        assert.equal(holders[0]?.id ?? null, r.crown.holderId);
        for (const p of players) {
          const s = BASE * p.size;
          assert.ok([p.x, p.y, p.vx, p.vy, p.bounce].every(Number.isFinite));
          assert.ok(p.x >= WALL - 1e-9 && p.x + s <= W - WALL + 1e-9 && p.y >= -1e-9 && p.y + s <= FLOOR + 1e-9);
        }
      }
    }
  }
  assert.deepEqual([...seenFx].sort(), ["dropCrown", "swap", "teleport"]);
});
