import PostalMime from "postal-mime";
import sanitizeHtml from "sanitize-html";
import { compile } from "html-to-text";

const MAX_ESTIMATED_WIRE_BYTES = 24 * 1024 * 1024;
const MAX_DIRECT_ATTACHMENTS = 10;
const encoder = new TextEncoder();
const toText = compile({
  wordwrap: false,
  selectors: [
    { selector: "a", options: { ignoreHref: true } },
    ...["img", "script", "style", "head", "svg", "iframe"].map(selector => ({ selector, format: "skip" })),
  ],
});
const color = /^(?:#[\da-f]{3,8}|[a-z]{3,20})$/iu;
const length = /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|pt|em|rem|%))$/u;
const styles = {
  color: [color], "background-color": [color], "border-color": [color],
  "font-size": [length], width: [length], height: [length],
  "max-width": [length], padding: [length], margin: [length],
  "font-weight": [/^(?:normal|bold|[1-9]00)$/u],
  "text-align": [/^(?:left|right|center|justify|start|end)$/u],
  "font-style": [/^(?:normal|italic|oblique)$/u],
  "text-decoration": [/^(?:none|underline|line-through)$/u],
};
const htmlOptions = {
  allowedTags: [...sanitizeHtml.defaults.allowedTags, "img", "font", "center"],
  allowedAttributes: {
    "*": ["style", "dir", "lang", "align", "valign"],
    a: ["href", "title"], img: ["src", "alt", "width", "height"],
    table: ["border", "cellspacing", "cellpadding", "width", "bgcolor"],
    td: ["width", "height", "colspan", "rowspan", "bgcolor"],
    th: ["width", "height", "colspan", "rowspan", "bgcolor", "scope"],
    font: ["face", "color", "size"], blockquote: ["type"],
    ol: ["start"], li: ["value"],
  },
  allowedStyles: { "*": styles },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { img: ["cid"] },
  allowProtocolRelative: false,
  nonTextTags: ["script", "style", "head", "textarea", "option", "svg", "math", "iframe", "object", "template"],
};

function oneLine(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ").trim();
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/gu, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function safeFilename(value, index) {
  const name = oneLine(value).replace(/[/\\:]/gu, "_").slice(0, 150);
  return !name || /^(?:\.|\.\.|original\.eml)$/iu.test(name) ? "attachment-" + index : name;
}

function attachment(content, filename) {
  return { content, filename, type: "application/octet-stream", disposition: "attachment" };
}

function base64WireSize(size) {
  return Math.ceil(size * 1.38) + 2048;
}

function textWireSize(body = "") {
  return Math.ceil(encoder.encode(body).byteLength * 3.15) + 2048;
}

function inlineImage(part) {
  const cid = String(part.contentId ?? "").replace(/^<|>$/gu, "");
  return /^[\w.!+@-]{1,200}$/u.test(cid) && /^image\/(?:png|jpe?g|gif|webp)$/iu.test(part.mimeType) ? cid : "";
}

function cleanHtml(html, cids) {
  return sanitizeHtml(html, {
    ...htmlOptions,
    exclusiveFilter(frame) {
      if (frame.tag !== "img") return false;
      const src = frame.attribs.src ?? "";
      return !src.startsWith("cid:") || !cids.has(src.slice(4));
    },
  });
}

export async function buildPreview(original, envelopeFrom) {
  const envelope = oneLine(envelopeFrom).slice(0, 300) || "(unknown)";
  const attachments = [attachment(original, "original.eml")];
  let parsed;
  try {
    parsed = await PostalMime.parse(original, { maxNestingDepth: 48, maxRfc822NestingDepth: 4 });
  } catch {
    // Preserve the original even if it cannot be parsed.
  }

  const address = oneLine(parsed?.from?.address).slice(0, 300);
  const name = oneLine(parsed?.from?.name).slice(0, 300);
  const sender = address ? (name && name !== address ? name + " <" + address + ">" : address) : envelope;
  const footer = ["Original sender: " + sender];
  if (address && address.toLowerCase() !== envelope.toLowerCase() && envelope !== "(unknown)") {
    footer.push("SMTP envelope sender: " + envelope);
  }
  const subject = Array.from(oneLine(parsed?.subject)).slice(0, 998).join("") || "(No subject)";
  const wrapText = body => body + "\n\n---\n" + footer.join("\n");
  const wrapHtml = body => body + "<hr><p>" + footer.map(escapeHtml).join("<br>") + "</p>";

  const parts = parsed?.attachments ?? [];
  const potentialCids = new Set(parts.map(inlineImage).filter(Boolean));
  let body = {};
  let html;
  if (parsed?.html) {
    try { html = cleanHtml(parsed.html, potentialCids); } catch { /* Use the text alternative or original.eml. */ }
  }
  let text = parsed?.text;
  const originalSize = base64WireSize(original.byteLength);
  if (html?.trim() && originalSize + textWireSize(wrapHtml(html)) <= MAX_ESTIMATED_WIRE_BYTES) {
    body.html = wrapHtml(html);
  }
  if (!body.html && !text?.trim() && html) {
    try { text = toText(html); } catch { /* The original is attached. */ }
  }
  if (text?.trim() && originalSize + textWireSize(body.html) + textWireSize(wrapText(text)) <= MAX_ESTIMATED_WIRE_BYTES) {
    body.text = wrapText(text);
  }
  if (!body.html && !body.text) {
    body.text = wrapText(html || text ? "The full message is attached as original.eml." : "");
  }

  let used = originalSize + textWireSize(body.html) + textWireSize(body.text);
  const includedCids = new Set();
  for (const [i, part] of parts.entries()) {
    const bytes = part.content?.byteLength;
    if (attachments.length > MAX_DIRECT_ATTACHMENTS || !Number.isSafeInteger(bytes)
      || used + base64WireSize(bytes) > MAX_ESTIMATED_WIRE_BYTES) continue;
    used += base64WireSize(bytes);
    const cid = body.html && inlineImage(part);
    const entry = attachment(part.content, safeFilename(part.filename, i + 1));
    if (cid && !includedCids.has(cid)) {
      Object.assign(entry, { disposition: "inline", type: part.mimeType, contentId: cid });
      includedCids.add(cid);
    }
    attachments.push(entry);
  }
  if (body.html && potentialCids.size !== includedCids.size) {
    try { body.html = wrapHtml(cleanHtml(parsed.html, includedCids)); } catch { /* Keep the already sanitized body. */ }
  }
  return { subject, ...body, attachments };
}
