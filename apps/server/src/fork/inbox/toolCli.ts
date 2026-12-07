// @effect-diagnostics globalFetch:off - Serialized into a standalone script that runs without Effect.
export async function runInboxTool(
  contextDir: string,
  stateDir: string,
  delegationId: string,
  argv: ReadonlyArray<string>,
  readFileSync: (path: string, encoding: "utf8") => string,
): Promise<void> {
  const fail = (message: string): never => {
    process.stderr.write(`t3inbox: ${message}\n`);
    process.exit(1);
  };
  try {
    const token = readFileSync(`${contextDir}/inbox-token`, "utf8").trim();
    const origin = JSON.parse(readFileSync(`${stateDir}/server-runtime.json`, "utf8")).origin;
    const response = await fetch(new URL("/api/fork/inbox/tool", origin), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ delegationId, argv }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      readonly message?: string;
      readonly output?: string;
    };
    if (!response.ok) return fail(body.message ?? `the server answered ${response.status}`);
    process.stdout.write(`${body.output ?? ""}\n`);
  } catch (error) {
    return fail(`cannot reach the T3 server: ${(error as Error).message}`);
  }
}
