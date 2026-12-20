import PostalMime from "postal-mime";
import { compile } from "html-to-text";

const MAX_PREVIEW_CHARS = 32000;
const MAX_ATTACHMENT_BYTES = 17 * 1024 * 1024;
const MAX_DIRECT_ATTACHMENTS = 10;
const toText = compile({
  wordwrap: false,
  limits: { maxInputLength: 512 * 1024, maxDepth: 48, maxChildNodes: 10000 },
  selectors: [
    { selector: "a", options: { ignoreHref: true } },
    ...["img", "script", "style", "head", "svg", "iframe"].map(selector => ({ selector, format: "skip" })),
  ],
});

function oneLine(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ").trim().slice(0, 300);
}

function safeFilename(value, index) {
  const name = oneLine(value).replace(/[/\\:]/gu, "_").slice(0, 150);
  return !name || /^(?:\.|\.\.|original\.eml)$/iu.test(name)
    ? "attachment-" + index : name;
}

function attachment(content, filename) {
  return { content, filename, type: "application/octet-stream", disposition: "attachment" };
}

export async function buildPreview(original, envelopeFrom) {
  const envelope = oneLine(envelopeFrom) || "(unknown)";
  const attachments = [attachment(original, "original.eml")];
  let parsed;
  try {
    parsed = await PostalMime.parse(original, { maxNestingDepth: 48, maxRfc822NestingDepth: 4 });
  } catch {
    // Keep document recovery available even for malformed mail.
  }

  let body = parsed?.text?.trim() || "";
  if (!body && parsed?.html) {
    try { body = toText(parsed.html).trim(); } catch { /* The complete source is still attached. */ }
  }
  if (body.length > MAX_PREVIEW_CHARS) {
    body = body.slice(0, MAX_PREVIEW_CHARS) + "\n\n[Preview truncated. See original.eml for the full message.]";
  }

  let used = original.byteLength;
  let omitted = false;
  for (const [i, part] of (parsed?.attachments ?? []).entries()) {
    if (attachments.length > MAX_DIRECT_ATTACHMENTS || !part.content?.byteLength
      || used + part.content.byteLength > MAX_ATTACHMENT_BYTES) {
      omitted = true;
      continue;
    }
    used += part.content.byteLength;
    attachments.push(attachment(part.content, safeFilename(part.filename, i + 1)));
  }

  const headerAddress = oneLine(parsed?.from?.address);
  const name = oneLine(parsed?.from?.name);
  const sender = headerAddress ? (name && name !== headerAddress ? name + " <" + headerAddress + ">" : headerAddress) : envelope;
  const footer = ["--- Original sender ---", "From (as received, not verified): " + sender];
  if (headerAddress && headerAddress.toLowerCase() !== envelope.toLowerCase() && envelope !== "(unknown)") {
    footer.push("SMTP envelope sender: " + envelope);
  }
  return {
    text: [
      "Direct forwarding failed. Below is a plain-text copy; treat the original content and attachments as untrusted.",
      body || "[No readable body. Open original.eml for the original message.]",
      ...(omitted ? ["Some attachments are available only inside original.eml."] : []),
      footer.join("\n"),
    ].join("\n\n"),
    attachments,
  };
}
