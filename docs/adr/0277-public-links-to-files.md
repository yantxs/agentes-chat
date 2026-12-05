# 0277. Public links to files

- Status: Proposed
- Date: 2026-12-05
- Amends: 0157 (who sees a file: a link past the workspace), 0019 (HTML is untrusted: where a public page runs)
- Code: engine `artifacts.ts` (`setPublicLink`, `setPublicLinkForAgent`, `publicFile`, `publicLinksOn`, `PublicLink`
  on `ArtifactView`, `canPublish` in `withPersonFacts`), `artifact-tools.ts` (`publish_artifact`), `management.ts`
  (`publicLinks`, links ended when it goes off), `tools/run-policy.ts`, `access.ts`, `tool-detail.ts`; server
  `routes/public-files.ts` (`GET /p/{token}`, `PUBLIC_PAGE_CSP`), `routes/app/artifacts.ts`
  (`PUT …/artifacts/{id}/public-link`), `routes/app/management.ts` (`publicLinks`), `http/error-page.ts`
  (`publicFile`); client `useSetPublicLink`, `errors.ts`, `activity.ts`, `approval-words.ts`; web
  `components/artifacts/ShareDialog.tsx` (`PublicLinkRow`), `pages/SettingsPage.tsx`; phone
  `features/files/ShareSheet.tsx` (`PublicLink`), `features/settings/GeneralScreen.tsx`; ui `AccessDialog` (`after`);
  migration `0398_public_file_links.sql`

## Context

Agents already make pages, documents and tables in the Drive (ADR 0019), and Compartilhar (ADR 0157, 0202) widens
who sees one, always inside the workspace. People ask an agent for a page to show someone outside it: a proposal for a
client, an invitation, a report for a board that has no account. Today they download the file and send it on, or copy
it somewhere else, and the next version doesn't follow. An agent can make the page but has no way to hand over a link
that opens it.

## Decision

### 1. A file's public link

A file of the Drive (`in_drive`) may have one public link: `/p/<token>` on the server's own address, the token 24
random bytes in base64url (`artifacts.public_token`, unique, with `public_since` and `public_by`). Anyone with it opens
the file's **current** version without signing in, so a new version shows at the same address. On again while on
keeps the address; off clears it, and a link turned on later is a new address, so an ended one never comes back.

**Who** turns it on or off is who may change who sees the file (`setFileSharing`'s rule): who reads it where it lives
and edits it, or for a file of the Drive itself its maker and administrators. Unlike Compartilhar, a public channel's
file may have one too: everyone in the workspace sees it already, but a link reaches past the workspace. Someone it was
only shared with doesn't pass it on (`artifact.public_link_forbidden`). The apps learn it from `canPublish`, beside
`canShare`. Each change is an audit row, `artifact.public_link_created` or `artifact.public_link_revoked`, with no
title.

### 2. What a link serves

`publicFile` answers for a token only while the file is out of the trash, the workspace allows public links (§4), is
not suspended and has no deletion pending. Every other case, a wrong token included, is the same 404 page ("This page
isn't public anymore"), so a token says nothing about a file that had it.

- An HTML page (or an uploaded `.html`) shows as a page (§3).
- A document and a table open as their PDF, inline. A picture, a PDF, a video, audio or plain text upload shows in the
  browser's own viewer, inline.
- The rest downloads in its own format (a spreadsheet's xlsx, a diagram's Mermaid, a diff's patch, other uploads).

Every answer carries `nosniff`, `x-frame-options: DENY`, `referrer-policy: no-referrer`, `x-robots-tag: noindex,
nofollow` and `cache-control: private, no-store`, so an ended link ends at once, even behind a cache. What isn't a page
gets the downloads' bare `sandbox`. Opens are limited per address (120 a minute) to keep a crawl of guessed tokens
slow; 24 random bytes already make guessing useless.

### 3. A public page runs on an opaque origin, with its network

Inside the app a page has no network (ADR 0019, amendment of 2026-11-01): it runs on a message's card with no click,
and an agent led astray could send out what it read. A public page is opened on purpose by someone with its link, and
what people publish (a page with a web font, a map, a form that posts to a service) needs the network. So it gets the
network a web page has: there is no `default-src`.

What keeps it from the app is the origin. It is served on the app's own host, but under
`Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads;
frame-ancestors 'none'`: without `allow-same-origin` its document has an opaque origin, so it reads none of the app's
cookies or storage, and its requests to the app's API go out as from another site (`Origin: null`). The session
cookie is `SameSite=Lax`, so those requests carry no session, the API sends no CORS headers for them to be read, and
every write needs an allowed `Origin` (`requestOriginAllowed`). Without `allow-top-navigation` it can't take the tab
to another address. The route is registered before the web app's pages, whose rewriting for a registered host never
touches it.

A separate origin for user content (another domain) would be cleaner still, and an operator who wants one can put the
route behind it later. It is not needed for the page to keep out of the app.

### 4. The workspace's switch

`organization_settings.public_links`, on by default: Configurações › Geral, "Links públicos de arquivos", for who
configures the workspace. Off ends every link in the same transaction as the change (one audit row,
`organization.public_links_ended`, with how many), refuses new ones (`artifact.public_links_off`), and the share
dialogs say why their switch can't be turned on. On again brings none back.

### 5. An agent publishes with a person's approval

`publish_artifact` (`drive:write`) gives a file the agent reaches a public link, or takes it away (`public: false`).
It is `sensitive`: the person behind the run approves it on a card ("Dar um link público a um arquivo"), and only they
decide it (`required`), since the link is given in their name and under their rule (§1): the agent must reach the
file, and the person must be allowed to publish it. Taking a link away asks nobody (`asksNobody`). A run nobody is
behind, a routine's for one, can't publish (the tool is in `ELSEWHERE`), and an agent that always asks adds no second
approval in front of it (`ASKS_ITSELF`). The confidential lock refuses it, as every tool it doesn't list. The result is
the link, for the agent to give.

The server offers it only where it knows its own address (`PUBLIC_URL`).

### 6. In the apps

Compartilhar gets a row under who has access: "Qualquer pessoa com o link", a switch that saves at once, apart from
Salvar. On, the link is copied and shown with its own Copiar link público. The phone's sheet has the same row and
button.

## Consequences

- A page an agent makes can leave the workspace, by a person's choice each time.
- A public page is served from the app's host: a page meant to deceive (a fake sign-in) would carry its address. The
  workspace's switch, the audit rows and the per-file switch are the answers here, and a separate origin (§3) is
  the next one if it is needed.
- The current version is what the link shows: there is no way yet to pin a link to one version.
