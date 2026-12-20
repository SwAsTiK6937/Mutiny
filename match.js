// One match's tick: movement, rules, crown, scoring and the requests rules queue in state.events.
// No sockets here: server.js owns rooms and connections and broadcasts what this returns.
import { runRules } from "./rules.js";
import { W, WALL, FLOOR, PLATFORMS, BASE, GRAVITY, MAX_V, step, settle, overlaps, touchesBox } from "./physics.js";

export const TICK_RATE = 30;
export const CROWN_HOME = { x: 480, y: 230 };
export const CROWN_W = 28, CROWN_H = 20;
export const STEAL_COOLDOWN_TICKS = 30;   // 1 second
export const DROP_BLOCK_TICKS = 60;       // the player who dropped the crown can't pick it up for 2 s
export const CROWN_POP = 360;             // px/s upward when a crown is dropped, so the fall is visible
export const TELEPORT_MIN_DISTANCE = 200; // px between old and new centre, when there is room

export function createCrown() {
  return { x: CROWN_HOME.x, y: CROWN_HOME.y, holderId: null, lastTransferTick: -999,
    dropped: false, falling: false, vy: 0, blockedId: null, blockedUntil: -1 };
}

function safeRun(state, event, player, other) {
  try { runRules(event, player, state, other); } catch (e) { console.error("runRules error:", e); }
}

// ---- isLast ----
// Every player on the lowest score is last, so ties count (at the start, everyone is last).
export function markLast(state) {
  const low = Math.min(...state.players.map((p) => p.score));
  for (const p of state.players) p.isLast = p.score === low;
}

// ---- Crown ----
export function dropCrownHome(room) {
  Object.assign(room.crown, { holderId: null, x: CROWN_HOME.x, y: CROWN_HOME.y, dropped: false, falling: false, vy: 0, blockedId: null });
  for (const p of room.state.players) p.hasCrown = false;
}

function giveCrown(room, p) {
  for (const q of room.state.players) q.hasCrown = q === p;
  Object.assign(room.crown, { holderId: p.id, lastTransferTick: room.state.tick, dropped: false, falling: false, vy: 0 });
}

// Drop the crown from the holder's head. It pops up, falls to the floor or platform below and stays
// there; the holder can't take it back for DROP_BLOCK_TICKS, anyone else can grab it at once.
export function dropCrownAt(room, holder) {
  const { crown, state } = room;
  const s = BASE * holder.size;
  for (const p of state.players) p.hasCrown = false;
  Object.assign(crown, {
    holderId: null, x: Math.max(WALL + CROWN_W / 2, Math.min(W - WALL - CROWN_W / 2, holder.x + s / 2)),
    y: Math.max(CROWN_H / 2, holder.y - CROWN_H), dropped: true, falling: true, vy: -CROWN_POP,
    blockedId: holder.id, blockedUntil: state.tick + DROP_BLOCK_TICKS, lastTransferTick: state.tick,
  });
}

// Move a falling crown: gravity, then rest on the floor or on a platform it falls onto.
export function stepCrown(crown, dt) {
  if (!crown.falling || crown.holderId !== null) return;
  crown.vy = Math.min(MAX_V, crown.vy + GRAVITY * dt);
  const prevBottom = crown.y + CROWN_H / 2;
  crown.y += crown.vy * dt;
  const bottom = crown.y + CROWN_H / 2;
  let rest = bottom >= FLOOR ? FLOOR : null;
  if (rest === null && crown.vy >= 0) {
    for (const pl of PLATFORMS) {
      if (crown.x > pl.x && crown.x < pl.x + pl.w && prevBottom <= pl.y + 0.01 && bottom >= pl.y) { rest = pl.y; break; }
    }
  }
  if (rest !== null) { crown.y = rest - CROWN_H / 2; crown.vy = 0; crown.falling = false; }
}

export function updateCrown(room) {
  const { state, crown } = room;
  // Keep crown state consistent even if a rule edits hasCrown directly.
  let holder = state.players.find((p) => p.id === crown.holderId && p.hasCrown);
  if (!holder) {
    const flagged = state.players.find((p) => p.hasCrown);
    if (flagged) giveCrown(room, flagged);
    else if (crown.holderId !== null) dropCrownHome(room);
    holder = state.players.find((p) => p.id === crown.holderId);
  }
  if (!holder) {
    for (const p of state.players) {
      if (p.id === crown.blockedId && state.tick < crown.blockedUntil) continue;
      if (touchesBox(p, crown.x, crown.y, CROWN_W, CROWN_H)) { giveCrown(room, p); return; }
    }
    return;
  }
  if (state.tick - crown.lastTransferTick < STEAL_COOLDOWN_TICKS) return;
  for (const p of state.players) {
    if (p !== holder && overlaps(p, holder)) { giveCrown(room, p); return; }
  }
}

// ---- Teleport and swap ----
const boxesOverlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

// A random spot standing on the floor or a platform, inside the arena, clear of every platform and
// every other player (with a 4 px gap). Prefers spots at least TELEPORT_MIN_DISTANCE away.
// Returns { x, y } or null when there is no room.
export function safeSpot(state, p, rand = Math.random) {
  const s = BASE * p.size;
  const surfaces = [{ x0: WALL, x1: W - WALL, y: FLOOR }, ...PLATFORMS.map((pl) => ({ x0: pl.x, x1: pl.x + pl.w, y: pl.y }))]
    .filter((f) => f.x1 - f.x0 >= s && f.y - s >= 0);
  const cx = p.x + s / 2, cy = p.y + s / 2;
  let fallback = null;
  for (let i = 0; i < 200 && surfaces.length; i++) {
    const f = surfaces[Math.floor(rand() * surfaces.length)];
    const box = { x: f.x0 + rand() * (f.x1 - f.x0 - s), y: f.y - s, w: s, h: s };
    if (PLATFORMS.some((pl) => boxesOverlap(box, pl))) continue;
    const clear = state.players.every((q) => q === p ||
      !boxesOverlap({ x: box.x - 4, y: box.y - 4, w: s + 8, h: s + 8 }, { x: q.x, y: q.y, w: BASE * q.size, h: BASE * q.size }));
    if (!clear) continue;
    if (Math.hypot(box.x + s / 2 - cx, box.y + s / 2 - cy) >= TELEPORT_MIN_DISTANCE) return { x: box.x, y: box.y };
    fallback ??= { x: box.x, y: box.y };
  }
  return fallback;
}

// Swap two players' places, feet to feet (so each stands where the other stood, whatever their sizes).
export function swapPlaces(a, b) {
  const sa = BASE * a.size, sb = BASE * b.size;
  const fa = { x: a.x + sa / 2, y: a.y + sa, onGround: a.onGround };
  const fb = { x: b.x + sb / 2, y: b.y + sb, onGround: b.onGround };
  Object.assign(a, { x: fb.x - sa / 2, y: fb.y - sa, onGround: fb.onGround });
  Object.assign(b, { x: fa.x - sb / 2, y: fa.y - sb, onGround: fa.onGround });
}

const centre = (p) => ({ x: p.x + (BASE * p.size) / 2, y: p.y + (BASE * p.size) / 2 });

// Carry out what rules queued this tick, in order, then clear the list.
// Returns visual effects for the browsers: teleport / swap flashes and crown drops.
export function carryOutEvents(room, rand = Math.random) {
  const { state, crown } = room;
  const fx = [];
  const byId = (id) => state.players.find((p) => p.id === id);
  for (const e of state.events || []) {
    if (e.type === "teleport") {
      const p = byId(e.playerId);
      const spot = p && safeSpot(state, p, rand);
      if (!spot) continue;
      const from = centre(p);
      Object.assign(p, spot, { vx: 0, vy: 0, onGround: true });
      fx.push({ type: "teleport", ids: [p.id], at: [from, centre(p)] });
    } else if (e.type === "swap") {
      const a = byId(e.playerId), b = byId(e.otherId);
      if (!a || !b || a === b) continue;
      swapPlaces(a, b);
      fx.push({ type: "swap", ids: [a.id, b.id], at: [centre(a), centre(b)] });
    } else if (e.type === "dropCrown") {
      const holder = byId(crown.holderId);
      if (!holder) continue;
      fx.push({ type: "dropCrown", ids: [holder.id], at: [centre(holder)] });
      dropCrownAt(room, holder);
    }
  }
  if (state.events) state.events.length = 0;
  return fx;
}

// ---- Tick ----
// room: { state, crown, inputs, scoring? }. Returns this tick's visual effects.
export function tickMatch(room, rand = Math.random) {
  const { state, crown } = room;
  markLast(state);
  // Movement + collisions; jump, land, touchWall and touchPlayer rules run as they happen.
  step(state, room.inputs, 1 / TICK_RATE, (event, p, other) => safeRun(state, event, p, other));
  stepCrown(crown, 1 / TICK_RATE);
  updateCrown(room);
  if (room.scoring !== false && state.tick % TICK_RATE === 0) { // flow.js turns scoring off outside rounds
    const holder = state.players.find((p) => p.id === crown.holderId);
    if (holder) holder.score += 1;
  }
  markLast(state);
  for (const p of state.players) safeRun(state, "tick", p);
  const fx = carryOutEvents(room, rand);
  settle(state); // rules and moves may have resized, launched or moved anyone
  return fx;
}
