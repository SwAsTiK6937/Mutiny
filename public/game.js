const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");

let myId = null, world = null, snap = null;

const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/${location.search}`);
const isHost = new URLSearchParams(location.search).get("host") === "1";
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
  if (down && isHost && ["Digit1", "Digit2", "Digit3"].includes(e.code)) {
    ws.send(JSON.stringify({ type: "prewritten", index: Number(e.code.slice(5)) - 1 }));
    return;
  }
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

  const c = snap.crown;
  const holder = snap.state.players.find((p) => p.id === c.holderId);
  const cx = holder ? holder.x + (BASE * holder.size) / 2 : c.x;
  const cy = holder ? holder.y - 14 : c.y;
  drawCrown(cx, cy);

  ctx.font = "bold 20px system-ui";
  snap.state.players.forEach((p, i) => {
    ctx.fillStyle = snap.colors[p.id];
    ctx.textAlign = i === 0 ? "left" : "right";
    ctx.fillText(`${p.name}${p.id === myId ? " (you)" : ""}: ${p.score}`, i === 0 ? 30 : W - 30, 30);
  });
  ctx.textAlign = "left";
}

function drawCrown(x, y) {
  ctx.fillStyle = "#ffd21f";
  ctx.beginPath();
  ctx.moveTo(x - 14, y + 10); ctx.lineTo(x - 14, y - 6); ctx.lineTo(x - 7, y + 2);
  ctx.lineTo(x, y - 10); ctx.lineTo(x + 7, y + 2); ctx.lineTo(x + 14, y - 6);
  ctx.lineTo(x + 14, y + 10); ctx.closePath(); ctx.fill();
}
draw();
