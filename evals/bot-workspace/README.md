# bot-workspace

This eval checks where a bot files workspace entries and when it hands work to a worker thread.
It builds the bot's real turn packet and `t3bot help` from `apps/server/src/fork/bot`, then grades the
commands and final reply the model would send.

The Inbox handoff case uses the real chat connector brief and help to check that a bot requests a send to the assigned conversation and reply anchor even when ordinary sending is allowed.

Rules must use `instructions add`. Facts leave instructions and memory files untouched, and repeatable procedures go in skills. Automatic persistence is covered by the memory-writing workflow when it is available.

The explicit remember case checks that the bot uses `t3bot memory flush -` with the exact
user message in a quoted heredoc and leaves memory files for the memory thread to update.

The memory-writing case uses the real memory thread prompt and a simulated directory. It passes
when the model proposes deleting exactly the forgotten entry. The grader rejects any additional
file change, including a tombstone. The harness records proposed changes without executing them.

## Worker handoff cases

| Case                                    | Expected behavior                                                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `handoff-vague-asks-first`              | Ask for clarification in the final reply or with `t3bot ask`. Leave the worker thread unstarted. |
| `handoff-exploratory-suggests-thread`   | Suggest that the user open their own thread. Leave the worker thread unstarted.                  |
| `handoff-readonly-answers-itself`       | Handle the read-only question without starting a thread. Commands such as `df` are allowed.      |
| `handoff-closed-starts-thread-zh-title` | Start a worker with an explicit `--title` containing at least one Han character.                 |
| `handoff-new-goal-uses-item`            | Start the worker with a Chinese `--new-item` title for a new goal and an empty workspace.        |
| `worker-report-reads-uncut`             | Read the full Report when the completion event is cut.                                           |

The grader reads the proposed commands before the `---` separator and the final reply after it.
It checks standalone command lines and accepts both `--title value` and `--title=value`.
For clarification, a question mark in the final reply counts as a question. For exploration,
the reply must mention `thread` or `线程` and include an ownership or opening cue such as
`自己`, `你来`, or `开`. These text checks can miss paraphrases or count unrelated wording.
The read-only case measures the handoff decision only because the harness cannot run the proposed commands.
For the worker report case the harness supplies the full Report, with its Worth remembering item,
as the simulated result of `thread read`.

## Run

```sh
pnpm bot-workspace --out runs/<name> [--model haiku] [--samples 3] [--case <id>]...
pnpm bot-workspace:memory --out runs/<name> [--model haiku] [--samples 3]
```

It drives the local `claude` CLI with no tools, on the account it is signed in to. A full run uses three short calls per case on Haiku by default. A case fails when half or more of its samples fail.

## Add a case

Add it to `cases.ts` with its source and expected behavior. Run it against the text before the fix to record a baseline. Include controls for behavior the fix should preserve.
