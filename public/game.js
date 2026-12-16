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

const isHost = new URLSearchParams(location.search).get("host") === "1";
// The token lets a refreshed page get its old slot back. sessionStorage is per tab,
// so two tabs in one browser are still two players.
const query = new URLSearchParams(location.search);
const savedToken = sessionStorage.getItem("mutinyToken");
if (savedToken) query.set("token", savedToken);
const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/?${query}`);
let lastSubmitted = "";

ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.type === "welcome") {
    myId = msg.id; world = msg.world;
    if (msg.token) sessionStorage.setItem("mutinyToken", msg.token);
    statusEl.textContent = myId ? "" : "Match full";
    statusEl.classList.toggle("full", !myId);
  } else if (msg.type === "state") {
    snap = msg;
    msg.t = performance.now();
    buffer.push(msg);
    if (buffer.length > 10) buffer.shift();
    updateHud();
  } else if (msg.type === "rule") {
    showBanner(msg.name, msg.summary, msg.source === "prewritten", false);
    shakeStart = performance.now();
  } else if (msg.type === "ruleFailed") {
    showBanner("Rule failed", msg.error, false, true);
    // Our own failure: give the text back so the player can fix it and retry.
    const me = isHost ? "Host" : snap?.state.players.find((p) => p.id === myId)?.name;
    if ((!msg.by || msg.by === me) && !ruleText.value) ruleText.value = lastSubmitted;
  } else if (msg.type === "reset") {
    $("banner").hidden = true;
    ruleText.value = "";
  }
};
ws.onclose = () => { statusEl.textContent = "Disconnected. Refresh to rejoin."; };

// ---- HUD ----
let lastRulesKey = null;
function updateHud() {
  // Up to 5 rules, newest first. Plain text only.
  const names = snap.state.rules.slice(-5).reverse().map((r) => String(r.name));
  const key = JSON.stringify(names);
  if (key !== lastRulesKey) {
    lastRulesKey = key;
    const list = $("rulesList");
    list.replaceChildren(...(names.length ? names : ["None yet"]).map((n) => {
      const li = document.createElement("li");
      li.textContent = n;
      return li;
    }));
  }
  const w = $("writing");
  w.hidden = !snap.writing.length;
  if (snap.writing.length) w.textContent = `Writing rule... (${snap.writing.join(", ")})`;

  if (isHost) ruleText.placeholder = "Host: type a rule and press Enter";
  const canWrite = isHost ? !snap.hostBusy : myId !== null && snap.writers.includes(myId);
  if (canWrite && form.hidden) form.hidden = false;
  if (!canWrite && !form.hidden) { form.hidden = true; ruleText.blur(); }
}
function showBanner(name, summary, prewritten, isError) {
  $("bannerName").textContent = name;
  $("bannerSummary").textContent = summary || "";
  $("bannerSource").hidden = !prewritten;
  $("bannerHint").hidden = !isError;
  $("banner").classList.toggle("error", isError);
  $("banner").hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { $("banner").hidden = true; }, 3000);
}
form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = ruleText.value.trim();
  if (!text) return;
  lastSubmitted = text;
  ws.send(JSON.stringify({ type: "rule", text }));
  ruleText.value = "";
  ruleText.blur();
});
// Examples fill the box without submitting. Focusing the box releases held keys, so the player stays put.
for (const btn of document.querySelectorAll("#ruleExamples .example")) {
  btn.addEventListener("click", () => { ruleText.value = btn.textContent; ruleText.focus(); });
}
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
    if (!e.repeat) ws.send(JSON.stringify({ type: "prewritten", index: Number(e.code.slice(5)) - 1 }));
    return;
  }
  if (down && isHost && e.code === "KeyR") {
    if (!e.repeat) ws.send(JSON.stringify({ type: "reset" }));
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
      // Holding the crown: always above the crown (which spans 6-34px above the player).
      const labelY = p.hasCrown ? p.y - 40 : p.y + s + 14 > FLOOR ? p.y - 8 : p.y + s + 14;
      ctx.fillText("YOU", p.x + s / 2, labelY);
    }
  }

  // Crown
  const c = view.crown;
  const holder = view.players.find((p) => p.id === c.holderId);
  const bob = holder ? 0 : Math.sin(now / 250) * 4;
  const cx = holder ? holder.x + (BASE * holder.size) / 2 : c.x;
  const cy = holder ? holder.y - 20 : c.y + bob;
  drawCrown(cx, cy);

  ctx.restore();

  // Scores (not shaken)
  // Red always on the left, Blue on the right, so a refresh never swaps them.
  ctx.font = "900 30px system-ui";
  ctx.shadowColor = "#000"; ctx.shadowBlur = 6;
  for (const p of view.players) {
    const left = p.name === "Red";
    ctx.fillStyle = view.colors[p.id];
    ctx.textAlign = left ? "left" : "right";
    ctx.fillText(`${p.hasCrown ? "\u265B " : ""}${p.name}${p.id === myId ? " (you)" : ""}  ${p.score}`, left ? 40 : W - 40, 40);
  }
  ctx.shadowBlur = 0;
  ctx.textAlign = "left";
}

function drawCrown(x, y) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(1.4, 1.4);
  ctx.fillStyle = "#ffd21f";
  ctx.shadowColor = "#ffd21f"; ctx.shadowBlur = 20;
  ctx.beginPath();
  ctx.moveTo(-14, 10); ctx.lineTo(-14, -6); ctx.lineTo(-7, 2);
  ctx.lineTo(0, -10); ctx.lineTo(7, 2); ctx.lineTo(14, -6);
  ctx.lineTo(14, 10); ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = 2; ctx.strokeStyle = "#7a4b00"; ctx.stroke();
  ctx.restore();
}
requestAnimationFrame(draw);
