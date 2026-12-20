# Mutiny rule contract

## State and physics

[server.js](server.js) owns rooms and connections and calls `tickMatch` in [match.js](match.js) 30 times a second; match.js uses [physics.js](physics.js) and [rules.js](rules.js). Each private room has its own state with up to four player slots. Every trigger, condition and effect below works in a live match with two, three or four players.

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

The first successful `addRule` or call to `runRules` initializes missing `state.events` to `[]` and player fields `bounce: 0`, `frozenUntil: 0` and `isLast: false`. The match sets `isLast` on every player each tick (see below). A player is frozen while `state.tick < player.frozenUntil`. The deadline is an absolute tick number.

Positions are top-left coordinates in pixels. Velocities are pixels per second with negative y upward. Red and Blue spawn on the floor at x = 90 and 838. Green and Orange spawn on the side platforms at x = 254 and 674, y = 348. Base size is 32 pixels square, running speed 300 px/s, gravity 1800 px/s² and jump velocity −700 px/s.

### `step(state, inputs, dt, onEvent)`

Mutates state in place. Pass elapsed seconds as `dt` (normally `1 / 30`). Inputs are a Map or object keyed by player ID with `{ left, right, jump }` values. Missing input means no buttons held. The optional callback defaults to a no-op.

1. Increment `state.tick` once and move players in array order. Fit each player to the arena, apply horizontal acceleration, jump, gravity and collisions. A grounded jump calls `onEvent("jump", player)` after clearing `onGround` and before adding gravity. Reaching the floor or a platform from the air calls `onEvent("land", player)` once; standing still never does. New side-wall contact calls `onEvent("touchWall", player)` after collision handling.
2. `settle(state)` refits all players, clamps multipliers and both velocities, and resizes around the feet.
3. Each pair of players that starts overlapping this step calls `onEvent("touchPlayer", a, b)` and then `onEvent("touchPlayer", b, a)`, with `a` earlier in `state.players`. A pair fires again only after it has stopped overlapping. Players pass through each other; touching means overlapping, not sharing an edge. If any pair fired, players are settled again.

**Bounce.** On the floor, a platform, the ceiling or a side wall, the speed into the surface becomes `bounce` times that speed back out. Bounce is capped at 0.8 (`MAX_BOUNCE`), in the engine and again in physics, so every rebound loses at least a fifth of its speed and a player always comes to rest. A rebound slower than 120 px/s (`MIN_BOUNCE`) stops instead, so bouncing always settles. A landing that rebounds still counts as grounded for that tick: it fires `land`, and a held jump jumps on the next tick. Each bounce off the ground is a new landing.

**Freeze.** While `state.tick < player.frozenUntil` the player ignores input: no running (`vx` is held at 0) and no jumping. Gravity still applies, so a player frozen in mid-air falls.

### `tickMatch(room)` in match.js

`room` is `{ state, crown, inputs }`. Each tick, in order:

1. `markLast`: every player on the lowest score gets `isLast: true`, others `false`. Ties count, so at the start everyone is last.
2. `step`, with each event running `runRules(event, player, state, other)` as it happens (`other` only for `touchPlayer`).
3. A dropped crown falls (see below), then crown pickup and stealing.
4. The holder scores one point every 30 ticks, then `markLast` runs again.
5. `runRules("tick", player, state)` once per player.
6. `carryOutEvents` runs every request in `state.events` in order, then empties the list.
7. `settle(state)`.

It returns the tick's visual effects, which the server sends as `fx` in that tick's `state` message: `{ type: "teleport" | "swap" | "dropCrown", ids, at }`, where `at` holds the centre points to flash. The `crown` in each `state` message also carries `dropped` and `falling`.

**Carrying out requests.**

- `teleport` moves the player to a random spot standing fully on the floor or a platform, inside the arena, overlapping no platform and keeping a 4 px gap from every other player. It prefers spots at least 200 px from where the player was. It stops the player (`vx = vy = 0`, on the ground). With no free spot, nothing happens.
- `swap` puts each player's feet where the other's feet were, so sizes never sink into the floor. Velocities stay; `onGround` is exchanged.
- `dropCrown` takes the crown from its current holder. It appears at the holder's head, pops up at 360 px/s and falls under normal gravity until it rests on the floor or a platform. The player who dropped it can't pick it up for 2 seconds; anyone else can grab it at once, even while it falls. A request when nobody holds the crown does nothing.

The browser shows a frozen player with a blue coat and outline until `frozenUntil`, a white flash at both ends of a teleport and a yellow flash at both ends of a swap (with a dashed line between), and a dropped crown spinning as it falls.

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
- `translate(text)` returns a Promise of `{ ok, rule, source, error }` with source `"parser"`. It trims and limits input to 120 code points, runs the local parser in [parser.js](parser.js) (no network, no key) and passes the result through `validateRule`. Failure returns a null rule and a specific error (see [Parser](#parser)). The server rejects blank or over-120-character submissions before translating. Host presets (keys 1–3) are broadcast with source `"prewritten"`; the game shows the source under each new rule.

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
| `"bounce"` | −0.8 to 0.8 | 0–0.8 |

- `"launch"` takes `vx` and `vy` instead of `amount`. It sets each velocity within ±1200 px/s and clears `onGround`.
- `"freeze"` takes a positive `amount` in seconds (default 1, maximum 2), rounded up to whole ticks. It sets `frozenUntil`. A freeze cannot be extended or reapplied until three seconds after it ends.
- `"teleport"`, `"swap"` and `"dropCrown"` take only `type` and `target`. Rules push requests into `state.events` without changing coordinates or crown ownership. `carryOutEvents` in match.js carries them out and clears the list each tick (see [tickMatch](#tickmatchroom-in-matchjs)).

```js
{ type: "teleport", playerId }
{ type: "swap", playerId, otherId }
{ type: "dropCrown" }
```

Teleport and swap share a two-second cooldown per player starting at enqueue time. A swap requires two available players and locks both. On contact, the two participants have priority and can swap only with each other. Otherwise the partner is the first available different player in array order. A crown drop requires the holder among the targets and queues at most once per tick.

### Eviction

When the oldest rule drops out, the engine restores each player's initial stats plus the surviving rules' changes in their original application order, including clamps and bounce. It keeps bounded snapshots for the possible oldest rules. An active freeze from the evicted rule ends immediately and starts three seconds of immunity. Other freezes continue. One-time launches and issued event requests are not rewound. Movement cooldowns still apply.

## Parser

[parser.js](parser.js) exports `parse(text)`, which returns `{ ok: true, rule }` or `{ ok: false, error }`. It reads one sentence in English, Hinglish or a mix and finds five parts: trigger, condition, target, effect and direction. It never fills a missing part with a guess. It asks instead.

**Normalizing.** Lowercase, accents and apostrophes removed, punctuation and hyphens become spaces, "2s" becomes "2 s". Chat shorthand expands ("u" → you, "ur" → your). Number words become digits (one–ten, ek, teen, chaar, paanch, das, aadha = 0.5, dedh = 1.5; "do" = 2 only before a time unit). Each unknown word of three or more letters is corrected to the nearest keyword within one edit (two for words of eight or more letters), counting adjacent swaps, so "crwon", "heavyer", "evry" and "jmups" work. Common English and Hindi words are never corrected. Intensity words ("very", "much", "really", "a lot", "slightly", "a bit", "bahut", "thoda", "way" before a comparative, "hard", "far") are read and then removed, so "jumps much higher" still matches "jumps higher"; "super jump" and "jump zyada" keep their meaning.

**What it recognizes.** Each phrase is claimed once, so "jump higher" is an effect and not also the jump trigger, and "drops the crown" is not also the crown holder.

| Part | Examples |
| --- | --- |
| `every` | every 2 seconds, each second, every half second, har 2 second, twice a second, constantly (1 s) |
| `jump` | jump, jumping, hop, leap, kood |
| `land` | land, landing, touch the ground, zameen |
| `touchWall` | wall, touch a wall, hit the wall, deewar |
| `touchPlayer` | touch another player, bump into someone, get bumped, collide, each other, takra |
| `others` (except) | everyone except the king, all but the loser, but not, besides, ke alawa — the named role becomes the condition |
| `hasCrown` | crown holder, whoever has the crown, king, queen, leader, captain, champion, raja, crown wala |
| `noCrown` | players without the crown, crownless, no crown, bina crown |
| `isLast` | loser, last place, last, losing, underdog, sabse peeche |
| `isAirborne` | in the air, midair, airborne, while jumping, hawa me |
| `self` | you, u, they, them, he, she, me, khud ko, use, usko |
| `everyone` | everyone, everybody, all players, sab, sabko, sabhi |
| `others` | everyone else, the others, opponents, the rest, baaki sab, dusre |
| `gravity` | heavier, more gravity, falls faster, bhaari / lighter, floaty, low gravity, halka |
| `speed` | faster, quicker, speedier, speed up, tez / slower, sluggish, dheere |
| `jumpPower` | jump higher, super jump / jump lower, can barely jump |
| `size` | bigger, grow, bada / smaller, shrink, chhota; huge and tiny count as strong |
| `bounce` | bouncy, bouncier, springy / bounce less, sticky |
| `launch` | launch, throw, fling, blast, rocket, push, yeet, uda, phenk + up, down, left, right (upar, neeche, baaye, daaye); two directions combine |
| `freeze` | freeze, frozen, stuck, stun, stop, can't move, ruk; "for N seconds" sets the length |
| `teleport` | teleport, warp, blink, gayab |
| `swap` | swap, switch places, trade places, jagah badal |
| `dropCrown` | drops the crown, loses the crown, the crown falls |

**Who is affected.** On a timed rule, a named role becomes the condition and the target is `self`, because a timer runs once per matching player ("every 2 seconds the king shrinks" is `every 2 hasCrown size self`; "everyone" also maps to `self`). "Everyone else" on a timed rule needs a role to be "else" from. On an event rule, the role right before the trigger verb is the condition ("when the king jumps", "jo bhi jump kare"). A pronoun such as "he" after a named role refers to that role, and a role at the start of the sentence is both the condition and the target when the trigger comes after the effect ("the leader jumps higher when touching a wall"). On a touching trigger, the player being touched ("bumping the king") belongs to the trigger, never the target; rules can only check the player who touches, so naming a role there is an error. A passive trigger keeps its subject as the condition ("when the king gets bumped" = the king touches someone). Other mentions are the target: the crown holder becomes `crownHolder`, or `self` when the condition is already `hasCrown`.

**Amounts.** Stats change by ±0.2, ±0.5 when strong ("a lot", "much", "bahut", huge, tiny, barely) or ±0.1 when weak ("slightly", "a bit", "thoda"); "by 0.3" or "by 30%" sets it exactly. Launch speed is 800 px/s per direction, 1200 strong, 400 weak. Freeze lasts 1 second, 2 strong, 0.5 weak, or "for N seconds" up to 2. Names join a context and an effect, for example "Crown Heavyweight" or "Wall Launch".

**Errors**, checked in this order. Each starts with the text shown.

| Missing or wrong | Error starts with |
| --- | --- |
| Nothing typed | `Type a rule first.` |
| Points, score, health or kills | `Rules can't change scores or points.` |
| No effect | `What should happen?` |
| Two kinds of effect | `One change per rule: pick …` |
| A stat with no direction ("gravity changes") | `Should gravity go up or down?` |
| Launch with no direction, or sideways / away / back | `Which way should they launch: up, down, left or right?` |
| "for N seconds" on anything but freeze | `Only freezes can last a set time.` |
| Freeze over 2 seconds | `Freezes can last at most 2 seconds.` |
| "every few seconds" | `How many seconds?` |
| Timer outside 0.5–10 seconds, including minutes | `Timers can be 0.5 to 10 seconds.` |
| No trigger | `When should this happen?` |
| Two triggers | `Pick one moment: …` |
| Two conditions (crown holder and loser, say) | `A rule can check only one thing about a player: …` |
| No target, or only "someone" | `Who should this affect?` |
| "Everyone else" on a timed rule with no role | `Everyone else than whom?` |
| A target that is not a valid target (the loser, players without the crown) | `Rules can only affect you, everyone, everyone else or the crown holder.` |
| A role as the player being touched ("bumping the king", "touching the loser", "raja se takraye") | `Rules can't check who gets touched, only who does the touching.` |
| A word left over that no pattern used and that could change the rule | `I don't understand '<word>'. Try saying it another way.` |

**No silent guesses.** Before returning a rule, the parser checks every word no pattern used. Filler such as "the", "make", "please", "kar do" or "ok" may be left over. Anything else stops the rule with `I don't understand '<word>'.`, quoting the word exactly as typed, apostrophe and case included ("isn't"). This includes negations, limits and words of time or place that no pattern handles: "not", "less", "unless", "except", "only", "twice", "once", "over", "under", "before", "after", "until", "while" and "near". So "jump over a wall" is an error, not a wall rule; "once a second", "twice a second" and "while in the air" still work, because those phrases are matched whole. A wrong rule is worse than an error. This check runs only when every other part was found, so missing parts still get the more specific errors above.

**Testing.** [translate.cases.js](translate.cases.js) holds 130 sentences with expected rules: 70 development sentences the parser was built against, and two held-out sets of 30 that are never tuned against. Held-out 1 was written with the development set; its results were seen once, and the later fixes added general synonyms that cover some of its words, so it is no longer a clean measure. Held-out 2 was written and checksummed after that run, before the fixes. `npm test` requires all development sentences to pass and reports both held-out scores without failing. `npm run accuracy` prints all three scores and every miss, marking each one that returned a wrong rule instead of an error as SILENT.

Every rule the parser accepts runs in a live match.
