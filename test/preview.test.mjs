import test from "node:test";
import assert from "node:assert/strict";
import { buildPreview } from "../src/preview.mjs";
import worker from "../src/worker.mjs";

const fixture = (...lines) => new TextEncoder().encode(lines.join("\r\n")).buffer;
const sender = "bounce@example.net";
const header = "From: Sender Name <sender@example.net>";
const mime = fixture(header, 'Subject: Original subject', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b"', '',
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
  assert.equal(sent.subject, "Original subject");
  assert.ok(sent.text.startsWith("原正文：你好"));
  assert.doesNotMatch(sent.text, /Direct forwarding failed/);
  assert.ok(sent.text.endsWith("Original sender: Sender Name <sender@example.net>\nSMTP envelope sender: bounce@example.net"));
  assert.deepEqual(sent.attachments.map(a => a.filename), ["original.eml", "proof.bin"]);
  assert.deepEqual(sent.attachments[0].content, mime);
  assert.deepEqual(new Uint8Array(sent.attachments[1].content), new Uint8Array([0, 255, 16]));
});

test("HTML retains original document, CSS and image, with only a footer inside body", async () => {
  const head = '<!doctype html><html><head><style>@media (max-width: 600px) {.card { padding: 8px 12px; }}</style></head>';
  const content = '<body class="email"><table width="600" cellpadding="24"><tr><td class="card" style="font-family: serif; padding: 8px 12px">Text <a href="https://example.org/offer">link</a><img src="https://example.org/logo.png"></td></tr></table>';
  const message = fixture(header, "Content-Type: text/html; charset=UTF-8", "", head + content + "</body></html>");
  const result = await buildPreview(message, sender);
  const footer = "<hr><p>Original sender: Sender Name &lt;sender@example.net&gt;<br>SMTP envelope sender: bounce@example.net</p>";
  assert.equal(result.html.trimEnd(), head + content + footer + "</body></html>");
});

test("empty body still keeps source bytes and follows with original sender", async () => {
  const message = fixture("Subject: No sender header", "", "");
  const result = await buildPreview(message, sender);
  assert.equal(result.subject, "No sender header");
  assert.ok(result.text.endsWith(sender));
  assert.deepEqual(result.attachments[0].content, message);
});

test("a long plain-text body is included through its final line without the old preamble", async () => {
  const lines = [...Array(80).fill("A".repeat(500)), "END"];
  const message = fixture(header, "Content-Type: text/plain; charset=UTF-8", "", ...lines);
  const result = await buildPreview(message, sender);
  assert.ok(result.text.replace(/\r\n/gu, "\n").startsWith(lines.join("\n")));
  assert.match(result.text, /END\s+---\s+Original sender:/);
  assert.doesNotMatch(result.text, /Preview truncated|Direct forwarding failed/);
});

test("HTML retains both embedded and remote image references", async () => {
  const message = fixture(header, 'Content-Type: multipart/related; boundary="rel"', '',
    '--rel', 'Content-Type: text/html; charset=UTF-8', '',
    '<table><tr><td style="color: #333">Hi<img src="cid:logo@example.net"><img src="//example.org/pixel"></td></tr></table>',
    '--rel', 'Content-Type: image/png; name=logo.png', 'Content-ID: <logo@example.net>',
    'Content-Transfer-Encoding: base64', '', 'AP8Q', '--rel--', '');
  const result = await buildPreview(message, sender);
  assert.match(result.html, /<table>/);
  assert.match(result.html, /color: #333/);
  assert.match(result.html, /src="cid:logo@example.net"/);
  assert.ok(result.html.includes('src="//example.org/pixel"'));
  assert.ok(result.attachments.some(a => a.disposition === "inline" && a.contentId === "logo@example.net"));
});


test("HTML fragment gets escaped sender footer without a wrapper rewrite", async () => {
  const message = fixture('From: "A & B" <sender@example.net>',
    'Content-Type: text/html; charset=UTF-8', '', '<div style="margin: 0 auto 1em">Original</div>');
  const result = await buildPreview(message, sender);
  assert.ok(result.html.startsWith('<div style="margin: 0 auto 1em">Original</div>'));
  assert.match(result.html, /A &amp; B &lt;sender@example.net&gt;/);
});
