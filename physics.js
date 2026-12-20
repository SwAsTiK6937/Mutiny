// Movement and collision for Mutiny. No networking here: server.js owns sockets, rules and the crown.
// Units: x, y are a player's top-left corner in px; vx, vy are px/s; negative vy is up.

export const W = 960, H = 540, WALL = 20, FLOOR = 500;
export const PLATFORMS = [
  { x: 170, y: 380, w: 200, h: 16 },
  { x: 590, y: 380, w: 200, h: 16 },
  { x: 380, y: 260, w: 200, h: 16 },
];
export const BASE = 32;          // player size in px at size 1
export const RUN = 300;          // px/s at speed 1
export const ACCEL = 2400;       // px/s² that vx moves toward the input target (keeps launches visible)
export const GRAVITY = 1800;     // px/s² at gravity 1
export const JUMP = 700;         // px/s at jumpPower 1
export const MAX_V = 1200;       // |vx| and |vy| cap
export const MIN_BOUNCE = 120;   // px/s: a rebound slower than this just stops, so bouncing always settles
export const MAX_BOUNCE = 0.8;   // each rebound loses at least 20% of its speed, so a player always comes to rest
export const LIMITS = { gravity: [0.2, 3], speed: [0.3, 3], jumpPower: [0.3, 3], size: [0.5, 2.5] };
// Slots 0-1 start on the floor; 2-3 on the side platforms, clear of the rule text box.
export const SPAWN_X = [90, W - 90 - BASE, 254, 674];
const SPAWN_Y = [FLOOR - BASE, FLOOR - BASE, 380 - BASE, 380 - BASE];
export const NAMES = ["Red", "Blue", "Green", "Orange"];

// Per-player physics memory, kept off the contract objects (so it is never sent to browsers).
const lastSize = new WeakMap(); // player -> size at the last fit, to grow/shrink around the feet
const touching = new WeakMap(); // player -> was touching a wall after the last step
const contacts = new WeakMap(); // state -> Set of "id:id" pairs overlapping after the last step

export function createPlayer(slot, id = slot + 1) {
  const p = {
    id, name: NAMES[slot] ?? `P${slot + 1}`,
    x: 0, y: 0, vx: 0, vy: 0, onGround: true,
    hasCrown: false, score: 0, gravity: 1, speed: 1, jumpPower: 1, size: 1,
  };
  spawnPlayer(p, slot);
  return p;
}

export function createState(playerCount = 0) {
  const players = [];
  for (let i = 0; i < playerCount; i++) players.push(createPlayer(i));
  return { players, rules: [], tick: 0, tickRate: 30 };
}

// Put a player at its slot's spawn point, at rest, and forget old size/wall history.
export function spawnPlayer(p, slot) {
  Object.assign(p, { x: SPAWN_X[slot] ?? SPAWN_X[0], y: SPAWN_Y[slot] ?? SPAWN_Y[0], vx: 0, vy: 0, onGround: true, hasCrown: false });
  lastSize.set(p, p.size);
  touching.set(p, false);
}

function clampNum(v, min, max, fallback) {
  return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
}

// Keep a player fully inside the arena (walls, floor, ceiling).
function keepInside(p, s) {
  p.x = clampNum(p.x, WALL, W - WALL - s, WALL);
  p.y = clampNum(p.y, 0, FLOOR - s, FLOOR - s);
}

// Make a player valid after anything (a rule, a reset) may have changed it:
// numbers finite and in range, resized around the feet, fully inside the arena.
export function fitPlayer(p) {
  for (const [k, [min, max]] of Object.entries(LIMITS)) p[k] = clampNum(p[k], min, max, 1);
  p.vx = clampNum(p.vx, -MAX_V, MAX_V, 0);
  p.vy = clampNum(p.vy, -MAX_V, MAX_V, 0);
  const s = BASE * p.size, old = BASE * (lastSize.get(p) || p.size);
  if (s !== old) { p.x -= (s - old) / 2; p.y -= s - old; lastSize.set(p, p.size); }
  keepInside(p, s);
}

export function settle(state) {
  for (const p of state.players) fitPlayer(p);
}

// A rebound at the player's bounce (0-0.8); too slow a rebound stops instead.
function rebound(v, p) {
  const out = Math.abs(v) * clampNum(p.bounce, 0, MAX_BOUNCE, 0);
  return out >= MIN_BOUNCE ? out : 0;
}

function movePlayer(p, inp, dt, onEvent, tick) {
  fitPlayer(p);
  const s = BASE * p.size;
  const wasGround = p.onGround;
  // Frozen (contract: while tick < frozenUntil): no running or jumping, but gravity still applies.
  const frozen = tick < (p.frozenUntil || 0);

  if (frozen) p.vx = 0;
  else {
    const dir = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    const target = dir * RUN * p.speed;
    const diff = target - p.vx, step = ACCEL * dt;
    p.vx = Math.abs(diff) <= step ? target : p.vx + Math.sign(diff) * step;
  }

  if (!frozen && inp.jump && p.onGround) {
    p.vy = -JUMP * p.jumpPower;
    p.onGround = false;
    onEvent("jump", p);
  }

  p.vy = clampNum(p.vy + GRAVITY * p.gravity * dt, -MAX_V, MAX_V, 0);
  p.vx = clampNum(p.vx, -MAX_V, MAX_V, 0);

  // Horizontal + walls
  p.x += p.vx * dt;
  let wall = false;
  if (p.x <= WALL) { p.x = WALL; p.vx = p.vx < 0 ? rebound(p.vx, p) : p.vx; wall = true; }
  if (p.x + s >= W - WALL) { p.x = W - WALL - s; p.vx = p.vx > 0 ? 0 - rebound(p.vx, p) : p.vx; wall = true; }

  // Vertical + floor + ceiling + one-way platforms
  const prevBottom = p.y + s;
  p.y += p.vy * dt;
  p.onGround = false;
  if (p.y < 0) { p.y = 0; p.vy = p.vy < 0 ? rebound(p.vy, p) : p.vy; }
  // Landing: with bounce, the player rebounds but counts as grounded for this tick (so it can jump).
  if (p.y + s >= FLOOR) { p.y = FLOOR - s; p.vy = 0 - rebound(p.vy, p); p.onGround = true; }
  else if (p.vy >= 0) {
    for (const pl of PLATFORMS) {
      if (p.x + s > pl.x && p.x < pl.x + pl.w && prevBottom <= pl.y + 0.01 && p.y + s >= pl.y) {
        p.y = pl.y - s; p.vy = 0 - rebound(p.vy, p); p.onGround = true; break;
      }
    }
  }

  // land fires once, when the player reaches the floor or a platform from the air (each bounce counts).
  if (p.onGround && !wasGround) onEvent("land", p);
  // touchWall fires once, when wall contact begins.
  if (wall && !touching.get(p)) onEvent("touchWall", p);
  touching.set(p, wall);
}

// Advance one tick: bump state.tick, move every player in order, then refit everyone
// (event rules can change other players mid-loop).
// inputs: Map or object of player id -> { left, right, jump }.
// onEvent(event, player, other) is called for "jump", "land" and "touchWall" as they happen, and
// for "touchPlayer" once per new contact, after everyone has moved: first for the player earlier
// in state.players with the other as `other`, then the other way round.
export function step(state, inputs, dt, onEvent = () => {}) {
  state.tick++;
  for (const p of state.players) {
    const inp = (inputs && (typeof inputs.get === "function" ? inputs.get(p.id) : inputs[p.id])) || {};
    movePlayer(p, inp, dt, onEvent, state.tick);
  }
  settle(state);
  const before = contacts.get(state) || new Set(), now = new Set(), started = [];
  const { players } = state;
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i], b = players[j];
      if (!overlaps(a, b)) continue;
      const key = Math.min(a.id, b.id) + ":" + Math.max(a.id, b.id);
      now.add(key);
      if (!before.has(key)) started.push([a, b]);
    }
  }
  contacts.set(state, now);
  for (const [a, b] of started) {
    if (players.includes(a) && players.includes(b)) { onEvent("touchPlayer", a, b); onEvent("touchPlayer", b, a); }
  }
  if (started.length) settle(state);
}

// ---- Collision tests used by the crown logic ----
export function overlaps(a, b) {
  const sa = BASE * a.size, sb = BASE * b.size;
  return a.x < b.x + sb && a.x + sa > b.x && a.y < b.y + sb && a.y + sa > b.y;
}

// Does player p touch a w x h box centred on (cx, cy)?
export function touchesBox(p, cx, cy, w, h) {
  const s = BASE * p.size;
  return p.x < cx + w / 2 && p.x + s > cx - w / 2 && p.y < cy + h / 2 && p.y + s > cy - h / 2;
}
