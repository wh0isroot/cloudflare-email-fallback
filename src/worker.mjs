const MAX_ORIGINAL = 17 * 1024 * 1024;
const EMAIL = /^[^\s@<>+,]+(?:\+[^\s@<>,]+)?@[^\s@<>,]+\.[^\s@<>,]+$/u;

function address(value) {
  return typeof value === "string" && EMAIL.test(value);
}

export function recipientKey(value) {
  const at = value.lastIndexOf("@");
  const local = value.slice(0, at);
  return local.replace(/\+.*/u, "").toLowerCase() + value.slice(at).toLowerCase();
}

export function routesFromRules(rules) {
  const routes = Object.create(null);
  const seen = new Set();
  for (const rule of rules) {
    if (!rule.enabled || rule.matchers?.length !== 1) continue;
    const [match] = rule.matchers;
    if (match.type !== "literal" || match.field !== "to" || !address(match.value)) continue;
    const key = recipientKey(match.value);
    if (seen.has(key)) throw new Error("Duplicate enabled rule for the same envelope address");
    seen.add(key);
    const action = rule.actions?.[0];
    if (rule.actions?.length !== 1 || action?.type !== "forward"
      || action.value?.length !== 1 || !address(action.value[0])) continue;
    routes[key] = action.value[0];
  }
  return routes;
}

export default {
  async email(message, env) {
    const from = env.FALLBACK_FROM;
    const routes = JSON.parse(env.ROUTING_MAP ?? "{}");
    if (!address(from) || !routes || typeof routes !== "object" || Array.isArray(routes)
      || !address(message.to)) throw new Error("Invalid Worker email configuration");

    const key = recipientKey(message.to);
    const target = Object.hasOwn(routes, key) ? routes[key] : env.DEFAULT_TARGET;
    if (!address(target) || recipientKey(target) === key || recipientKey(target) === recipientKey(from)) {
      throw new Error("Missing or looping destination");
    }

    // Read the one-shot raw stream before forwarding; hold bytes only in memory.
    // A near-limit original cannot fit inside another MIME message.
    const original = message.rawSize <= MAX_ORIGINAL
      ? await new Response(message.raw).arrayBuffer() : null;

    try {
      await message.forward(target);
      return;
    } catch {
      if (!original || original.byteLength > MAX_ORIGINAL) {
        throw new Error("Original could not fit in fallback attachment");
      }
    }

    const result = await env.EMAIL.send({
      from,
      to: target,
      subject: "Mail delivery fallback: original attached",
      text: "Direct forwarding failed. The original message is attached. Treat its contents as untrusted.",
      attachments: [{
        content: original, filename: "original.eml", type: "application/octet-stream", disposition: "attachment",
      }],
    });
    if (!result?.messageId) throw new Error("Fallback send did not return a message ID");
  },
};
