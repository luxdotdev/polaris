---
status: proposed (ENG-1841)
amends: ADR 0053
---

# Favicons come from the sites themselves

## Context

The sources pill shows the favicons of the sites an agent read. The renderer's CSP allows only
`self`, `data:` and `blob:` images, so the main process has to fetch them. The hostnames come from
agents' output, which a web page can steer, and the fetch runs on the user's computer, inside
their network.

## Decision

**The Desktop App contacts the sites an agent used.** When a pill or a row is on screen, main asks
`https://<host>/favicon.ico` and, if that is no icon, the site's front page and at most two icons
its `<link rel="icon">` names. The site, and whoever hosts an icon it names or redirects to, sees a
request from this computer, which it may not have seen before when the agent runs on a remote Host.

**Never through a favicon service.** One would be quicker and draw more icons, but it would be
handed the list of sites the user's agents read. A site learns only that someone asked for its icon.

**What may be asked** (`main/favicons/address.ts`, `network.ts`):

- `https` on port 443, a public dotted name; no IP address, single label or local suffix
  (`.local`, `.internal`, …), no credentials.
- DNS is asked once a hop. If any answer isn't a public address, the site isn't asked: loopback,
  private, link-local, CGNAT, unique-local, and every IPv6 form that holds an IPv4 address. The
  socket is given exactly the addresses that were checked, so DNS can't switch them afterwards.
- At most three redirects, each checked, resolved and pinned the same way.
- No cookies, credentials or referrer, and the User-Agent `Mozilla/5.0`. Ten seconds for all of a
  site, 256 KB for an icon and 64 KB of a page, counted while streaming. Four sites at once.

**This leaves Chromium's stack** (amending ADR 0053, as Markdown previews do): `net.fetch` can't pin
an address, and would share a session. Node's `https` with no agent has no cookie jar or cache to
keep apart, which is stronger than a fresh partition. When the system sends a site through a proxy,
Polaris doesn't ask it: the proxy would do its own DNS, and going around it would show the site an
address the user meant to hide.

**The renderer never sees a site's bytes.** PNG, JPEG and ICO are recognised by their signature and
measured before decoding (ADR 0058), then drawn into a new PNG of at most 32px. Electron can't
decode ICO, so `ico.ts` reads it. SVG, GIF, WebP and AVIF are refused.

**The cache** (`<userData>/cache/favicons.json`) holds at most 400 sites and 1.5 MB, least recently
used out first. An icon holds for 30 days and "no icon" for 7. A site that couldn't be reached is
left alone for 10 minutes, in memory only, so being offline isn't remembered as having no icon.
Rows for one site share its request. `favicons.tear.ts` holds the model.

**Scripted and hidden runs ask nothing.** `POLARIS_DESKTOP_FAVICON_SITES` gives them one server on
this machine that stands in for every site; it is read in no other run.

## Consequences

- Behind a proxy, on a network with DNS64 only, or behind TLS inspection whose certificate Node
  doesn't trust, icons are missing and the neutral mark stays.
- Sites with only an SVG icon keep the neutral mark.
- The names of sites agents read are on disk in the cache, beside the Host snapshots that already
  hold the conversations' titles.
- There is no setting to turn this off yet. The Web App has no main process, so its pill keeps the
  neutral marks; a page can't check addresses or read another site's icon.
