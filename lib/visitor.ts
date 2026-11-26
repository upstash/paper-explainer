import "./server-only-guard";
import { randomUUID } from "node:crypto";

const PRIVATE = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:|unknown$)/i;
const COOKIE = "pe_vid";

export interface Visitor {
  /** Key the daily allowance and the rate limits are counted against. */
  key: string;
  /** Set when the visitor had to be identified by a new cookie; send it back with the response. */
  setCookie?: string;
}

/**
 * The client address as reported by infrastructure we trust, never by the client itself.
 *
 * - `TRUSTED_IP_HEADER` names the header to use when the app sits behind another proxy
 *   (for example `cf-connecting-ip` behind Cloudflare, and only if the origin cannot be reached directly).
 * - On Vercel, `x-vercel-forwarded-for` and `x-real-ip` are set by the platform and cannot be forged.
 * - Elsewhere, only the last hop of `x-forwarded-for` is used: that is the entry the nearest proxy
 *   appended. Earlier entries are whatever the client sent.
 */
function clientIp(headers: Headers): string | undefined {
  const first = (name: string) => headers.get(name)?.split(",")[0];
  const last = (name: string) => headers.get(name)?.split(",").at(-1);
  const custom = process.env.TRUSTED_IP_HEADER;
  const candidates = custom
    ? [first(custom)]
    : process.env.VERCEL
      ? [first("x-vercel-forwarded-for"), first("x-real-ip")]
      : [last("x-forwarded-for")];
  return candidates.map((value) => value?.trim().replace(/^::ffff:/, "")).find((value) => value && !PRIVATE.test(value));
}

/**
 * Identify a visitor by public IP. Some proxies (the Upstash Box preview URL is one) replace the
 * client address with an internal one; there the only thing left to key on is a browser cookie,
 * which is easy to clear, so the global hourly cap is what really protects the budget.
 */
export function identify(req: Request): Visitor {
  const ip = clientIp(req.headers);
  if (ip) return { key: `ip:${ip}` };

  const existing = req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{16,64})`))?.[1];
  if (existing) return { key: `c:${existing}` };
  const id = randomUUID();
  return { key: `c:${id}`, setCookie: `${COOKIE}=${id}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax` };
}
