# Mutiny

**A browser party game where the losing player rewrites the rules while everyone is still playing.**

- **Team:** 2 people, each with their own Claude (Pair A and Pair B)
- **Deadline:** 5 days, Thu 17 Dec to Mon 21 Dec 2026
- **Players per match:** 2–4
- **Platform:** desktop browser, joined from a link
- **Scope:** full scope, nothing removed

---

## 1. How a match plays

1. Players join from a link and fight over a crown in a small 2D arena.
2. Holding the crown earns points. The current leader is the **Captain**.
3. Every 60 seconds, the player in last place gets 15 seconds to type a new rule. Everyone else keeps moving.
4. The rule goes live without restarting the match.
5. Only five rules can be active at once. When a sixth arrives, the oldest drops out.
6. The Captain gets one veto per match.
7. The highest score after six rounds wins.

---

## 2. The rule language (lock this first)

Every rule is: **when** something happens, **if** a condition is true, **do** an effect to a target.

```
rule "Heavy Crown" {
  when every 1s
  if   hasCrown
  do   gravity self +0.1 (max 3)
}
```

The same rule as data. This is the format the AI produces and the engine runs:

```json
{
  "name": "Heavy Crown",
  "when": { "type": "every", "seconds": 1 },
  "if": "hasCrown",
  "do": { "type": "gravity", "target": "self", "amount": 0.1, "max": 3 }
}
```

### 5 triggers

| Trigger | Fires when |
|---|---|
| `every` | a set number of seconds passes, checked for each player |
| `jump` | a player jumps |
| `land` | a player lands |
| `touchWall` | a player touches a wall |
| `touchPlayer` | two players bump into each other |

### 5 conditions

| Condition | True when |
|---|---|
| `always` | always |
| `hasCrown` | the player holds the crown |
| `noCrown` | the player doesn't hold the crown |
| `isLast` | the player is in last place |
| `isAirborne` | the player is in the air |

### 10 effects

| Effect | What it does |
|---|---|
| `gravity` | makes the target heavier or lighter |
| `speed` | changes running speed |
| `jumpPower` | changes jump height |
| `size` | grows or shrinks the target |
| `bounce` | changes how much the target bounces |
| `launch` | throws the target in a direction |
| `freeze` | stops the target briefly |
| `teleport` | moves the target to a random safe spot |
| `swap` | swaps places with another player |
| `dropCrown` | knocks the crown loose |

### Targets

`self`, `others`, `everyone`, `crownHolder`

### Safety limits (starting values, tune while playtesting)

| Limit | Value |
|---|---|
| Shortest `every` timer | 0.5s |
| Longest `freeze` | 2s, then 3s of immunity |
| `teleport` and `swap` cooldown | 2s per player |
| Longest rule chain | 3 |
| Most effects per game tick | 50 |
| Stat changes | clamped between a minimum and a maximum |
| When a rule drops out | its stat changes are undone |

---

## 3. How a sentence becomes a rule

1. **Translate:** AI turns the sentence into the rule format.
2. **Check:** the compiler rejects invalid rules and extreme values.
3. **Test:** bots play fast hidden matches to catch rules that freeze or break the game.
4. **Confirm:** the player sees "Here's what I understood."
5. **Activate:** every player switches to the new rule at the same game tick.

**Backup:** if the AI is slow or down, the player picks from three prewritten rules. A match never waits on the AI.

**Limitation:** bots can catch many broken rules, but they can't prove that a rule is fair.

---

## 4. Tech stack

| Layer | Choice |
|---|---|
| Game | TypeScript, Phaser |
| Multiplayer server | Node.js, Colyseus |
| Shared package | Physics and rule engine, used by browser, server and bots |
| Database | Postgres: accounts, match history, public rule gallery |
| AI | Any model API that returns structured output |
| Hosting | A host that keeps a Node server running, since matches need open connections |

```
mutiny/
  MUTINY.md                  this file, the single source of truth
  packages/shared/physics/   Pair A
  packages/shared/rules/     Pair B: rule format, checker, rule engine
  apps/server/rooms/         Pair A: matches, multiplayer, match history
  apps/server/rules-ai/      Pair B: AI translation, bots
  apps/server/db/            Pair B: database, accounts, gallery API
  apps/web/game/             Pair A: game, lobby, rule typing screens
  apps/web/account/          Pair B: accounts and gallery screens
```

---

## 5. Who does what

| Pair A: the world | Pair B: the rules |
|---|---|
| Movement, arena, crown | Rule language and compiler |
| Multiplayer and prediction | AI translation |
| Lobby and game screens | Bots and safety checks |
| Match history | Accounts, rule gallery, database |

Inside each pair:

| The person | Their Claude |
|---|---|
| Runs the code and connects the parts | Drafts code and tests |
| Makes the decisions | Debugs from error logs |
| Playtests and judges the feel | Reviews the other pair's code |

### Keeping the two Claudes in sync

The two Claudes can't see each other's chats. Anything one learns reaches the other only through the repo or through you.

1. Start every new Claude chat with the latest `MUTINY.md`.
2. Each pair edits only its own folders. Ask before touching the other pair's.
3. When a decision changes, update `MUTINY.md` first, then the code.
4. When the pairs' code meets, paste the real code from the repo. Don't describe it from memory.
5. If the two Claudes disagree, the two people decide and write the answer in section 9.

---

## 6. The 5 days

Every day ends with a working, deployed build.

### Day 1, Thu 17 Dec: prove the risky part

| Pair A | Pair B |
|---|---|
| Project setup and deployment | Rule format and checker |
| Shared physics | Rule engine with 3 effects |
| Rooms and movement in two browsers | Rule engine tests |

**Done when:** two laptops on the live link switch one hardcoded rule at the same moment and stay in sync.

### Day 2, Fri 18 Dec: prove the fun

| Pair A | Pair B |
|---|---|
| Crown, scoring, rounds, Captain | All triggers, conditions and effects |
| Movement prediction | Chain limits, rule removal and collision tests |
| Arena and game feel | 10 prewritten rules |

**Done when:** four friends finish a match using the prewritten rules. If nobody asks for a second one, fix the feel that night.

### Day 3, Sat 19 Dec: type a rule, see it happen

| Pair A | Pair B |
|---|---|
| Rule typing and confirm screens | AI translation and 100 test sentences |
| Lobby and join links | Text version of the rule language |
| Captain's veto | Backup rule choices |

**Done when:** a typed sentence becomes a live rule in a real match.

### Day 4, Sun 20 Dec: everything else goes in

| Pair A | Pair B |
|---|---|
| Reconnects and players leaving | Database, accounts and rule gallery |
| Match history | Bots, hidden test matches and 20 broken rules |
| Sound, effects and polish | Tuning the limits |

Pair B has the heavier day. If Pair A finishes early, it takes the gallery screens.

**Done when:** every feature is in the live build. Second playtest in the evening. **No new features after tonight.**

### Day 5, Mon 21 Dec: fix and ship

- [ ] Fix bugs from the second playtest
- [ ] Play five full matches in a row without a crash
- [ ] Record a backup demo video
- [ ] Finish the README and collect the numbers below
- [ ] Rehearse the demo twice

---

## 7. Working rules

1. Merge and deploy every night, even if it's ugly.
2. Stuck with your Claude for 45 minutes? Show the other pair, or swap tasks.
3. Changes to the rule format need both people to agree.
4. Finish each day's "Done when" before starting the next day.
5. Sleep. Tired debugging on day 4 costs more time than it saves.

---

## 8. What to measure

- Share of 100 test sentences translated correctly
- Share of 20 deliberately broken rules the bots catch
- Time from typing a rule to it going live
- Number of desyncs per match
- Share of playtest groups that ask for a second match

---

## 9. Decision log

Add a line whenever something changes, so both Claudes work from the same facts.

| Date | Decision | Why |
|---|---|---|
| 16 Dec | Last place writes the rules, not the winner | Helps players catch up |
| 16 Dec | Full scope in 5 days | Team decision |
