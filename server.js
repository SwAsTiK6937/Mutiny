import "dotenv/config";
import express from "express";
import http from "http";
import os from "os";
import { WebSocketServer } from "ws";
import { PREWRITTEN, addRule, runRules, translate } from "./rules.js";

const PORT = 3000;

// ---- World ----
const W = 960, H = 540, WALL = 20, FLOOR = 500;
const PLATFORMS = [
  { x: 170, y: 380, w: 200, h: 16 },
  { x: 590, y: 380, w: 200, h: 16 },
  { x: 380, y: 260, w: 200, h: 16 },
];
const BASE = 32;          // player size in px at size 1
const RUN = 300;          // px/s at speed 1
const ACCEL = 2400;       // px/s² that vx moves toward the input target (keeps launches visible)
const GRAVITY = 1800;     // px/s² at gravity 1
const JUMP = 700;         // px/s at jumpPower 1
const MAX_V = 1200;       // |vx| and |vy| cap
const LIMITS = { gravity: [0.2, 3], speed: [0.3, 3], jumpPower: [0.3, 3], size: [0.5, 2.5] };
const COLORS = ["#ff3b6b", "#2fd3ff"];
const SPAWN_X = [90, W - 90 - BASE];

const CROWN_HOME = { x: 480, y: 230 };
const CROWN_W = 28, CROWN_H = 20;
const STEAL_COOLDOWN_TICKS = 30; // 1 second
const RULE_COOLDOWN_MS = 10000;

const state = { players: [], rules: [], tick: 0, tickRate: 30 };
const crown = { x: CROWN_HOME.x, y: CROWN_HOME.y, holderId: null, lastTransferTick: -999 };
const lastRuleAt = new Map(); // id -> ms of last submitted rule
const pending = new Set();    // ids waiting for translate
const hosts = new Set();      // ids that joined with ?host=1

// Per-player server-only data, kept off the contract objects.
const inputs = new Map();   // id -> { left, right, jump }
const touching = new Map(); // id -> was touching a wall last tick
const lastSize = new Map(); // id -> size last tick
const colors = new Map();   // id -> colour
const sockets = new Map();  // ws -> player id

let nextId = 1;

function safeRun(event, player) {
  try { runRules(event, player, state); } catch (e) { console.error("runRules error:", e); }
}

function addPlayer() {
  const used = new Set(state.players.map((p) => colors.get(p.id)));
  const slot = COLORS.findIndex((c) => !used.has(c));
  const id = nextId++;
  const player = {
    id, name: slot === 0 ? "Red" : "Blue",
    x: SPAWN_X[slot], y: FLOOR - BASE, vx: 0, vy: 0, onGround: true,
    hasCrown: false, score: 0, gravity: 1, speed: 1, jumpPower: 1, size: 1,
  };
  state.players.push(player);
  colors.set(id, COLORS[slot]);
  inputs.set(id, { left: false, right: false, jump: false });
  touching.set(id, false);
  lastSize.set(id, 1);
  return player;
}

function removePlayer(id) {
  if (crown.holderId === id) dropCrownHome();
  lastRuleAt.delete(id); pending.delete(id); hosts.delete(id);
  state.players = state.players.filter((p) => p.id !== id);
  inputs.delete(id); touching.delete(id); lastSize.delete(id); colors.delete(id);
}

function dropCrownHome() {
  crown.holderId = null;
  crown.x = CROWN_HOME.x; crown.y = CROWN_HOME.y;
  for (const p of state.players) p.hasCrown = false;
}

function giveCrown(p) {
  for (const q of state.players) q.hasCrown = q === p;
  crown.holderId = p.id;
  crown.lastTransferTick = state.tick;
}

function overlaps(a, b) {
  const sa = BASE * a.size, sb = BASE * b.size;
  return a.x < b.x + sb && a.x + sa > b.x && a.y < b.y + sb && a.y + sa > b.y;
}

function updateCrown() {
  // Keep crown state consistent even if a rule edits hasCrown directly.
  let holder = state.players.find((p) => p.id === crown.holderId && p.hasCrown);
  if (!holder) {
    const flagged = state.players.find((p) => p.hasCrown);
    if (flagged) giveCrown(flagged);
    else if (crown.holderId !== null) dropCrownHome();
    holder = state.players.find((p) => p.id === crown.holderId);
  }
  if (!holder) {
    for (const p of state.players) {
      const s = BASE * p.size;
      if (p.x < crown.x + CROWN_W / 2 && p.x + s > crown.x - CROWN_W / 2 &&
          p.y < crown.y + CROWN_H / 2 && p.y + s > crown.y - CROWN_H / 2) { giveCrown(p); return; }
    }
    return;
  }
  if (state.tick - crown.lastTransferTick < STEAL_COOLDOWN_TICKS) return;
  for (const p of state.players) {
    if (p !== holder && overlaps(p, holder)) { giveCrown(p); return; }
  }
}

function writers() {
  if (!state.players.length) return [];
  const low = Math.min(...state.players.map((p) => p.score));
  const now = Date.now();
  return state.players
    .filter((p) => hosts.has(p.id) ||
      (p.score === low && now - (lastRuleAt.get(p.id) || 0) >= RULE_COOLDOWN_MS))
    .filter((p) => !pending.has(p.id))
    .map((p) => p.id);
}

function landRule(rule, source, byName) {
  let res;
  try { res = addRule(state, rule); } catch (e) { console.error("addRule error:", e); return false; }
  if (res && res.ok === false) return false;
  broadcast({ type: "rule", name: rule.name, summary: rule.summary, source, by: byName });
  return true;
}

function submitRule(player, text) {
  if (!writers().includes(player.id)) return;
  text = String(text || "").slice(0, 200);
  pending.add(player.id);
  lastRuleAt.set(player.id, Date.now());
  broadcast({ type: "writing", by: player.name });
  // Never awaited by the game loop: the match keeps running.
  Promise.resolve()
    .then(() => translate(text))
    .then((res) => {
      if (res && res.ok && res.rule && landRule(res.rule, res.source, player.name)) return;
      else broadcast({ type: "ruleFailed", by: player.name, error: (res && res.error) || "Could not make that rule" });
    })
    .catch((e) => {
      console.error("translate error:", e);
      broadcast({ type: "ruleFailed", by: player.name, error: "Rule translator crashed" });
    })
    .finally(() => pending.delete(player.id));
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
function fitPlayer(p) {
  for (const [k, [min, max]] of Object.entries(LIMITS)) p[k] = clampNum(p[k], min, max, 1);
  p.vx = clampNum(p.vx, -MAX_V, MAX_V, 0);
  p.vy = clampNum(p.vy, -MAX_V, MAX_V, 0);
  const s = BASE * p.size, old = BASE * (lastSize.get(p.id) || p.size);
  if (s !== old) { p.x -= (s - old) / 2; p.y -= s - old; lastSize.set(p.id, p.size); }
  keepInside(p, s);
}

function movePlayer(p, dt) {
  fitPlayer(p);
  const s = BASE * p.size;

  const inp = inputs.get(p.id) || {};
  const dir = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
  const target = dir * RUN * p.speed;
  const diff = target - p.vx, step = ACCEL * dt;
  p.vx = Math.abs(diff) <= step ? target : p.vx + Math.sign(diff) * step;

  if (inp.jump && p.onGround) {
    p.vy = -JUMP * p.jumpPower;
    p.onGround = false;
    safeRun("jump", p);
  }

  p.vy = clampNum(p.vy + GRAVITY * p.gravity * dt, -MAX_V, MAX_V, 0);
  p.vx = clampNum(p.vx, -MAX_V, MAX_V, 0);

  // Horizontal + walls
  p.x += p.vx * dt;
  let wall = false;
  if (p.x <= WALL) { p.x = WALL; p.vx = Math.max(0, p.vx); wall = true; }
  if (p.x + s >= W - WALL) { p.x = W - WALL - s; p.vx = Math.min(0, p.vx); wall = true; }

  // Vertical + floor + ceiling + one-way platforms
  const prevBottom = p.y + s;
  p.y += p.vy * dt;
  p.onGround = false;
  if (p.y < 0) { p.y = 0; p.vy = Math.max(0, p.vy); }
  if (p.y + s >= FLOOR) { p.y = FLOOR - s; p.vy = 0; p.onGround = true; }
  else if (p.vy >= 0) {
    for (const pl of PLATFORMS) {
      if (p.x + s > pl.x && p.x < pl.x + pl.w && prevBottom <= pl.y + 0.01 && p.y + s >= pl.y) {
        p.y = pl.y - s; p.vy = 0; p.onGround = true; break;
      }
    }
  }

  if (wall && !touching.get(p.id)) safeRun("touchWall", p);
  touching.set(p.id, wall);
}
// Jump/touchWall rules can change other players mid-loop; refit everyone after movement too.
function fitAll() { for (const p of state.players) fitPlayer(p); }

function tick() {
  const dt = 1 / 30;
  state.tick++;
  for (const p of state.players) movePlayer(p, dt);
  fitAll();
  updateCrown();
  if (state.tick % 30 === 0) {
    const holder = state.players.find((p) => p.id === crown.holderId);
    if (holder) holder.score += 1;
  }
  for (const p of state.players) safeRun("tick", p);
  for (const p of state.players) fitPlayer(p); // rules may have resized or launched anyone
  broadcast({
    type: "state", state,
    crown: { x: crown.x, y: crown.y, holderId: crown.holderId },
    writers: writers(),
    pending: [...pending],
    colors: Object.fromEntries(colors),
  });
}

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const ws of wss.clients) if (ws.readyState === 1) ws.send(data);
}

// ---- Server ----
const app = express();
app.use(express.static("public"));
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

wss.on("connection", (ws, req) => {
  let player = null;
  const isHost = new URL(req.url, "http://x").searchParams.get("host") === "1";
  if (state.players.length < 2) {
    player = addPlayer();
    sockets.set(ws, player.id);
    if (isHost) hosts.add(player.id);
  }
  ws.send(JSON.stringify({ type: "welcome", id: player ? player.id : null,
    world: { W, H, WALL, FLOOR, PLATFORMS, BASE } }));

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "input" && player) {
      inputs.set(player.id, { left: !!msg.left, right: !!msg.right, jump: !!msg.jump });
    } else if (msg.type === "rule" && player) {
      submitRule(player, msg.text);
    } else if (msg.type === "prewritten" && isHost) {
      const rule = PREWRITTEN[msg.index];
      if (rule) landRule(rule, "prewritten", "Host");
    }
  });

  ws.on("close", () => {
    if (player) removePlayer(player.id);
    sockets.delete(ws);
  });
  ws.on("error", () => {});
});

// Fixed-rate loop that catches up on timer drift (Windows timers are coarse).
let nextTick = performance.now();
setInterval(() => {
  const now = performance.now();
  let n = 0;
  while (now >= nextTick && n++ < 5) { tick(); nextTick += 1000 / 30; }
  if (now - nextTick > 200) nextTick = now; // fell far behind: don't spiral
}, 5);

server.listen(PORT, () => {
  console.log(`Mutiny running:`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === "IPv4" && !a.internal) console.log(`  Network: http://${a.address}:${PORT}`);
    }
  }
  console.log(`  Host:    add ?host=1 to the link`);
});
