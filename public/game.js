const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");

let myId = null, world = null, snap = null;

const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`);
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.type === "welcome") {
    myId = msg.id; world = msg.world;
    statusEl.textContent = myId ? "" : "Match full: spectating";
  } else if (msg.type === "state") {
    snap = msg;
  }
};
ws.onclose = () => { statusEl.textContent = "Disconnected. Refresh to rejoin."; };

// ---- Input ----
const keys = { left: false, right: false, jump: false };
const KEYMAP = { ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right",
  ArrowUp: "jump", KeyW: "jump", Space: "jump" };

function sendInput() {
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: "input", ...keys }));
}
function onKey(e, down) {
  const k = KEYMAP[e.code];
  if (!k) return;
  e.preventDefault();
  if (keys[k] !== down) { keys[k] = down; sendInput(); }
}
addEventListener("keydown", (e) => onKey(e, true));
addEventListener("keyup", (e) => onKey(e, false));
addEventListener("blur", () => { keys.left = keys.right = keys.jump = false; sendInput(); });

// ---- Draw ----
function draw() {
  requestAnimationFrame(draw);
  ctx.fillStyle = "#0d0b1a";
  ctx.fillRect(0, 0, 960, 540);
  if (!world || !snap) return;
  const { W, H, WALL, FLOOR, PLATFORMS, BASE } = world;

  ctx.fillStyle = "#3a2f6b";
  ctx.fillRect(0, 0, WALL, H);
  ctx.fillRect(W - WALL, 0, WALL, H);
  ctx.fillRect(0, FLOOR, W, H - FLOOR);
  for (const p of PLATFORMS) ctx.fillRect(p.x, p.y, p.w, p.h);

  for (const p of snap.state.players) {
    const s = BASE * p.size;
    ctx.fillStyle = snap.colors[p.id] || "#fff";
    ctx.fillRect(p.x, p.y, s, s);
  }
}
draw();
