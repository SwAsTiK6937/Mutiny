import test from "node:test";
import assert from "node:assert/strict";
import { createState, createPlayer } from "./physics.js";
import { createCrown, tickMatch, TICK_RATE } from "./match.js";
import { translate, buildRule } from "./rules.js";
import * as flow from "./flow.js";

// Short timers so a whole match runs in a few thousand ticks. Times below are in seconds.
const T = { roundSeconds: 2, writeSeconds: 1, vetoSeconds: 0.5 };

// A room as server.js builds it: slots hold { player, ws }; ws is truthy while connected.
function makeRoom(n, timers = T) {
  const room = { state: createState(0), crown: createCrown(), inputs: new Map(), slots: Array(4).fill(null), flow: flow.createFlow(timers) };
  for (let i = 0; i < n; i++) connect(room, i);
  return room;
}
function connect(room, i) {
  room.slots[i] = { player: createPlayer(i, 100 + i), ws: true };
  return flow.joinPlayer(room, i);
}
// Disconnect (the slot is kept for the rejoin window), as server.js leaveMatch does.
function disconnect(room, i) {
  const p = room.slots[i].player;
  room.state.players = room.state.players.filter((q) => q !== p);
  room.slots[i].ws = null;
}
// The rejoin window ran out: server.js frees the slot.
function free(room, i, msgs) {
  msgs.push(...flow.removePlayer(room, room.slots[i].player.id, room.state.tick));
  room.slots[i] = null;
}
const id = (room, i) => room.slots[i].player.id;
const player = (room, i) => room.slots[i].player;
const titles = (msgs) => msgs.filter((m) => m.type === "announce").map((m) => m.title);

// One server tick: scoring only in rounds, physics, then the flow timers.
function tick(room, rand = Math.random) {
  room.scoring = room.flow.phase === "round";
  tickMatch(room);
  return flow.update(room, room.state.tick, rand);
}
function run(room, seconds, rand) {
  const out = [];
  for (let k = 0; k < Math.round(seconds * TICK_RATE); k++) out.push(...tick(room, rand));
  return out;
}
// Run until the phase changes (or give up after `limit` seconds).
function until(room, phase, limit = 10, rand) {
  const out = [];
  for (let k = 0; k < limit * TICK_RATE && room.flow.phase !== phase; k++) out.push(...tick(room, rand));
  assert.equal(room.flow.phase, phase, `reached ${phase}`);
  return out;
}
const start = (room) => { const r = flow.startMatch(room, room.state.tick); assert.ok(r.ok, r.error); return r.messages; };
const rule = (name) => ({ name, summary: `${name} happens.`, when: { type: "every", seconds: 1 }, if: "always", do: { type: "speed", target: "self", amount: 0.2 } });
const ok = (name) => ({ ok: true, rule: rule(name), source: "parser" });
// The writer submits and the check comes back.
function submit(room, result) {
  const w = room.flow.writerId;
  assert.equal(flow.writeRefusal(room, w), null);
  const token = flow.beginRule(room);
  return flow.finishRule(room, token, result, room.state.tick);
}
// Make slot i the lowest scorer (so it writes) by setting scores at the end of a round.
function scores(room, ...values) { values.forEach((v, i) => { if (room.slots[i]) player(room, i).score = v; }); }

// ---- Starting ----

test("lobby: everyone moves, nobody scores, no rules, and Start needs 2 to 4 connected players", () => {
  const one = makeRoom(1);
  assert.equal(one.flow.phase, "lobby");
  assert.equal(one.state.players.length, 1, "a lone player can move around");
  assert.equal(flow.startMatch(one, 0).ok, false);
  assert.match(flow.startMatch(one, 0).error, /2 to 4/);

  const room = makeRoom(2);
  room.crown.holderId = id(room, 0); player(room, 0).hasCrown = true;
  run(room, 3);
  assert.equal(player(room, 0).score + player(room, 1).score, 0, "no scoring in the lobby");
  assert.equal(flow.writeRefusal(room, id(room, 0)) !== null, true, "no rules in the lobby");

  for (const n of [2, 3, 4]) {
    const r = makeRoom(n);
    const msgs = start(r);
    assert.equal(r.flow.phase, "round");
    assert.equal(r.flow.round, 1);
    assert.equal(r.flow.participants.length, n);
    assert.equal(msgs[0].type, "reset");
    assert.deepEqual(titles(msgs), ["Round 1 of 6"]);
  }
  // Only connected players count: 3 slots but one is away.
  const away = makeRoom(2); connect(away, 2); disconnect(away, 2); disconnect(away, 1);
  assert.equal(flow.startMatch(away, 0).ok, false, "1 connected of 3 slots can't start");
});

test("starting resets scores, stats, rules and the crown, and can't start twice", () => {
  const room = makeRoom(2);
  player(room, 0).score = 9; player(room, 1).gravity = 2;
  room.state.rules.push(rule("Old"));
  start(room);
  assert.equal(player(room, 0).score, 0);
  assert.equal(player(room, 1).gravity, 1);
  assert.equal(room.state.rules.length, 0);
  assert.equal(room.crown.holderId, null);
  assert.equal(flow.startMatch(room, room.state.tick).ok, false, "already running");
});

// ---- Round timing ----

test("six rounds of the set length, scoring only during rounds, then the end screen", () => {
  const room = makeRoom(2);
  start(room);
  const roundTicks = T.roundSeconds * TICK_RATE;
  assert.equal(room.flow.endsAt - room.state.tick, roundTicks);
  assert.equal(flow.view(room, room.state.tick).secondsLeft, T.roundSeconds);
  // The holder scores 1 point a second in a round.
  room.crown.holderId = id(room, 0); player(room, 0).hasCrown = true;
  const roundStart = room.state.tick;
  until(room, "writing");
  assert.equal(room.state.tick - roundStart, roundTicks, "a round lasts exactly roundSeconds");
  const scored = player(room, 0).score;
  assert.equal(scored, T.roundSeconds);
  run(room, 0.5);
  assert.equal(player(room, 0).score, scored, "no points while a rule is being written");

  const seen = [];
  for (let r = 2; r <= 6; r++) {
    seen.push(...until(room, "round"));
    assert.equal(room.flow.round, r);
    seen.push(...until(room, r === 6 ? "ended" : "writing"));
  }
  assert.ok(titles(seen).includes("Round 6 of 6"));
  assert.ok(!titles(seen).includes("Round 7 of 6"));
  assert.equal(room.flow.phase, "ended");
  assert.equal(flow.view(room, room.state.tick).secondsLeft, null);
  const { results } = room.flow;
  assert.equal(results.scores.length, 2);
  assert.ok(results.scores[0].score >= results.scores[1].score, "sorted high to low");
  assert.deepEqual(results.winners, [results.scores[0].name]);
  const after = player(room, 0).score;
  run(room, 2);
  assert.equal(player(room, 0).score, after, "no points after the match");
});

// ---- Picking the writer ----

test("the last-place player writes; the writer is named", () => {
  const room = makeRoom(3);
  start(room);
  scores(room, 5, 1, 3);
  const msgs = until(room, "writing");
  assert.equal(room.flow.writerId, id(room, 1));
  assert.deepEqual(flow.writers(room), [id(room, 1)]);
  assert.deepEqual(titles(msgs), ["Blue writes the next rule"]);
  assert.match(flow.writeRefusal(room, id(room, 0)), /Only Blue/);
  assert.equal(flow.view(room, room.state.tick).writerName, "Blue");
});

test("ties for last are broken at random and the tie is shown", () => {
  const picks = new Set();
  for (const r of [0, 0.4, 0.99]) {
    const room = makeRoom(3);
    start(room);
    scores(room, 2, 2, 7);
    const msgs = until(room, "writing", 10, () => r);
    picks.add(room.flow.writerId);
    assert.ok([id(room, 0), id(room, 1)].includes(room.flow.writerId), "only tied players");
    const other = room.flow.writerId === id(room, 0) ? "Blue" : "Red";
    assert.equal(msgs.find((m) => m.type === "announce").text, `Tied for last with ${other}: picked at random.`);
    assert.deepEqual(flow.view(room, room.state.tick).tiedNames, [other]);
  }
  assert.equal(picks.size, 2, "different random numbers pick different tied players");
});

test("a disconnected player isn't picked to write", () => {
  const room = makeRoom(3);
  start(room);
  scores(room, 4, 0, 2);
  disconnect(room, 1);
  until(room, "writing");
  assert.equal(room.flow.writerId, id(room, 2));
});

// ---- Writing: timeouts, failures, retries ----

test("no rule in time: nothing is added and the next round starts", () => {
  const room = makeRoom(2);
  start(room);
  until(room, "writing");
  const name = player(room, room.state.players.findIndex((p) => p.id === room.flow.writerId)).name;
  const writeStart = room.state.tick;
  const msgs = until(room, "round");
  assert.equal(room.state.tick - writeStart, T.writeSeconds * TICK_RATE);
  assert.deepEqual(titles(msgs), ["Time's up", "Round 2 of 6"]);
  assert.equal(msgs[0].text, `${name} didn't add a rule.`);
  assert.equal(room.state.rules.length, 0);
});

test("a result that arrives after the writing time is dropped", () => {
  const room = makeRoom(2);
  start(room);
  until(room, "writing");
  const token = flow.beginRule(room);
  assert.equal(flow.writers(room).length, 0, "no second submission while checking");
  assert.match(flow.writeRefusal(room, room.flow.writerId), /Still checking/);
  until(room, "round");
  assert.deepEqual(flow.finishRule(room, token, ok("Late"), room.state.tick), []);
  assert.equal(room.flow.phase, "round");
  assert.equal(room.flow.pending, null);
});

test("a failed rule shows the error and the writer can try again until time runs out", async () => {
  const room = makeRoom(2);
  start(room);
  until(room, "writing");
  const bad = await translate("the floor is lava");
  assert.equal(bad.ok, false);
  const msgs = submit(room, bad);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].type, "ruleFailed");
  assert.equal(msgs[0].error, bad.error);
  assert.equal(room.flow.phase, "writing", "still writing");
  assert.deepEqual(flow.writers(room), [room.flow.writerId], "the box is open again");
  // Second try with the builder works.
  const good = await buildRule({ when: "every", seconds: 2, if: "hasCrown", do: "gravity", target: "self", direction: "more" });
  assert.ok(good.ok, good.error);
  assert.deepEqual(submit(room, good), []);
  assert.equal(room.flow.phase, "veto");
  assert.equal(room.flow.pending.rule.summary, good.rule.summary);
});

// ---- Veto ----

// Get a pending rule written by slot `writer` with slot `leader` in the lead.
function pendingRule(room, writer, leader, name = "Rule") {
  until(room, "round");
  const s = room.slots.map((x, i) => (x ? (i === writer ? 0 : i === leader ? 10 : 5) : 0));
  scores(room, ...s);
  until(room, "writing");
  assert.equal(room.flow.writerId, id(room, writer));
  submit(room, ok(name));
  assert.equal(room.flow.phase, "veto");
}

test("an accepted rule waits out the veto window, then goes live", () => {
  const room = makeRoom(2);
  start(room);
  pendingRule(room, 1, 0, "Zoom");
  assert.equal(room.flow.captainId, id(room, 0), "the leader is Captain");
  assert.equal(room.state.rules.length, 0, "not live yet");
  const v = flow.view(room, room.state.tick);
  assert.equal(v.vetoOpen, true);
  assert.deepEqual(v.pending, { name: "Zoom", summary: "Zoom happens.", byId: id(room, 1), byName: "Blue" });
  const vetoStart = room.state.tick;
  const msgs = until(room, "round");
  assert.equal(room.state.tick - vetoStart, T.vetoSeconds * TICK_RATE);
  assert.equal(room.state.rules.length, 1);
  assert.deepEqual(msgs[0], { type: "rule", name: "Zoom", summary: "Zoom happens.", source: "parser", by: "Blue" });
  assert.equal(room.flow.history.at(-1).status, "live");
});

test("the Captain can veto once per match, and only the Captain", () => {
  const room = makeRoom(3);
  start(room);
  pendingRule(room, 1, 0, "First");
  assert.equal(flow.canVeto(room, id(room, 2)), false, "not the Captain");
  assert.equal(flow.veto(room, id(room, 2), room.state.tick).ok, false);
  const res = flow.veto(room, id(room, 0), room.state.tick);
  assert.ok(res.ok);
  assert.deepEqual(titles(res.messages), ["Vetoed by Red", `Round ${room.flow.round} of 6`]);
  assert.equal(room.state.rules.length, 0, "the vetoed rule never goes live");
  assert.equal(room.flow.history.at(-1).status, "vetoed");
  assert.equal(room.flow.history.at(-1).vetoedBy, "Red");

  pendingRule(room, 2, 0, "Second");
  assert.equal(room.flow.captainId, id(room, 0));
  assert.equal(flow.canVeto(room, id(room, 0)), false, "used their veto already");
  assert.equal(flow.view(room, room.state.tick).vetoOpen, false);
  until(room, "round");
  assert.equal(room.state.rules.length, 1, "goes live");

  // A rematch gives the veto back.
  const r2 = makeRoom(2);
  start(r2); pendingRule(r2, 1, 0, "A"); flow.veto(r2, id(r2, 0), r2.state.tick);
  while (r2.flow.phase !== "ended") tick(r2);
  assert.ok(flow.rematch(r2, r2.state.tick).ok);
  pendingRule(r2, 1, 0, "B");
  assert.equal(flow.canVeto(r2, id(r2, 0)), true);
});

test("no veto on your own rule: a writer who leads gets no veto", () => {
  // Everyone tied at 0: the writer is also a top scorer. Captain prefers someone else.
  const room = makeRoom(2);
  start(room);
  until(room, "writing", 10, () => 0);
  submit(room, ok("Mine"));
  assert.notEqual(room.flow.captainId, room.flow.pending.byId, "Captain is the other tied player");
  assert.equal(flow.canVeto(room, room.flow.captainId), true);

  // The writer alone has the top score (forced here: e.g. the crown scored after the pick).
  const r = makeRoom(2);
  start(r);
  until(r, "writing");
  const w = r.flow.writerId;
  r.state.players.find((p) => p.id === w).score = 50; // the writer is now the leader
  submit(r, ok("Self"));
  assert.equal(r.flow.captainId, w);
  assert.equal(flow.canVeto(r, w), false);
  assert.equal(flow.veto(r, w, r.state.tick).ok, false);
  assert.equal(flow.view(r, r.state.tick).vetoOpen, false);
});

// ---- Five-rule limit ----

test("a sixth rule pushes out the oldest", () => {
  const room = makeRoom(2, { ...T, rounds: 8 });
  start(room);
  for (let k = 1; k <= 6; k++) {
    until(room, "writing");
    submit(room, ok(`R${k}`));
    until(room, "round");
  }
  assert.deepEqual(room.state.rules.map((r) => r.name), ["R2", "R3", "R4", "R5", "R6"]);
  assert.equal(room.flow.history.length, 6, "the end screen still lists all six");
});

// ---- Rematch and back to lobby ----

test("rematch resets everything in the same room and starts round 1", () => {
  const room = makeRoom(2);
  start(room);
  pendingRule(room, 1, 0, "Gone");
  until(room, "round");
  assert.equal(flow.rematch(room, room.state.tick).ok, false, "only from the end screen");
  while (room.flow.phase !== "ended") tick(room);
  const results = room.flow.results;
  assert.equal(results.rules.length, 1);
  assert.equal(results.rules[0].name, "Gone");
  const res = flow.rematch(room, room.state.tick);
  assert.ok(res.ok);
  assert.equal(res.messages[0].type, "reset");
  assert.equal(room.flow.phase, "round");
  assert.equal(room.flow.round, 1);
  assert.equal(room.state.rules.length, 0);
  assert.deepEqual(room.flow.history, []);
  assert.equal(room.flow.results, null);
  assert.ok(room.state.players.every((p) => p.score === 0 && p.speed === 1));
});

test("R goes back to the lobby from any phase", () => {
  for (const phase of ["round", "writing", "veto", "ended"]) {
    const room = makeRoom(3);
    start(room);
    if (phase === "veto") pendingRule(room, 1, 0);
    else if (phase !== "round") until(room, phase, 40);
    connect(room, 3); // a spectator
    assert.equal(room.state.players.length, 3);
    assert.deepEqual(flow.backToLobby(room), [{ type: "reset" }]);
    assert.equal(room.flow.phase, "lobby");
    assert.equal(room.state.players.length, 4, `from ${phase}: the spectator plays in the lobby`);
    assert.equal(room.state.rules.length, 0);
  }
});

// ---- Joining and leaving in every phase ----

test("joining: plays in the lobby, watches during a match and on the end screen, plays next match", () => {
  for (const phase of ["round", "writing", "veto", "ended"]) {
    const room = makeRoom(2);
    start(room);
    if (phase === "veto") pendingRule(room, 1, 0);
    else if (phase !== "round") until(room, phase, 40);
    assert.equal(connect(room, 2), false, `joining during ${phase} watches`);
    assert.ok(!room.state.players.includes(player(room, 2)), "not in the arena");
    assert.ok(!room.flow.participants.includes(id(room, 2)));
    while (room.flow.phase !== "ended") tick(room);
    assert.ok(room.flow.results.scores.every((s) => s.id !== id(room, 2)), "not on the scoreboard");
    flow.rematch(room, room.state.tick);
    assert.ok(room.flow.participants.includes(id(room, 2)), "plays the next match");
    assert.ok(room.state.players.includes(player(room, 2)));
  }
  const lobby = makeRoom(2);
  assert.equal(connect(lobby, 2), true);
});

test("rejoining within the window: a participant comes back into the arena with their score", () => {
  for (const phase of ["round", "writing", "veto"]) {
    const room = makeRoom(3);
    start(room);
    if (phase === "veto") pendingRule(room, 1, 0);
    else if (phase !== "round") until(room, phase);
    player(room, 2).score = 4;
    disconnect(room, 2);
    assert.equal(room.flow.phase, phase, "a disconnect alone changes nothing");
    room.slots[2].ws = true;
    assert.equal(flow.joinPlayer(room, 2), true);
    assert.ok(room.state.players.includes(player(room, 2)));
    assert.equal(player(room, 2).score, 4);
  }
});

test("leaving for good: their score stays on the end screen; a leaving writer skips the rule", () => {
  // Round: a third player leaves; the match goes on.
  let msgs = [];
  let room = makeRoom(3);
  start(room);
  player(room, 2).score = 7;
  disconnect(room, 2); free(room, 2, msgs);
  assert.deepEqual(msgs, []);
  assert.equal(room.flow.phase, "round");
  while (room.flow.phase !== "ended") tick(room);
  const left = room.flow.results.scores.find((s) => s.name === "Green");
  assert.deepEqual([left.score, left.left], [7, true]);
  assert.ok(!room.flow.results.winners.includes("Green"), "someone who left can't win");

  // Writing: the writer leaves, so no rule and the next round starts.
  room = makeRoom(3); msgs = [];
  start(room);
  scores(room, 5, 5, 0);
  until(room, "writing");
  disconnect(room, 2); free(room, 2, msgs);
  assert.deepEqual(titles(msgs), ["Green left", "Round 2 of 6"]);
  assert.equal(room.flow.phase, "round");

  // Writing: someone else leaves, writing carries on.
  room = makeRoom(3); msgs = [];
  start(room);
  scores(room, 5, 0, 5);
  until(room, "writing");
  disconnect(room, 2); free(room, 2, msgs);
  assert.deepEqual(msgs, []);
  assert.equal(room.flow.phase, "writing");

  // Veto: the Captain leaves, so nobody can veto and the rule goes live.
  room = makeRoom(3); msgs = [];
  start(room);
  pendingRule(room, 1, 0, "Stays");
  disconnect(room, 0); free(room, 0, msgs);
  assert.equal(room.flow.captainId, null);
  assert.equal(flow.view(room, room.state.tick).vetoOpen, false);
  until(room, "round");
  assert.equal(room.state.rules.at(-1).name, "Stays");

  // Veto: the writer leaves, the rule still goes live.
  room = makeRoom(3); msgs = [];
  start(room);
  pendingRule(room, 1, 0, "Orphan");
  disconnect(room, 1); free(room, 1, msgs);
  until(room, "round");
  assert.equal(room.state.rules.at(-1).name, "Orphan");
});

test("fewer than two players left ends the match early, in every match phase", () => {
  for (const phase of ["round", "writing", "veto"]) {
    const room = makeRoom(2), msgs = [];
    start(room);
    if (phase === "veto") pendingRule(room, 1, 0);
    else if (phase !== "round") until(room, phase);
    player(room, 0).score = 3;
    disconnect(room, 1); free(room, 1, msgs);
    assert.equal(room.flow.phase, "ended");
    assert.deepEqual(titles(msgs), ["Match over", "Red wins!"]);
    assert.deepEqual(room.flow.results.winners, ["Red"]);
  }
  // Lobby and end screen: leaving changes nothing.
  for (const phase of ["lobby", "ended"]) {
    const room = makeRoom(2), msgs = [];
    if (phase === "ended") { start(room); while (room.flow.phase !== "ended") tick(room); }
    const before = JSON.stringify(room.flow.results);
    disconnect(room, 1); free(room, 1, msgs);
    assert.deepEqual(msgs, []);
    assert.equal(room.flow.phase, phase);
    assert.equal(JSON.stringify(room.flow.results), before, "the end screen keeps the final scores");
  }
});

test("a tie at the end names every winner", () => {
  const room = makeRoom(3);
  start(room);
  for (let r = 1; r < 6; r++) { until(room, "writing"); until(room, "round"); }
  scores(room, 8, 8, 2);
  const msgs = until(room, "ended");
  assert.deepEqual(room.flow.results.winners, ["Red", "Blue"]);
  assert.ok(titles(msgs).includes("Red and Blue tie!"));
});

test("flow.js has the timers as constants and no networking", async () => {
  assert.deepEqual([flow.ROUNDS, flow.ROUND_SECONDS, flow.WRITE_SECONDS, flow.VETO_SECONDS], [6, 60, 15, 5]);
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("./flow.js", import.meta.url), "utf8");
  const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["./match.js", "./physics.js", "./rules.js"]);
});
