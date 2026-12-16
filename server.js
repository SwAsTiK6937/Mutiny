import "dotenv/config";
import express from "express";
import http from "http";
import os from "os";
import { WebSocketServer } from "ws";
import { PREWRITTEN, addRule, runRules, translate } from "./rules-stub.js";

const PORT = 3000;

// ---- World ----
const W = 960, H = 540, WALL = 20, FLOOR = 500;
const PLATFORMS = [
  { x: 170, y: 380, w: 200, h: 16 },
  { x: 590, y: 380, w: 200, h: 16 },
  { x: 380, y: 260, w: 200, h: 16 },
];
const BASE = 32;          // player size in px at size 1
const RUN = 320;          // px/s at speed 1
const ACCEL = 12;         // how fast vx approaches the input target (per second)
const GRAVITY = 1800;     // px/s² at gravity 1
const JUMP = 720;         // px/s at jumpPower 1
const MAX_FALL = 1500;
const COLORS = ["#ff3b6b", "#2fd3ff"];
const SPAWN_X = [90, W - 90 - BASE];

const state = { players: [], rules: [], tick: 0, tickRate: 30 };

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
  state.players = state.players.filter((p) => p.id !== id);
  inputs.delete(id); touching.delete(id); lastSize.delete(id); colors.delete(id);
}

function num(v, fallback) { return Number.isFinite(v) ? v : fallback; }

function movePlayer(p, dt) {
  // Keep multipliers sane if a rule sets garbage.
  p.gravity = num(p.gravity, 1); p.speed = num(p.speed, 1);
  p.jumpPower = num(p.jumpPower, 1); p.size = Math.max(0.2, num(p.size, 1));
  p.vx = num(p.vx, 0); p.vy = num(p.vy, 0);

  // Grow/shrink around the feet so size changes don't push through floors.
  const s = BASE * p.size, old = BASE * lastSize.get(p.id);
  if (s !== old) { p.x -= (s - old) / 2; p.y -= s - old; lastSize.set(p.id, p.size); }

  const inp = inputs.get(p.id);
  const dir = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
  const target = dir * RUN * p.speed;
  p.vx += (target - p.vx) * Math.min(1, ACCEL * dt);

  if (inp.jump && p.onGround) {
    p.vy = -JUMP * p.jumpPower;
    p.onGround = false;
    safeRun("jump", p);
  }

  p.vy = Math.min(MAX_FALL, p.vy + GRAVITY * p.gravity * dt);

  // Horizontal + walls
  p.x += p.vx * dt;
  let wall = false;
  if (p.x < WALL) { p.x = WALL; p.vx = Math.max(0, p.vx); wall = true; }
  if (p.x + s > W - WALL) { p.x = W - WALL - s; p.vx = Math.min(0, p.vx); wall = true; }

  // Vertical + floor + one-way platforms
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

function tick() {
  const dt = 1 / 30;
  state.tick++;
  for (const p of state.players) movePlayer(p, dt);
  for (const p of state.players) safeRun("tick", p);
  broadcast({
    type: "state", state,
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

wss.on("connection", (ws) => {
  let player = null;
  if (state.players.length < 2) {
    player = addPlayer();
    sockets.set(ws, player.id);
  }
  ws.send(JSON.stringify({ type: "welcome", id: player ? player.id : null,
    world: { W, H, WALL, FLOOR, PLATFORMS, BASE } }));

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "input" && player) {
      inputs.set(player.id, { left: !!msg.left, right: !!msg.right, jump: !!msg.jump });
    }
  });

  ws.on("close", () => {
    if (player) removePlayer(player.id);
    sockets.delete(ws);
  });
  ws.on("error", () => {});
});

setInterval(tick, 1000 / state.tickRate);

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
