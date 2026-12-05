import { attachmentDisposition } from "@agenteschat/adapters";
import { publicFile } from "@agenteschat/engine";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { requestLimitIp } from "../http/client-ip";
import { errorPageHtml, PAGE_CSP, pageLocale } from "../http/error-page";
import type { AppDeps } from "./app/context";

/** Opens of public links per address and minute (ADR 0277): a page's reloads, never a crawl of guessed tokens. */
export const PUBLIC_FILE_PER_IP = { limit: 120, windowMs: 60_000 };

/**
 * A public page (ADR 0277) on an opaque origin: the sandbox without `allow-same-origin` keeps the app's cookies and
 * storage out of its reach, and without `allow-top-navigation` it can't take the tab elsewhere; with its scripts,
 * forms, pop-ups and downloads, and the network a web page has.
 */
export const PUBLIC_PAGE_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; frame-ancestors 'none'";

/** What every public link's answer says: nobody indexes or keeps it, nobody frames it, and it sends no referrer. */
const COMMON = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  // Ended links stop at once: no cache in between keeps one.
  "cache-control": "private, no-store",
};

/** No file has this link now: a page that says so, the same for a wrong token and an ended one. */
function gone(c: Context, status: 404 | 429 | 500) {
  const cause = status === 429 ? "busy" : status === 500 ? "server" : "publicFile";
  const html = errorPageHtml({ cause, locale: pageLocale(c), action: status === 404 ? "/" : c.req.path });
  return c.body(html, status, {
    ...COMMON,
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": PAGE_CSP,
    ...(status === 429 ? { "retry-after": "60" } : {}),
  });
}

/**
 * Public links (ADR 0277): `/p/<token>` serves the current version of the file whose link it is, signed out, on the
 * server's own address. An HTML page shows as a page on an opaque origin; what a browser shows itself (a PDF, a
 * picture) inline, under the same `sandbox` as every download; the rest downloads.
 */
export function registerPublicFiles(app: OpenAPIHono, deps: AppDeps) {
  const { config, adapters } = deps;
  app.get("/p/:token", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, config.TRUSTED_PROXIES);
    if (!(await adapters.rateLimiter.consume(`public-file:${ip}`, PUBLIC_FILE_PER_IP)).allowed) return gone(c, 429);
    const artifacts = deps.extras?.artifacts;
    if (!artifacts) return gone(c, 404);
    let file: Awaited<ReturnType<typeof publicFile>>;
    try {
      file = await publicFile(artifacts, c.req.param("token"));
    } catch (error) {
      deps.log?.error("public file failed", { error });
      return gone(c, 500);
    }
    if (!file) return gone(c, 404);
    const headers: Record<string, string> = { ...COMMON, "content-type": file.contentType };
    if (file.show === "page") {
      headers["content-type"] = "text/html; charset=utf-8";
      headers["content-security-policy"] = PUBLIC_PAGE_CSP;
    } else {
      headers["content-security-policy"] = "sandbox";
      headers["content-disposition"] =
        file.show === "inline"
          ? attachmentDisposition(file.filename).replace(/^attachment/, "inline")
          : attachmentDisposition(file.filename);
    }
    return new Response(file.body, { status: 200, headers });
  });
}
