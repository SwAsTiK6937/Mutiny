import "dotenv/config";
import express from "express";
import http from "http";
import os from "os";
import { randomUUID } from "crypto";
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
const MAX_RULE_CHARS = 120;
const REJOIN_GRACE_MS = 10000;   // a refreshed page gets its old slot back within this time

const state = { players: [], rules: [], tick: 0, tickRate: 30 };
const crown = { x: CROWN_HOME.x, y: CROWN_HOME.y, holderId: null, lastTransferTick: -999 };

// Two slots. Each keeps its player (score, colour) across a page refresh.
// slot = { token, player, ws, leftAt }
const slots = [null, null];
const lastRuleAt = new Map(); // player id -> ms of last successful rule
const writing = new Map();    // writer key ("p<id>" or "host") -> name, while translate runs
let matchGen = 0;             // bumped by reset; late translate results from before are dropped

// Per-player server-only data, kept off the contract objects.
const inputs = new Map();   // id -> { left, right, jump }
const touching = new Map(); // id -> was touching a wall last tick
const lastSize = new Map(); // id -> size last tick

let nextId = 1;

function safeRun(event, player) {
  try { runRules(event, player, state); } catch (e) { console.error("runRules error:", e); }
}

function spawn(p, i) {
  Object.assign(p, { x: SPAWN_X[i], y: FLOOR - BASE, vx: 0, vy: 0, onGround: true, hasCrown: false });
}

function resetMultipliers(p) {
  Object.assign(p, { gravity: 1, speed: 1, jumpPower: 1, size: 1 });
  lastSize.set(p.id, 1);
}

// Put a slot's player into the match.
function enterMatch(i) {
  const p = slots[i].player;
  spawn(p, i);
  lastSize.set(p.id, p.size);
  inputs.set(p.id, { left: false, right: false, jump: false });
  touching.set(p.id, false);
  if (!state.players.includes(p)) state.players.push(p);
}

function newPlayer(i) {
  return {
    id: nextId++, name: i === 0 ? "Red" : "Blue",
    x: 0, y: 0, vx: 0, vy: 0, onGround: true,
    hasCrown: false, score: 0, gravity: 1, speed: 1, jumpPower: 1, size: 1,
  };
}

// Returns the slot index for a new connection, or -1 if the match is full.
function claimSlot(ws, token) {
  const now = Date.now();
  let i = slots.findIndex((s) => s && s.token === token && !s.ws);
  if (i === -1) {
    i = slots.findIndex((s) => !s || (!s.ws && now - s.leftAt > REJOIN_GRACE_MS));
    if (i === -1) return -1;
    if (slots[i]) forget(slots[i].player.id);
    slots[i] = { token: randomUUID(), player: newPlayer(i), ws: null, leftAt: 0 };
  }
  slots[i].ws = ws;
  enterMatch(i);
  return i;
}

function forget(id) {
  inputs.delete(id); touching.delete(id); lastSize.delete(id); lastRuleAt.delete(id);
}

function leaveMatch(i) {
  const p = slots[i].player;
  if (crown.holderId === p.id) dropCrownHome();
  p.hasCrown = false;
  state.players = state.players.filter((q) => q !== p);
  slots[i].ws = null;
  slots[i].leftAt = Date.now();
}

function resetMatch() {
  matchGen++;
  state.rules.splice(0, state.rules.length);
  lastRuleAt.clear();
  writing.clear();
  dropCrownHome();
  crown.lastTransferTick = -999;
  slots.forEach((s, i) => {
    if (!s) return;
    s.player.score = 0;
    resetMultipliers(s.player);
    spawn(s.player, i);
  });
  broadcast({ type: "reset" });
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

// Players (by id) who may write a rule right now: lowest score (ties: both), off cooldown, not already waiting.
function writers() {
  if (!state.players.length) return [];
  const low = Math.min(...state.players.map((p) => p.score));
  const now = Date.now();
  return state.players
    .filter((p) => p.score === low && now - (lastRuleAt.get(p.id) || 0) >= RULE_COOLDOWN_MS)
    .filter((p) => !writing.has("p" + p.id))
    .map((p) => p.id);
}

function landRule(rule, source, byName) {
  let res;
  try { res = addRule(state, rule); } catch (e) { console.error("addRule error:", e); return false; }
  if (res && res.ok === false) return false;
  broadcast({ type: "rule", name: String(rule.name), summary: String(rule.summary ?? ""), source, by: byName });
  return true;
}

// Only reply to the one connection (nothing started, so nothing for others to clear).
function reject(ws, error) {
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: "ruleFailed", error }));
}

function submitRule(ws, player, isHost, text) {
  const key = isHost ? "host" : player ? "p" + player.id : null;
  if (!key) return;
  if (writing.has(key)) return reject(ws, "Still writing your last rule");
  if (!isHost && !writers().includes(player.id)) {
    const wait = RULE_COOLDOWN_MS - (Date.now() - (lastRuleAt.get(player.id) || 0));
    const lowest = player.score === Math.min(...state.players.map((p) => p.score));
    return reject(ws, lowest && wait > 0 ? `Wait ${Math.ceil(wait / 1000)}s before your next rule`
      : "Only the lowest scorer can write a rule");
  }
  if (typeof text !== "string" || !text.trim()) return reject(ws, "Type a rule first");
  text = text.trim();
  if (text.length > MAX_RULE_CHARS) return reject(ws, `Rules are limited to ${MAX_RULE_CHARS} characters`);

  const name = isHost ? "Host" : player.name;
  const gen = matchGen;
  writing.set(key, name);
  // Never awaited by the game loop: the match keeps running.
  Promise.resolve()
    .then(() => translate(text))
    .then((res) => {
      if (gen !== matchGen) return; // match was reset meanwhile
      if (res && res.ok && res.rule && landRule(res.rule, res.source, name)) {
        if (player) lastRuleAt.set(player.id, Date.now()); // cooldown only after success
      } else {
        broadcast({ type: "ruleFailed", by: name, error: String((res && res.error) || "Could not make that rule") });
      }
    })
    .catch((e) => {
      console.error("translate error:", e);
      if (gen === matchGen) broadcast({ type: "ruleFailed", by: name, error: "The rule translator failed. Try again." });
    })
    .finally(() => { if (gen === matchGen) writing.delete(key); });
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
    hostBusy: writing.has("host"),
    writing: [...writing.values()],
    colors: Object.fromEntries(slots.filter(Boolean).map((s, i) => [s.player.id, COLORS[slots.indexOf(s)]])),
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
  const params = new URL(req.url, "http://x").searchParams;
  const isHost = params.get("host") === "1";
  const i = claimSlot(ws, params.get("token"));
  const player = i === -1 ? null : slots[i].player;
  ws.send(JSON.stringify({ type: "welcome", id: player ? player.id : null, token: i === -1 ? null : slots[i].token,
    world: { W, H, WALL, FLOOR, PLATFORMS, BASE } }));

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "input" && player) {
      inputs.set(player.id, { left: !!msg.left, right: !!msg.right, jump: !!msg.jump });
    } else if (msg.type === "rule") {
      submitRule(ws, player, isHost, msg.text);
    } else if (msg.type === "prewritten" && isHost) {
      const rule = PREWRITTEN[msg.index];
      if (rule) landRule(rule, "prewritten", "Host");
    } else if (msg.type === "reset" && isHost) {
      resetMatch();
    }
  });

  ws.on("close", () => { if (i !== -1 && slots[i] && slots[i].ws === ws) leaveMatch(i); });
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
