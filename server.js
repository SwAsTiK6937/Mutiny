import express from "express";
import http from "http";
import os from "os";
import { randomUUID, randomInt } from "crypto";
import { WebSocketServer } from "ws";
import { PREWRITTEN, addRule, translate, buildRule } from "./rules.js";
import { BUILDER } from "./parser.js";
import { W, H, WALL, FLOOR, PLATFORMS, BASE, createState, createPlayer } from "./physics.js";
import { createCrown, dropCrownHome, tickMatch } from "./match.js";
import * as flow from "./flow.js";

const PORT = Number(process.env.PORT) || 3000;

// ---- Settings (arena and movement live in physics.js; crown, events and the tick in match.js) ----
const MAX_PLAYERS = 4;
const COLORS = ["#ff3b6b", "#2fd3ff", "#4dff7a", "#ff9f1c"]; // Red, Blue, Green, Orange
const MAX_RULE_CHARS = 120;
// MUTINY_TIME_SCALE=0.1 makes every match timer 10x shorter (for testing). Timers live in flow.js.
const TIME_SCALE = Number(process.env.MUTINY_TIME_SCALE) || 1;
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
    crown: createCrown(),
    slots: Array(MAX_PLAYERS).fill(null),
    inputs: new Map(),     // player id -> { left, right, jump }
    flow: flow.createFlow({
      roundSeconds: flow.ROUND_SECONDS * TIME_SCALE,
      writeSeconds: flow.WRITE_SECONDS * TIME_SCALE,
      vetoSeconds: flow.VETO_SECONDS * TIME_SCALE,
    }),
    hostSlot: null,        // slot index of the host
    emptySince: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

const connected = (s) => s && s.ws;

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
  flow.joinPlayer(room, i); // plays now, or watches until the next match
  return i;
}

function forget(room, id) {
  broadcastAll(room, flow.removePlayer(room, id, room.state.tick));
  room.inputs.delete(id);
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
      room.flow.gen++; // drop any rule still being checked
      rooms.delete(room.code);
    }
  }
}

function hostId(room) {
  const s = room.hostSlot !== null ? room.slots[room.hostSlot] : null;
  return s ? s.player.id : null;
}

// ---- Rules ----
// The host's test keys 1-3: add a ready-made rule straight away, in any phase.
function landRule(room, rule, source, byName) {
  let res;
  try { res = addRule(room.state, rule); } catch (e) { console.error("addRule error:", e); return false; }
  if (res && res.ok === false) return false;
  broadcast(room, { type: "rule", name: String(rule.name), summary: String(rule.summary ?? ""), source, by: byName });
  return true;
}

// Only reply to the one connection (nothing started, so nothing for others to clear).
function reject(ws, error, type = "ruleFailed") {
  if (ws.readyState === 1) ws.send(JSON.stringify({ type, error }));
}

// A submission is either { text } from the box or { build } from the builder's dropdowns.
function ruleInput(msg) {
  if (msg.build && typeof msg.build === "object" && !Array.isArray(msg.build)) return { build: msg.build };
  if (typeof msg.text !== "string" || !msg.text.trim()) return { error: "Type a rule first" };
  const text = msg.text.trim();
  if (text.length > MAX_RULE_CHARS) return { error: `Rules are limited to ${MAX_RULE_CHARS} characters` };
  return { text };
}

function checkRule(input) {
  return Promise.resolve()
    .then(() => (input.build ? buildRule(input.build) : translate(input.text)))
    .catch((e) => { console.error("rule check error:", e); return { ok: false, error: "The rule checker failed. Try again." }; });
}

// flow.js decides who may write and when; the browser only shows the box.
function submitRule(room, ws, player, msg) {
  const refusal = flow.writeRefusal(room, player.id);
  if (refusal) return reject(ws, refusal);
  const input = ruleInput(msg);
  if (input.error) return reject(ws, input.error);
  const token = flow.beginRule(room);
  // Never awaited by the game loop: the match keeps running.
  checkRule(input).then((res) => broadcastAll(room, flow.finishRule(room, token, res, room.state.tick)));
}

// The plain English sentence a rule would become, shown before it's submitted. Changes nothing.
function previewRule(ws, msg) {
  const input = ruleInput(msg);
  const reply = (r) => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: "preview", id: msg.id ?? null, ...r })); };
  if (input.error) return reply({ ok: false, error: input.error });
  checkRule(input).then((res) => reply(res && res.ok && res.rule
    ? { ok: true, sentence: String(res.rule.summary) }
    : { ok: false, error: String(res?.error || "Could not make that rule") }));
}

// ---- Tick ----
function tickRoom(room) {
  const { state, crown } = room;
  room.scoring = room.flow.phase === "round"; // no points in the lobby, between rounds or after the match
  const fx = tickMatch(room); // movement, rules, crown, scoring and queued teleports, swaps and drops
  const messages = flow.update(room, state.tick); // rounds, writing and veto timers
  broadcast(room, {
    type: "state", state, fx,
    crown: { x: crown.x, y: crown.y, holderId: crown.holderId, dropped: crown.dropped, falling: crown.falling },
    hostId: hostId(room),
    flow: flow.view(room, state.tick),
    writers: flow.writers(room),
    online: room.slots.filter(connected).map((s) => s.player.id),
    colors: Object.fromEntries(room.slots.flatMap((s, i) => (s ? [[s.player.id, COLORS[i]]] : []))),
    slots: Object.fromEntries(room.slots.flatMap((s, i) => (s ? [[s.player.id, i]] : []))),
  });
  broadcastAll(room, messages);
}

function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const s of room.slots) if (s && s.ws && s.ws.readyState === 1) s.ws.send(data);
}

function broadcastAll(room, messages) {
  for (const m of messages) broadcast(room, m);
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
    world: { W, H, WALL, FLOOR, PLATFORMS, BASE }, builder: BUILDER }));

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== "object" || room.slots[i] !== slot || slot.ws !== ws) return;
    const isHost = player.id === hostId(room);
    if (msg.type === "input") {
      room.inputs.set(player.id, { left: !!msg.left, right: !!msg.right, jump: !!msg.jump });
    } else if (msg.type === "rule") {
      submitRule(room, ws, player, msg);
    } else if (msg.type === "preview") {
      previewRule(ws, msg);
    } else if (msg.type === "veto") {
      const res = flow.veto(room, player.id, room.state.tick);
      if (res.ok) broadcastAll(room, res.messages); else reject(ws, res.error, "refused");
    } else if ((msg.type === "start" || msg.type === "rematch") && isHost) {
      const res = (msg.type === "start" ? flow.startMatch : flow.rematch)(room, room.state.tick);
      if (res.ok) broadcastAll(room, res.messages); else reject(ws, res.error, "refused");
    } else if (msg.type === "prewritten" && isHost) { // test key: rule goes live at once
      const rule = PREWRITTEN[msg.index];
      if (rule) landRule(room, rule, "prewritten", player.name);
    } else if (msg.type === "reset" && isHost) { // test key R: back to the lobby
      broadcastAll(room, flow.backToLobby(room));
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
