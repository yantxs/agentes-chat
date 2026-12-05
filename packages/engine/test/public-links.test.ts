import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  type AgentRun,
  addChannelMember,
  createArtifact,
  createArtifactToolSource,
  deleteArtifact,
  ForbiddenError,
  getArtifact,
  NotFoundError,
  openDm,
  postPersonMessage,
  publicFile,
  setFileSharing,
  setPublicLink,
  type ToolContext,
  updateOrgSettings,
  withPersonFacts,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * ADR 0277: a file's public link. Who may change who sees a file turns it on; anyone with `/p/<token>` opens the
 * current version signed out; off, a workspace's switch, the trash or a suspended workspace end it. An agent asks the
 * person behind its run first.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const person = (userId: string) => ({ type: "person" as const, userId });
const PAGE =
  '<!doctype html><html><head><script src="https://cdn.example.com/x.js"></script></head><body>Oi</body></html>';

/** Bia's DM with the agent holds a page; Caio is another member, the owner an administrator. */
async function world() {
  f = await setup();
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const caio = await addMember(f.db, f.org.id, "member", "caio");
  const dm = await openDm(f.db, bia.id, f.org.id, { agentId: f.agent.id });
  const page = await createArtifact(f.artifactDeps, person(bia.id), f.org.id, {
    title: "Proposta",
    channelId: dm.id,
    content: { kind: "html", html: PAGE },
  });
  return { bia, caio, dm, page };
}

const rejects = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error & { code?: string },
  );

describe("turning a public link on and off", () => {
  test("who edits it where it lives turns it on; anyone with the link opens the page as it is", async () => {
    const { bia, page } = await world();
    expect(page.publicLink).toBeNull();
    const on = await setPublicLink(f.artifactDeps, bia.id, f.org.id, page.id, true);
    expect(on.publicLink?.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(on.publicLink?.by).toBe(bia.id);
    const served = await publicFile(f.artifactDeps, on.publicLink?.token ?? "");
    expect(served?.show).toBe("page");
    expect(served?.contentType).toBe("text/html; charset=utf-8");
    // The page as it was written, its outside script included: the network is the page's (ADR 0277 §3).
    expect(new TextDecoder().decode(served?.body)).toBe(PAGE);
    // On again keeps the same address.
    const again = await setPublicLink(f.artifactDeps, bia.id, f.org.id, page.id, true);
    expect(again.publicLink?.token).toBe(on.publicLink?.token);
    const audit = await f.db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.targetId, page.id)));
    expect(audit.map((a) => a.action).filter((a) => a.includes("public"))).toEqual(["artifact.public_link_created"]);
  });

  test("off ends the address; on again is a new one", async () => {
    const { bia, page } = await world();
    const first = (await setPublicLink(f.artifactDeps, bia.id, f.org.id, page.id, true)).publicLink?.token ?? "";
    const off = await setPublicLink(f.artifactDeps, bia.id, f.org.id, page.id, false);
    expect(off.publicLink).toBeNull();
    expect(await publicFile(f.artifactDeps, first)).toBeNull();
    const second = (await setPublicLink(f.artifactDeps, bia.id, f.org.id, page.id, true)).publicLink?.token ?? "";
    expect(second).not.toBe(first);
    expect(await publicFile(f.artifactDeps, first)).toBeNull();
    expect(await publicFile(f.artifactDeps, second)).not.toBeNull();
  });

  test("who doesn't read it can't find it; who only got it through Compartilhar can't publish it", async () => {
    const { bia, caio, page } = await world();
    expect(await rejects(setPublicLink(f.artifactDeps, caio.id, f.org.id, page.id, true))).toBeInstanceOf(
      NotFoundError,
    );
    await setFileSharing(f.artifactDeps, bia.id, f.org.id, page.id, { mode: "people", userIds: [caio.id] });
    const refused = await rejects(setPublicLink(f.artifactDeps, caio.id, f.org.id, page.id, true));
    expect(refused).toBeInstanceOf(ForbiddenError);
    expect(refused?.code).toBe("artifact.public_link_forbidden");
    const read = await getArtifact(f.artifactDeps, person(caio.id), f.org.id, page.id);
    const [caioFacts] = await withPersonFacts(f.db, caio.id, f.org.id, [read]);
    const [biaFacts] = await withPersonFacts(f.db, bia.id, f.org.id, [read]);
    expect(caioFacts?.canPublish).toBe(false);
    expect(biaFacts?.canPublish).toBe(true);
  });

  test("a public channel's file has a link too, from whoever edits it there", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const page = await createArtifact(f.artifactDeps, person(f.owner.id), f.org.id, {
      title: "Mural",
      channelId: f.general.id,
      content: { kind: "html", html: "<p>mural</p>" },
    });
    const on = await setPublicLink(f.artifactDeps, bia.id, f.org.id, page.id, true);
    expect(on.publicLink).not.toBeNull();
  });
});

describe("the workspace's switch", () => {
  test("off ends every link and refuses new ones; on again brings none back", async () => {
    const { bia, page } = await world();
    const token = (await setPublicLink(f.artifactDeps, bia.id, f.org.id, page.id, true)).publicLink?.token ?? "";
    // Only who configures the workspace turns it off.
    expect(await rejects(updateOrgSettings(f.db, bia.id, f.org.id, { publicLinks: false }))).toBeInstanceOf(
      ForbiddenError,
    );
    const settings = await updateOrgSettings(f.db, f.owner.id, f.org.id, { publicLinks: false });
    expect(settings.publicLinks).toBe(false);
    expect(await publicFile(f.artifactDeps, token)).toBeNull();
    const refused = await rejects(setPublicLink(f.artifactDeps, bia.id, f.org.id, page.id, true));
    expect(refused?.code).toBe("artifact.public_links_off");
    const ended = await f.db
      .select({ details: schema.auditLog.details })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "organization.public_links_ended")));
    expect(ended.map((a) => a.details)).toEqual([{ files: 1 }]);
    await updateOrgSettings(f.db, f.owner.id, f.org.id, { publicLinks: true });
    expect(await publicFile(f.artifactDeps, token)).toBeNull();
    expect((await getArtifact(f.artifactDeps, person(bia.id), f.org.id, page.id)).publicLink).toBeNull();
  });
});

describe("what a link serves", () => {
  test("a table opens as its PDF; a diagram downloads", async () => {
    const { bia, dm } = await world();
    const table = await createArtifact(f.artifactDeps, person(bia.id), f.org.id, {
      title: "Custos",
      channelId: dm.id,
      content: { kind: "table", columns: ["Item", "Valor"], rows: [["Som", "10"]] },
    });
    const diagram = await createArtifact(f.artifactDeps, person(bia.id), f.org.id, {
      title: "Fluxo",
      channelId: dm.id,
      content: { kind: "diagram", mermaid: "graph TD; A-->B" },
    });
    const pdf = await publicFile(
      f.artifactDeps,
      (await setPublicLink(f.artifactDeps, bia.id, f.org.id, table.id, true)).publicLink?.token ?? "",
    );
    expect(pdf?.show).toBe("inline");
    expect(pdf?.contentType).toBe("application/pdf");
    expect(new TextDecoder().decode(pdf?.body.slice(0, 5))).toBe("%PDF-");
    const mmd = await publicFile(
      f.artifactDeps,
      (await setPublicLink(f.artifactDeps, bia.id, f.org.id, diagram.id, true)).publicLink?.token ?? "",
    );
    expect(mmd?.show).toBe("download");
    expect(mmd?.filename.endsWith(".mmd")).toBe(true);
  });

  test("nothing for a wrong token, a file in the trash, a suspended workspace or one being deleted", async () => {
    const { bia, page } = await world();
    const token = (await setPublicLink(f.artifactDeps, bia.id, f.org.id, page.id, true)).publicLink?.token ?? "";
    expect(await publicFile(f.artifactDeps, "not-a-token")).toBeNull();
    expect(await publicFile(f.artifactDeps, "A".repeat(32))).toBeNull();
    await f.db.update(schema.organizations).set({ standing: "suspended" }).where(eq(schema.organizations.id, f.org.id));
    expect(await publicFile(f.artifactDeps, token)).toBeNull();
    await f.db.update(schema.organizations).set({ standing: "active" }).where(eq(schema.organizations.id, f.org.id));
    await f.db
      .update(schema.organizations)
      .set({ deletionDueAt: new Date(Date.now() + 86_400_000) })
      .where(eq(schema.organizations.id, f.org.id));
    expect(await publicFile(f.artifactDeps, token)).toBeNull();
    await f.db.update(schema.organizations).set({ deletionDueAt: null }).where(eq(schema.organizations.id, f.org.id));
    expect(await publicFile(f.artifactDeps, token)).not.toBeNull();
    await deleteArtifact(f.artifactDeps, bia.id, f.org.id, page.id);
    expect(await publicFile(f.artifactDeps, token)).toBeNull();
  });
});

describe("publish_artifact", () => {
  const runOf = async (triggerMessageId: string): Promise<AgentRun> => {
    const [run] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(and(eq(schema.agentRuns.triggerMessageId, triggerMessageId), eq(schema.agentRuns.agentId, f.agent.id)));
    if (!run) throw new Error("no run");
    return run;
  };
  const ctxOf = (run: AgentRun) =>
    ({
      db: f.db,
      orgId: f.org.id,
      agentId: run.agentId,
      runId: run.id,
      channelId: run.channelId,
      threadRootId: run.threadRootId,
      triggerMessageId: run.triggerMessageId,
      toolUseId: "call-1",
    }) as ToolContext;
  const toolOf = async (publicUrl?: string) =>
    (await createArtifactToolSource(f.artifactDeps, { publicUrl }).tools({} as ToolContext)).find(
      (t) => t.name === "publish_artifact",
    );

  test("offered only where the server knows its address; it asks, except to take a link away", async () => {
    f = await setup();
    expect(await toolOf()).toBeUndefined();
    const tool = await toolOf("https://agentes.test/");
    expect(tool?.sensitive).toBe(true);
    expect(tool?.scope).toBe("drive:write");
    expect(tool?.asksNobody?.({ artifact_id: "x" })).toBe(false);
    expect(tool?.asksNobody?.({ artifact_id: "x", public: false })).toBe(true);
  });

  test("the person who asked approves it, and the link is given in their name", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const page = await createArtifact(f.artifactDeps, person(bia.id), f.org.id, {
      title: "Convite",
      channelId: f.general.id,
      content: { kind: "html", html: "<h1>Culto</h1>" },
    });
    const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, f.general.id, {
      body: "@dev publica o convite",
    });
    const ctx = ctxOf(await runOf(message.id));
    const tool = await toolOf("https://agentes.test/");
    if (!tool) throw new Error("no tool");
    const decides = await tool.approvers?.({ artifact_id: page.id }, ctx, bia.id);
    expect(decides?.ok && decides.approvers?.userIds).toEqual([bia.id]);
    const out = await tool.execute({ artifact_id: page.id }, ctx);
    expect(out.isError).toBeUndefined();
    const saved = await getArtifact(f.artifactDeps, person(bia.id), f.org.id, page.id);
    expect(saved.publicLink?.by).toBe(bia.id);
    expect(out.content).toContain(`https://agentes.test/p/${saved.publicLink?.token}`);
    // Nobody behind the call: nothing published.
    const nobody = { ...ctx, runId: "", triggerMessageId: "" } as ToolContext;
    expect((await tool.execute({ artifact_id: page.id, public: false }, nobody)).isError).toBe(true);
    expect((await tool.approvers?.({ artifact_id: page.id }, nobody, null))?.ok).toBe(false);
    const off = await tool.execute({ artifact_id: page.id, public: false }, ctx);
    expect(off.content).toContain("no public link now");
  });
});
