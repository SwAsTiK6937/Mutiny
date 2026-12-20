import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createState, step, settle, spawnPlayer, overlaps, touchesBox,
  W, WALL, FLOOR, PLATFORMS, BASE, RUN, JUMP, LIMITS, MAX_V, MIN_BOUNCE, MAX_BOUNCE,
} from "./physics.js";

const DT = 1 / 30;
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// Run n ticks with the same input for player 1 (and nothing for player 2). Returns the events seen.
function run(state, n, input = {}, events = []) {
  for (let i = 0; i < n; i++) {
    step(state, new Map([[1, input]]), DT, (event, p) => events.push({ event, id: p.id, tick: state.tick, vy: p.vy }));
  }
  return events;
}
const bottom = (p) => p.y + BASE * p.size;

test("createState builds the contract state with players on the floor", () => {
  const s = createState(2);
  assert.deepEqual(Object.keys(s), ["players", "rules", "tick", "tickRate"]);
  assert.deepEqual([s.rules, s.tick, s.tickRate], [[], 0, 30]);
  assert.deepEqual(s.players.map((p) => [p.id, p.name]), [[1, "Red"], [2, "Blue"]]);
  for (const p of s.players) {
    assert.deepEqual(Object.keys(p), ["id", "name", "x", "y", "vx", "vy", "onGround", "hasCrown", "score",
      "gravity", "speed", "jumpPower", "size"]);
    assert.equal(bottom(p), FLOOR);
    assert.equal(p.onGround, true);
  }
  assert.equal(createState(0).players.length, 0);
});

test("step advances the tick and has no networking", () => {
  const s = createState(1);
  step(s, new Map(), DT);
  step(s, {}, DT); // inputs may be a Map or a plain object
  assert.equal(s.tick, 2);
  assert.doesNotMatch(readFileSync(new URL("./physics.js", import.meta.url), "utf8"), /\bimport\b|require\(|WebSocket|express/);
});

test("running accelerates toward the input at 2400 px/s² up to 300 px/s, scaled by speed", () => {
  const s = createState(1), p = s.players[0], x0 = p.x;
  const vxs = [];
  for (let i = 0; i < 5; i++) { run(s, 1, { right: true }); vxs.push(p.vx); }
  vxs.forEach((v, i) => near(v, [80, 160, 240, 300, 300][i]));
  assert.ok(p.x > x0);
  run(s, 4, {}); // let go: decelerates the same way
  near(p.vx, 0);
  p.x = 400; p.speed = 2; // mid-arena so the wall doesn't stop it
  run(s, 8, { left: true });
  near(p.vx, -2 * RUN);
  run(s, 1, { left: true, right: true }); // both keys cancel
  near(p.vx, -2 * RUN + 80);
});

test("a launch is not cancelled instantly by input", () => {
  const s = createState(1), p = s.players[0];
  p.x = 400; p.vx = -1200;
  run(s, 1, { right: true });
  near(p.vx, -1120); // only 80 px/s per tick toward the input
  run(s, 5, { right: true });
  assert.ok(p.vx < -600, "launch still clearly visible after 6 ticks");
});

test("jumping: fires the jump event once, at full upward speed, only from the ground", () => {
  const s = createState(1), p = s.players[0];
  const events = run(s, 1, { jump: true });
  assert.deepEqual(events, [{ event: "jump", id: 1, tick: 1, vy: -JUMP }]);
  assert.equal(p.onGround, false);
  // Holding jump in the air does nothing until the player lands (~1.3 s for a full jump).
  const air = run(s, 20, { jump: true }, []);
  assert.equal(air.length, 0, "no jumps in mid-air");
  // Measure jump height on a fresh state.
  const t = createState(1), q = t.players[0];
  run(t, 1, { jump: true });
  let peak = bottom(q);
  for (let i = 0; i < 40; i++) { run(t, 1, {}); peak = Math.min(peak, bottom(q)); }
  const height = FLOOR - peak;
  // 124.7 px at 30 ticks/s: enough to clear the 120 px gap between floor and platforms.
  assert.ok(height > 120 && height < 130, `jump height ${height}`);
  assert.equal(q.onGround, true);
  assert.equal(bottom(q), FLOOR);
});

test("jumpPower and gravity multipliers change jump height", () => {
  const height = (set) => {
    const s = createState(1), p = s.players[0];
    Object.assign(p, set);
    run(s, 1, { jump: true });
    let peak = bottom(p);
    for (let i = 0; i < 120; i++) { run(s, 1, {}); peak = Math.min(peak, bottom(p)); }
    return FLOOR - peak;
  };
  const normal = height({});
  assert.ok(height({ jumpPower: 1.5 }) > normal * 1.8);
  assert.ok(height({ jumpPower: 0.5 }) < normal * 0.35);
  assert.ok(height({ gravity: 2 }) < normal * 0.6);
  assert.ok(height({ gravity: 0.5 }) > normal * 1.8);
});

test("walls stop the player and fire touchWall once per contact", () => {
  const s = createState(1), p = s.players[0];
  const events = run(s, 40, { left: true });
  assert.equal(p.x, WALL);
  assert.equal(p.vx, 0);
  assert.equal(events.filter((e) => e.event === "touchWall").length, 1, "holding into the wall fires once");
  run(s, 10, { right: true }, events);
  run(s, 30, { left: true }, events);
  assert.equal(events.filter((e) => e.event === "touchWall").length, 2, "fires again on a new contact");
  // Right wall
  p.x = W - WALL - BASE - 5;
  const right = run(s, 10, { right: true });
  assert.equal(p.x + BASE * p.size, W - WALL);
  assert.equal(right.filter((e) => e.event === "touchWall").length, 1);
});

test("a wall launch set by the touchWall event keeps the player in the arena", () => {
  const s = createState(1), p = s.players[0];
  for (let i = 0; i < 90; i++) {
    step(s, new Map([[1, { left: true }]]), DT, (event, pl) => {
      if (event === "touchWall") Object.assign(pl, { vx: 0, vy: -800, onGround: false });
    });
    assert.ok(p.x >= WALL && p.y >= 0 && bottom(p) <= FLOOR);
  }
});

test("platforms are one-way: jump up through, land on top, walk off and fall", () => {
  const [left] = PLATFORMS;
  const s = createState(1), p = s.players[0];
  p.x = left.x + 50; // under the left platform
  run(s, 1, { jump: true });
  let rose = false;
  for (let i = 0; i < 40; i++) { run(s, 1, {}); if (bottom(p) < left.y) rose = true; if (p.onGround) break; }
  assert.ok(rose, "passed up through the platform");
  assert.equal(p.onGround, true);
  assert.equal(bottom(p), left.y, "landed on top of the platform");
  run(s, 30, {}); // standing still stays on it
  assert.equal(bottom(p), left.y);
  assert.equal(p.onGround, true);
  run(s, 40, { right: true }); // walk off the right edge
  run(s, 30, {});
  assert.equal(bottom(p), FLOOR);
});

test("size changes keep the feet in place, stay centred, and never push into floor or walls", () => {
  const s = createState(1), p = s.players[0];
  p.x = 400;
  const cx = p.x + BASE / 2;
  p.size = 2;
  settle(s);
  assert.equal(bottom(p), FLOOR);
  near(p.x + BASE, cx);
  // On a platform, growing keeps the feet on the platform
  const [, , top] = PLATFORMS;
  p.size = 1; settle(s);
  p.x = top.x + 50; p.y = top.y - BASE; p.vy = 0;
  run(s, 2, {});
  assert.equal(bottom(p), top.y);
  p.size = 2.5; settle(s);
  assert.equal(bottom(p), top.y);
  run(s, 10, {});
  assert.equal(bottom(p), top.y, "still standing on the platform after growing");
  // Against a wall, growing pushes the player out of the wall, not into it
  p.size = 1; settle(s);
  run(s, 90, { left: true });
  assert.equal(p.x, WALL);
  p.size = 2.5; settle(s);
  assert.equal(p.x, WALL);
  p.x = W - WALL - BASE * 2.5; p.size = 0.5; settle(s); p.size = 2.5; settle(s);
  assert.ok(p.x + BASE * 2.5 <= W - WALL);
  // Shrinking keeps the feet too
  const b = bottom(p);
  p.size = 0.5; settle(s);
  assert.equal(bottom(p), b);
});

test("multipliers and velocities are clamped, and NaN is repaired", () => {
  const s = createState(1), p = s.players[0];
  Object.assign(p, { gravity: 99, speed: -5, jumpPower: NaN, size: 10, vx: 5000, vy: -Infinity });
  settle(s);
  assert.deepEqual([p.gravity, p.speed, p.jumpPower, p.size], [LIMITS.gravity[1], LIMITS.speed[0], 1, LIMITS.size[1]]);
  assert.deepEqual([p.vx, p.vy], [MAX_V, 0]);
  p.x = NaN; p.y = NaN; settle(s);
  assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});

test("players stay inside the arena at every allowed extreme", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const s = createState(2);
  const pick = ([min, max]) => (rnd() < 0.5 ? min : max);
  for (let t = 0; t < 6000; t++) {
    if (t % 45 === 0) for (const p of s.players) {
      for (const k of Object.keys(LIMITS)) p[k] = pick(LIMITS[k]);
      if (rnd() < 0.5) { p.vx = (rnd() * 2 - 1) * MAX_V; p.vy = (rnd() * 2 - 1) * MAX_V; }
    }
    const inputs = new Map(s.players.map((p) => [p.id, { left: rnd() < 0.4, right: rnd() < 0.4, jump: rnd() < 0.3 }]));
    step(s, inputs, DT);
    for (const p of s.players) {
      const size = BASE * p.size;
      for (const k of ["x", "y", "vx", "vy"]) assert.ok(Number.isFinite(p[k]));
      assert.ok(p.x >= WALL - 1e-9 && p.x + size <= W - WALL + 1e-9, `x ${p.x}`);
      assert.ok(p.y >= -1e-9 && p.y + size <= FLOOR + 1e-9, `y ${p.y}`);
      assert.ok(Math.abs(p.vx) <= MAX_V && Math.abs(p.vy) <= MAX_V);
    }
  }
});

test("spawnPlayer resets position and wall history", () => {
  const s = createState(2), p = s.players[1];
  run(s, 1, {});
  Object.assign(p, { x: WALL, y: 100, vx: 500, vy: 500, onGround: false, hasCrown: true });
  spawnPlayer(p, 1);
  assert.deepEqual([p.vx, p.vy, p.onGround, p.hasCrown, bottom(p)], [0, 0, true, false, FLOOR]);
  assert.ok(p.x > W / 2);
});

test("overlap tests used for crown pickup and stealing", () => {
  const [a, b] = createState(2).players;
  assert.equal(overlaps(a, b), false);
  b.x = a.x + BASE - 1;
  assert.equal(overlaps(a, b), true);
  b.x = a.x + BASE; // touching edges is not overlapping
  assert.equal(overlaps(a, b), false);
  b.size = 2; b.x = a.x - BASE * 2 + 1;
  assert.equal(overlaps(a, b), true);
  assert.equal(touchesBox(a, a.x + BASE / 2, a.y - 5, 28, 20), true);
  assert.equal(touchesBox(a, a.x + BASE / 2, a.y - 11, 28, 20), false);
});

// Step with inputs per player id; records every event with its other player.
function runAll(state, n, inputs = {}, events = []) {
  for (let i = 0; i < n; i++) {
    step(state, inputs, DT, (event, p, other) => events.push({ event, id: p.id, other: other?.id, tick: state.tick }));
  }
  return events;
}

test("land fires once when a player reaches the floor or a platform from the air, never while standing", () => {
  const s = createState(1), p = s.players[0];
  assert.deepEqual(run(s, 30, {}).filter((e) => e.event === "land"), [], "standing still never lands");
  run(s, 1, { jump: true });
  const lands = run(s, 60, {}).filter((e) => e.event === "land");
  assert.equal(lands.length, 1);
  assert.equal(p.onGround, true);
  assert.equal(bottom(p), FLOOR);
  // Onto a platform, then walking off it and landing on the floor.
  const [left] = PLATFORMS;
  const t = createState(1), q = t.players[0];
  q.x = left.x + 50;
  run(t, 1, { jump: true });
  const onPlatform = run(t, 40, {}).filter((e) => e.event === "land");
  assert.equal(onPlatform.length, 1);
  assert.equal(bottom(q), left.y);
  const off = run(t, 70, { right: true }).filter((e) => e.event === "land");
  assert.equal(off.length, 1, "walking off and landing on the floor fires once");
  assert.equal(bottom(q), FLOOR);
  // Players 3 and 4 spawn standing on platforms: no land at the start.
  assert.deepEqual(runAll(createState(4), 30).filter((e) => e.event === "land"), []);
});

test("touchPlayer fires once per new contact, for both players, with the other player", () => {
  const s = createState(2), [a, b] = s.players;
  a.x = 300; b.x = 400;
  const events = [];
  for (let i = 0; i < 30 && !events.length; i++) runAll(s, 1, { 1: { right: true } }, events);
  runAll(s, 15, {}, events); // let go: A stops while still overlapping B
  const touches = events.filter((e) => e.event === "touchPlayer");
  assert.equal(touches.length, 2, "one contact: once each way");
  assert.deepEqual(touches.map((e) => [e.id, e.other]), [[1, 2], [2, 1]]);
  assert.equal(touches[0].tick, touches[1].tick);
  assert.ok(overlaps(a, b), "still overlapping, no repeat");
  runAll(s, 20, { 1: { left: true } }, events); // apart
  assert.ok(!overlaps(a, b));
  for (let i = 0; i < 90 && events.filter((e) => e.event === "touchPlayer").length < 4; i++) {
    runAll(s, 1, { 1: { right: true } }, events); // and back
  }
  runAll(s, 3, {}, events);
  assert.equal(events.filter((e) => e.event === "touchPlayer").length, 4, "a new contact fires again");
  // 3 and 4 players: each pair is its own contact.
  for (const count of [3, 4]) {
    const t = createState(count);
    t.players.forEach((p, i) => Object.assign(p, { x: 400 + i * 10, y: FLOOR - BASE }));
    const ev = runAll(t, 3).filter((e) => e.event === "touchPlayer");
    const pairs = count * (count - 1) / 2;
    assert.equal(ev.length, 2 * pairs, count + " players");
    assert.ok(ev.every((e) => e.id !== e.other));
  }
});

test("bounce: landing rebounds at bounce times the impact speed, and always settles", () => {
  const drop = (bounce) => {
    const s = createState(1), p = s.players[0];
    Object.assign(p, { bounce, y: 100, onGround: false });
    let impact = 0, rebound = null;
    for (let i = 0; i < 90 && rebound === null; i++) {
      const before = p.vy;
      run(s, 1, {});
      if (p.onGround) { impact = before + 1800 * DT; rebound = p.vy; }
    }
    return { s, p, impact, rebound };
  };
  const flat = drop(0);
  assert.equal(flat.rebound, 0);
  const half = drop(0.5);
  near(half.rebound, -0.5 * half.impact, 1e-6);
  assert.ok(half.rebound < -MIN_BOUNCE);
  // Each bounce is a landing, and the bouncing stops.
  const lands = run(half.s, 300, {}).filter((e) => e.event === "land");
  assert.ok(lands.length >= 2, `${lands.length} more landings`);
  run(half.s, 5, {});
  assert.equal(half.p.vy, 0);
  assert.equal(half.p.onGround, true);
  // A full bounce still lets the player jump: holding jump jumps on the next contact.
  const full = drop(1);
  const jumps = run(full.s, 2, { jump: true }).filter((e) => e.event === "jump");
  assert.equal(jumps.length, 1);
  // Walls rebound too.
  const w = createState(1), q = w.players[0];
  Object.assign(q, { bounce: 0.5, x: WALL + 5, vx: -600 });
  run(w, 1, {});
  assert.equal(q.x, WALL);
  assert.ok(q.vx > MIN_BOUNCE, `vx ${q.vx}`);
});

test("bounce is capped at 0.8, so even bounce 1 or more comes to rest", () => {
  assert.equal(MAX_BOUNCE, 0.8);
  for (const bounce of [0.8, 1, 5]) {
    const s = createState(1), p = s.players[0];
    Object.assign(p, { bounce, y: 200, onGround: false }); // low enough to land below the 1200 px/s cap
    let impact = null, rebound = null;
    for (let i = 0; i < 90 && rebound === null; i++) {
      const before = p.vy;
      run(s, 1, {});
      if (p.onGround) { impact = before + 1800 * DT; rebound = p.vy; }
    }
    near(rebound, -0.8 * impact, 1e-6);
    let rested = -1;
    for (let i = 0; i < 30 * 30 && rested < 0; i++) { run(s, 1, {}); if (p.onGround && p.vy === 0) rested = i; }
    assert.ok(rested >= 0, `bounce ${bounce} came to rest`);
    run(s, 30, {});
    assert.deepEqual([p.vy, p.onGround, bottom(p)], [0, true, FLOOR], `bounce ${bounce} stays at rest`);
  }
});

test("a frozen player can't run or jump until frozenUntil, but still falls", () => {
  for (const count of [2, 3, 4]) {
    const s = createState(count), p = s.players[0];
    p.x = 400;
    p.frozenUntil = s.tick + 31; // frozen while tick < frozenUntil: ticks 1-30
    const x0 = p.x;
    const events = run(s, 30, { right: true, jump: true });
    assert.equal(p.x, x0, "no running");
    assert.equal(events.filter((e) => e.event === "jump").length, 0, "no jumping");
    assert.equal(s.players[1].x === s.players[1].x, true);
    run(s, 1, { right: true, jump: true }, events);
    assert.equal(events.filter((e) => e.event === "jump").length, 1, "moves again at frozenUntil");
    assert.ok(p.x > x0);
    // In the air when frozen: gravity still brings the player down.
    const t = createState(count), q = t.players[0];
    Object.assign(q, { y: 200, onGround: false, frozenUntil: 60 });
    run(t, 40, { left: true });
    assert.equal(bottom(q), FLOOR);
  }
});
