const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");
const $ = (id) => document.getElementById(id);
const form = $("ruleForm"), ruleText = $("ruleText");
let bannerTimer = null;
const buffer = [];          // recent snapshots, for smoothing between server updates
const DELAY = 100;          // render this many ms in the past so there are always two snapshots to blend
let shakeStart = -1e9;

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
    msg.t = performance.now();
    buffer.push(msg);
    if (buffer.length > 10) buffer.shift();
    updateHud();
  } else if (msg.type === "writing") {
    $("writing").textContent = `${msg.by} is writing a rule...`;
    $("writing").hidden = false;
  } else if (msg.type === "rule") {
    $("writing").hidden = true;
    showBanner(msg.name, msg.summary, msg.source === "prewritten");
    shakeStart = performance.now();
  } else if (msg.type === "ruleFailed") {
    $("writing").hidden = true;
    showBanner("Rule failed", msg.error, false);
  }
};
ws.onclose = () => { statusEl.textContent = "Disconnected. Refresh to rejoin."; };

// ---- HUD ----
function esc(s) { return String(s ?? "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`); }
let lastRulesKey = "";
function updateHud() {
  const key = snap.state.rules.map((r) => r.name).join("\n");
  if (key !== lastRulesKey) {
    lastRulesKey = key;
    $("rulesList").innerHTML = snap.state.rules.map((r) => `<li>${esc(r.name)}</li>`).join("") || "<li>None yet</li>";
  }
  if (isHost) ruleText.placeholder = "Host: type a rule and press Enter";
  const canWrite = myId !== null && snap.writers.includes(myId);
  if (canWrite && form.hidden) form.hidden = false;
  if (!canWrite && !form.hidden) { form.hidden = true; ruleText.blur(); }
}
function showBanner(name, summary, prewritten) {
  $("bannerName").textContent = name;
  $("bannerSummary").textContent = summary || "";
  $("bannerSource").hidden = !prewritten;
  $("banner").hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { $("banner").hidden = true; }, 4000);
}
form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = ruleText.value.trim();
  if (!text) return;
  ws.send(JSON.stringify({ type: "rule", text }));
  ruleText.value = "";
  ruleText.blur();
});
// Typing must not move the player: release held keys when the box gets focus.
ruleText.addEventListener("focus", () => { keys.left = keys.right = keys.jump = false; sendInput(); });

// ---- Input ----
const keys = { left: false, right: false, jump: false };
const KEYMAP = { ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right",
  ArrowUp: "jump", KeyW: "jump", Space: "jump" };

function sendInput() {
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: "input", ...keys }));
}
function onKey(e, down) {
  if (e.target === ruleText) return; // typing: ignore movement and host keys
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
const lerp = (a, b, t) => a + (b - a) * t;

// Blend the two snapshots either side of (now - DELAY). Big jumps (teleports) snap instead of sliding.
function interpolated(now) {
  const rt = now - DELAY;
  let a = buffer[0], b = buffer[buffer.length - 1];
  for (let i = 0; i < buffer.length - 1; i++) {
    if (buffer[i].t <= rt && buffer[i + 1].t >= rt) { a = buffer[i]; b = buffer[i + 1]; break; }
  }
  const t = b.t === a.t ? 1 : Math.max(0, Math.min(1, (rt - a.t) / (b.t - a.t)));
  const players = b.state.players.map((pb) => {
    const pa = a.state.players.find((p) => p.id === pb.id);
    if (!pa || Math.hypot(pb.x - pa.x, pb.y - pa.y) > 200) return pb;
    return { ...pb, x: lerp(pa.x, pb.x, t), y: lerp(pa.y, pb.y, t), size: lerp(pa.size, pb.size, t) };
  });
  return { players, crown: b.crown, colors: b.colors };
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function draw(now) {
  requestAnimationFrame(draw);
  if (!world || !buffer.length) { ctx.fillStyle = "#0d0b1a"; ctx.fillRect(0, 0, 960, 540); return; }
  const { W, H, WALL, FLOOR, PLATFORMS, BASE } = world;
  const view = interpolated(now);

  ctx.save();
  const shake = Math.max(0, 1 - (now - shakeStart) / 400);
  if (shake > 0) ctx.translate((Math.random() - 0.5) * 16 * shake, (Math.random() - 0.5) * 16 * shake);

  // Background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#1a0b3d"); bg.addColorStop(1, "#3b0d4f");
  ctx.fillStyle = bg;
  ctx.fillRect(-20, -20, W + 40, H + 40);

  // Walls, floor, platforms
  ctx.fillStyle = "#12082a";
  ctx.fillRect(-20, -20, WALL + 20, H + 40);
  ctx.fillRect(W - WALL, -20, WALL + 20, H + 40);
  ctx.fillRect(-20, FLOOR, W + 40, H - FLOOR + 20);
  ctx.fillStyle = "#ff2bd6";
  ctx.shadowColor = "#ff2bd6"; ctx.shadowBlur = 14;
  ctx.fillRect(WALL, FLOOR, W - 2 * WALL, 3);
  ctx.fillRect(WALL - 3, 0, 3, FLOOR); ctx.fillRect(W - WALL, 0, 3, FLOOR);
  ctx.fillStyle = "#7cf6ff"; ctx.shadowColor = "#7cf6ff";
  for (const p of PLATFORMS) { roundRect(p.x, p.y, p.w, p.h, 6); ctx.fill(); }
  ctx.shadowBlur = 0;

  // Players
  for (const p of view.players) {
    const s = BASE * p.size, col = view.colors[p.id] || "#fff";
    ctx.shadowColor = col; ctx.shadowBlur = p.hasCrown ? 28 : 12;
    ctx.fillStyle = col;
    roundRect(p.x, p.y, s, s, 7 * p.size); ctx.fill();
    ctx.shadowBlur = 0;
    // eyes look the way you're moving
    const look = Math.max(-1, Math.min(1, p.vx / 200)) * 3 * p.size;
    ctx.fillStyle = "#fff";
    for (const ex of [0.32, 0.68]) { ctx.beginPath(); ctx.arc(p.x + s * ex + look, p.y + s * 0.4, s * 0.12, 0, 7); ctx.fill(); }
    ctx.fillStyle = "#111";
    for (const ex of [0.32, 0.68]) { ctx.beginPath(); ctx.arc(p.x + s * ex + look * 1.5, p.y + s * 0.4, s * 0.06, 0, 7); ctx.fill(); }
    if (p.id === myId) {
      ctx.fillStyle = "#fff"; ctx.font = "bold 12px system-ui"; ctx.textAlign = "center";
      ctx.fillText("YOU", p.x + s / 2, p.y + s + 14 > FLOOR ? p.y - (p.hasCrown ? 30 : 8) : p.y + s + 14);
    }
  }

  // Crown
  const c = view.crown;
  const holder = view.players.find((p) => p.id === c.holderId);
  const bob = holder ? 0 : Math.sin(now / 250) * 4;
  const cx = holder ? holder.x + (BASE * holder.size) / 2 : c.x;
  const cy = holder ? holder.y - 14 : c.y + bob;
  drawCrown(cx, cy);

  ctx.restore();

  // Scores (not shaken)
  ctx.font = "900 24px system-ui";
  view.players.forEach((p, i) => {
    ctx.fillStyle = view.colors[p.id];
    ctx.textAlign = i === 0 ? "left" : "right";
    ctx.fillText(`${p.hasCrown ? "♛ " : ""}${p.name}${p.id === myId ? " (you)" : ""}  ${p.score}`, i === 0 ? 40 : W - 40, 34);
  });
  ctx.textAlign = "left";
}

function drawCrown(x, y) {
  ctx.fillStyle = "#ffd21f";
  ctx.shadowColor = "#ffd21f"; ctx.shadowBlur = 18;
  ctx.beginPath();
  ctx.moveTo(x - 14, y + 10); ctx.lineTo(x - 14, y - 6); ctx.lineTo(x - 7, y + 2);
  ctx.lineTo(x, y - 10); ctx.lineTo(x + 7, y + 2); ctx.lineTo(x + 14, y - 6);
  ctx.lineTo(x + 14, y + 10); ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;
}
requestAnimationFrame(draw);
