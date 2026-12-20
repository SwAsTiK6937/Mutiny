// Prints parser accuracy on the development and held-out sentences, with every miss.
// Run: npm run accuracy
import { translate } from "./rules.js";
import { DEV, HELDOUT, describeResult } from "./translate.cases.js";

for (const [label, cases] of [["development", DEV], ["held-out", HELDOUT]]) {
  const misses = [];
  for (const [text, expected] of cases) {
    const result = await translate(text);
    const got = describeResult(result, expected);
    if (got !== expected) misses.push({ text, expected, got, error: result.error });
  }
  const right = cases.length - misses.length;
  console.log(`${label}: ${right}/${cases.length} (${Math.round(100 * right / cases.length)}%)`);
  for (const m of misses) {
    console.log(`  MISS ${JSON.stringify(m.text)}\n    expected ${m.expected}\n    got      ${m.got}${m.error ? `  (${m.error})` : ""}`);
  }
}
