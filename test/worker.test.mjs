import test from "node:test";
import assert from "node:assert/strict";
import worker, { routesFromRules } from "../src/worker.mjs";

const alias = "mail@example.com";
const target = "recipient@example.net";
const sender = "error@example.com";
const raw = new Uint8Array([70, 114, 111, 109, 58, 32, 13, 10, 13, 10, 0, 255]);
function setup({ fail = false, sendFail = false, rawSize = raw.length, to = alias, emptyId = false } = {}) {
  const calls = [];
  const msg = {
    to, rawSize, raw: new Blob([raw]).stream(),
    async forward(to) {
      calls.push(["forward", to]);
      if (fail) throw new Error("simulated SMTP 554");
    },
  };
  const env = {
    FALLBACK_FROM: sender,
    ROUTING_MAP: JSON.stringify({ [alias]: target }),
    EMAIL: { async send(payload) {
      calls.push(["send", payload]);
      if (sendFail) throw new Error("simulated service outage");
      return emptyId ? {} : { messageId: "simulated-id" };
    } },
  };
  return { calls, msg, env };
}

test("normal forward does not send a fallback", async () => {
  const { calls, msg, env } = setup();
  await worker.email(msg, env);
  assert.deepEqual(calls, [["forward", target]]);
});
test("554 sends identical bytes as attachment to same configured destination", async () => {
  const { calls, msg, env } = setup({ fail: true, to: "MAIL+tag@EXAMPLE.COM" });
  await worker.email(msg, env);
  assert.deepEqual(calls.map(x => x[0]), ["forward", "send"]);
  assert.equal(calls[0][1], target);
  assert.equal(calls[1][1].from, sender);
  assert.equal(calls[1][1].to, target);
  assert.equal(calls[1][1].attachments[0].filename, "original.eml");
  assert.deepEqual(new Uint8Array(calls[1][1].attachments[0].content), raw);
});
test("a failed fallback propagates, with no silent success", async () => {
  const { calls, msg, env } = setup({ fail: true, sendFail: true });
  await assert.rejects(worker.email(msg, env), /service outage/);
  assert.deepEqual(calls.map(x => x[0]), ["forward", "send"]);
});
test("successful send must return a message ID", async () => {
  const { msg, env } = setup({ fail: true, emptyId: true });
  await assert.rejects(worker.email(msg, env), /message ID/);
});
test("large mail still gets a normal forwarding attempt", async () => {
  const { calls, msg, env } = setup({ fail: true, rawSize: 20 * 1024 * 1024 });
  await assert.rejects(worker.email(msg, env), /could not fit/);
  assert.deepEqual(calls, [["forward", target]]);
  assert.equal(msg.raw.locked, false);
});
test("unmapped recipients are not relayed", async () => {
  const { calls, msg, env } = setup({ to: "stranger@example.org" });
  await assert.rejects(worker.email(msg, env), /destination/);
  assert.deepEqual(calls, []);
});
test("direct routing loop does not send", async () => {
  const { calls, msg, env } = setup();
  env.ROUTING_MAP = JSON.stringify({ [alias]: alias });
  await assert.rejects(worker.email(msg, env), /looping/);
  assert.deepEqual(calls, []);
});
test("import exact, enabled direct routes only; reject ambiguity", () => {
  const rule = { enabled: true, matchers: [{ type: "literal", field: "to", value: alias }],
    actions: [{ type: "forward", value: [target] }] };
  const catchAll = { ...rule, matchers: [{ type: "all", field: "to", value: "" }] };
  assert.deepEqual({ ...routesFromRules([rule, catchAll, { ...rule, enabled: false }]) }, { [alias]: target });
  assert.throws(() => routesFromRules([rule, rule]), /Duplicate/);
});
