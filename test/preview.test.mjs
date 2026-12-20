import test from "node:test";
import assert from "node:assert/strict";
import { buildPreview } from "../src/preview.mjs";
import worker from "../src/worker.mjs";

const fixture = (...lines) => new TextEncoder().encode(lines.join("\r\n")).buffer;
const sender = "bounce@example.net";
const header = "From: Sender Name <sender@example.net>";
const mime = fixture(header, 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b"', '',
  '--b', 'Content-Type: text/plain; charset=utf-8', '', '原正文：你好', '--b',
  'Content-Type: application/octet-stream; name=proof.bin', 'Content-Disposition: attachment; filename=proof.bin',
  'Content-Transfer-Encoding: base64', '', 'AP8Q', '--b--', '');

test("failed forward previews the body, keeps original and attachments, and ends with sender", async () => {
  let sent;
  await worker.email({
    from: sender, to: "alias@example.com", rawSize: mime.byteLength,
    raw: new Blob([mime]).stream(), async forward() { throw Error("554"); },
  }, { FALLBACK_FROM: "error@example.com", DEFAULT_TARGET: "user@example.net",
    EMAIL: { async send(message) { sent = message; return { messageId: "fixture" }; } } });
  assert.equal(sent.from, "error@example.com");
  assert.equal(sent.to, "user@example.net");
  assert.match(sent.text, /原正文：你好/);
  assert.ok(sent.text.endsWith("From (as received, not verified): Sender Name <sender@example.net>\nSMTP envelope sender: bounce@example.net"));
  assert.deepEqual(sent.attachments.map(a => a.filename), ["original.eml", "proof.bin"]);
  assert.deepEqual(sent.attachments[0].content, mime);
  assert.deepEqual(new Uint8Array(sent.attachments[1].content), new Uint8Array([0, 255, 16]));
});

test("HTML-only preview is readable text and does not include remote resources or scripts", async () => {
  const message = fixture(header, "Content-Type: text/html; charset=UTF-8", "",
    '<p>One &amp; two</p><a href="https://example.org/tracking">read here</a><img src="https://example.org/pixel"><script>hidden()</script>');
  const result = await buildPreview(message, sender);
  assert.match(result.text, /One & two/);
  assert.match(result.text, /read here/);
  assert.doesNotMatch(result.text, /https:|hidden\(\)|<p>/);
});

test("empty body still keeps source bytes and follows with original sender", async () => {
  const message = fixture("Subject: No sender header", "", "");
  const result = await buildPreview(message, sender);
  assert.match(result.text, /No readable body/);
  assert.ok(result.text.endsWith(sender));
  assert.deepEqual(result.attachments[0].content, message);
});
