import "dotenv/config";
import express from "express";
import http from "http";
import os from "os";
import { randomUUID } from "crypto";
import { WebSocketServer } from "ws";
import { PREWRITTEN, addRule, runRules, translate } from "./rules.js";
import { W, H, WALL, FLOOR, PLATFORMS, BASE, createState, createPlayer, spawnPlayer, step, settle, overlaps, touchesBox } from "./physics.js";

const PORT = Number(process.env.PORT) || 3000;

// ---- World (arena, movement and collision live in physics.js) ----
const COLORS = ["#ff3b6b", "#2fd3ff"];

const CROWN_HOME = { x: 480, y: 230 };
const CROWN_W = 28, CROWN_H = 20;
const STEAL_COOLDOWN_TICKS = 30; // 1 second
const RULE_COOLDOWN_MS = 10000;
const MAX_RULE_CHARS = 120;
const REJOIN_GRACE_MS = 10000;   // a refreshed page gets its old slot back within this time

const state = createState(0); // players join through slots below
const crown = { x: CROWN_HOME.x, y: CROWN_HOME.y, holderId: null, lastTransferTick: -999 };

// Two slots. Each keeps its player (score, colour) across a page refresh.
// slot = { token, player, ws, leftAt }
const slots = [null, null];
const lastRuleAt = new Map(); // player id -> ms of last successful rule
const writing = new Map();    // writer key ("p<id>" or "host") -> name, while translate runs
let matchGen = 0;             // bumped by reset; late translate results from before are dropped

const inputs = new Map();   // player id -> { left, right, jump }

let nextId = 1;

function safeRun(event, player) {
  try { runRules(event, player, state); } catch (e) { console.error("runRules error:", e); }
}

function resetMultipliers(p) {
  Object.assign(p, { gravity: 1, speed: 1, jumpPower: 1, size: 1 });
}

// Put a slot's player into the match.
function enterMatch(i) {
  const p = slots[i].player;
  spawnPlayer(p, i);
  inputs.set(p.id, { left: false, right: false, jump: false });
  if (!state.players.includes(p)) state.players.push(p);
}

function newPlayer(i) {
  return createPlayer(i, nextId++);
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
  inputs.delete(id); lastRuleAt.delete(id);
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
    spawnPlayer(s.player, i);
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
      if (touchesBox(p, crown.x, crown.y, CROWN_W, CROWN_H)) { giveCrown(p); return; }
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

function tick() {
  // Movement + collisions; jump/touchWall rules run at the moment they happen.
  step(state, inputs, 1 / 30, safeRun);
  updateCrown();
  if (state.tick % 30 === 0) {
    const holder = state.players.find((p) => p.id === crown.holderId);
    if (holder) holder.score += 1;
  }
  for (const p of state.players) safeRun("tick", p);
  settle(state); // tick rules may have resized or launched anyone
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
