// Prints parser accuracy on the development and both held-out sets, with every miss.
// A miss is "SILENT" when the parser returned a rule that is not the expected one: the worst
// kind, since the player gets a different rule without being told. Run: npm run accuracy
import { translate } from "./rules.js";
import { DEV, HELDOUT, HELDOUT2, describeResult } from "./translate.cases.js";

for (const [label, cases] of [["development", DEV], ["held-out 1 (seen once before the fixes)", HELDOUT], ["held-out 2 (new)", HELDOUT2]]) {
  const misses = [];
  for (const [text, expected] of cases) {
    const result = await translate(text);
    const got = describeResult(result, expected);
    if (got !== expected) misses.push({ text, expected, got, error: result.error, silent: result.ok });
  }
  const right = cases.length - misses.length;
  const silent = misses.filter((m) => m.silent).length;
  console.log(`${label}: ${right}/${cases.length} (${Math.round(100 * right / cases.length)}%), silent wrong rules: ${silent}`);
  for (const m of misses) {
    console.log(`  ${m.silent ? "SILENT" : "ERROR "} ${JSON.stringify(m.text)}\n    expected ${m.expected}\n    got      ${m.got}${m.error ? `  (${m.error})` : ""}`);
  }
}
