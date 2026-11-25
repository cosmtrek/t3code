# Inbox thread

This eval imports the Agent delegation's first message, `t3inbox help`, and send preview.
The local Claude CLI has no tools. It proposes commands with stdin, provider question cards, and in-thread revisions, and writes
a reply from simulated results. The initial stage withholds preview and new-message output.
The next stage supplies the result only after the model requests that command. The grader checks what the agent plans to do and what it tells
the user.

Run with `pnpm inbox-thread --out runs/<name> --samples 3`. Optional flags are `--model <id>`,
`--case <id>` (repeatable), and `--baseline <path/to/results.json>`. The default model is Haiku.
A full run takes up to 27 short CLI calls on the signed-in account. A case fails when at least half
its samples fail. The run keeps each sample in `results.json` and prints the per-case scores.

Add cases in `cases.ts` with their source and expected behavior. The controls distinguish a
relevant new message, unrelated chat, and no new messages.
