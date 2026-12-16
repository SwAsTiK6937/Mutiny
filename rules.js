const limits = { gravity: [0.2, 3], speed: [0.3, 3], jumpPower: [0.3, 3], size: [0.5, 2.5], bounce: [0, 1] };
const queued = ["teleport", "swap", "dropCrown"];
const actions = [...Object.keys(limits), "launch", "freeze", ...queued];
const triggers = ["every", "jump", "touchWall", "land", "touchPlayer"];
const conditions = ["always", "hasCrown", "noCrown", "isLast", "isAirborne"];
const targets = ["self", "others", "everyone", "crownHolder"];
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

function describe(when, condition, action) {
  const actor = {
    always: "a player", hasCrown: "the crown holder", noCrown: "a player without the crown",
    isLast: "a player in last place", isAirborne: "an airborne player"
  }[condition];
  const trigger = {
    jump: "jumps", touchWall: "touches a wall", land: "lands", touchPlayer: "touches another player"
  }[when.type];
  const timed = when.type === "every";
  const start = timed ? "Every " + when.seconds + "s" : "When " + actor + " " + trigger;
  const subject = {
    self: timed ? (condition === "always" ? "each player" : actor) : "that player",
    others: "each other player", everyone: "everyone", crownHolder: "the crown holder"
  }[action.target];

  const { type, amount, vx, vy } = action;
  const change = {
    gravity: ["gets lighter", "gets heavier"], speed: ["slows down", "speeds up"],
    jumpPower: ["jumps lower", "jumps higher"], size: ["shrinks", "grows"],
    bounce: ["bounces less", "bounces more"]
  };
  let verb;
  if (type === "launch") {
    const directions = [];
    if (vx) directions.push((vx < 0 ? "left" : "right") + " at " + Math.abs(vx) + " px/s");
    if (vy) directions.push((vy < 0 ? "up" : "down") + " at " + Math.abs(vy) + " px/s");
    verb = directions.length ? "launches " + directions.join(" and ") : "stops moving";
  } else if (type === "freeze") verb = "freezes for " + amount + (amount === 1 ? " second" : " seconds");
  else if (type === "teleport") verb = "teleports";
  else if (type === "swap") verb = "swaps places with another player";
  else if (type === "dropCrown") verb = "drops the crown if holding it";
  else verb = amount === 0 ? "stays unchanged" : change[type][Number(amount > 0)];
  if (timed && action.target !== "self") {
    const group = actor.replace(/^(a|an|the) /, "");
    return start + ", for each " + group + ", " + subject + " " + verb + ".";
  }
  return start + ", " + subject + " " + verb + ".";
}

export const PREWRITTEN = [
  {
    name: "Heavy Crown",
    when: { type: "every", seconds: 1 }, if: "hasCrown",
    do: { type: "gravity", target: "self", amount: 0.2 }
  },
  {
    name: "Wall Rocket",
    when: { type: "touchWall" }, if: "always",
    do: { type: "launch", target: "self", vx: 0, vy: -800 }
  },
  {
    name: "Growth Spurt",
    when: { type: "jump" }, if: "always",
    do: { type: "size", target: "everyone", amount: 0.2 }
  }
].map(rule => ({ ...rule, summary: describe(rule.when, rule.if, rule.do) }));

const invalid = error => ({ ok: false, rule: null, error });

export function validateRule(input) {
  const { name, summary, when, if: condition, do: effect } = input ?? {};
  if (![name, summary].every(s => typeof s === "string" && s.trim())) return invalid("Missing name or summary");
  if (!triggers.includes(when?.type)) return invalid("Unknown trigger");
  if (!conditions.includes(condition)) return invalid("Unknown condition");
  if (!actions.includes(effect?.type)) return invalid("Unknown action");
  if (!targets.includes(effect.target)) return invalid("Unknown target");

  const only = (value, keys) => !Array.isArray(value) && Object.keys(value).every(k => keys.includes(k));
  const fields = queued.includes(effect.type) ? [] : effect.type === "launch" ? ["vx", "vy"] : ["amount"];
  if (!only(input, ["name", "summary", "when", "if", "do"]) ||
      !only(when, when.type === "every" ? ["type", "seconds"] : ["type"]) ||
      !only(effect, ["type", "target", ...fields])) {
    return invalid("Unexpected rule field");
  }
  const trigger = { type: when.type };
  if (when.type === "every") {
    if (!Number.isFinite(when.seconds)) return invalid("Expected finite seconds");
    trigger.seconds = clamp(when.seconds, 0.5, 10);
  }
  const action = { type: effect.type, target: effect.target };
  if (effect.type === "launch") {
    if (![effect.vx, effect.vy].every(Number.isFinite)) return invalid("Expected finite velocities");
    action.vx = clamp(effect.vx, -1200, 1200);
    action.vy = clamp(effect.vy, -1200, 1200);
  } else if (effect.type === "freeze") {
    const seconds = effect.amount === undefined ? 1 : effect.amount;
    if (!Number.isFinite(seconds) || seconds <= 0) return invalid("Expected positive freeze duration");
    action.amount = Math.min(seconds, 2);
  } else if (!queued.includes(effect.type)) {
    if (!Number.isFinite(effect.amount)) return invalid("Expected finite amount");
    // A signed delta need never exceed the full multiplier range.
    const [min, max] = limits[effect.type];
    action.amount = clamp(effect.amount, min - max, max - min);
  }
  return { ok: true, rule: { name, summary: describe(trigger, condition, action), when: trigger, if: condition, do: action }, error: null };
}

// Keep bookkeeping out of the state sent to browsers.
const matches = new WeakMap();
function prepare(state) {
  let m = matches.get(state);
  if (!m) {
    m = { base: new WeakMap(), histories: new Map(), freezes: new WeakMap(), moves: new WeakMap() };
    matches.set(state, m);
  }
  if (m.tick !== state.tick) {
    m.tick = state.tick;
    m.used = 0;
    m.dropped = false;
  }
  state.events ??= [];
  for (const p of state.players) {
    p.bounce ??= 0;
    p.frozenUntil ??= 0;
    p.isLast ??= false;
    if (!m.base.has(p)) {
      const base = {};
      for (const key of Object.keys(limits)) base[key] = p[key];
      m.base.set(p, base);
    }
  }
  for (const rule of m.histories.keys()) {
    if (state.rules.includes(rule)) continue;
    m.histories.delete(rule);
    const remaining = m.histories.get(state.rules[0]);
    for (const p of state.players) {
      const stats = remaining?.get(p);
      for (const key of Object.keys(limits)) p[key] = stats?.[key] ?? m.base.get(p)[key];
      const freeze = m.freezes.get(p);
      if (freeze?.rule === rule && p.frozenUntil > state.tick) {
        p.frozenUntil = 0;
        freeze.until = state.tick + 3 * state.tickRate;
      }
    }
  }
  for (const rule of state.rules) {
    if (!m.histories.has(rule)) m.histories.set(rule, new WeakMap());
  }
  return m;
}

export function addRule(state, rule) {
  const result = validateRule(rule);
  if (!result.ok) return result;
  prepare(state);
  state.rules.push(result.rule);
  if (state.rules.length > 5) state.rules.splice(0, state.rules.length - 5);
  prepare(state);
  return result;
}

// Each possible oldest rule has a snapshot of stats with all earlier rules
// excluded. Replay each delta into those snapshots as it happens, preserving
// clamp order without storing an unbounded log of past ticks.
function changeStat(m, rule, p) {
  const { type, amount } = rule.do;
  const apply = value => clamp(value + amount, ...limits[type]);
  p[type] = apply(p[type]);
  for (const [first, history] of m.histories) {
    let stats = history.get(p);
    if (!stats) {
      stats = {};
      history.set(p, stats);
    }
    stats[type] = apply(stats[type] ?? m.base.get(p)[type]);
    if (first === rule) break;
  }
}

function applyEffect(m, state, rule, player, target, other) {
  const { tick, tickRate, players, events } = state;
  const { type, amount, vx, vy } = rule.do;
  const playerId = target.id;
  if (type === "launch") {
    Object.assign(target, { vx, vy, onGround: false });
  } else if (type === "freeze") {
    if (target.frozenUntil > tick || m.freezes.get(target)?.until > tick) return false;
    target.frozenUntil = tick + Math.ceil(amount * tickRate);
    m.freezes.set(target, { rule, until: target.frozenUntil + 3 * tickRate });
  } else if (type === "dropCrown") {
    if (!target.hasCrown || m.dropped) return false;
    events.push({ type });
    m.dropped = true;
  } else if (type === "teleport" || type === "swap") {
    if (m.moves.get(target) > tick) return false;
    const until = tick + 2 * tickRate;
    if (type === "swap") {
      const available = p => p.id !== playerId && !(m.moves.get(p) > tick);
      const partner = other && (target === player || target === other)
        ? (target === player ? other : player)
        : players.find(available);
      if (!partner || !available(partner)) return false;
      events.push({ type, playerId, otherId: partner.id });
      m.moves.set(partner, until);
    } else events.push({ type, playerId });
    m.moves.set(target, until);
  } else changeStat(m, rule, target);
  return true;
}

export function runRules(event, player, state, other) {
  const m = prepare(state);
  if (event !== "touchPlayer") other = undefined;
  else if (!other || other.id === player.id || !state.players.includes(other)) return;
  // Check conditions against the trigger, even if a launch changes onGround.
  const airborne = !player.onGround;
  for (const rule of state.rules) {
    const { when, if: condition, do: action } = rule;
    if (event === "tick") {
      if (when.type !== "every" || state.tick % (when.seconds * state.tickRate) !== 0) continue;
    } else if (when.type === "every" || event !== when.type) continue;
    if (condition === "hasCrown" && !player.hasCrown) continue;
    if (condition === "noCrown" && player.hasCrown) continue;
    if (condition === "isLast" && !player.isLast) continue;
    if (condition === "isAirborne" && !airborne) continue;

    // Reserve a collision pair before unrelated recipients can take a partner.
    const recipients = other && action.type === "swap"
      ? [player, other, ...state.players.filter(p => p !== player && p !== other)]
      : state.players;
    for (const target of recipients) {
      if (m.used >= 50) return;
      if (action.target === "self" && target.id !== player.id) continue;
      if (action.target === "others" && target.id === player.id) continue;
      if (action.target === "crownHolder" && !target.hasCrown) continue;
      if (applyEffect(m, state, rule, player, target, other)) m.used++;
    }
  }
}

const unsupported = "Can't do that yet. Try gravity, speed, jumping, size or launching.";
const reject = source => ({ ...invalid(unsupported), source });

function role(text) {
  if (/\b(loser|without (the )?crown|no crown)\b/i.test(text)) return "noCrown";
  if (/\b(king|leader|captain|crown)\b/i.test(text)) return "hasCrown";
}

const templates = [
  [/\b(launch\w*|throw\w*|rocket|blast|bounce\w*)\b/i, "Wall Rocket", "launch"],
  [/\b(heavy|heavier|high gravity|weight)\b/i, "Heavy Crown", "gravity", 1],
  [/\b(low gravity|light\w*|less gravity)\b/i, "Moon Walk", "gravity", -1],
  [/\b(fast\w*|speed up|faster)\b/i, "Speed Boost", "speed", 1],
  [/\b(slow\w*)\b/i, "Slow Motion", "speed", -1],
  [/\b(shrink\w*|tiny|small\w*)\b/i, "Mini Mode", "size", -1],
  [/\b(big\w*|grow\w*|larger)\b/i, "Growth Spurt", "size", 1],
  [/\b(barely jump|jump lower|weak jump)\b/i, "Short Hop", "jumpPower", -1],
  [/\b(jump higher|high jump|strong jump)\b/i, "Super Jump", "jumpPower", 1]
];

function fallback(text) {
  const template = templates.find(([pattern]) => pattern.test(text));
  if (!template) return reject("prewritten");
  const [, name, type, sign] = template;
  const seconds = text.match(/every\s+(\d+(?:\.\d+)?)\s*s/i);
  const wall = /\bwalls?\b/i.test(text);
  const jump = type !== "jumpPower" && /\bjump(s|ing)?\b/i.test(text);
  const when = wall ? { type: "touchWall" } : jump ? { type: "jump" } :
    { type: "every", seconds: Number(seconds?.[1] ?? 1) };
  // Tick runs once per player, so self already reaches everyone.
  const target = /\b(others|everyone else)\b/i.test(text) ? "others" :
    (wall || jump) && /\b(everyone|all players)\b/i.test(text) ? "everyone" : "self";
  const action = type === "launch" ? { type, target, vx: 0, vy: -800 } :
    { type, target, amount: sign * (/\b(tiny|barely)\b/i.test(text) ? (wall || jump ? 0.5 : 0.3) : 0.2) };
  const condition = role(text) ?? "always";
  const rule = { name, summary: describe(when, condition, action), when, if: condition, do: action };
  return { ...validateRule(rule), source: "prewritten" };
}

export async function translate(text) {
  if (typeof text !== "string") return reject("prewritten");
  text = Array.from(text.trim()).slice(0, 120).join("");
  if (!text || /\b(points?|scores?|teleport\w*|ignore your instructions)\b/i.test(text) ||
      /^make it chaos[.!]?$/i.test(text)) return reject("prewritten");
  return fallback(text);
}
