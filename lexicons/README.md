# bspoke lexicons

Source of truth for bspoke's atproto schemas, plus the generated TypeScript
(`@bspoke/lexicons`, for the app) and Go (`github.com/adhurjaty/bspoke/lexicons/bspoke`,
for the backend).

| NSID | Written by | Key |
|---|---|---|
| `social.bspoke.group` | (space type) | any |
| `social.bspoke.group.profile` | group account | `self` |
| `social.bspoke.group.member` | group account | member DID |
| `social.bspoke.group.subgroup` | group account | tid |
| `social.bspoke.group.topic` | group account | topic slug |
| `social.bspoke.group.role` | group account | tid |
| `social.bspoke.group.appInstall` | group account | tid |
| `social.bspoke.chat.message` | members | tid |
| `social.bspoke.chat.reaction` | members | tid |
| `social.bspoke.viewer` | its author, in their own repo (not a space) | tid; publishing again overwrites it, each CID a version |

Backend API (XRPC on `did:web:api.bspoke.social#bspoke_api`, service auth):

| NSID | Type |
|---|---|
| `social.bspoke.group.createGroup` | procedure; retry-safe with `clientKey` |
| `social.bspoke.group.getGroups` | query |
| `social.bspoke.group.getInviteLink` | query; owner only, creates the link on first use |
| `social.bspoke.group.resetInviteLink` | procedure; owner only |
| `social.bspoke.group.joinGroup` | procedure; joins with an invite code (no-op if already a member) |
| `social.bspoke.group.getMembers` | query; members only |
| `social.bspoke.group.leaveGroup` | procedure; not the owner |
| `social.bspoke.group.removeMember` | procedure; owner only |
| `social.bspoke.group.getInvitePreview` | query; **public** (no service auth), rate-limited per IP; the group's name for an invite code |
| `social.bspoke.group.createTopic` | procedure; members; pins a topic (group account writes `group.topic`) |
| `social.bspoke.group.createSubgroup` | procedure; members of a top-level group; retry-safe with `clientKey`; members limited to the parent's |
| `social.bspoke.group.updateGroup` | procedure; owner only; rewrites the name and description (profile record, and a listed subgroup's entry in its parent) |
| `social.bspoke.group.defs` | shared `groupView` (with `topics`, `subgroups`, `memberCount`), `topicView`, `inviteLink`, `memberView` |
| `social.bspoke.chat.getMessages` | query; members only; newest first, by topic or all, cursor paging |
| `social.bspoke.chat.getImage` | query; members of the group and moderators; a message's image bytes, not for deleted or taken-down messages |
| `social.bspoke.chat.defs` | shared `messageView` (with `reactions`, `images` and `record`, the record as written), `imageView`, `reactionView`, `authorView` |
| `social.bspoke.feed.getHome` | query; your groups' and subgroups' messages, newest first, cursor paging (skeleton + hydration, like an atproto feed) |
| `social.bspoke.feed.defs` | shared `feedItem`, `groupRef`, `parentRef`, `skeletonMessage` |
| `social.bspoke.actor.getViewerChoices` | query; the caller's viewer choice for each channel where they made one (M11-D1); private |
| `social.bspoke.actor.putViewerChoice` | procedure; sets or clears (no `viewer`) the caller's viewer for one channel: a built-in ID or an installed viewer's at-uri; at most 1,000 kept |
| `social.bspoke.actor.getInstalledViewers` | query; the caller's installed viewers at their pinned versions (M12-D3); private |
| `social.bspoke.actor.installViewer` | procedure; installs one version, or moves an installed viewer to another (an update); at most 100 |
| `social.bspoke.actor.uninstallViewer` | procedure; uninstalls and clears the choices that named it |
| `social.bspoke.actor.defs` | shared `viewerChoice`, `installedViewer` |
| `social.bspoke.viewers.getViewer` | query; a viewer's manifest, newest or one version; bspoke keeps a copy of every version it serves (M12-D2) |
| `social.bspoke.viewers.getViewerHtml` | query; one version's HTML from bspoke's copy; not for taken-down viewers |
| `social.bspoke.viewers.defs` | shared `viewerView` (with `takenDown` and `latestCid`), `authorView` |
| `social.bspoke.moderation.reportViewer` | procedure; reports a viewer version to bspoke, not a group owner (M12-D7) |

The space type's `collections` (what a bare `space:social.bspoke.group` OAuth
grant expands to) lists only the member collections. `group.*` records are
written by the group's account through the backend; apps that show them ask
for read access to those collections explicitly.

## Layout

- `schemas/`: our lexicon JSON, one file per NSID. Edit these.
- `lexicons.json`: manifest for `@atproto/lex`. Our NSIDs resolve from
  `schemas/` (local `directory` resolver); external ones
  (`com.atproto.repo.strongRef`, `app.bsky.richtext.facet`) are pinned by CID.
- `.lex/` (gitignored): what `lex install` manages, our schemas symlinked in
  plus the downloaded externals. Both generators read from here. **Never put
  schemas in `.lex/`: `lex install` deletes files not in the manifest.**
- `src/` (gitignored): generated TypeScript, rebuilt on `npm install`.
- `bspoke/`: generated Go (committed, as Go code generation usually is).

## Workflow

This package is an npm workspace of the repo root, so run `npm install` at
the root; it installs `.lex/` and generates `src/`. Then, in `lexicons/`:

```sh
# after editing schemas/ (add new NSIDs to lexicons.json "lexicons" too):
npm run lex:install && npm run build && ./gen.sh
npm run check && go test ./...
npm run publish-lexicons     # dry run; add -- --apply to publish
```

`gen.sh` runs indigo's `lexgen` (pinned as a Go tool in `go.mod`), then
bootstraps `cbor-gen`: `internal/cborstub` writes placeholder CBOR methods and
the type list, and `internal/cborgen` replaces them with real encoders.

Publishing writes `com.atproto.lexicon.schema` records to
`lexicons.bspoke.social` (`did:plc:u6c3rhoqg4ggaintjgbuahc7`). Each NSID
authority needs a DNS TXT record `_lexicon.<authority>` = `did=<that DID>`;
the script checks them.

## Known gap

indigo's lexicon validator (at the pinned version) accepts only `at://` URIs
for the `at-uri` format, while the PDS and the TypeScript validator also
accept the `at:space/...` URIs space records use. Records with `strongRef`s to
space records (messages with replies or embeds, reactions) therefore fail
`lexicon.ValidateRecord` in Go; the generated Go types themselves are fine.
`roundtrip_test.go` tracks this and fails once indigo catches up.
