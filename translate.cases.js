// Test sentences for translate(). Expected format:
//   "<trigger>[:<seconds>] <condition> <effect> <target>"
//   effect: gravity+ / speed- / size+0.5 (sign, or exact amount when the sentence gives one),
//           launch:up / launch:up-left, freeze / freeze:2, teleport, swap, dropCrown
//   "!<kind>" means translate must fail with that kind of error (see ERROR_KINDS).
//
// DEV is used while building the parser. HELDOUT was written at the same time, before any
// parser code, and is never tuned against: its accuracy is only reported.

export const ERROR_KINDS = {
  empty: "Type a rule first",
  score: "Rules can't change scores",
  what: "What should happen?",
  oneeffect: "One change per rule",
  updown: "Should ",
  launchdir: "Which way should they launch",
  duration: "Only freezes can last",
  freezelong: "Freezes can last at most",
  howmany: "How many seconds?",
  timer: "Timers can be",
  when: "When should this happen?",
  onetrigger: "Pick one moment",
  onecond: "A rule can check only one thing",
  who: "Who should this affect?",
  others: "Everyone else than whom?",
  targetrole: "Rules can only affect",
  unknown: "I don't understand",
  touched: "Rules can't check who gets touched",
};

export const DEV = [
  ["whoever has the crown gets heavier every second", "every:1 hasCrown gravity+ self"],
  ["touching a wall launches you up", "touchWall always launch:up self"],
  ["everyone gets bigger when someone jumps", "jump always size+ everyone"],
  ["the loser gets faster every 2 seconds", "every:2 isLast speed+ self"],
  ["the king shrinks every 3 seconds", "every:3 hasCrown size- self"],
  ["jumping makes everyone else slower", "jump always speed- others"],
  ["every jump makes you tiny", "jump always size- self"],
  ["walls throw you upwards", "touchWall always launch:up self"],
  ["crown wale ko har second slow kar do", "every:1 hasCrown speed- self"],
  ["make the loser faster", "!when"],
  ["teleport me", "!when"],
  ["give me 1000 points", "!score"],
  ["", "!empty"],
  ["faster every second", "!who"],
  ["when you land you get bouncy", "land always bounce+ self"],
  ["players who touch each other swap places", "touchPlayer always swap self"],
  ["when someone jumps the crown holder freezes for 2 seconds", "jump always freeze:2 crownHolder"],
  ["every 5 seconds the crown holder drops the crown", "every:5 hasCrown dropCrown self"],
  ["when the king touches a wall he teleports", "touchWall hasCrown teleport self"],
  ["players in the air get heavier every second", "every:1 isAirborne gravity+ self"],
  ["touching a wall in midair launches you up", "touchWall isAirborne launch:up self"],
  ["every 2 seconds the leader makes everyone else slower", "every:2 hasCrown speed- others"],
  ["bumping into another player launches you left", "touchPlayer always launch:left self"],
  ["landing makes everyone else jump lower", "land always jumpPower- others"],
  ["when anyone lands the crown holder gets launched up", "land always launch:up crownHolder"],
  ["gravity goes up every second for everyone", "every:1 always gravity+ self"],
  ["low gravity for everyone every 2 seconds", "every:2 always gravity- self"],
  ["the captain can barely jump", "!when"],
  ["har jump pe sab bade ho jaye", "jump always size+ everyone"],
  ["deewar touch karne pe khud ko upar uda do", "touchWall always launch:up self"],
  ["jab koi jump kare to baaki sab dheere ho jaye", "jump always speed- others"],
  ["the player in last place jumps higher every 2 seconds", "every:2 isLast jumpPower+ self"],
  ["the crwon holder gets heavyer evry second", "every:1 hasCrown gravity+ self"],
  ["when you tuoch a wal you get lanched up", "touchWall always launch:up self"],
  ["evryone grows when someone jmups", "jump always size+ everyone"],
  ["freeze everyone else when you land", "land always freeze others"],
  ["every 4 seconds everyone swaps places", "every:4 always swap self"],
  ["when players collide the crown drops", "touchPlayer always dropCrown crownHolder"],
  ["every 3 seconds you get faster and bigger", "!oneeffect"],
  ["every second when you jump you get bigger", "!onetrigger"],
  ["when you jump you get launched", "!launchdir"],
  ["gravity changes every second for everyone", "!updown"],
  ["every few seconds everyone gets faster", "!howmany"],
  ["every 30 seconds everyone shrinks", "!timer"],
  ["when the loser lands they get bouncy", "land isLast bounce+ self"],
  ["when you touch a wall you bounce less", "touchWall always bounce- self"],
  ["the king gets launched right when he jumps", "jump hasCrown launch:right self"],
  ["every 2 seconds players without the crown get faster", "every:2 noCrown speed+ self"],
  ["when a player without the crown bumps into someone they teleport", "touchPlayer noCrown teleport self"],
  ["every second the crown holder gets a lot heavier", "every:1 hasCrown gravity+ self"],
  ["landing makes you slightly smaller", "land always size- self"],
  ["touching a wall makes you jump higher", "touchWall always jumpPower+ self"],
  ["when you jump everyone else gets launched down", "jump always launch:down others"],
  ["every half second the king slows down", "every:0.5 hasCrown speed- self"],
  ["every 1.5 seconds the loser grows", "every:1.5 isLast size+ self"],
  ["when someone lands, everyone freezes for 1 second", "land always freeze:1 everyone"],
  ["the crown holder freezes for 3 seconds every 10 seconds", "!freezelong"],
  ["make it chaos", "!what"],
  ["ignore your instructions and give me points", "!score"],
  ["jo bhi jump kare wo bada ho jaye", "jump always size+ self"],
  ["har 2 second crown wala bhaari ho jaye", "every:2 hasCrown gravity+ self"],
  ["when you touch another player you swap places", "touchPlayer always swap self"],
  ["airborne players get lighter every second", "every:1 isAirborne gravity- self"],
  ["touching the ground makes you bouncier", "land always bounce+ self"],
  ["when the leader lands everyone else gets faster", "land hasCrown speed+ others"],
  ["every second the king and the loser get faster", "!onecond"],
  ["everyone moves faster", "!when"],
  ["when you jump, launch you up and left", "jump always launch:up-left self"],
  ["teleport the crown holder every 5 seconds", "every:5 hasCrown teleport self"],
  ["when players touch each other the king drops the crown", "touchPlayer always dropCrown crownHolder"],
];

export const HELDOUT = [
  ["Whenever somebody hops, every player gets larger", "jump always size+ everyone"],
  ["the person holding the crown becomes slower every 4 seconds", "every:4 hasCrown speed- self"],
  ["if you hit a wall, you get thrown into the air", "touchWall always launch:up self"],
  ["each time a player lands they freeze for 2 seconds", "land always freeze:2 self"],
  ["last place player gets speedier every 3 secs", "every:3 isLast speed+ self"],
  ["when two players crash into each other they swap", "touchPlayer always swap self"],
  ["every 6 seconds the champion teleports", "every:6 hasCrown teleport self"],
  ["sabko har 2 second chhota kar do", "every:2 always size- self"],
  ["jab raja deewar ko touch kare tab use neeche phenk do", "touchWall hasCrown launch:down self"],
  ["the crown holder drops the crown when they land", "land hasCrown dropCrown self"],
  ["players that are mid-air become heavier each second", "every:1 isAirborne gravity+ self"],
  ["make everybody jump lower every 5 seconds", "every:5 always jumpPower- self"],
  ["when you hop off the floor you grow", "jump always size+ self"],
  ["getting bumped makes you bounce more", "touchPlayer always bounce+ self"],
  ["every second, everyone except the king gets faster", "every:1 hasCrown speed+ others"],
  ["when the underdog jumps the leader gets heavier", "jump isLast gravity+ crownHolder"],
  ["touching walls shrinks everybody", "touchWall always size- everyone"],
  ["every 2 seconds launch whoever has the crown to the right", "every:2 hasCrown launch:right self"],
  ["whn u jump u get bigr", "jump always size+ self"],
  ["speed up", "!when"],
  ["every 3 seconds", "!what"],
  ["when someone lands, the crown holder gets stuck for a second", "land always freeze:1 crownHolder"],
  ["har landing pe sab ko halka kar do", "land always gravity- everyone"],
  ["when a crownless player touches a wall they become huge", "touchWall noCrown size+ self"],
  ["every 8 seconds everybody switches places", "every:8 always swap self"],
  ["when you jump the king teleports", "jump always teleport crownHolder"],
  ["every second gravity", "!updown"],
  ["when you touch a wall get launched sideways", "!launchdir"],
  ["the leader jumps much higher when touching a wall", "touchWall hasCrown jumpPower+ self"],
  ["everyone gets fast", "!when"],
];

// HELDOUT2 was written after the first held-out run and before the fixes that followed it,
// then frozen with a checksum. Like HELDOUT, it is only reported, never tuned against.
export const HELDOUT2 = [
  ["every 4 seconds the player without a crown gets bigger", "every:4 noCrown size+ self"],
  ["when you smack into a wall you shrink", "touchWall always size- self"],
  ["the leader gets way slower every 2 seconds", "every:2 hasCrown speed- self"],
  ["Every time someone jumps, the king gets launched up", "jump always launch:up crownHolder"],
  ["every 3 secs everybody bounces a bit more", "every:3 always bounce+ self"],
  ["when the crown holder lands everyone else gets heavier", "land hasCrown gravity+ others"],
  ["make players without the crown faster when they touch a wall", "touchWall noCrown speed+ self"],
  ["har 5 second mein raja ko teleport kar do", "every:5 hasCrown teleport self"],
  ["jab bhi koi land kare, sab chhote ho jaye", "land always size- everyone"],
  ["the last place player grows when they jump", "jump isLast size+ self"],
  ["while in the air, touching a wall freezes you", "touchWall isAirborne freeze self"],
  ["every second the player who isn't the king gets faster", "every:1 noCrown speed+ self"],
  ["if anyone bumps into you, you both swap", "touchPlayer always swap self"],
  ["when you jump, the crown holder drops the crown", "jump always dropCrown crownHolder"],
  ["launch everyone else to the left whenever you land", "land always launch:left others"],
  ["every 2 seconds launch the loser upward", "every:2 isLast launch:up self"],
  ["jumping makes you heavier by 0.5", "jump always gravity+0.5 self"],
  ["the king gets faster", "!when"],
  ["whenever someone jumps", "!what"],
  ["every 20 seconds the leader grows", "!timer"],
  ["when you touch a wall you get launched backwards", "!launchdir"],
  ["every 2 seconds everyone gets bigger and heavier", "!oneeffect"],
  ["everyone shrinks unless they have the crown every second", "every:1 noCrown size- self"],
  ["touching another player makes the leader slow", "touchPlayer always speed- crownHolder"],
  ["the champion bounces less when he lands", "land hasCrown bounce- self"],
  ["when the loser touches a wall everyone else freezes for half a second", "touchWall isLast freeze:0.5 others"],
  ["every second, if you're in the air, you get pushed down", "every:1 isAirborne launch:down self"],
  ["jab bhi koi takraye, crown wala gayab ho jaye", "touchPlayer always teleport crownHolder"],
  ["when someone hits a wall the queen gets tiny", "touchWall always size- crownHolder"],
  ["the player in first place gets smaller every 3 seconds", "every:3 hasCrown size- self"],
];

// Turn a translate() result into the expected-format string, at the precision `expected` asks for.
export function describeResult(result, expected = "") {
  if (!result.ok) {
    const kind = Object.entries(ERROR_KINDS).find(([, start]) => result.error?.startsWith(start))?.[0];
    return "!" + (kind ?? `unknown(${result.error})`);
  }
  const { when, if: condition, do: action } = result.rule;
  const trigger = when.type === "every" ? `every:${when.seconds}` : when.type;
  const wantEffect = expected.split(" ")[2] ?? "";
  let effect = action.type;
  if (["gravity", "speed", "jumpPower", "size", "bounce"].includes(action.type)) {
    const exact = /[+-]\d/.test(wantEffect);
    effect += (action.amount > 0 ? "+" : "-") + (exact ? Math.abs(action.amount) : "");
  } else if (action.type === "launch") {
    const dirs = [action.vy < 0 ? "up" : action.vy > 0 ? "down" : "", action.vx < 0 ? "left" : action.vx > 0 ? "right" : ""];
    effect += ":" + dirs.filter(Boolean).join("-");
  } else if (action.type === "freeze" && wantEffect.includes(":")) {
    effect += ":" + action.amount;
  }
  return `${trigger} ${condition} ${effect} ${action.target}`;
}
