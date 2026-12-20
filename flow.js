// Match flow for one room: lobby -> 6 rounds with a rule written between rounds -> end screen.
// No networking: server.js calls these functions and broadcasts the messages they return.
// match.js still owns each tick's physics, rules and crown.
//
// Time is measured in ticks (state.tick, 30 per second), passed in as `now`.
// A room here is { state, crown, inputs, slots, flow }, where slots[i] is null or
// { player, ws } (ws is truthy while that player is connected).
import { addRule } from "./rules.js";
import { spawnPlayer } from "./physics.js";
import { dropCrownHome, TICK_RATE } from "./match.js";

// ---- Timers and sizes ----
export const ROUNDS = 6;
export const ROUND_SECONDS = 60;
export const WRITE_SECONDS = 15;   // the last-place player's time to write a rule between rounds
export const VETO_SECONDS = 5;     // an accepted rule is shown this long before it goes live
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;

export const PHASES = ["lobby", "round", "writing", "veto", "ended"];
const IN_MATCH = ["round", "writing", "veto"];

// timers may override { rounds, roundSeconds, writeSeconds, vetoSeconds } (the live test shortens them).
export function createFlow(timers = {}) {
  return {
    phase: "lobby",
    timers: { rounds: ROUNDS, roundSeconds: ROUND_SECONDS, writeSeconds: WRITE_SECONDS, vetoSeconds: VETO_SECONDS, ...timers },
    round: 0,
    endsAt: 0,          // tick when the current timed phase ends
    participants: [],   // ids playing this match; anyone else connected is watching
    roster: [],         // { id, name, slot, score, left } for the end screen, kept if a player leaves
    writerId: null,
    tiedIds: [],        // everyone tied for last when the writer was picked
    translating: false, // the writer's last submission is being checked
    gen: 0,             // bumped whenever a writing turn ends, so late results are dropped
    pending: null,      // { rule, source, byId, byName } during the veto window
    captainId: null,
    vetoUsed: [],       // ids that have used their one veto this match
    history: [],        // every rule accepted this match: { round, name, summary, byName, source, status, vetoedBy }
    results: null,      // set when the match ends
  };
}

const ticks = (seconds) => Math.round(seconds * TICK_RATE);
const slotOf = (room, id) => room.slots.findIndex((s) => s && s.player.id === id);
const nameOf = (room, id) => room.slots.find((s) => s && s.player.id === id)?.player.name
  ?? room.flow.roster.find((r) => r.id === id)?.name ?? "?";
const connectedPlayers = (room) => room.slots.filter((s) => s && s.ws).map((s) => s.player);
// Participants who are in the arena right now (connected).
const playing = (room) => room.state.players.filter((p) => room.flow.participants.includes(p.id));
const announce = (title, text = "") => ({ type: "announce", title, text });
const pick = (list, rand) => list[Math.min(list.length - 1, Math.floor(rand() * list.length))];

function admit(room, p) {
  spawnPlayer(p, slotOf(room, p.id));
  room.inputs?.set(p.id, { left: false, right: false, jump: false });
  if (!room.state.players.includes(p)) room.state.players.push(p);
  room.state.players.sort((a, b) => slotOf(room, a.id) - slotOf(room, b.id));
}

// Everything back to a fresh match: no rules, scores 0, stats reset, crown home, everyone at spawn.
function resetArena(room, players) {
  room.state.rules.splice(0, room.state.rules.length);
  room.state.events = [];
  room.state.players = [];
  dropCrownHome(room);
  room.crown.lastTransferTick = -999;
  for (const s of room.slots) {
    if (!s) continue;
    Object.assign(s.player, { score: 0, gravity: 1, speed: 1, jumpPower: 1, size: 1, bounce: 0, frozenUntil: 0, isLast: false });
  }
  for (const p of players) admit(room, p);
}

function endTurn(f) {
  f.gen++;
  Object.assign(f, { writerId: null, tiedIds: [], translating: false, pending: null, captainId: null });
}

// ---- Joining and leaving ----

// A player connected (new or rejoining) to slot i. Returns true if they play now, false if they
// watch until the next match. In the lobby everyone plays; during a match only its participants.
export function joinPlayer(room, i) {
  const p = room.slots[i].player, f = room.flow;
  if (f.phase === "lobby" || f.participants.includes(p.id)) { admit(room, p); return true; }
  room.state.players = room.state.players.filter((q) => q !== p);
  return false;
}

// A player's slot was freed (they didn't come back within the rejoin window).
// Their score stays on the end screen. If too few players are left, the match ends.
export function removePlayer(room, id, now) {
  const f = room.flow, out = [];
  const entry = f.roster.find((r) => r.id === id);
  if (entry) Object.assign(entry, { left: true, score: room.slots.find((s) => s && s.player.id === id)?.player.score ?? entry.score });
  if (!f.participants.includes(id)) return out;
  f.participants = f.participants.filter((x) => x !== id);
  if (!IN_MATCH.includes(f.phase)) return out;
  const remaining = f.participants.filter((x) => slotOf(room, x) !== -1 && room.slots[slotOf(room, x)].player.id !== id);
  if (remaining.length < MIN_PLAYERS) {
    out.push(announce("Match over", "Not enough players left."));
    return out.concat(endMatch(room, now, id));
  }
  if (f.phase === "writing" && f.writerId === id) {
    out.push(announce(`${nameOf(room, id)} left`, "No new rule this time."));
    return out.concat(nextRound(room, now));
  }
  if (f.phase === "veto" && f.captainId === id) f.captainId = null; // nobody can veto now
  return out;
}

// ---- Starting, ending, lobby ----

export function startMatch(room, now) {
  const f = room.flow;
  if (f.phase !== "lobby" && f.phase !== "ended") return { ok: false, error: "A match is already running.", messages: [] };
  const players = connectedPlayers(room);
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    return { ok: false, error: `A match needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players.`, messages: [] };
  }
  endTurn(f);
  resetArena(room, players);
  Object.assign(f, {
    participants: players.map((p) => p.id),
    roster: players.map((p) => ({ id: p.id, name: p.name, slot: slotOf(room, p.id), score: 0, left: false })),
    vetoUsed: [], history: [], results: null, round: 0,
  });
  return { ok: true, error: null, messages: [{ type: "reset" }, ...nextRound(room, now)] };
}

// The host's Rematch button: only from the end screen; everything resets and a new match starts.
export function rematch(room, now) {
  if (room.flow.phase !== "ended") return { ok: false, error: "The match isn't over yet.", messages: [] };
  return startMatch(room, now);
}

// The host's R key: back to the lobby with everything reset; everyone connected plays.
export function backToLobby(room) {
  const f = room.flow;
  endTurn(f);
  resetArena(room, connectedPlayers(room));
  Object.assign(f, { phase: "lobby", round: 0, endsAt: 0, participants: [], roster: [], vetoUsed: [], history: [], results: null });
  return [{ type: "reset" }];
}

function nextRound(room, now) {
  const f = room.flow;
  endTurn(f);
  f.round++;
  f.phase = "round";
  f.endsAt = now + ticks(f.timers.roundSeconds);
  return [announce(`Round ${f.round} of ${f.timers.rounds}`, "Grab the crown!")];
}

function endMatch(room, now, leavingId = null) {
  const f = room.flow;
  endTurn(f);
  for (const r of f.roster) {
    const p = room.slots.find((s) => s && s.player.id === r.id)?.player;
    if (p && r.id !== leavingId && !r.left) r.score = p.score;
  }
  const scores = [...f.roster].sort((a, b) => b.score - a.score || a.slot - b.slot)
    .map((r) => ({ id: r.id, name: r.name, slot: r.slot, score: r.score, left: r.left }));
  const stayed = scores.filter((s) => !s.left);
  const top = Math.max(...stayed.map((s) => s.score));
  const winners = stayed.length ? stayed.filter((s) => s.score === top).map((s) => s.name) : [];
  f.results = { scores, winners, rules: f.history.slice() };
  f.phase = "ended";
  f.endsAt = now;
  const title = !winners.length ? "Match over" : winners.length === 1 ? `${winners[0]} wins!` : `${winners.join(" and ")} tie!`;
  return [announce(title, "Match over.")];
}

// ---- Each tick ----

// Moves the flow on when a timed phase runs out. rand() picks among tied players.
export function update(room, now, rand = Math.random) {
  const f = room.flow;
  if (!IN_MATCH.includes(f.phase) || now < f.endsAt) return [];
  if (f.phase === "round") {
    return f.round >= f.timers.rounds ? endMatch(room, now) : beginWriting(room, now, rand);
  }
  if (f.phase === "writing") {
    const name = nameOf(room, f.writerId);
    return [announce("Time's up", `${name} didn't add a rule.`), ...nextRound(room, now)];
  }
  return goLive(room, now); // veto window over
}

function beginWriting(room, now, rand) {
  const f = room.flow;
  const candidates = playing(room);
  if (!candidates.length) return nextRound(room, now);
  const low = Math.min(...candidates.map((p) => p.score));
  const tied = candidates.filter((p) => p.score === low);
  const writer = pick(tied, rand);
  endTurn(f);
  Object.assign(f, { phase: "writing", writerId: writer.id, tiedIds: tied.map((p) => p.id), endsAt: now + ticks(f.timers.writeSeconds) });
  const others = tied.filter((p) => p !== writer).map((p) => p.name);
  return [announce(`${writer.name} writes the next rule`,
    others.length ? `Tied for last with ${others.join(", ")}: picked at random.` : "Last place gets to change the rules.")];
}

// ---- Writing ----

// Why this player can't submit a rule right now, or null if they can.
export function writeRefusal(room, id) {
  const f = room.flow;
  if (f.phase !== "writing") return "Rules are written between rounds, by the player in last place.";
  if (f.writerId !== id) return `Only ${nameOf(room, f.writerId)} can write a rule now.`;
  if (f.translating) return "Still checking your last rule.";
  return null;
}

// The writer submitted: returns a token to pass to finishRule with the checked result.
export function beginRule(room) {
  room.flow.translating = true;
  return room.flow.gen;
}

// result is translate()'s or buildRule()'s { ok, rule, source, error }. A failure lets the writer
// try again until their time runs out; a success starts the veto window.
export function finishRule(room, token, result, now, rand = Math.random) {
  const f = room.flow;
  if (token !== f.gen || f.phase !== "writing") return []; // turn over: drop the late result
  f.translating = false;
  const byName = nameOf(room, f.writerId);
  if (!result || !result.ok || !result.rule) {
    return [{ type: "ruleFailed", by: byName, error: String(result?.error || "Could not make that rule") }];
  }
  f.pending = { rule: result.rule, source: result.source, byId: f.writerId, byName };
  f.phase = "veto";
  f.endsAt = now + ticks(f.timers.vetoSeconds);
  f.captainId = pickCaptain(room, rand);
  return [];
}

// The Captain is the current leader. Ties: picked at random, preferring someone other than the writer.
function pickCaptain(room, rand) {
  const f = room.flow;
  const candidates = playing(room);
  if (!candidates.length) return null;
  const top = Math.max(...candidates.map((p) => p.score));
  const tied = candidates.filter((p) => p.score === top);
  const notWriter = tied.filter((p) => p.id !== f.pending.byId);
  return pick(notWriter.length ? notWriter : tied, rand).id;
}

// Can this player veto the pending rule? Once per player per match, never their own rule.
export function canVeto(room, id) {
  const f = room.flow;
  return f.phase === "veto" && id != null && f.captainId === id && f.pending.byId !== id && !f.vetoUsed.includes(id);
}

export function veto(room, id, now) {
  const f = room.flow;
  if (!canVeto(room, id)) return { ok: false, error: "You can't veto this rule.", messages: [] };
  const by = nameOf(room, id);
  f.vetoUsed.push(id);
  f.history.push(historyEntry(f, "vetoed", by));
  return { ok: true, error: null, messages: [announce(`Vetoed by ${by}`, `${f.pending.rule.name} won't happen.`), ...nextRound(room, now)] };
}

function historyEntry(f, status, vetoedBy = null) {
  const { rule, source, byName } = f.pending;
  return { round: f.round, name: rule.name, summary: rule.summary, byName, source, status, vetoedBy };
}

function goLive(room, now) {
  const f = room.flow;
  const { rule, source, byName } = f.pending;
  const added = addRule(room.state, rule); // a sixth rule pushes out the oldest
  f.history.push(historyEntry(f, added.ok ? "live" : "failed"));
  const out = added.ok ? [{ type: "rule", name: rule.name, summary: rule.summary, source, by: byName }] : [];
  return out.concat(nextRound(room, now));
}

// ---- What the browsers see ----

export function view(room, now) {
  const f = room.flow;
  const timed = IN_MATCH.includes(f.phase);
  return {
    phase: f.phase,
    round: f.round,
    rounds: f.timers.rounds,
    secondsLeft: timed ? Math.max(0, Math.ceil((f.endsAt - now) / TICK_RATE)) : null,
    participants: f.participants,
    writerId: f.writerId,
    writerName: f.writerId !== null ? nameOf(room, f.writerId) : null,
    tiedNames: f.tiedIds.filter((id) => id !== f.writerId).map((id) => nameOf(room, id)),
    translating: f.translating,
    pending: f.pending && { name: f.pending.rule.name, summary: f.pending.rule.summary, byId: f.pending.byId, byName: f.pending.byName },
    captainId: f.captainId,
    captainName: f.captainId !== null ? nameOf(room, f.captainId) : null,
    vetoOpen: f.phase === "veto" && f.captainId !== null && canVeto(room, f.captainId),
    results: f.results,
  };
}

// Who may submit a rule right now (for showing the rule box): at most the writer.
export function writers(room) {
  const f = room.flow;
  return f.phase === "writing" && !f.translating && f.writerId !== null ? [f.writerId] : [];
}
