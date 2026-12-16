// Temporary stand-in for rules.js. Same exports, one simple working rule.
// A stub rule: { name, summary, on: "tick" | "jump" | "touchWall", set: { field: value } }
// When its event fires for a player, the fields in `set` are copied onto that player.

const lowGravity = {
  name: "Low Gravity",
  summary: "Everyone floats: gravity drops to 40%.",
  on: "tick",
  set: { gravity: 0.4 },
};

export const PREWRITTEN = [
  lowGravity,
  { name: "Wall Rocket", summary: "Touching a wall launches you upward.", on: "touchWall", set: { vy: -1100 } },
  { name: "Big Heads", summary: "Everyone grows 60% bigger.", on: "tick", set: { size: 1.6 } },
];

export function addRule(state, rule) {
  state.rules.push(rule);
}

export function runRules(event, player, state) {
  for (const rule of state.rules) {
    if (rule.on === event && rule.set) Object.assign(player, rule.set);
  }
}

export function translate(text) {
  return new Promise((resolve) => {
    setTimeout(() => {
      const clean = String(text || "").trim();
      if (!clean) return resolve({ ok: false, rule: null, source: "prewritten", error: "Empty rule" });
      resolve({ ok: true, rule: { ...lowGravity, name: clean.slice(0, 40) }, source: "prewritten", error: null });
    }, 800);
  });
}
