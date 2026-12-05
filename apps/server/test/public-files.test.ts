import { afterEach, beforeEach, expect, test } from "bun:test";
import { PUBLIC_PAGE_CSP } from "../src/routes/public-files";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** ADR 0277: `/p/<token>` serves a file's public link signed out, a page on an opaque origin. */

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer();
});
afterEach(() => t.close());

const PAGE = "<!doctype html><html><head><title>Convite</title></head><body><h1>Culto</h1></body></html>";

test("a page opens signed out, sandboxed, with its own network; turned off, the link says so", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const created = (await (
    await api("/artifacts", { json: { title: "Convite", content: { kind: "html", html: PAGE } } })
  ).json()) as { id: string; publicLink: unknown; canPublish: boolean };
  expect(created.publicLink).toBeNull();

  const on = await api(`/artifacts/${created.id}/public-link`, { method: "PUT", json: { on: true } });
  expect(on.status).toBe(200);
  const file = (await on.json()) as { publicLink: { token: string } | null; canPublish: boolean };
  expect(file.canPublish).toBe(true);
  const token = file.publicLink?.token ?? "";
  expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);

  // No cookie: anyone with the link.
  const page = await t.app.request(`/p/${token}`, { headers: { accept: "text/html", "sec-fetch-mode": "navigate" } });
  expect(page.status).toBe(200);
  expect(await page.text()).toBe(PAGE);
  expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
  // An opaque origin: no allow-same-origin (the app's cookies), no allow-top-navigation; no default-src, so its
  // network is a web page's.
  const csp = page.headers.get("content-security-policy") ?? "";
  expect(csp).toBe(PUBLIC_PAGE_CSP);
  expect(csp).toStartWith("sandbox allow-scripts");
  expect(csp).not.toContain("allow-same-origin");
  expect(csp).not.toContain("allow-top-navigation");
  expect(csp).not.toContain("default-src");
  expect(page.headers.get("x-frame-options")).toBe("DENY");
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("x-robots-tag")).toContain("noindex");
  expect(page.headers.get("cache-control")).toBe("private, no-store");

  // A token nobody has: the same page as an ended link.
  const unknown = await t.app.request(`/p/${"A".repeat(32)}`, { headers: { accept: "text/html" } });
  expect(unknown.status).toBe(404);
  expect(await unknown.text()).toContain("This page isn&#39;t public anymore");

  // The workspace turns public links off: the link ends at once.
  const off = await owner(`/api/app/organizations/${orgId}/settings`, {
    method: "PATCH",
    json: { publicLinks: false },
  });
  expect(off.status).toBe(200);
  expect(((await off.json()) as { publicLinks: boolean }).publicLinks).toBe(false);
  expect((await t.app.request(`/p/${token}`)).status).toBe(404);
  const refused = await api(`/artifacts/${created.id}/public-link`, { method: "PUT", json: { on: true } });
  expect(refused.status).toBe(403);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("artifact.public_links_off");
});

test("a table opens as its PDF inline, under the downloads' sandbox", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const { id } = (await (
    await api("/artifacts", { json: { title: "Custos", content: { kind: "table", columns: ["A"], rows: [["1"]] } } })
  ).json()) as { id: string };
  const { publicLink } = (await (
    await api(`/artifacts/${id}/public-link`, { method: "PUT", json: { on: true } })
  ).json()) as { publicLink: { token: string } };
  const pdf = await t.app.request(`/p/${publicLink.token}`);
  expect(pdf.status).toBe(200);
  expect(pdf.headers.get("content-type")).toBe("application/pdf");
  expect(pdf.headers.get("content-disposition")).toStartWith("inline;");
  expect(pdf.headers.get("content-security-policy")).toBe("sandbox");
  expect(new TextDecoder().decode((await pdf.arrayBuffer()).slice(0, 5))).toBe("%PDF-");
});
