// oxlint-disable effecttsgo/global-fetch -- Serialized into a standalone script that runs without Effect.
/**
 * The bot tool's client: reads the bot's token and the server's current address, then posts the
 * command to the running server. Plain Node builds run it from the written `t3bot.mjs`, single
 * executables through `<t3> __bot-tool`.
 */
type ReadFileSync = (path: string | number, encoding: "utf8") => string;

// Serialized into `t3bot.mjs` with toString(), so it may use only its arguments and globals.
export async function runBotTool(
  botsDir: string,
  stateDir: string,
  argv: ReadonlyArray<string>,
  readFileSync: ReadFileSync,
): Promise<void> {
  let args = [...argv];
  let bot: string | undefined;
  if (args[0] === "--bot") {
    bot = args[1];
    args.splice(0, 2);
  } else if (args[0]?.startsWith("--bot=")) {
    bot = args[0].slice("--bot=".length);
    args.splice(0, 1);
  }
  const fail = (message: string): never => {
    process.stderr.write(`t3bot: ${message}\n`);
    process.exit(1);
  };
  if (!bot && (args[0] === "--help" || args[0] === "-h" || args[0] === "help")) {
    process.stdout.write("Usage: t3bot --bot <id> <command>\n       t3bot --bot <id> --help\n");
    return;
  }
  if (!bot) return fail("missing --bot <id>");
  let token: string;
  let origin: string;
  try {
    token = readFileSync(`${botsDir}/${bot}/token`, "utf8").trim();
    origin = JSON.parse(readFileSync(`${stateDir}/server-runtime.json`, "utf8")).origin;
  } catch (error) {
    return fail(`cannot reach the T3 server: ${(error as Error).message}`);
  }
  // Paths mean the shell's working directory, which only this side knows. A prompt file is read
  // here and sent as stdin, so a command that waits for approval keeps the text it was given.
  const isRender = args[0] === "render";
  const fileFlag = isRender ? "--file" : "--prompt-file";
  const bare = args.indexOf("--");
  const head = bare === -1 ? args : args.slice(0, bare);
  const words: string[] = [];
  let promptFile: string | undefined;
  for (let index = 0; index < head.length; index += 1) {
    const arg = head[index]!;
    const equals = arg.indexOf("=");
    const name = arg.startsWith("--") && equals > 0 ? arg.slice(0, equals) : arg;
    if (name !== fileFlag && (isRender || name !== "--attach")) {
      words.push(arg);
      continue;
    }
    const value = name === arg ? head[(index += 1)] : arg.slice(equals + 1);
    if (!value) return fail(`${name} needs a path.`);
    const path = value.startsWith("/")
      ? value
      : value.startsWith("~/")
        ? `${process.env.HOME}${value.slice(1)}`
        : `${process.cwd()}/${value}`;
    if (name === "--attach") words.push(`--attach=${path}`);
    else if (promptFile !== undefined || head.includes("-")) {
      return fail(`give the text once: - or ${fileFlag}.`);
    } else {
      promptFile = path;
      words.push("-");
    }
  }
  args = bare === -1 ? words : [...words, ...args.slice(bare)];
  let stdin = "";
  let stdinEncoding: "base64" | undefined;
  try {
    if (isRender && (promptFile !== undefined || (args.includes("-") && !process.stdin.isTTY))) {
      const maxBytes = 512_000;
      const source =
        promptFile === undefined
          ? process.stdin
          : process
              .getBuiltinModule("node:fs")
              .createReadStream(promptFile, { highWaterMark: 64 * 1024 });
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of source) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.byteLength;
        if (bytes > maxBytes) break;
        chunks.push(buffer);
      }
      if (bytes > maxBytes) return fail("HTML must be at most 512,000 UTF-8 bytes.");
      stdin = Buffer.concat(chunks, bytes).toString("base64");
      stdinEncoding = "base64";
    } else if (promptFile !== undefined) stdin = readFileSync(promptFile, "utf8");
    else if (args.includes("-") && !process.stdin.isTTY) stdin = readFileSync(0, "utf8");
  } catch (error) {
    return fail(`cannot read ${promptFile ?? "stdin"}: ${(error as Error).message}`);
  }
  let response: Response;
  try {
    response = await fetch(new URL("/api/fork/bots/tool", origin), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ bot, argv: args, stdin, stdinEncoding }),
    });
  } catch (error) {
    return fail(`cannot reach the T3 server: ${(error as Error).message}`);
  }
  const status = response.status;
  const body = (await response
    .json()
    .catch(() => ({ message: `the server answered ${status}` }))) as {
    message?: string;
    output?: unknown;
  };
  if (!response.ok) return fail(body.message ?? `the server answered ${status}`);
  const output = String(body.output ?? "");
  process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
}
