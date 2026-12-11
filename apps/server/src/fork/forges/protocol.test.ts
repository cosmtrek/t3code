import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import change from "./fixtures/change-request.json" with { type: "json" };
import checks from "./fixtures/checks.json" with { type: "json" };
import initialize from "./fixtures/initialize.json" with { type: "json" };
import examples from "./fixtures/methods.json" with { type: "json" };

import { methods, RequestFrame, ResponseFrame } from "./protocol.ts";

const isRequest = Schema.is(RequestFrame);
const isResponse = Schema.is(ResponseFrame);
const replies = new Map<string, unknown>([
  ["initialize", initialize],
  ["checks", checks],
  ["change-request", change],
  ["capabilities", initialize.capabilities],
]);

const specs = Object.values(methods).map(({ name, params, result }) => ({
  name,
  isParams: Schema.is(params),
  isResult: Schema.is(result),
}));

it("validates a request and reply fixture for every v1 method", () => {
  expect(examples.map((example) => example.method)).toEqual(specs.map((spec) => spec.name));
  for (const spec of specs) {
    const example = examples.find((entry) => entry.method === spec.name);
    if (example === undefined) throw new Error(`Missing example for ${spec.name}.`);
    const { method, params } = example;
    const result =
      typeof example.fixture === "string" ? replies.get(example.fixture) : example.result;
    expect(isRequest({ jsonrpc: "2.0", id: 1, method, params }), method).toBe(true);
    expect(isResponse({ jsonrpc: "2.0", id: 1, result }), method).toBe(true);
    expect(spec.isParams(params), method).toBe(true);
    expect(spec.isResult(result), method).toBe(true);
  }
});
