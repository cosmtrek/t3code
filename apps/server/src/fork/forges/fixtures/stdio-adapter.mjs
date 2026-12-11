import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const fixture = (name) =>
  JSON.parse(NodeFS.readFileSync(new URL(`./${name}.json`, import.meta.url), "utf8"));
const initialized = fixture("initialize");
const change = fixture("change-request");
const checks = fixture("checks");
const rateLimited = fixture("rate-limited");
const notice = fixture("notification");

let handshakes = 0;
const output = (frame) => {
  const line = JSON.stringify(frame);
  process.stdout.write(line.slice(0, 10));
  process.stdout.write(line.slice(10) + "\n");
};

const input = NodeReadline.createInterface({ input: process.stdin });
input.on("line", (line) => {
  const request = JSON.parse(line);
  const { id, params, method } = request;
  const respond = (result) => output({ jsonrpc: "2.0", id, result });
  if (request.jsonrpc !== "2.0" || "cwd" in params || "bodyFile" in params) process.exit(91);
  if (method === "initialize") {
    if (++handshakes !== 1 || params.protocol !== 1 || params.instanceId !== "fixture")
      process.exit(92);
    process.stderr.write("warn: Authorization: Bearer fixture-secret\n");
    return respond(initialized);
  }
  if (handshakes !== 1) process.exit(93);
  switch (method) {
    case "url.resolve": {
      const path = new URL(params.url).pathname;
      if (path.endsWith("/hang")) {
        output({ ...notice, params: { subscriptionId: "fixture-hang" } });
        return;
      }
      if (path.endsWith("/crash")) process.exit(17);
      if (path.endsWith("/bad")) return respond({ title: 123, body: null });
      if (path.endsWith("/later")) {
        delayed = respond;
        release?.();
        return;
      }
      if (path.endsWith("/release")) {
        release = () => {
          respond({ title: "release", body: null });
          delayed?.({ title: "later", body: null });
        };
        if (delayed) release();
        return;
      }
      return respond({ title: String(process.pid), body: "Forge fixture ✓" });
    }
    case "capabilities.get":
      return respond(initialized.capabilities);
    case "changeRequest.get":
      if (params.number === 43) return output({ ...rateLimited, id });
      return respond(change);
    case "checks.list":
      return respond(checks);
    case "watch.subscribe":
      respond(notice.params);
      output(notice);
      return;
    case "watch.unsubscribe":
      return respond(null);
    default:
      return output({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  }
});
let delayed;
let release;
