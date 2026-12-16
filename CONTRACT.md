# Mutiny rule contract

## Current server integration

[server.js](server.js) imports `PREWRITTEN`, `addRule`, `runRules` and `translate` from [rules-stub.js](rules-stub.js). The full [rules.js](rules.js) engine is separate. The running server uses the stub's rule format and makes no paid API calls.

### State and players

The server owns one shared state object and up to two players. Additional connections spectate.

```js
const state = { players: [], rules: [], tick: 0, tickRate: 30 };

// First player at spawn
const player = {
  id: 1, name: "Red", x: 90, y: 468, vx: 0, vy: 0,
  onGround: true, hasCrown: false, score: 0,
  gravity: 1, speed: 1, jumpPower: 1, size: 1
};
```

IDs increase with each new player. The Blue slot starts at x = 838. Positions are top-left coordinates in pixels. Velocities are pixels per second, with negative `vy` pointing up.

| Multiplier | Server value at 1 |
| --- | --- |
| `gravity` | 1800 px/s² downward |
| `speed` | 320 px/s target running speed |
| `jumpPower` | Initial jump velocity of −720 px/s |
| `size` | 32 px square, resized around the feet |

Before movement the server replaces nonfinite multipliers with 1 and nonfinite velocities with 0. It enforces a minimum size of 0.2 and caps falling speed at 1500 px/s during gravity integration. The engine limits below apply separately.

The server tracks crown position, holder ID and transfer timing outside `state`. It mirrors ownership in `player.hasCrown`. The state broadcast sends `crown`, `writers`, `pending` and `colors` alongside `state`.

### Tick order

At 30 Hz the server calls `runRules(event, player, state)` synchronously.

1. Increment `state.tick` and move each player in order. Fire `"jump"` after a grounded jump sets velocity and clears `onGround`, before gravity. Fire `"touchWall"` after movement on the first tick of side-wall contact.
2. Update crown pickup or transfer. Stealing requires overlap and at least 30 ticks since the last transfer. Every 30th tick, award the current holder one point.
3. Fire `"tick"` once per player, then broadcast. Movement events therefore see crown ownership before that tick's crown update.

### Submission and live stub behavior

Players tied for lowest score can submit text once every 10 seconds. Hosts bypass score and cooldown checks. Each player can have one pending translation. The server truncates text to 200 UTF-16 code units, starts the cooldown on submission, broadcasts `writing` and continues ticking while translation runs.

- The stub's `translate(text)` waits about 800 ms. Empty trimmed input fails with `"Empty rule"`. Other input yields Low Gravity with the first 40 trimmed code units as its name. Both paths use source `"prewritten"`.
- A host can select `PREWRITTEN[index]` directly, bypassing translation and writer checks. In order, the presets set gravity to 0.4 on tick, vertical velocity to −1100 on wall contact, or size to 1.6 on tick.
- Stub rules have `{ name, summary, on, set }`. Stub `addRule` appends without validation or a rule cap. Stub `runRules` copies each matching rule's `set` fields onto the triggering player in insertion order.
- Translation requires both `res.ok` and `res.rule` to proceed. Failure broadcasts `ruleFailed`. For successful translations and host presets, the server calls `addRule(state, rule)`, then broadcasts the submitted name, summary, source and author unless the call throws. It ignores the return value of `addRule`.

## Current rules.js exports

The full engine accepts the same state and player objects. Its rule objects differ from the live stub's.

```js
{
  name: "Heavy Crown",
  summary: "Every 1s, the crown holder gets heavier.",
  when: { type: "every", seconds: 1 },
  if: "hasCrown",
  do: { type: "gravity", target: "self", amount: 0.2 }
}
```

- `PREWRITTEN` contains Heavy Crown, Wall Rocket and Growth Spurt in that order.
- `validateRule(rule)` returns `{ ok, rule, error }`. Success returns a normalized rule and null error. Failure returns a null rule and an error string. Both name and summary must be nonblank strings. Validation regenerates the summary from the normalized fields. It rejects unknown fields, unsupported values, missing fields and nonfinite numbers.
- `addRule(state, rule)` returns the validation result. Invalid input leaves state unchanged. Valid rules append in order. Only the newest five remain. Eviction resets all four multipliers to 1 for every player.
- `runRules(event, player, state)` applies matching rules in insertion order directly to players. Effects do not dispatch further events.
- `translate(text)` returns a Promise resolving to `{ ok, rule, source, error }`. Check `ok` before using the rule.

### Triggers, conditions and targets

| Field | Accepted values and behavior |
| --- | --- |
| `when.type` | `"jump"` and `"touchWall"` match server events directly. Only `"every"` takes and requires `seconds`. It matches `"tick"` when `state.tick % (seconds * state.tickRate) === 0`, without rounding or an insertion-time offset. |
| `if` | `"always"`, `"hasCrown"` or `"noCrown"`, evaluated on the triggering player before selecting recipients. |
| `do.target` | `"self"` matches the triggering ID, `"others"` matches different IDs, `"everyone"` matches all players and `"crownHolder"` matches players with `hasCrown`. No holder means no recipient for that target. |

With two players, an `"every"` rule with `"always"` and `"everyone"` applies twice to each player per interval. Use `"self"` for one application per player.

### Engine limits

Validation clamps `seconds` to 0.5–10. Multiplier actions require a signed `amount`. Validation clamps it to the full span of the multiplier range in either direction. Each application adds it to the current multiplier and clamps the result.

| `do.type` | Allowed amount | Result |
| --- | --- | --- |
| `"gravity"` | −2.8 to 2.8 | 0.2–3 |
| `"speed"` | −2.7 to 2.7 | 0.3–3 |
| `"jumpPower"` | −2.7 to 2.7 | 0.3–3 |
| `"size"` | −2 to 2 | 0.5–2.5 |

`"launch"` requires `vx` and `vy` in place of `amount`. It sets both velocities, each clamped to −1200 through 1200 px/s, and sets `onGround` to false.

### Translation in rules.js

The engine trims text and keeps 120 Unicode code points. It rejects empty input and certain unsupported requests before translation. Local keyword templates use source `"prewritten"` and reject unmatched input. “Loser” maps to `"noCrown"`, independent of the server's score-based writer selection.

The separate engine still contains an optional Anthropic path when `ANTHROPIC_API_KEY` is set. It validates structured output and limits nonzero multiplier change magnitudes to 0.1–0.3 for timed rules and 0.2–0.5 for movement events. Accepted responses and explicit null-rule refusals use source `"ai"`. A missing key, request failure, six-second timeout or invalid rule falls back to local templates.

## Planned

| Field | Additions |
| --- | --- |
| `when` | `"land"`, `"touchPlayer"` |
| `if` | `"isLast"`, `"isAirborne"` |
| `do` | `"bounce"`, `"freeze"`, `"teleport"`, `"swap"`, `"dropCrown"` |
| `player` | `bounce: 0`, `frozenUntil: 0` (a tick number), `isLast: false` (set by the server) |
| `state` | `events: []` |

Rules push the following objects into `state.events`. The server carries them out and clears the list each tick.

```js
{ type: "teleport", playerId }
{ type: "swap", playerId, otherId }
{ type: "dropCrown" }
```

- `runRules(event, player, state, other)` receives `other` only for `"touchPlayer"`.
- `translate` will return source `"parser"`.
