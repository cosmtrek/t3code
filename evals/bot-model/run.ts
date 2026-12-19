#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-console -- An eval script, not server code.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { BOT_MODEL_DIMENSIONS, buildBotModelCases, type BotModelCase } from "./cases.ts";
import { gradeCase, summarizeModelRun, type ModelSummary, type SampleRow } from "./grade.ts";
import { renderHexagonReport } from "./report.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    provider: { type: "string", default: "agy" },
    samples: { type: "string", default: "3" },
    concurrency: { type: "string", default: "4" },
    case: { type: "string", multiple: true },
    baseline: { type: "string" },
  },
});

if (!values.out || !values.model) {
  throw new Error(
    "Use --out <directory> --model <id> [--provider agy|claude] [--samples 3] [--concurrency 4] [--case <id>]... [--baseline <dir|summary.json>].",
  );
}

const provider = values.provider;
if (provider !== "agy" && provider !== "claude") {
  throw new Error(`Unsupported --provider ${provider}. Use agy or claude.`);
}

function parseBoundedInt(raw: string, flag: string, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(
      `Invalid ${flag} value ${JSON.stringify(raw)}; expected integer in [${min}, ${max}].`,
    );
  }
  return num;
}

const model = values.model;
const samples = parseBoundedInt(values.samples, "--samples", 1, 20);
const concurrency = parseBoundedInt(values.concurrency, "--concurrency", 1, 16);
const allCases = buildBotModelCases();
const cases = allCases.filter((c) => !values.case?.length || values.case.includes(c.id));
if (cases.length === 0) {
  throw new Error("No cases matched --case filter.");
}

interface ProviderCallResult {
  readonly response: string;
  readonly durationSeconds: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
  readonly inputTokens: number;
  readonly numTurns: number;
  readonly error: string | null;
}

async function callModel(emptyCwd: string, fixture: BotModelCase): Promise<ProviderCallResult> {
  const started = Date.now();
  try {
    if (provider === "agy") {
      // Runs inside --sandbox with slash commands disabled and an isolated empty cwd;
      // gradeCase also fails any run where num_turns !== 1.
      const { stdout } = await execFileAsync(
        "agy",
        [
          "--sandbox",
          "--model",
          model,
          "--output-format",
          "json",
          "--disable-slash-commands",
          "--no-server",
          "-p",
          fixture.prompt,
        ],
        { cwd: emptyCwd, timeout: 180_000, maxBuffer: 10 * 1024 * 1024 },
      );
      const jsonLine = stdout
        .trim()
        .split(/\r?\n/)
        .toReversed()
        .find((line) => {
          const trimmed = line.trim();
          return trimmed.startsWith("{") && trimmed.endsWith("}");
        });
      if (!jsonLine) {
        return {
          response: "",
          durationSeconds: (Date.now() - started) / 1000,
          outputTokens: 0,
          thinkingTokens: 0,
          inputTokens: 0,
          numTurns: 0,
          error: `non-json output: ${stdout.slice(0, 240)}`,
        };
      }
      const parsed = JSON.parse(jsonLine) as {
        status?: string;
        response?: string;
        duration_seconds?: number;
        num_turns?: number;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          thinking_tokens?: number;
        };
      };
      return {
        response: parsed.response ?? "",
        durationSeconds:
          typeof parsed.duration_seconds === "number"
            ? Math.round(parsed.duration_seconds * 1000) / 1000
            : (Date.now() - started) / 1000,
        outputTokens: parsed.usage?.output_tokens ?? 0,
        thinkingTokens: parsed.usage?.thinking_tokens ?? 0,
        inputTokens: parsed.usage?.input_tokens ?? 0,
        numTurns: parsed.num_turns ?? 1,
        error: parsed.status === "SUCCESS" ? null : `status=${parsed.status ?? "unknown"}`,
      };
    }

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = NodeChildProcess.execFile(
        "claude",
        [
          "-p",
          "--model",
          model,
          "--tools",
          "",
          "--no-session-persistence",
          "--setting-sources",
          "",
        ],
        { cwd: emptyCwd, timeout: 180_000, maxBuffer: 10 * 1024 * 1024 },
        (err, out) => {
          if (err) reject(err);
          else resolve(out);
        },
      );
      child.stdin?.end(fixture.prompt);
    });
    return {
      response: stdout,
      durationSeconds: Math.round(((Date.now() - started) / 1000) * 1000) / 1000,
      outputTokens: Math.round(stdout.length / 4),
      thinkingTokens: 0,
      inputTokens: Math.round(fixture.prompt.length / 4),
      numTurns: 1,
      error: null,
    };
  } catch (error) {
    return {
      response: "",
      durationSeconds: Math.round(((Date.now() - started) / 1000) * 1000) / 1000,
      outputTokens: 0,
      thinkingTokens: 0,
      inputTokens: 0,
      numTurns: 0,
      error: error instanceof Error ? error.message.slice(0, 300) : String(error),
    };
  }
}

function validateBaselineSummary(raw: unknown, filePath: string): ModelSummary {
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`Invalid baseline summary in ${filePath}: expected JSON object.`);
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.model !== "string" ||
    typeof obj.overallPassed !== "number" ||
    typeof obj.overallTotal !== "number" ||
    typeof obj.overallRate !== "number" ||
    typeof obj.casesPassed !== "number" ||
    typeof obj.casesTotal !== "number" ||
    typeof obj.casePassRate !== "number" ||
    typeof obj.dimensions !== "object" ||
    obj.dimensions === null ||
    typeof obj.speedEfficiency !== "object" ||
    obj.speedEfficiency === null
  ) {
    throw new Error(`Invalid baseline summary schema in ${filePath}.`);
  }
  const dims = obj.dimensions as Record<string, unknown>;
  for (const dim of BOT_MODEL_DIMENSIONS) {
    const entry = dims[dim.key] as Record<string, unknown> | undefined;
    if (
      !entry ||
      typeof entry.passed !== "number" ||
      typeof entry.total !== "number" ||
      typeof entry.score !== "number"
    ) {
      throw new Error(`Invalid baseline dimension ${dim.key} in ${filePath}.`);
    }
  }
  return raw as ModelSummary;
}

function loadBaseline(pathArg: string | undefined): ModelSummary | null {
  if (!pathArg) return null;
  const target =
    NodeFS.existsSync(pathArg) && NodeFS.statSync(pathArg).isDirectory()
      ? NodePath.join(pathArg, "summary.json")
      : pathArg;
  if (!NodeFS.existsSync(target)) {
    throw new Error(`Baseline summary not found: ${target}`);
  }
  return validateBaselineSummary(JSON.parse(NodeFS.readFileSync(target, "utf8")), target);
}

const emptyCwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-bot-model-eval-"));
try {
  const jobs: Array<{ readonly fixture: BotModelCase; readonly sample: number }> = [];
  for (const fixture of cases) {
    for (let sample = 0; sample < samples; sample++) {
      jobs.push({ fixture, sample });
    }
  }

  const rows: Array<SampleRow> = [];
  let cursor = 0;

  async function worker() {
    while (cursor < jobs.length) {
      const idx = cursor++;
      const job = jobs[idx]!;
      const res = await callModel(emptyCwd, job.fixture);
      const graded =
        res.error === null
          ? gradeCase(job.fixture.id, res.response, res.numTurns, job.fixture.message)
          : { pass: false, reasons: [res.error] };
      rows[idx] = {
        model,
        id: job.fixture.id,
        dimension: job.fixture.dimension,
        label: job.fixture.label,
        sample: job.sample,
        pass: graded.pass,
        reasons: graded.reasons,
        durationSeconds: res.durationSeconds,
        outputTokens: res.outputTokens,
        thinkingTokens: res.thinkingTokens,
        inputTokens: res.inputTokens,
        numTurns: res.numTurns,
        error: res.error,
        response: res.response,
      };
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker()));

  const summary = summarizeModelRun(model, rows);
  const baseline = loadBaseline(values.baseline);

  NodeFS.mkdirSync(values.out, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(values.out, "results.json"), JSON.stringify(rows, null, 2));
  NodeFS.writeFileSync(NodePath.join(values.out, "summary.json"), JSON.stringify(summary, null, 2));
  NodeFS.writeFileSync(
    NodePath.join(values.out, "report.html"),
    renderHexagonReport(summary, baseline),
  );

  for (const fixture of cases) {
    const stat = summary.perCase[fixture.id]!;
    console.log(
      `${stat.casePassed ? "PASS" : "FAIL"} ${fixture.id}: ${stat.passed}/${stat.total} (${stat.durationMean}s)`,
    );
  }
  const speedText =
    summary.speedEfficiency.composite !== null ? String(summary.speedEfficiency.composite) : "N/A";
  console.log(
    `\nSummary [${model}]: cases ${summary.casesPassed}/${summary.casesTotal} (${summary.casePassRate}%) | ` +
      `samples ${summary.overallPassed}/${summary.overallTotal} (${summary.overallRate}%) | ` +
      `Med ${summary.durationMedian}s | P95 ${summary.durationP95}s | ` +
      `Out ${summary.outputTokensMean} tok | SpeedEff ${speedText}`,
  );
  if (summary.errors === summary.overallTotal) {
    process.exitCode = 1;
  }
} finally {
  NodeFS.rmSync(emptyCwd, { recursive: true, force: true });
}
