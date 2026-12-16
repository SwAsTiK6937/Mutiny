import "dotenv/config";
import express from "express";
import http from "http";
import os from "os";
import { randomUUID, randomInt } from "crypto";
import { WebSocketServer } from "ws";
import { PREWRITTEN, addRule, runRules, translate } from "./rules.js";
import { W, H, WALL, FLOOR, PLATFORMS, BASE, createState, createPlayer, spawnPlayer, step, settle, overlaps, touchesBox } from "./physics.js";

const PORT = Number(process.env.PORT) || 3000;

// ---- Settings (arena, movement and collision live in physics.js) ----
const MAX_PLAYERS = 4;
const COLORS = ["#ff3b6b", "#2fd3ff", "#4dff7a", "#ff9f1c"]; // Red, Blue, Green, Orange
const CROWN_HOME = { x: 480, y: 230 };
const CROWN_W = 28, CROWN_H = 20;
const STEAL_COOLDOWN_TICKS = 30; // 1 second
const RULE_COOLDOWN_MS = 10000;
const MAX_RULE_CHARS = 120;
const REJOIN_GRACE_MS = 10000;   // a refreshed page gets its old slot back within this time
const EMPTY_ROOM_MS = 60000;     // an empty room is deleted after this long
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const CODE_LENGTH = 5;

let nextId = 1; // player ids increase across all rooms

// ---- Rooms ----
// Everything a match needs lives in its room, so rooms never share rules, scores or players.
// slot = { token, player, ws, leftAt }
const rooms = new Map(); // code -> room

function newCode() {
  let code;
  do code = Array.from({ length: CODE_LENGTH }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("");
  while (rooms.has(code));
  return code;
}

function createRoom() {
  const room = {
    code: newCode(),
    state: createState(0),
    crown: { x: CROWN_HOME.x, y: CROWN_HOME.y, holderId: null, lastTransferTick: -999 },
    slots: Array(MAX_PLAYERS).fill(null),
    inputs: new Map(),     // player id -> { left, right, jump }
    lastRuleAt: new Map(), // player id -> ms of last successful rule
    writing: new Map(),    // player id -> name, while translate runs
    matchGen: 0,           // bumped by reset; late translate results from before are dropped
    hostSlot: null,        // slot index of the host
    emptySince: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

const connected = (s) => s && s.ws;

function safeRun(room, event, player) {
  try { runRules(event, player, room.state); } catch (e) { console.error("runRules error:", e); }
}

function resetMultipliers(p) {
  Object.assign(p, { gravity: 1, speed: 1, jumpPower: 1, size: 1 });
}

function enterMatch(room, i) {
  const p = room.slots[i].player;
  spawnPlayer(p, i);
  room.inputs.set(p.id, { left: false, right: false, jump: false });
  if (!room.state.players.includes(p)) room.state.players.push(p);
}

// Returns the slot index for a new connection, or -1 if the room is full.
function claimSlot(room, ws, token) {
  const now = Date.now();
  // A page refresh can connect before the server sees the old connection close:
  // the token proves it's the same player, so take the slot over and close the old one.
  let i = token ? room.slots.findIndex((s) => s && s.token === token) : -1;
  if (i !== -1 && room.slots[i].ws) {
    const old = room.slots[i].ws;
    room.slots[i].ws = null;
    old.close();
  }
  if (i === -1) {
    i = room.slots.findIndex((s) => !s || (!s.ws && now - s.leftAt > REJOIN_GRACE_MS));
    if (i === -1) return -1;
    if (room.slots[i]) forget(room, room.slots[i].player.id);
    room.slots[i] = { token: randomUUID(), player: createPlayer(i, nextId++), ws: null, leftAt: 0 };
  }
  room.slots[i].ws = ws;
  room.emptySince = null;
  if (room.hostSlot === null) room.hostSlot = i;
  enterMatch(room, i);
  return i;
}

function forget(room, id) {
  room.inputs.delete(id); room.lastRuleAt.delete(id); room.writing.delete(id);
}

function leaveMatch(room, i) {
  const p = room.slots[i].player;
  if (room.crown.holderId === p.id) dropCrownHome(room);
  p.hasCrown = false;
  room.state.players = room.state.players.filter((q) => q !== p);
  room.slots[i].ws = null;
  room.slots[i].leftAt = Date.now();
  if (!room.slots.some(connected)) room.emptySince = Date.now();
}

// Once a slot's player hasn't come back within the grace time: free the slot, and if it was
// the host, the next connected player in slot order becomes host. Delete rooms empty for 60 s.
function sweepRooms() {
  const now = Date.now();
  for (const room of rooms.values()) {
    room.slots.forEach((s, i) => {
      if (s && !s.ws && now - s.leftAt > REJOIN_GRACE_MS) { forget(room, s.player.id); room.slots[i] = null; }
    });
    const old = room.hostSlot;
    if (old !== null && !room.slots[old]) {
      room.hostSlot = null;
      for (let k = 1; k < MAX_PLAYERS; k++) {
        const idx = (old + k) % MAX_PLAYERS;
        if (connected(room.slots[idx])) { room.hostSlot = idx; break; }
      }
    }
    if (room.emptySince !== null && now - room.emptySince >= EMPTY_ROOM_MS) {
      room.matchGen++; // drop any translation still in flight
      rooms.delete(room.code);
    }
  }
}

function hostId(room) {
  const s = room.hostSlot !== null ? room.slots[room.hostSlot] : null;
  return s ? s.player.id : null;
}

function resetMatch(room) {
  room.matchGen++;
  room.state.rules.splice(0, room.state.rules.length);
  room.lastRuleAt.clear();
  room.writing.clear();
  dropCrownHome(room);
  room.crown.lastTransferTick = -999;
  room.slots.forEach((s, i) => {
    if (!s) return;
    s.player.score = 0;
    resetMultipliers(s.player);
    spawnPlayer(s.player, i);
  });
  broadcast(room, { type: "reset" });
}

// ---- Crown ----
function dropCrownHome(room) {
  room.crown.holderId = null;
  room.crown.x = CROWN_HOME.x; room.crown.y = CROWN_HOME.y;
  for (const p of room.state.players) p.hasCrown = false;
}

function giveCrown(room, p) {
  for (const q of room.state.players) q.hasCrown = q === p;
  room.crown.holderId = p.id;
  room.crown.lastTransferTick = room.state.tick;
}

function updateCrown(room) {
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
      if (touchesBox(p, crown.x, crown.y, CROWN_W, CROWN_H)) { giveCrown(room, p); return; }
    }
    return;
  }
  if (state.tick - crown.lastTransferTick < STEAL_COOLDOWN_TICKS) return;
  for (const p of state.players) {
    if (p !== holder && overlaps(p, holder)) { giveCrown(room, p); return; }
  }
}

// ---- Rules ----
// Players (by id) who may write a rule right now: the host, or the lowest score (ties: all)
// off cooldown; never while their last rule is still translating.
function writers(room) {
  const { players } = room.state;
  if (!players.length) return [];
  const low = Math.min(...players.map((p) => p.score));
  const now = Date.now(), host = hostId(room);
  return players
    .filter((p) => p.id === host ||
      (p.score === low && now - (room.lastRuleAt.get(p.id) || 0) >= RULE_COOLDOWN_MS))
    .filter((p) => !room.writing.has(p.id))
    .map((p) => p.id);
}

function landRule(room, rule, source, byName) {
  let res;
  try { res = addRule(room.state, rule); } catch (e) { console.error("addRule error:", e); return false; }
  if (res && res.ok === false) return false;
  broadcast(room, { type: "rule", name: String(rule.name), summary: String(rule.summary ?? ""), source, by: byName });
  return true;
}

// Only reply to the one connection (nothing started, so nothing for others to clear).
function reject(ws, error) {
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: "ruleFailed", error }));
}

function submitRule(room, ws, player, text) {
  if (room.writing.has(player.id)) return reject(ws, "Still writing your last rule");
  if (!writers(room).includes(player.id)) {
    const wait = RULE_COOLDOWN_MS - (Date.now() - (room.lastRuleAt.get(player.id) || 0));
    const lowest = player.score === Math.min(...room.state.players.map((p) => p.score));
    return reject(ws, lowest && wait > 0 ? `Wait ${Math.ceil(wait / 1000)}s before your next rule`
      : "Only the lowest scorer can write a rule");
  }
  if (typeof text !== "string" || !text.trim()) return reject(ws, "Type a rule first");
  text = text.trim();
  if (text.length > MAX_RULE_CHARS) return reject(ws, `Rules are limited to ${MAX_RULE_CHARS} characters`);

  const name = player.name;
  const gen = room.matchGen;
  room.writing.set(player.id, name);
  // Never awaited by the game loop: the match keeps running.
  Promise.resolve()
    .then(() => translate(text))
    .then((res) => {
      if (gen !== room.matchGen) return; // match was reset or room deleted meanwhile
      if (res && res.ok && res.rule && landRule(room, res.rule, res.source, name)) {
        room.lastRuleAt.set(player.id, Date.now()); // cooldown only after success (the host ignores it)
      } else {
        broadcast(room, { type: "ruleFailed", by: name, error: String((res && res.error) || "Could not make that rule") });
      }
    })
    .catch((e) => {
      console.error("translate error:", e);
      if (gen === room.matchGen) broadcast(room, { type: "ruleFailed", by: name, error: "The rule translator failed. Try again." });
    })
    .finally(() => { if (gen === room.matchGen) room.writing.delete(player.id); });
}

// ---- Tick ----
function tickRoom(room) {
  const { state, crown } = room;
  // Movement + collisions; jump/touchWall rules run at the moment they happen.
  step(state, room.inputs, 1 / 30, (event, p) => safeRun(room, event, p));
  updateCrown(room);
  if (state.tick % 30 === 0) {
    const holder = state.players.find((p) => p.id === crown.holderId);
    if (holder) holder.score += 1;
  }
  for (const p of state.players) safeRun(room, "tick", p);
  settle(state); // tick rules may have resized or launched anyone
  broadcast(room, {
    type: "state", state,
    crown: { x: crown.x, y: crown.y, holderId: crown.holderId },
    hostId: hostId(room),
    writers: writers(room),
    writing: [...room.writing.values()],
    colors: Object.fromEntries(room.slots.flatMap((s, i) => (s ? [[s.player.id, COLORS[i]]] : []))),
    slots: Object.fromEntries(room.slots.flatMap((s, i) => (s ? [[s.player.id, i]] : []))),
  });
}

function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const s of room.slots) if (s && s.ws && s.ws.readyState === 1) s.ws.send(data);
}

// ---- Server ----
const app = express();
app.use(express.static("public"));
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

function refuse(ws, reason) {
  ws.send(JSON.stringify({ type: "error", reason }));
  ws.close();
}

wss.on("connection", (ws, req) => {
  ws.on("error", () => {});
  const params = new URL(req.url, "http://x").searchParams;
  const room = params.get("create") === "1" ? createRoom()
    : rooms.get(String(params.get("room") || "").trim().toUpperCase());
  if (!room) return refuse(ws, "notFound");
  const i = claimSlot(room, ws, params.get("token"));
  if (i === -1) return refuse(ws, "full");
  const slot = room.slots[i], player = slot.player;
  ws.send(JSON.stringify({ type: "welcome", id: player.id, token: slot.token, room: room.code,
    world: { W, H, WALL, FLOOR, PLATFORMS, BASE } }));

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== "object" || room.slots[i] !== slot || slot.ws !== ws) return;
    const isHost = player.id === hostId(room);
    if (msg.type === "input") {
      room.inputs.set(player.id, { left: !!msg.left, right: !!msg.right, jump: !!msg.jump });
    } else if (msg.type === "rule") {
      submitRule(room, ws, player, msg.text);
    } else if (msg.type === "prewritten" && isHost) {
      const rule = PREWRITTEN[msg.index];
      if (rule) landRule(room, rule, "prewritten", player.name);
    } else if (msg.type === "reset" && isHost) {
      resetMatch(room);
    }
  });

  ws.on("close", () => { if (room.slots[i] === slot && slot.ws === ws) leaveMatch(room, i); });
});

// Fixed-rate loop that catches up on timer drift (Windows timers are coarse).
let nextTick = performance.now();
setInterval(() => {
  const now = performance.now();
  let n = 0;
  while (now >= nextTick && n++ < 5) {
    for (const room of rooms.values()) tickRoom(room);
    nextTick += 1000 / 30;
  }
  if (now - nextTick > 200) nextTick = now; // fell far behind: don't spiral
}, 5);
setInterval(sweepRooms, 1000);

server.listen(PORT, () => {
  console.log(`Mutiny running:`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === "IPv4" && !a.internal) console.log(`  Network: http://${a.address}:${PORT}`);
    }
  }
});
