import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

const [headReportPath, baseReportPath, headRootArg, baseRootArg] = process.argv.slice(2);

if (!headReportPath || !baseReportPath || !headRootArg || !baseRootArg) {
  console.error(
    "Usage: node scripts/check-eslint-baseline.mjs <head.json> <base.json> <head-root> <base-root>",
  );
  process.exit(2);
}

function readReport(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    if (!Array.isArray(parsed)) throw new TypeError("ESLint JSON report must be an array.");
    return parsed;
  } catch (error) {
    console.error(`Unable to read ESLint report ${filePath}: ${String(error)}`);
    process.exit(2);
  }
}

function normalizePath(filePath, root) {
  return relative(resolve(root), resolve(filePath)).split(sep).join("/");
}

function collect(report, root) {
  const counts = new Map();

  for (const file of report) {
    const fileName = normalizePath(file.filePath, root);
    for (const message of file.messages ?? []) {
      const severity = message.severity === 2 ? "error" : "warning";
      const rule = message.ruleId ?? "fatal";
      const messageId = message.messageId ?? "no-message-id";
      const key = [fileName, severity, rule, messageId].join("\u0000");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  return counts;
}

function totals(counts) {
  let errors = 0;
  let warnings = 0;
  for (const [key, count] of counts) {
    if (key.split("\u0000")[1] === "error") errors += count;
    else warnings += count;
  }
  return { errors, warnings, total: errors + warnings };
}

const head = collect(readReport(headReportPath), headRootArg);
const base = collect(readReport(baseReportPath), baseRootArg);
const regressions = [];

for (const [key, count] of head) {
  const previous = base.get(key) ?? 0;
  if (count > previous) {
    const [file, severity, rule, messageId] = key.split("\u0000");
    regressions.push({
      file,
      severity,
      rule,
      messageId,
      base: previous,
      head: count,
      new: count - previous,
    });
  }
}

const headTotals = totals(head);
const baseTotals = totals(base);

console.log(
  JSON.stringify(
    {
      changedFilesLinted: new Set(
        [...head.keys(), ...base.keys()].map((key) => key.split("\u0000")[0]),
      ).size,
      baseChangedFileFindings: baseTotals,
      headChangedFileFindings: headTotals,
      newRegressions: regressions.reduce((sum, item) => sum + item.new, 0),
      regressions,
      interpretation:
        "This is a no-regression gate for changed files. Existing repository-wide lint debt is reported separately and is not represented as a full lint pass.",
    },
    null,
    2,
  ),
);

if (regressions.length > 0) {
  console.error("Lint regression gate failed: changed files introduce new findings.");
  process.exit(1);
}

console.log("Lint regression gate passed: no new findings on changed files.");
