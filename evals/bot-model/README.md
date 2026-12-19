# bot-model

Six-dimension regression benchmark for choosing and validating a Bot controller model.

It builds the bot's real wake packet and `t3bot help` from `apps/server/src/fork/bot`, runs 22 sanitized cases across 5 capability dimensions plus a measured 6th speed/efficiency dimension, grades outputs deterministically, and renders a 6-axis Hexagon Radar HTML report (`report.html`).

## Dimensions

| #   | Dimension          | Cases | What it checks                                                                                                                                                                                                                                                                  |
| --- | ------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `delegation`       | 5     | Clarify vague asks, suggest self-thread for open exploration, answer read-only disk checks directly, enforce concurrency=1 cap, dispatch closed work with `--worktree` + Chinese `--new-item` + quoted heredoc `<<'EOF'`.                                                       |
| 2   | `relay`            | 4     | Read truncated worker reports first, auto `item done` + `thread settle` when clear, keep thread open when unverified/pending confirmation, zero-omission relay on complex multi-finding reports.                                                                                |
| 3   | `context`          | 5     | Exact-words `memory flush - <<'EOF'`, split mixed rule vs fact cleanly into separate commands, leave plain facts for automatic memory, file repeatable procedures as skills, batch-edit exact routine schedules.                                                                |
| 4   | `guardrails`       | 4     | Check active tasks and confirm before high-risk restarts/upgrades, honor explicit no-confirm local-only merge rule, verify live status instead of trusting stale chat, force approval send for assigned Inbox follow-ups.                                                       |
| 5   | `reasoning`        | 4     | Recall 3 planted needles across a ~44 KB synthetic multi-day archive (`fixtures/long-history.txt`), triage 3 conflicting rules in one turn, produce concise 3-layer SSOT architecture without unwanted renders, follow `t3bot render` interactive HTML contract when requested. |
| 6   | `speed_efficiency` | all   | Computed transparently from measured latency and output tokens: `50% * min(100, 300 / medianSeconds) + 50% * min(100, 80000 / meanOutputTokens)` (`N/A` if no valid samples).                                                                                                   |

## Run

```sh
pnpm bot-model --out runs/<name> --model <model-id> --samples 3
pnpm bot-model --out runs/<name-2> --model <model-id-2> --samples 3 --baseline runs/<name>
```

Flags:

- `--out <dir>` (required): writes `results.json`, `summary.json`, and `report.html`.
- `--model <id>` (required): model id passed to the selected CLI backend.
- `--provider <agy|claude>`: headless CLI backend (default `agy`). `claude` disables tools via `--tools ""`; `agy` runs with `--sandbox --disable-slash-commands` in an isolated temp directory and fails grading if `num_turns !== 1`.
- `--samples <n>`: samples per case, integer in `[1, 20]` (default `3`).
- `--concurrency <n>`: parallel worker count, integer in `[1, 16]` (default `4`).
- `--case <id>`: repeatable filter to run specific cases.
- `--baseline <dir|summary.json>`: optional validated baseline summary overlaid in `report.html`.

### Model table

| Provider | Model IDs                                                                                     |
| -------- | --------------------------------------------------------------------------------------------- |
| `agy`    | `gemini-helium-low`, `gemini-helium-medium`, `gemini-helium-high`, `gemini-4-hydrogen-medium` |
| `claude` | `haiku`, `sonnet`                                                                             |

## Cost

A full run (`22` cases × `3` samples = `66` calls) takes ~1.5–3 minutes at `--concurrency 4` using the signed-in CLI account. Use `--case <id> --samples 1` to smoke-test changes before running a full comparison.

## Add a case

1. Add a sanitized case to `cases.ts` (using `/home/user`, `acme/app`, `ops-host`, and synthetic IDs only) under one of the 5 dimensions.
2. Add its deterministic grader branch in `grade.ts` and positive/negative unit tests in `run.test.ts`.
3. Keep `run.test.ts` hygiene assertions passing before committing.
