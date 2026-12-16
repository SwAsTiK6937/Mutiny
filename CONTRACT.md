# Mutiny rule contract

## State and physics

[server.js](server.js) imports [physics.js](physics.js) and [rules.js](rules.js). The server currently provides two player slots. The rule engine supports two, three and four players.

### `createState(playerCount = 0)`

Returns a new state with the requested players in slot order. IDs start at 1. The server starts with zero players and adds them on connection.

```js
const state = { players: [], rules: [], tick: 0, tickRate: 30 };

// First player at spawn
const player = {
  id: 1, name: "Red", x: 90, y: 468, vx: 0, vy: 0,
  onGround: true, hasCrown: false, score: 0,
  gravity: 1, speed: 1, jumpPower: 1, size: 1
};
```

The first successful `addRule` or call to `runRules` initializes missing `state.events` to `[]` and player fields `bounce: 0`, `frozenUntil: 0` and `isLast: false`. The server owns `isLast`. A player is frozen while `state.tick < player.frozenUntil`. The deadline is an absolute tick number.

Positions are top-left coordinates in pixels. Velocities are pixels per second with negative y upward. Red and Blue spawn at x = 90 and 838. Additional physics slots use the first spawn. Base size is 32 pixels square, running speed 300 px/s, gravity 1800 px/s² and jump velocity −700 px/s.

### `step(state, inputs, dt, onEvent)`

Mutates state in place. Pass elapsed seconds as `dt` (normally `1 / 30`). Inputs are a Map or object keyed by player ID with `{ left, right, jump }` values. Missing input means no buttons held. The optional callback defaults to a no-op.

1. Increment `state.tick` once and move players in array order. Fit each player to the arena, apply horizontal acceleration, jump, gravity and collisions. A grounded jump calls `onEvent("jump", player)` after clearing `onGround` and before adding gravity. New side-wall contact calls `onEvent("touchWall", player)` after collision handling.
2. At the end of the step, `settle(state)` refits all players, clamps multipliers and both velocities, and resizes around the feet.
3. Outside `step`, the server updates crown ownership, awards the holder one point every 30 ticks, calls `runRules("tick", player, state)` once per player, settles again and broadcasts.

**Integration boundary.** The engine accepts `land` and `touchPlayer` directly. Current physics emits only `jump` and `touchWall` and does not apply bounce or freeze. Current server code does not set `isLast`, forward a collision partner or process the event queue. Callers must supply these inputs and consume the outputs for those effects to work in a live match.

## Rule format and exports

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
- `validateRule(rule)` returns `{ ok, rule, error }`. It requires nonblank name and summary strings, regenerates the summary from normalized fields, and rejects unsupported values, unexpected fields, missing required fields and nonfinite numbers. Failure returns a null rule and an error string.
- `addRule(state, rule)` validates first and returns the same result shape. Failure leaves state unchanged. Only the newest five valid rules remain.
- `runRules(event, player, state, other)` runs synchronously in rule insertion order. Supply `other` only for `"touchPlayer"`, as a distinct player object from `state.players`.
- `translate(text)` returns a Promise of `{ ok, rule, source, error }`. Translation uses the existing local keyword templates with source `"prewritten"` and no network calls. It trims and limits input to 120 code points. The server rejects blank or over-120-character submissions before translating. New actions can be submitted directly to the engine as rule objects.

## Triggers, conditions and targets

- `when.type` accepts `"jump"`, `"touchWall"`, `"land"`, `"touchPlayer"` or `"every"`. Only `"every"` requires and accepts `seconds`, clamped to 0.5–10. It fires on `"tick"` when `state.tick % (seconds * state.tickRate) === 0`, without rounding or an insertion-time offset.
- `if` checks the triggering player. Use `"always"`, `"hasCrown"`, `"noCrown"`, `"isLast"` (server flag) or `"isAirborne"` (off the ground at event entry). An earlier launch cannot change the airborne check for the same event.
- `do.target` selects `"self"`, `"others"` (all IDs except the trigger), `"everyone"` or `"crownHolder"` (no recipient when unheld). A collision partner does not narrow `"others"`.

Timed rules run once per eligible triggering player. With four players, `"always"` and `"everyone"` can apply a stat change four times to each player per interval. Use `"self"` to apply it once each.

## Effects and limits

Each match allows **50 applied effects per tick** across all calls, players and triggers. Each recipient change or queued request counts once. Blocked requests do not count. Effects never dispatch other rules.

For these actions, add a finite signed `do.amount` and clamp the result after each application.

| `do.type` | Allowed amount | Result |
| --- | --- | --- |
| `"gravity"` | −2.8 to 2.8 | 0.2–3 |
| `"speed"` | −2.7 to 2.7 | 0.3–3 |
| `"jumpPower"` | −2.7 to 2.7 | 0.3–3 |
| `"size"` | −2 to 2 | 0.5–2.5 |
| `"bounce"` | −1 to 1 | 0–1 |

- `"launch"` takes `vx` and `vy` instead of `amount`. It sets each velocity within ±1200 px/s and clears `onGround`.
- `"freeze"` takes a positive `amount` in seconds (default 1, maximum 2), rounded up to whole ticks. It sets `frozenUntil`. A freeze cannot be extended or reapplied until three seconds after it ends.
- `"teleport"`, `"swap"` and `"dropCrown"` take only `type` and `target`. Rules push requests into `state.events` without changing coordinates or crown ownership. The server is responsible for carrying them out and clearing the list each tick.

```js
{ type: "teleport", playerId }
{ type: "swap", playerId, otherId }
{ type: "dropCrown" }
```

Teleport and swap share a two-second cooldown per player starting at enqueue time. A swap requires two available players and locks both. On contact, the two participants have priority and can swap only with each other. Otherwise the partner is the first available different player in array order. A crown drop requires the holder among the targets and queues at most once per tick.

### Eviction

When the oldest rule drops out, the engine restores each player's initial stats plus the surviving rules' changes in their original application order, including clamps and bounce. It keeps bounded snapshots for the possible oldest rules. An active freeze from the evicted rule ends immediately and starts three seconds of immunity. Other freezes continue. One-time launches and issued event requests are not rewound. Movement cooldowns still apply.

## Planned

- `translate` will return source `"parser"`.
