// Mutiny rule parser: turns one English or Hinglish sentence into a rule, with no network.
//
// It finds five things: the trigger (when), the condition (whose action counts), the target
// (who changes), the effect (what changes) and its direction. If any of them is missing or
// unclear it returns a specific question instead of guessing.
//
// parse(text) -> { ok: true, rule } | { ok: false, error }
// The rule still goes through validateRule in rules.js, which writes the summary.

// ---------- Words ----------

// Number words, including Hindi. "do" (two) only counts right before a time unit, since "kar do" means "do it".
const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
  aadha: 0.5, adha: 0.5, dedh: 1.5, dhai: 2.5,
};
const UNIT = "(?:s|sec|secs|second|seconds|sekand|sekend)";
const NUM = "(\\d+(?:\\.\\d+)?)";

// Every keyword the patterns below use. Unknown words within one or two edits of one of
// these are corrected (typos); everything else is left alone.
const VOCAB = `
every each second seconds crown holder holding whoever king queen leader captain champion ruler boss
winner loser losers losing last place behind bottom lowest worst without player players someone somebody
anyone anybody everyone everybody others other opponent opponents enemy enemies rival rivals rest
jump jumps jumping jumped hop hops leap land lands landing landed ground floor wall walls touch touches
touching touched hit hits hitting bump bumps bumping bumped collide collides colliding collision crash
crashes into another each player gravity heavy heavier heaviest light lighter lightest float floaty floats
weigh weighs fall falls faster fast fastest quick quicker speed speedy slow slower slowest sluggish zoom
sprint big bigger biggest grow grows growing large larger huge giant massive enormous tall taller small
smaller smallest shrink shrinks tiny mini little short shorter size bounce bouncy bouncier bounces
bouncing springy sticky launch launches launched launching throw throws thrown fling blast rocket shoot
yeet push pushes knock propel catapult flying freeze freezes frozen stun stuns paralyze stop stops move
teleport teleports warp blink swap swaps switch places trade exchange drop drops dropped lose loses
low high strong weak upward upwards up down downward downwards left right sideways away backwards forward air midair
airborne higher lower stronger weaker barely hardly cannot much very really slightly bit lot
constantly continuously always half couple few minute minutes points score scores
except besides underdog underdogs crownless speedier speediest stuck
`.trim().split(/\s+/);
const VOCAB_SET = new Set(VOCAB);

// Common words that must never be "corrected" into a keyword.
const STOP = new Set(`
a an the and or of to in on at for by with is are be been get gets got getting make makes made let lets
when whenever if then than that this these those it its it's you your yours they them their he him his
she her i me my we us our who whom what which while after before as so but not no do does did dont
doesnt cant wont will would can could should have has had from off out over under all both any some
time times once twice also just more most less least too very well like into onto upon there here
become becomes became turn turns gives give given goes go going keep keeps game rule rules thing
everytime someone's kar ko ka ki ke hai hain ho jaye jao jaaye par pe se mein me main toh to jab agar
tab wala wale waala wali har sab sabko baaki baki khud apne wo woh vo use usko unko unhe bhi koi jo
tez dheere dhire bada bade badi chhota chota chhote halka halki bhaari bhari upar oopar neeche niche
uda udaa phenk fenk kood kude deewar diwar zameen takra raja rani jagah badal gayab ruk jam thoda
bahut bohot zyada jyada kam nahi mat
`.trim().split(/\s+/));

// Optimal string alignment distance (Levenshtein plus adjacent swaps), capped for speed.
function distance(a, b, cap) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

function correct(word) {
  if (word.length < 3 || /\d/.test(word) || VOCAB_SET.has(word) || STOP.has(word)) return word;
  const cap = word.length >= 8 ? 2 : 1;
  let best = null, bestScore = Infinity;
  for (const v of VOCAB) {
    const dist = distance(word, v, cap);
    if (dist > cap) continue;
    const score = dist * 2 + (v[0] === word[0] ? 0 : 1); // prefer the same first letter on ties
    if (score < bestScore) { best = v; bestScore = score; }
  }
  return best ?? word;
}

// Chat spellings that stand for a whole word.
const SHORTHAND = { u: "you", ur: "your", r: "are", n: "and", pls: "please", plz: "please" };

// Intensity words are read and then removed, so "jumps much higher" still matches "jumps higher".
const STRONG = ["a lot", "lots", "much", "very", "really", "massively", "extremely", "hugely", "crazy", "insanely",
  "super", "mega", "ultra", "bahut", "bohot", "bahot", "zyada", "jyada", "kaafi", "tons", "way", "so", "even", "hard", "far"];
const WEAK = ["a little bit", "a little", "little bit", "a bit", "bit", "slightly", "thoda", "thodi", "thode",
  "gently", "softly", "a tad", "somewhat", "kinda", "a touch"];
const JUMPY = /^(?:jump\w*|kood\w*|uncha)$/;

function normalize(text) {
  // Case is kept until each word is split off, so errors can quote the word exactly as typed.
  let s = text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  s = s.replace(/(\d)(s|sec|secs)\b/gi, "$1 $2");  // 2s -> 2 s
  s = s.replace(/(\d)\.(?!\d)/g, "$1 ");           // "2." at the end of a sentence
  s = s.replace(/(?<!\d)\.|[^a-zA-Z0-9.%+ '\u2019\u2018`]/g, " "); // punctuation and hyphens -> spaces
  // Keep each word as typed, apostrophe included, for error messages; match without it.
  const typed = s.split(/\s+/).map((x) => x.replace(/^['\u2019\u2018`]+|['\u2019\u2018`]+$/g, "")).filter(Boolean);
  const raw = typed.map((x) => x.replace(/['\u2019\u2018`]/g, "").toLowerCase());
  let words = raw.map((plain, i) => {
    const orig = typed[i];
    let w = SHORTHAND[plain] ?? plain;
    if (w === "do" && new RegExp(`^${UNIT}$`).test(raw[i + 1] ?? "")) w = "2";
    else if (NUMBER_WORDS[w] !== undefined && w !== "do") w = String(NUMBER_WORDS[w]);
    else w = correct(w);
    return { w, orig };
  });

  // Remove intensity words, longest phrase first. "super jump", "zyada jump" and "way" before
  // anything but a comparative keep their meaning and stay.
  let strong = false, weak = false;
  const kept = [];
  for (let i = 0; i < words.length; i++) {
    const next = words[i + 1]?.w ?? "", prev = words[i - 1]?.w ?? "";
    let hit = null;
    for (const n of [3, 2, 1]) {
      const phrase = words.slice(i, i + n).map((x) => x.w).join(" ");
      if (words.length - i < n) continue;
      if (STRONG.includes(phrase)) hit = { n, strong: true };
      else if (WEAK.includes(phrase)) hit = { n, strong: false };
      if (hit) break;
    }
    const w = words[i].w;
    if (hit && hit.n === 1) {
      if (["super", "mega"].includes(w) && JUMPY.test(next)) hit = null; // "super jump"
      else if (["zyada", "jyada"].includes(w) && (JUMPY.test(next) || JUMPY.test(prev))) hit = null; // "jump zyada"
      else if (w === "way" && !/(?:er|more|less|too)$/.test(next)) hit = null;
      else if (["so", "even"].includes(w) && !/(?:er|more|less)$|^(?:fast|slow|big|small|heavy|light|tiny|huge|bouncy|high|low)$/.test(next)) hit = null;
    }
    if (hit) { if (hit.strong) strong = true; else weak = true; i += hit.n - 1; continue; }
    kept.push(words[i]);
  }
  let pos = 0;
  for (const t of kept) { t.start = pos; t.end = pos + t.w.length; pos = t.end + 1; }
  return { s: kept.map((t) => t.w).join(" "), words: kept, strong, weak };
}

// ---------- Matching with consumed spans ----------

// Each phrase is claimed once, so "jump higher" can't also count as the jump trigger and
// "drops the crown" can't also count as "the crown holder".
class Text {
  constructor(s) { this.s = s; this.used = []; }
  free(a, b) { return this.used.every(([x, y]) => b <= x || a >= y); }
  // Find and claim matches of `src` (word-bounded). Returns [{ m, start, end }].
  take(src, all = false) {
    const re = new RegExp(`(?<![a-z0-9])(?:${src})(?![a-z0-9])`, "g");
    const out = [];
    for (const m of this.s.matchAll(re)) {
      const start = m.index, end = m.index + m[0].length;
      if (!this.free(start, end)) continue;
      this.used.push([start, end]);
      out.push({ m, start, end });
      if (!all) break;
    }
    return out;
  }
  has(src) {
    const re = new RegExp(`(?<![a-z0-9])(?:${src})(?![a-z0-9])`, "g");
    for (const m of this.s.matchAll(re)) if (this.free(m.index, m.index + m[0].length)) return true;
    return false;
  }
  // Words between two positions that aren't claimed.
  between(a, b) { return this.s.slice(a, b).trim().split(/\s+/).filter(Boolean); }
}

// ---------- Vocabulary ----------


const EFFECTS = [
  // [type, direction (+1 up / -1 down / 0 needs a direction / null none), pattern, strong?]
  ["bounce", -1, "less bouncy|bounces? less|not bouncy|no bounce|stops? bouncing|sticky|sticks"],
  ["bounce", 1, "bounc(?:y|ier|e|es|ing)(?: more)?|more bounce|springy|rubbery|rubber|uchhal\\w*"],
  ["gravity", 1, "heav(?:y|ier|iest)|more gravity|high(?:er)? gravity|strong(?:er)? gravity|gravity (?:goes up|up|increases?|rises?|grows|doubles|higher|stronger|more|badh\\w*|zyada)|increases? (?:the )?gravity|falls? faster|weighs? more|bha+ri|wazan\\w*|vajan\\w*"],
  ["gravity", -1, "no gravity|zero gravity", true],
  ["gravity", -1, "light(?:er|est)?|float(?:y|ier|s|ing)?|less gravity|low(?:er)? gravity|weak(?:er)? gravity|moon gravity|gravity (?:goes down|down|decreases?|drops|lower|weaker|less|kam)|decreases? (?:the )?gravity|falls? slower|halk\\w*"],
  ["gravity", 0, "gravity"],
  ["speed", 1, "fast(?:er|est)?|quick(?:er|est)?|speed(?:ier|iest)|speeds? up|speed (?:boost|increases?|goes up|badh\\w*)|speedy|more speed|zoom\\w*|sprint\\w*|tezz?|tej|jaldi"],
  ["speed", -1, "slow(?:er|est|s|ed)?(?: down)?|sluggish|less speed|speed (?:down|decreases?|drops|kam)|dheer\\w*|dheem\\w*|dhire|dhima\\w*"],
  ["speed", 0, "speed"],
  ["size", 1, "huge|giant|massive|enormous", true],
  ["size", 1, "big(?:ger|gest)?|grow(?:s|ing|n)?|larg(?:e|er|est)|enlarge\\w*|expand\\w*|tall(?:er)?|size up|bada|bade|badi|bara|bare|mota|moti"],
  ["size", -1, "tiny|mini", true],
  ["size", -1, "small(?:er|est)?|shrink(?:s|ing)?|shrunk|little|short(?:er)?|size down|chhot\\w*|chot\\w*"],
  ["size", 0, "size"],
  ["launch", null, "launch\\w*|throw\\w*|thrown|threw|fling\\w*|flung|blast\\w*|rocket\\w*|shoot\\w*|shot|yeet\\w*|push(?:es|ed|ing)?|knock(?:s|ed)?(?: back)?|propel\\w*|catapult\\w*|sends? flying|sent flying|fly|flies|uda\\w*|udd\\w*|phenk\\w*|fenk\\w*"],
  ["freeze", null, "freez\\w*|froze\\w*|stuck|stun\\w*|paraly\\w*|immobili\\w*|cant move|cannot move|stops? moving|stop(?:s|ped)?|ruk\\w*|rok\\w*|jam (?:jaye|ho|kar)\\w*|thand\\w*"],
  ["teleport", null, "teleport\\w*|warp\\w*|blink\\w*|random (?:spot|place|location)|gayab\\w*"],
  ["swap", null, "swap\\w*(?: (?:places|positions|spots|jagah))?|switch(?:es)? places|trades? places|exchanges? places|changes? places|jagah badal\\w*"],
];

const JUMP_POWER = [
  [1, "jumps? (?:much |a lot |way |even |really |a bit |slightly )?(?:higher|further|farther|more|stronger|better|harder)|(?:higher|bigger|stronger|super|mega|huge|big|high|long|longer|better|double) jumps?|jump (?:power|height|strength) (?:up|increases?|goes up|rises?|higher|more|boost)|super ?jump|moon ?jump|leaps? higher|(?:jump|kood)\\w* (?:zyada )?uncha|uncha (?:jump|kood)\\w*|zyada (?:jump|uncha)|jump zyada"],
  [-1, "jumps? (?:much |a lot |way |even |a bit |slightly )?(?:lower|less|weaker|shorter|worse|smaller)|(?:lower|smaller|weaker|short|shorter|small|low|weak|little|baby|mini) jumps?|(?:barely|hardly|cant|cannot|can not|never|unable to|no longer) (?:even )?jump|jump (?:power|height|strength) (?:down|decreases?|goes down|drops|lower|less)|short hops?|kam (?:jump|kood)\\w*|jump kam"],
  [0, "jump (?:power|height|strength)"],
];

const DIRECTIONS = {
  up: "up(?:ward|wards)?|into the (?:air|sky)|sky(?:ward)?|high|upar|oopar|ooper",
  down: "down(?:ward|wards)?|into the ground|neeche|niche|nichey",
  left: "left|baa?ye|baa?yen",
  right: "right|daa?ye|daa?yen",
  bad: "sideways|away|back(?:wards?)?|forwards?|across|aside",
};

// Nouns for a role, so "touching the loser" reads as touching a player.
const ROLE_NOUNS = "king|queen|leader|captain|champion|ruler|boss|winner|crown|holder|loser|losers|underdog|raja|rani";

const TRIGGERS = [
  // Order matters: landing before walls before player contact before jumping.
  ["land", "lands?|landing|landed|touch(?:es|ing|ed)? (?:the )?(?:ground|floor)|hit(?:s|ting)? (?:the )?(?:ground|floor)|zameen"],
  ["touchWall", "(?:touch(?:es|ing|ed)?|hit(?:s|ting)?|bump(?:s|ing|ed)? into|runs? into|running into|slam(?:s|ming)? into|crash(?:es|ing)? into|reach(?:es|ing)?) (?:a |the |any )?(?:walls?|deewa+r|diwa+r)|(?:walls?|deewa+r|diwa+r) (?:ko |se |pe |par )?(?:touch|chhu|hit|takra)\\w*|walls?|deewa+r|diwa+r"],
  ["touchPlayer", "(?:touch(?:es|ing|ed)?|bump(?:s|ing|ed)?(?: into)?|hit(?:s|ting)?|tag(?:s|ging|ged)?|runs? into|running into|crash(?:es|ing)? into|collide(?:s|d)? with|knock(?:s|ing)? into) (?:another|other|an?|any|the other|a different)? ?(?:players?|opponents?|enem(?:y|ies)|rivals?|each other|one another|someone|somebody|anyone|anybody|person|you|me|him|her|them)|players? touch(?:es)?|(?:gets?|got|getting|is|was) (?:touched|bumped|hit|tagged)|collid(?:e|es|ed|ing)|collisions?|takra\\w*|(?:touch(?:es|ing|ed)?|bump(?:s|ing|ed)?(?: into)?|hit(?:s|ting)?|tag(?:s|ging|ged)?)(?= (?:the |a |an )?(?:" + ROLE_NOUNS + ")\\b)|bump(?:s|ed|ing)?|tagged"],
  ["jump", "jump(?:s|ing|ed)?|hop(?:s|ping|ped)?|leap(?:s|ing)?|kood\\w*|kud(?:e|na|ne|ta|te|ti)"],
];

const AIRBORNE = "in (?:the )?(?:mid ?air|air)|mid ?air|midair|airborne|while (?:jumping|falling|flying|in the air|airborne)|off the ground|hawa (?:me|mein|main|mai)";

const ROLES = [
  // [kind, pattern]. Earlier kinds claim their words first.
  ["noCrown", "crownless|crown less|(?:players?|someone|anyone|whoever|a player|people) (?:without|with no|not holding|who (?:dont|doesnt|do not|does not) (?:have|hold)) (?:the |a )?crown|without (?:the |a )?crown|no crown|non crown|uncrowned|bina crown(?: wala| wale| wali)?"],
  ["hasCrown", "(?:the )?(?:player|person|one|guy|someone) (?:with|holding|wearing|carrying|who has|who holds|that has|that holds) (?:the )?crown|whoever (?:has|holds|is holding|wears|is wearing|carries|got) (?:the )?crown|(?:the )?crown ?holders?|(?:the )?holder|(?:the )?(?:king|queen|leader|captain|champion|ruler|boss|monarch|top player|first place|winner)|crown (?:wala|wale|waala|waale|wali|waali)|raja|rani|(?:the )?crown"],
  ["isLast", "(?:the )?(?:player |person |one )?(?:in )?last place(?: player)?|(?:the )?losers?|(?:the )?losing (?:player|players)|(?:the )?(?:bottom|lowest|worst)(?: scoring| ranked)?(?: player| one)?|whoever is (?:losing|last|behind)|haar(?:ne)? wal[ae]|sabse peeche|last wal[ae]|peeche wal[ae]|underdogs?|losing|last"],
  ["relative", "whoever|anyone who|anybody who|any player who|a player who|players (?:who|that)|the player (?:who|that)|someone who|those who|people who|jo(?: bhi)?"],
  ["others", "(?:everyone|everybody|all|every player|all players|sab|sabhi)(?: else)? (?:except(?: for)?|but not|but|besides|other than|apart from)|except(?: for)?|but not|besides|other than|apart from|ke (?:alawa|alava|siwa|siva)(?: sab\\w*| baa?ki)?|chhod ?(?:kar|ke)(?: sab\\w*)?|everyone else|everybody else|all (?:the )?others|the others|others|other players|the other players?|the other one|opponents?|enem(?:y|ies)|rivals?|the rest|baa?ki(?: sab| sabko| log| players?)?|dusr\\w*|doosr\\w*"],
  ["everyone", "everyone|everybody|all (?:the )?players|all of them|every player|each player|both players|all|(?:the )?players|sab(?:ko| ko| log|hi|ka|ki|ke)?|sabhi|har (?:player|koi)|saa?re"],
  ["generic", "someone|somebody|anyone|anybody|a player|any player|koi(?: bhi)?(?: player)?|people"],
  ["self", "you|your|yourself|they|them|their|themselves|he|him|his|she|her|i|me|my|myself|that player|the player|wo|woh|vo|use|usko|uske|uska|unko|unke|unhe|khud(?: ko)?|apne aap"],
];
const PRONOUNS = new Set(["they", "them", "he", "him", "she", "her", "their", "his", "wo", "woh", "vo"]);
// Words that may sit between an actor and its trigger verb ("the king *who* jumps", "koi *bhi* jump").
// "gets"/"is" let a passive trigger keep its actor: "when the king gets bumped" = the king touches someone.
const FILLER = new Set(["who", "that", "is", "does", "will", "ever", "the", "a", "an", "bhi", "ne", "ko", "jab", "when", "first", "also", "just", "gets", "get", "got", "getting"]);

// Words that may sit between a touching verb and the player touched ("bumps *into the* king").
const OBJECT_FILLER = new Set(["the", "a", "an", "into", "with", "against", "on"]);

const NAMES = {
  gravity: ["Featherweight", "Heavyweight"], speed: ["Slowdown", "Speed"], jumpPower: ["Short Hop", "Super Jump"],
  size: ["Shrink", "Growth"], bounce: ["Sticky", "Bouncy"], launch: "Launch", freeze: "Freeze",
  teleport: "Teleport", swap: "Swap", dropCrown: "Butterfingers",
};
const CONTEXT = {
  hasCrown: "Crown", noCrown: "Crownless", isLast: "Comeback", isAirborne: "Midair",
  jump: "Jump", touchWall: "Wall", land: "Landing", touchPlayer: "Bump", every: "Clock",
};

const fail = (error) => ({ ok: false, error });

// ---------- Parser ----------

export function parse(input) {
  if (typeof input !== "string" || !input.trim()) return fail("Type a rule first.");
  const normal = normalize(input);
  const t = new Text(normal.s);

  if (t.has("points?|scores?|kills?|killing|health|damage|lives|hp")) {
    return fail("Rules can't change scores or points. Try speed, size, gravity, bounce, launching, freezing or teleporting.");
  }

  // Effect phrases that contain words other parts also use.
  const effects = [];
  for (const { start } of t.take("(?:drops?|dropping|dropped|loses?|losing|lost) (?:the |their |his |her |your )?crown|crown (?:drops|falls|falls off|is dropped|gets dropped|gir\\w*|chhoot\\w*)|knock(?:s|ing)? (?:off )?(?:the )?crown(?: off)?|crown (?:chhod|gira|chhin)\\w*", true)) {
    effects.push({ type: "dropCrown", dir: null, start });
  }

  // Timers.
  if (t.has(`(?:every|each|har|per) (?:few|several|some|couple of) ${UNIT}`)) {
    return fail("How many seconds? For example \"every 3 seconds\".");
  }
  let seconds = null;
  const timers = [];
  for (const { m, start } of t.take(`(?:every|each|har|per|once (?:a|per|every)) (?:(\\d+(?:\\.\\d+)?|a|half a|half|couple of|couple) )?${UNIT}`, true)) {
    const n = m[1];
    timers.push({ start, seconds: n === undefined || n === "a" ? 1 : /half/.test(n) ? 0.5 : /couple/.test(n) ? 2 : Number(n) });
  }
  for (const { m, start } of t.take(`(?:every|each|har|per) (?:${NUM} )?(?:min|mins|minute|minutes)`, true)) {
    timers.push({ start, seconds: 60 * Number(m[1] ?? 1) });
  }
  for (const { start } of t.take(`twice (?:a|per|every) ${UNIT}`, true)) timers.push({ start, seconds: 0.5 });
  for (const { start } of t.take("constantly|continuously|all the time|nonstop|non stop|over time|lagatar|hamesha|keeps? getting", true)) {
    timers.push({ start, seconds: 1 });
  }

  // Freeze length: "for 2 seconds", "2 second ke liye".
  let duration = null;
  const dur = t.take(`for (?:${NUM}|a|one|half a) ${UNIT}|${NUM} ${UNIT} (?:ke liye|tak)`)[0];
  if (dur) duration = dur.m[1] ?? dur.m[2] ?? (/half/.test(dur.m[0]) ? 0.5 : 1);

  // Explicit amounts: "by 0.5", "by 50%".
  let explicit = null;
  const by = t.take(`by ${NUM}( ?%| percent)?`)[0];
  if (by) explicit = Number(by.m[1]) / (by.m[2] ? 100 : 1);

  const { weak, strong } = normal;

  for (const [dir, src] of JUMP_POWER) {
    for (const { m, start } of t.take(src, true)) {
      effects.push({ type: "jumpPower", dir, start, strong: /barely|hardly|cant|cannot|never|unable|super|mega|huge|much|a lot|way/.test(m[0]) });
    }
  }

  const airborne = t.take(AIRBORNE, true);

  // Triggers.
  const triggers = [];
  for (const [type, src] of TRIGGERS) {
    for (const { start, end } of t.take(src, true)) triggers.push({ type, start, end });
  }

  // Roles: who is mentioned, and where.
  const mentions = [];
  for (const [kind, src] of ROLES) {
    for (const { m, start, end } of t.take(src, true)) mentions.push({ kind, start, end, word: m[0] });
  }
  mentions.sort((a, b) => a.start - b.start);

  // Effects.
  for (const [type, dir, src, isStrong] of EFFECTS) {
    for (const { start } of t.take(src, true)) effects.push({ type, dir, start, strong: !!isStrong });
  }

  // ----- Decide: effect -----
  if (!effects.length) {
    return fail("What should happen? For example faster, bigger, bouncier, launch up, freeze, teleport, swap or drop the crown.");
  }
  const types = [...new Set(effects.map((e) => e.type))];
  if (types.length > 1) return fail(`One change per rule: pick ${types.map(label).join(" or ")}.`);
  const type = types[0];
  const stat = ["gravity", "speed", "jumpPower", "size", "bounce"].includes(type);
  let dir = 0;
  if (stat) {
    const dirs = new Set(effects.map((e) => e.dir).filter((d) => d));
    if (dirs.size !== 1) return fail(`Should ${label(type)} go up or down?`);
    dir = [...dirs][0];
  }
  const isStrong = strong || effects.some((e) => e.strong);
  const effectStart = Math.min(...effects.map((e) => e.start));

  // Launch direction.
  let vx = 0, vy = 0;
  if (type === "launch") {
    if (t.has(DIRECTIONS.bad)) return fail("Which way should they launch: up, down, left or right?");
    const power = isStrong ? 1200 : weak ? 400 : 800;
    if (t.take(DIRECTIONS.up).length) vy -= power;
    if (t.take(DIRECTIONS.down).length) vy += power;
    if (t.take(DIRECTIONS.left).length) vx -= power;
    if (t.take(DIRECTIONS.right).length) vx += power;
    if (!vx && !vy) return fail("Which way should they launch: up, down, left or right?");
  }

  if (duration !== null && type !== "freeze") return fail("Only freezes can last a set time. Remove \"for ... seconds\" or pick freeze.");
  if (duration !== null && Number(duration) > 2) return fail("Freezes can last at most 2 seconds.");

  // ----- Decide: trigger -----
  const kinds = new Set([...triggers.map((x) => x.type), ...(timers.length ? ["every"] : [])]);
  if (!kinds.size) {
    return fail("When should this happen? For example \"every 2 seconds\", \"when they jump\", \"when they land\", \"when they touch a wall\" or \"when players touch\".");
  }
  if (kinds.size > 1) return fail("Pick one moment: every few seconds, jumping, landing, touching a wall or touching a player.");
  const when = [...kinds][0];
  if (when === "every") {
    seconds = timers[0].seconds;
    if (timers.some((x) => x.seconds !== seconds)) return fail("Pick one moment: every few seconds, jumping, landing, touching a wall or touching a player.");
    if (seconds < 0.5 || seconds > 10) return fail("Timers can be 0.5 to 10 seconds.");
  }
  const trigger = when === "every" ? null : triggers.find((x) => x.type === when);

  // ----- Decide: condition and target -----
  const conditions = new Set(airborne.length ? ["isAirborne"] : []);
  let target = null;
  const roleKinds = ["hasCrown", "noCrown", "isLast"];
  let rest = [...mentions];

  if (when === "every") {
    for (const m of rest) if (roleKinds.includes(m.kind)) conditions.add(m.kind);
    if (conditions.size > 1) return oneCondition(conditions);
    const condition = [...conditions][0] ?? "always";
    if (rest.some((m) => m.kind === "others")) {
      if (condition === "always") return fail("Everyone else than whom? For example \"every 2 seconds the crown holder makes everyone else slower\".");
      target = "others";
    } else if (rest.length || conditions.size || type === "dropCrown") {
      target = "self"; // a timer runs once per matching player, so "self" already reaches each of them
    }
    if (!target) return fail(who());
    return build(when, seconds, type === "dropCrown" && condition === "always" ? "hasCrown" : condition, target);
  }

  // Event trigger: is someone named right before the trigger verb? ("the king jumps", "koi jump kare")
  let actor = null;
  for (const m of rest) {
    if (m.end > trigger.start) continue;
    const gap = t.between(m.end, trigger.start).filter((w) => !FILLER.has(w));
    if (gap.length === 0) actor = m;
  }
  if (actor) rest = rest.filter((m) => m !== actor);

  // The player being touched ("bumping the king", "touches the loser", "raja se takraye") belongs to
  // the trigger: it is the other player, never the target. Rules check only the player who touches,
  // so a role named here can't become the condition either: ask instead of guessing.
  if (when === "touchPlayer") {
    // Only a trigger that ends on its verb ("bumping", "bumps into") can have its object after it;
    // "bumps into someone" already names who is touched.
    const phrase = t.s.slice(trigger.start, trigger.end);
    // A passive trigger ("the king gets bumped") has no object: who is touched is its subject.
    const passive = /^(?:gets?|got|getting|is|was) /.test(phrase) ||
      (actor && t.between(actor.end, trigger.start).some((w) => /^(?:gets?|got|getting|is|was)$/.test(w)));
    const endsOnVerb = !passive && /(?:^|\s)(?:touch\w*|bump\w*|hit\w*|tag\w*|into|with)$/.test(phrase);
    const touched = rest.filter((m) =>
      (endsOnVerb && m.start >= trigger.end && t.between(trigger.end, m.start).every((w) => OBJECT_FILLER.has(w))) ||
      (m.end <= trigger.start && ["se", "ko"].includes(t.between(m.end, trigger.start).join(" "))));
    if (touched.some((m) => roleKinds.includes(m.kind))) {
      return fail("Rules can't check who gets touched, only who does the touching. Try \"when the king touches someone, he teleports\".");
    }
    rest = rest.filter((m) => !touched.includes(m));
  }

  let impliedSelf = false;
  if (actor && roleKinds.includes(actor.kind)) {
    conditions.add(actor.kind);
  } else if (actor && actor.kind === "self" && PRONOUNS.has(actor.word)) {
    // "the king gets heavier when he jumps": "he" is the king.
    const named = rest.filter((m) => roleKinds.includes(m.kind));
    if (named.length === 1) {
      conditions.add(named[0].kind);
      rest = rest.filter((m) => m !== named[0]);
      impliedSelf = true;
    }
  } else if (actor && actor.kind === "relative") {
    impliedSelf = true; // "whoever touches a wall gets launched"
  } else if (!actor && trigger.start > effectStart) {
    // "the leader jumps higher when touching a wall": the sentence's subject is the actor.
    const subject = rest.find((m) => m.start < effectStart && roleKinds.includes(m.kind));
    if (subject) {
      conditions.add(subject.kind);
      rest = rest.filter((m) => m !== subject);
      impliedSelf = true;
    }
  }
  if (conditions.size > 1) return oneCondition(conditions);
  const condition = [...conditions][0] ?? "always";

  const targets = new Set();
  for (const m of rest) {
    if (m.kind === "self" || m.kind === "relative") targets.add("self");
    else if (m.kind === "everyone") targets.add("everyone");
    else if (m.kind === "others") targets.add("others");
    else if (m.kind === "hasCrown") targets.add(condition === "hasCrown" ? "self" : "crownHolder");
    else if (m.kind === condition) targets.add("self");
    else if (m.kind === "generic") targets.add("generic");
    else return fail("Rules can only affect you, everyone, everyone else or the crown holder.");
  }
  // "when the king jumps, he makes everyone else slower": "he" is the doer, not the target.
  if (targets.size > 1) targets.delete("self");
  if (targets.size > 1 || targets.has("generic")) return fail(who());
  target = [...targets][0] ?? (impliedSelf ? "self" : type === "dropCrown" ? "crownHolder" : null);
  if (!target) return fail(who());
  return build(when, null, condition, target);

  function build(whenType, secs, cond, tgt) {
    // Never drop a word silently: every word left over must be one that can't change the rule.
    for (const [i, word] of normal.words.entries()) {
      if (!t.free(word.start, word.end) || HARMLESS.has(word.w)) continue;
      if (/^\d/.test(word.w) && /^(?:players?|people|log)$/.test(normal.words[i + 1]?.w ?? "")) continue;
      return fail(`I don't understand '${word.orig}'. Try saying it another way.`);
    }
    const amount = explicit ?? (isStrong ? 0.5 : weak ? 0.1 : 0.2);
    const action = { type, target: tgt };
    if (stat) action.amount = dir * amount;
    if (type === "launch") Object.assign(action, { vx, vy });
    if (type === "freeze") action.amount = duration !== null ? Number(duration) : isStrong ? 2 : weak ? 0.5 : 1;
    const name = [CONTEXT[cond] ?? CONTEXT[whenType], Array.isArray(NAMES[type]) ? NAMES[type][Number(dir > 0)] : NAMES[type]]
      .filter(Boolean).join(" ");
    return {
      ok: true,
      rule: {
        name, summary: name,
        when: whenType === "every" ? { type: "every", seconds: secs } : { type: whenType },
        if: cond, do: action,
      },
    };
  }
}

// Words that may be left over without changing a rule. Negations and limits such as "not",
// "except", "unless", "only if" and "less" are deliberately absent: if no pattern used them,
// the rule would silently mean the opposite, so the parser names them instead.
const MEANINGFUL = new Set("not no nahi mat never except unless but without dont doesnt didnt isnt arent wasnt cant cannot wont less least besides instead only twice over once under before after until while near".split(" "));
const HARMLESS = new Set([...STOP, ...`
player players person people one ones guy guys someone somebody anyone anybody everything game round match
youre theyre hes shes im ive thats whos lets please also again other another each every time times
moment instant immediately instantly suddenly automatically right away same ka ke ki ko kare karo karne
kar karna karte karta karti kiya hota hoti hote ho hojaye hojao jaye jaega jayega jao jaana diya dena
de dijiye tab tabhi jab jabhi bhi wala wale wali waala waale waali log logo mein main me pe par se
ok okay hey hi yo lol lmao haha please pls want wants wanna need needs think guess fun funny cool nice
now maybe yeah yes idk bro dude guys yaar bhai
`.trim().split(/\s+/)].filter((w) => !MEANINGFUL.has(w)));

function label(type) {
  return { jumpPower: "jump height", dropCrown: "drop the crown" }[type] ?? type;
}
function who() {
  return "Who should this affect? Say you, everyone, everyone else or the crown holder.";
}
function oneCondition(set) {
  const words = { hasCrown: "the crown holder", noCrown: "players without the crown", isLast: "the player in last place", isAirborne: "players in the air" };
  return fail(`A rule can check only one thing about a player: pick ${[...set].map((c) => words[c]).join(" or ")}.`);
}

// ---------- Rule builder ----------
// The builder's dropdowns, covering every trigger, condition, effect and target in CONTRACT.md.
// "direction" depends on the effect: more/less for stats, a launch direction, or a freeze length.
export const BUILDER = {
  when: ["every", "jump", "land", "touchWall", "touchPlayer"],
  seconds: [0.5, 1, 2, 3, 5, 10],
  if: ["always", "hasCrown", "noCrown", "isLast", "isAirborne"],
  do: ["gravity", "speed", "jumpPower", "size", "bounce", "launch", "freeze", "teleport", "swap", "dropCrown"],
  target: ["self", "others", "everyone", "crownHolder"],
  direction: {
    stat: ["more", "less"],
    launch: ["up", "down", "left", "right", "up-left", "up-right", "down-left", "down-right"],
    freeze: ["0.5", "1", "2"],
  },
};
const STATS = ["gravity", "speed", "jumpPower", "size", "bounce"];

// Builds a rule from the builder's choices, with the parser's default amounts and names.
// Every value is checked against BUILDER, so the browser can't send anything else.
export function fromParts(parts) {
  const p = parts && typeof parts === "object" ? parts : {};
  if (!BUILDER.when.includes(p.when)) return fail("Pick when the rule happens.");
  if (p.when === "every" && !BUILDER.seconds.includes(Number(p.seconds))) return fail("Pick how many seconds.");
  if (!BUILDER.if.includes(p.if)) return fail("Pick whose action counts.");
  if (!BUILDER.do.includes(p.do)) return fail("Pick what happens.");
  if (!BUILDER.target.includes(p.target)) return fail("Pick who it affects.");
  const type = p.do;
  const kind = STATS.includes(type) ? "stat" : type;
  const choices = BUILDER.direction[kind];
  if (choices && !choices.includes(String(p.direction))) {
    return fail(kind === "stat" ? `Should ${type === "jumpPower" ? "jump height" : type} go up or down?`
      : kind === "launch" ? "Which way should they launch: up, down, left or right?" : "Pick how long the freeze lasts.");
  }
  const action = { type, target: p.target };
  let up = 1;
  if (kind === "stat") { up = p.direction === "more" ? 1 : -1; action.amount = 0.2 * up; }
  if (kind === "launch") {
    const d = String(p.direction);
    Object.assign(action, { vx: d.includes("left") ? -800 : d.includes("right") ? 800 : 0, vy: d.includes("up") ? -800 : d.includes("down") ? 800 : 0 });
  }
  if (kind === "freeze") action.amount = Number(p.direction);
  const name = [CONTEXT[p.if] ?? CONTEXT[p.when], Array.isArray(NAMES[type]) ? NAMES[type][Number(up > 0)] : NAMES[type]].join(" ");
  return {
    ok: true,
    rule: { name, summary: name, when: p.when === "every" ? { type: "every", seconds: Number(p.seconds) } : { type: p.when }, if: p.if, do: action },
  };
}
