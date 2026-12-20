const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");
const $ = (id) => document.getElementById(id);
const form = $("ruleForm"), ruleText = $("ruleText");
let bannerTimer = null;
const buffer = [];          // recent snapshots, for smoothing between server updates
const DELAY = 100;          // render this many ms in the past so there are always two snapshots to blend
let shakeStart = -1e9;
const flashes = [];         // { type, at: [{x, y}], start } from the server's per-tick effects
const FLASH_MS = 450;

let myId = null, world = null, snap = null;

let isHost = false; // the server says who the host is (hostId in each snapshot)
let ws = null, refused = false, roomCode = null;
let lastSubmitted = "";

// ---- Rooms ----
// No ?room= in the link: show the home screen. The token lets a refreshed page get its old
// slot back; it is kept per room in sessionStorage, which is per tab, so two tabs are two players.
const pageRoom = (new URLSearchParams(location.search).get("room") || "").trim().toUpperCase();
const tokenKey = (code) => `mutiny:${code}`;

function connect(query) {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/?${query}`);
  ws.onmessage = onMessage;
  ws.onclose = () => { if (!refused) statusEl.textContent = "Disconnected. Refresh to rejoin."; };
}

function showMessage(title, text) {
  $("home").hidden = true;
  $("roomPanel").hidden = true;
  $("messageTitle").textContent = title;
  $("messageText").textContent = text;
  $("message").hidden = false;
}

$("createBtn").addEventListener("click", () => {
  $("home").hidden = true;
  connect(new URLSearchParams({ create: "1" }));
});
$("joinForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const code = $("joinCode").value.trim().toUpperCase();
  if (code) location.href = `/?room=${encodeURIComponent(code)}`;
});
$("copyLink").addEventListener("click", async () => {
  const link = $("roomLink").textContent;
  try { await navigator.clipboard.writeText(link); $("copyLink").textContent = "Copied!"; }
  catch { getSelection().selectAllChildren($("roomLink")); $("copyLink").textContent = "Press Ctrl+C"; }
  setTimeout(() => { $("copyLink").textContent = "Copy link"; }, 2000);
});

if (pageRoom) {
  $("home").hidden = true;
  const query = new URLSearchParams({ room: pageRoom });
  const saved = sessionStorage.getItem(tokenKey(pageRoom));
  if (saved) query.set("token", saved);
  connect(query);
}

function onMessage(e) {
  const msg = JSON.parse(e.data);
  if (msg.type === "welcome") {
    myId = msg.id; world = msg.world; roomCode = msg.room;
    sessionStorage.setItem(tokenKey(roomCode), msg.token);
    if (!pageRoom) history.replaceState(null, "", `/?room=${roomCode}`); // a created room gets its own link
    $("roomCode").textContent = roomCode;
    $("roomLink").textContent = `${location.origin}/?room=${roomCode}`;
    $("roomPanel").hidden = false;
    setupBuilder(msg.builder);
  } else if (msg.type === "error") {
    refused = true;
    if (msg.reason === "full") showMessage("Room full", "This room already has 4 players.");
    else showMessage("Room not found", "Check the code, or create a new room.");
  } else if (msg.type === "state") {
    snap = msg;
    msg.t = performance.now();
    buffer.push(msg);
    if (buffer.length > 10) buffer.shift();
    // Effects show when the snapshot that carries them is drawn, DELAY ms from now.
    for (const f of msg.fx || []) if (f.type !== "dropCrown") flashes.push({ ...f, start: msg.t + DELAY });
    updateHud();
  } else if (msg.type === "rule") {
    queueBanner(msg.name, msg.summary, msg.source, false);
    showExamples(exampleSet + 1);
    shakeStart = performance.now();
  } else if (msg.type === "ruleFailed") {
    queueBanner("Rule failed", msg.error, false, true);
    // Our own failure: give the text back so the player can fix it and retry.
    const me = snap?.state.players.find((p) => p.id === myId)?.name;
    if ((!msg.by || msg.by === me) && !ruleText.value) ruleText.value = lastSubmitted;
  } else if (msg.type === "refused") {
    showBanner("Not now", msg.error, false, true);
    $("bannerHint").hidden = true;
  } else if (msg.type === "announce") {
    queueBanner(msg.title, msg.text, false, false);
  } else if (msg.type === "preview") {
    if (msg.id === previewId) showPreview(msg.ok ? msg.sentence : msg.error, !msg.ok);
  } else if (msg.type === "reset") {
    bannerQueue.length = 0;
    $("banner").hidden = true;
    ruleText.value = "";
    showPreview("", false);
  }
}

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
  isHost = myId !== null && snap.hostId === myId;
  $("hostHint").hidden = !isHost;
  $("waiting").hidden = snap.online.length > 1;
  updateFlow(snap.flow);
  // The server decides who may write (only the last-place player, between rounds); this just shows the box.
  const canWrite = myId !== null && snap.writers.includes(myId);
  if (canWrite && form.hidden) { form.hidden = false; requestPreview(); }
  if (!canWrite && !form.hidden) { form.hidden = true; ruleText.blur(); }
}

// ---- Match flow: phase bar, lobby, veto window, end screen ----
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
let lastEndKey = null;
function updateFlow(f) {
  const me = f.participants.includes(myId);
  const watching = f.phase !== "lobby" && !me;
  let text = "", time = f.secondsLeft !== null ? clock(f.secondsLeft) : "";
  if (f.phase === "lobby") text = "Lobby: practice freely, no points yet";
  else if (f.phase === "round") text = `Round ${f.round} of ${f.rounds}`;
  else if (f.phase === "writing") text = f.writerId === myId ? "Your turn: write a rule" : `${f.writerName} is writing a rule`;
  else if (f.phase === "veto") text = "New rule coming";
  else if (f.phase === "ended") text = "Match over";
  if (watching) text += " \u00b7 you're watching until the next match";
  $("phaseText").textContent = text;
  $("phaseClock").textContent = time;
  $("phaseBar").hidden = false;

  // Lobby: the host starts once 2 to 4 players are connected.
  const n = snap.online.length;
  $("lobby").hidden = f.phase !== "lobby";
  $("startBtn").hidden = !(isHost && n >= 2 && n <= 4);
  $("lobbyText").textContent = n < 2 ? "Waiting for at least 2 players"
    : isHost ? `${n} players in` : `${n} players in. Waiting for the host to start.`;

  // Writer's own countdown, next to the box.
  $("writeClock").textContent = f.phase === "writing" ? clock(f.secondsLeft) : "";
  $("writing").hidden = !(f.phase === "writing" && f.translating);
  if (!$("writing").hidden) $("writing").textContent = `Checking ${f.writerName}'s rule...`;

  // Veto window: the accepted rule is shown to everyone; the Captain may veto it once per match.
  const pend = f.phase === "veto" && f.pending;
  $("pending").hidden = !pend;
  if (pend) {
    $("banner").hidden = true; // the rule card takes the banner's place
    $("pendingClock").textContent = `${f.secondsLeft}s`;
    $("pendingName").textContent = f.pending.name;
    $("pendingSummary").textContent = f.pending.summary;
    $("pendingBy").textContent = `by ${f.pending.byName}`;
    const mine = f.vetoOpen && f.captainId === myId;
    $("vetoBtn").hidden = !mine;
    $("vetoText").textContent = mine ? "You're the Captain: veto it once per match"
      : f.vetoOpen ? `Captain ${f.captainName} can veto it`
      : f.captainId !== null && f.captainId === f.pending.byId ? "No veto: the Captain wrote it"
      : f.captainId !== null ? `Captain ${f.captainName} has used their veto` : "No veto this time";
  }

  // End screen: final scores, the winner and every rule written this match.
  $("endScreen").hidden = f.phase !== "ended" || !f.results;
  if (f.phase === "ended" && f.results) {
    const key = JSON.stringify(f.results);
    if (key !== lastEndKey) {
      lastEndKey = key;
      const r = f.results;
      $("endTitle").textContent = !r.winners.length ? "Match over"
        : r.winners.length === 1 ? `${r.winners[0]} wins!` : `${r.winners.join(" and ")} tie!`;
      $("endScores").replaceChildren(...r.scores.map((s) => item(`${s.name}: ${s.score}${s.left ? " (left)" : ""}`, COLORS[s.slot])));
      $("endRules").replaceChildren(...(r.rules.length ? r.rules.map((x) => item(
        `Round ${x.round}: ${x.name} \u2013 ${x.summary} (by ${x.byName}${x.status === "vetoed" ? `, vetoed by ${x.vetoedBy}` : ""})`,
        null, x.status === "vetoed")) : [item("No rules were written.")]));
    }
    $("rematchBtn").hidden = !isHost;
    $("endText").textContent = isHost ? "" : "Waiting for the host to start a rematch.";
  }
}
const COLORS = ["#ff3b6b", "#2fd3ff", "#4dff7a", "#ff9f1c"];
function item(text, color = null, struck = false) {
  const li = document.createElement("li");
  li.textContent = text;
  if (color) li.style.color = color;
  if (struck) li.className = "vetoed";
  return li;
}
const send = (msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
$("startBtn").addEventListener("click", () => send({ type: "start" }));
$("rematchBtn").addEventListener("click", () => send({ type: "rematch" }));
$("vetoBtn").addEventListener("click", () => send({ type: "veto" }));
// Messages often arrive together ("Vetoed by Red" then "Round 3 of 6"): show each for at least
// BANNER_MIN_MS so none is replaced before it can be read.
const BANNER_MIN_MS = 1600;
const bannerQueue = [];
let bannerFreeAt = 0, bannerPump = null;
function queueBanner(...args) {
  bannerQueue.push(args);
  if (!bannerPump) pumpBanner();
}
function pumpBanner() {
  bannerPump = null;
  if (!bannerQueue.length) return;
  const wait = bannerFreeAt - performance.now();
  if (wait > 0) { bannerPump = setTimeout(pumpBanner, wait); return; }
  showBanner(...bannerQueue.shift());
  bannerFreeAt = performance.now() + BANNER_MIN_MS;
  if (bannerQueue.length) bannerPump = setTimeout(pumpBanner, BANNER_MIN_MS);
}
function showBanner(name, summary, source, isError) {
  $("bannerName").textContent = name;
  $("bannerSummary").textContent = summary || "";
  // "parser" for typed rules, "prewritten" for the host's 1-3 keys.
  $("bannerSource").textContent = source || "";
  $("bannerSource").hidden = !source;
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
  send({ type: "rule", text });
  ruleText.value = "";
  ruleText.blur();
});

// ---- Rule builder ----
// Dropdowns for when, if, do, target and direction, filled from the options the server sends
// (parser.js BUILDER). The server checks a built rule the same way as a typed one.
const LABELS = {
  when: { every: "Every few seconds", jump: "Someone jumps", land: "Someone lands", touchWall: "Someone touches a wall", touchPlayer: "Someone touches a player" },
  if: { always: "is anyone", hasCrown: "has the crown", noCrown: "doesn't have the crown", isLast: "is in last place", isAirborne: "is in the air" },
  do: { gravity: "Gravity", speed: "Speed", jumpPower: "Jump power", size: "Size", bounce: "Bounce", launch: "Launch",
    freeze: "Freeze", teleport: "Teleport", swap: "Swap places", dropCrown: "Drop the crown" },
  target: { self: "that player", others: "everyone else", everyone: "everyone", crownHolder: "the crown holder" },
  stat: { more: "more", less: "less" },
};
const sel = { when: $("bWhen"), seconds: $("bSeconds"), if: $("bIf"), do: $("bDo"), target: $("bTarget"), direction: $("bDirection") };
let builder = null;
function fill(select, values, labels = {}, suffix = "") {
  const keep = select.value;
  select.replaceChildren(...values.map((v) => {
    const o = document.createElement("option");
    o.value = String(v); o.textContent = (labels[v] ?? String(v)) + suffix;
    return o;
  }));
  if (values.map(String).includes(keep)) select.value = keep;
}
function setupBuilder(b) {
  if (!b || builder) return;
  builder = b;
  fill(sel.when, b.when, LABELS.when);
  fill(sel.seconds, b.seconds, {}, "s");
  sel.seconds.value = "1";
  fill(sel.if, b.if, LABELS.if);
  fill(sel.do, b.do, LABELS.do);
  fill(sel.target, b.target, LABELS.target);
  for (const s of Object.values(sel)) s.addEventListener("change", () => { builderShape(); requestPreview("build"); });
  builderShape();
}
// Only show the pickers that matter: seconds for a timer, direction for stats, launch and freeze.
function builderShape() {
  $("bSecondsBox").hidden = sel.when.value !== "every";
  const d = sel.do.value;
  const kind = ["gravity", "speed", "jumpPower", "size", "bounce"].includes(d) ? "stat" : d;
  const options = builder.direction[kind];
  $("bDirectionBox").hidden = !options;
  if (options) {
    $("bDirectionLabel").textContent = kind === "stat" ? "More or less" : kind === "launch" ? "Direction" : "For";
    fill(sel.direction, options, kind === "stat" ? LABELS.stat : {}, kind === "freeze" ? "s" : "");
  }
}
function builtParts() {
  const parts = { when: sel.when.value, if: sel.if.value, do: sel.do.value, target: sel.target.value };
  if (!$("bSecondsBox").hidden) parts.seconds = Number(sel.seconds.value);
  if (!$("bDirectionBox").hidden) parts.direction = sel.direction.value;
  return parts;
}
$("buildBtn").addEventListener("click", () => { send({ type: "rule", build: builtParts() }); });

// ---- Preview: the rule as one plain English sentence, from the server's own checks ----
let previewId = 0, previewFrom = "text", previewTimer = null;
function requestPreview(from = previewFrom) {
  previewFrom = from;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const text = ruleText.value.trim();
    if (from === "text" && !text) { previewId++; return showPreview("", false); }
    send(from === "build" ? { type: "preview", id: ++previewId, build: builtParts() } : { type: "preview", id: ++previewId, text });
  }, 200);
}
function showPreview(text, isError) {
  const label = previewFrom === "build" ? "Built rule: " : "Your rule: ";
  $("preview").textContent = text ? label + text : "";
  $("preview").classList.toggle("error", !!isError);
}
ruleText.addEventListener("input", () => requestPreview("text"));
// Example sets cover every trigger (timer, jump, land, wall, touching a player) and most effects.
// One set shows at a time, short enough for one row; the next set shows after each new rule.
const EXAMPLE_SETS = [
  ["walls launch you up", "landing makes you bouncy", "every jump freezes the king"],
  ["bumping someone swaps you", "the loser grows every 2s", "jumping drops the crown"],
  ["the king gets heavier every 2s", "walls teleport you", "every jump makes you tiny"],
];
let exampleSet = 0;
function showExamples(i) {
  exampleSet = i % EXAMPLE_SETS.length;
  document.querySelectorAll("#ruleExamples .example").forEach((btn, k) => { btn.textContent = EXAMPLE_SETS[exampleSet][k]; });
}
showExamples(Math.floor(Math.random() * EXAMPLE_SETS.length));
// Examples fill the box without submitting. Focusing the box releases held keys, so the player stays put.
for (const btn of document.querySelectorAll("#ruleExamples .example")) {
  btn.addEventListener("click", () => { ruleText.value = btn.textContent; ruleText.focus(); });
}
// Typing must not move the player: release held keys when the box gets focus.
ruleText.addEventListener("focus", () => { keys.left = keys.right = keys.jump = false; sendInput(); });
$("builder").addEventListener("focusin", () => { keys.left = keys.right = keys.jump = false; sendInput(); });

// ---- Input ----
const keys = { left: false, right: false, jump: false };
const KEYMAP = { ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right",
  ArrowUp: "jump", KeyW: "jump", Space: "jump" };

function sendInput() {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: "input", ...keys }));
}
function onKey(e, down) {
  if (e.target === ruleText || e.target === $("joinCode")) return; // typing: ignore movement and host keys
  if (e.target instanceof HTMLSelectElement) return; // arrow keys pick builder options
  if (!ws || ws.readyState !== 1) return;
  if (down && e.code === "KeyV") {
    if (!e.repeat && snap?.flow.vetoOpen && snap.flow.captainId === myId) send({ type: "veto" });
    return;
  }
  if (down && isHost && ["Digit1", "Digit2", "Digit3"].includes(e.code)) {
    if (!e.repeat) ws.send(JSON.stringify({ type: "prewritten", index: Number(e.code.slice(5)) - 1 }));
    return;
  }
  if (down && isHost && e.code === "KeyR") { // test key: back to the lobby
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

// Blend the two snapshots either side of (now - DELAY). Teleports, swaps and other big jumps snap instead of sliding.
function interpolated(now) {
  const rt = now - DELAY;
  let a = buffer[0], b = buffer[buffer.length - 1];
  for (let i = 0; i < buffer.length - 1; i++) {
    if (buffer[i].t <= rt && buffer[i + 1].t >= rt) { a = buffer[i]; b = buffer[i + 1]; break; }
  }
  const t = b.t === a.t ? 1 : Math.max(0, Math.min(1, (rt - a.t) / (b.t - a.t)));
  const moved = new Set((b.fx || []).flatMap((f) => (f.type === "dropCrown" ? [] : f.ids)));
  const players = b.state.players.map((pb) => {
    const pa = a.state.players.find((p) => p.id === pb.id);
    if (!pa || moved.has(pb.id) || Math.hypot(pb.x - pa.x, pb.y - pa.y) > 200) return pb;
    return { ...pb, x: lerp(pa.x, pb.x, t), y: lerp(pa.y, pb.y, t), size: lerp(pa.size, pb.size, t) };
  });
  const ca = a.crown, cb = b.crown;
  const crown = cb.falling && ca.holderId === null ? { ...cb, y: lerp(ca.y, cb.y, t) } : cb;
  return { players, crown, colors: b.colors, slots: b.slots, tick: b.state.tick };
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
    const frozen = view.tick < (p.frozenUntil || 0);
    if (frozen) {
      // Frozen: an icy blue coat and outline until frozenUntil.
      ctx.fillStyle = "rgba(120, 200, 255, 0.6)";
      roundRect(p.x, p.y, s, s, 7 * p.size); ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = "#dff6ff"; ctx.shadowColor = "#7cd4ff"; ctx.shadowBlur = 16;
      ctx.stroke(); ctx.shadowBlur = 0;
    }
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

  // Crown: held, floating at home (bobbing), falling after a drop (spinning), or lying where it fell.
  const c = view.crown;
  const holder = view.players.find((p) => p.id === c.holderId);
  const bob = holder || c.dropped ? 0 : Math.sin(now / 250) * 4;
  const cx = holder ? holder.x + (BASE * holder.size) / 2 : c.x;
  const cy = holder ? holder.y - 20 : c.y + bob;
  drawCrown(cx, cy, !holder && c.falling ? now / 70 : 0);

  // Teleport and swap flashes: a white burst and an expanding ring at each end.
  for (let i = flashes.length - 1; i >= 0; i--) {
    const f = flashes[i], k = (now - f.start) / FLASH_MS;
    if (k > 1) { flashes.splice(i, 1); continue; }
    if (k < 0) continue;
    for (const pt of f.at) {
      ctx.fillStyle = f.type === "swap" ? "#ffe680" : "#ffffff";
      ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 30;
      ctx.globalAlpha = 0.6 * (1 - k) * (1 - k); // a quick burst that fades first, so the player shows through
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 12 + 18 * (1 - k), 0, 7); ctx.fill();
      ctx.globalAlpha = 1 - k;
      ctx.lineWidth = 4; ctx.strokeStyle = ctx.fillStyle;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 20 + 60 * k, 0, 7); ctx.stroke();
    }
    if (f.type === "swap") {
      ctx.globalAlpha = 0.8 * (1 - k); ctx.lineWidth = 3; ctx.setLineDash([8, 8]);
      ctx.beginPath(); ctx.moveTo(f.at[0].x, f.at[0].y); ctx.lineTo(f.at[1].x, f.at[1].y); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1; ctx.shadowBlur = 0;
  }

  ctx.restore();

  // Scores (not shaken)
  // One column per slot (Red, Blue, Green, Orange), so a refresh never moves a score.
  ctx.font = "900 24px system-ui";
  ctx.shadowColor = "#000"; ctx.shadowBlur = 6;
  const colW = (W - 80) / 4;
  for (const p of view.players) {
    ctx.fillStyle = view.colors[p.id];
    ctx.fillText(`${p.hasCrown ? "\u265B " : ""}${p.name}${p.id === myId ? " (you)" : ""}  ${p.score}`,
      40 + (view.slots[p.id] ?? 0) * colW, 52, colW - 10);
  }
  ctx.shadowBlur = 0;
  ctx.textAlign = "left";
}

function drawCrown(x, y, angle = 0) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(angle); ctx.scale(1.4, 1.4);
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
