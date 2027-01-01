import { readFileSync } from "node:fs";

const [reportPath] = process.argv.slice(2);
if (!reportPath) {
  console.error("Usage: node scripts/report-eslint-debt.mjs <eslint-report.json>");
  process.exit(2);
}

let report;
try {
  report = JSON.parse(readFileSync(reportPath, "utf8"));
  if (!Array.isArray(report)) throw new TypeError("ESLint JSON report must be an array.");
} catch (error) {
  console.error(`Unable to read ESLint report: ${String(error)}`);
  process.exit(2);
}

const byRule = {};
let filesWithFindings = 0;
let errors = 0;
let warnings = 0;

for (const file of report) {
  const messages = file.messages ?? [];
  if (messages.length > 0) filesWithFindings += 1;

  for (const message of messages) {
    const rule = message.ruleId ?? "fatal";
    byRule[rule] = (byRule[rule] ?? 0) + 1;
    if (message.severity === 2) errors += 1;
    else warnings += 1;
  }
}

console.log(
  JSON.stringify(
    {
      filesWithFindings,
      errors,
      warnings,
      totalFindings: errors + warnings,
      byRule: Object.fromEntries(
        Object.entries(byRule).sort(
          (left, right) => right[1] - left[1],
        ),
      ),
      status: errors + warnings === 0 ? "CLEAN" : "LEGACY_DEBT_REMAINS",
    },
    null,
    2,
  ),
);
