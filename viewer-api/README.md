# bspoke viewer API v0

A **viewer** is a web page that draws a group's channel (or any collection) inside the bspoke app. The **host** is the app around it: it loads the viewer in a sandboxed web view, fetches and writes records for it, and keeps the composer, the menus and full-screen images native. This folder is the contract between them, as approved in [M10-D1](../docs/M10.md):

- `src/types.ts`: the data shapes (records, members, the group, theme, pending sends).
- `src/protocol.ts`: every request with its params and result, every event, the errors and the envelopes on the wire.
- `src/client.ts`: `bspoke.js`, the client the host injects as `window.bspoke`.
- `examples/chat.ts`: M10 S1's chat viewer rewritten on the API. `examples/poll.ts`: M10 T2's poll viewer.

`npm run check` type-checks everything and runs the client's tests. Nothing in the app implements the host side yet; M11 does.

## Loading

1. The host wraps the viewer's HTML in its own document. The first element is a Content-Security-Policy that allows inline script and style, `data:` and `blob:` images and media, and the viewer's network allowlist; frames, objects, forms, `<base>` and manifests are blocked. The page has an opaque origin (no cookies, storage or service workers that outlive it).
2. Before any viewer script runs, the host injects its lockdown (no frames, no WebRTC, no `window.open`; see M10 S2) and then `bspoke.js`, which defines `window.bspoke`.
3. The viewer registers its event handlers, then calls `await bspoke.ready()`. That resolves with `Init`: the launch context, the user's DID, the group, the grant, the theme, Reduce Motion, the layout, read state, unfinished sends and whether the host is online. Events start after it resolves.

**What a viewer can't do:** make frames (`iframe`, `object`, `embed`, or HTML strings that would make one), use WebRTC, reach the network beyond its allowlist, navigate away (links go through `links.open`), open windows, or touch native features except through this API.

## The wire

The client hides this; it matters to the host and to anyone debugging.

- **Viewer to host:** a JSON string through `window.ReactNativeWebView.postMessage`: `{ bspoke: 0, kind: "request", id, method, params }`.
- **Host to viewer:** the host calls `window.__bspoke.receive(envelope)` with a parsed object: `{ bspoke: 0, kind: "response", id, ok: true, result }`, `{ …, ok: false, error: { error, message } }`, or `{ bspoke: 0, kind: "event", event, data, at }`.
- **The host checks the sender.** It accepts messages only while the web view shows the viewer's own document (the opaque page it loaded), and drops any that arrive from another URL. S2 found that a page the viewer navigates to gets the bridge object too.
- **Heartbeat:** about once a second the host sends `{ bspoke: 0, kind: "ping", n }`, and the client answers `{ bspoke: 0, kind: "pong", n }` itself. A viewer that stops answering for 3.5 s, or whose web content process ends, is replaced by the default viewer. Viewers never see these.
- Ids are the viewer's, increasing. Responses can arrive in any order. Envelopes with another `bspoke` version are ignored.

## Requests

Each resolves with its result or rejects with a `BspokeError` whose `error` is one of the names below.

| Method | What it does |
| --- | --- |
| `viewer.ready` | Starting state (`Init`). Call once, first. |
| `viewer.log` | A line in the host's dev log. |
| `records.list` | Records newest first by `indexedAt`, filtered by `collection` (one or more), `topic`, `subject` (up to 25) and `author`; `limit` up to 100, `cursor` for older pages. |
| `records.get` | One record by URI. |
| `records.create` | Queue a new record in the user's repo in this space. Resolves once it's checked and queued, with its final `uri` and `cid` and a `sendId`. |
| `records.update`, `records.delete` | The user's own records only. |
| `members.list`, `group.get` | Members (DID, handle, alias, avatar, owner) and the group (name, icon, topics). |
| `blobs.get` | A blob as a `data:` URL, by the record holding it and its CID. |
| `reactions.add`, `reactions.remove` | The user's reaction to any record. |
| `sends.retry`, `sends.discard` | A failed or queued send. |
| `composer.focus`, `composer.setDraft`, `composer.attachRecord`, `composer.setVisible`, `composer.addMenuItem`, `composer.removeMenuItem` | The host's composer (below). |
| `images.open` | Full screen in the host's viewer (swipe, pinch, save, share). |
| `menu.open` | The host's sheet for a record. |
| `read.mark` | The newest record the user has seen. |
| `links.open` | The host asks the user, then opens the link outside the app. |
| `viewers.open` | Open a record in the group's suggested viewer for its collection. |

## Events

`record` (create, update, delete in any granted collection), `reactions` (a record's full new reaction list), `send` and `send.removed` (pending sends), `theme`, `reduceMotion`, `layout`, `online`, `group`, `members`, `read`, `composer.menu` (the user tapped the viewer's ＋ entry), and `focus` (`viewers.open` targeted this viewer while open). Register with `bspoke.on(name, handler)`, which returns an unsubscribe function.

## Errors

`InvalidRequest`, `NotGranted`, `InvalidRecord` (doesn't match its lexicon, or the lexicon couldn't be resolved), `NotFound`, `NotOwner`, `NoViewer`, `RateLimited`, `Unsupported` (an older app), `InternalError`.

## Conventions

- **Records are served as written.** `value` is the record exactly as its author wrote it. The viewer knows the lexicon, or draws a fallback.
- **Trust `indexedAt`, not `createdAt`.** `indexedAt` is when the author's PDS accepted the record, from its key. A record's own `createdAt` is whatever the author's app put there. Order by `indexedAt` and apply deadlines by it.
- **Topics:** a record with a top-level `topic` field belongs to that topic's channel; one without belongs to the whole group. `records.list` defaults to the launch topic; pass `topic: null` for every topic.
- **Subjects:** a record pointing at another one does so with `subject: { uri, cid }` (a strong ref), as reactions and Bluesky's likes do. `records.list({ subject })` finds them.
- **No server-side counts.** Viewers tally, which is fine at group size.
- **Blocks and takedowns:** the host leaves out taken-down records and records by members the user blocked, in lists and events alike.
- **Reactions** are attached to every record view as a summary (emoji, count, reactors, `mine`) and updated by `reactions` events. Viewers don't read or write `social.bspoke.chat.reaction` records directly; they call `reactions.add` and `reactions.remove`, and the host queues them like any send.
- **Images:** viewers never hold a token. Ask for a blob as it nears the screen; the host fetches it with service auth and caches it by CID. Give each image its aspect ratio before it loads so the list doesn't jump. Under Reduce Motion, show a still first frame of a GIF.
- **Pending sends** (`Init.pending`, `send`, `send.removed`) cover the composer's messages and the viewer's own writes. Each has its final `uri`, so when the record arrives in a `record` event, drop the pending one with that `uri`. Images in a pending message come as small thumbnails.
- **Layout:** the viewer's area already ends above the composer and the keyboard. `layout` events say when they change, so the viewer can keep the newest record in view.

## The composer

The host owns the composer, a native bar at the bottom of the channel, on both platforms (M10 S3: Android's web view editor can't take keyboard GIFs). It takes text, photos from the picker, keyboard GIFs and pastes, prepares images, and sends `social.bspoke.chat.message` records through the send queue. Editing a message opens it in edit mode from the host's menu.

A viewer can:

- focus it, or replace the draft's text (`composer.setDraft`, for a reply or quote button);
- attach a record to the draft with suggested text (`composer.attachRecord`). The user sends a chat message that embeds the record. This is how a poll viewer shares a new poll into the chat;
- hide it, for a read-only viewer;
- add up to three entries to its ＋ menu (`composer.addMenuItem`). A tap sends `composer.menu` with the entry's id, and the viewer opens its own form.

A viewer can't read the draft before it's sent. It also can't write `social.bspoke.chat.message` records itself: a grant can't include that collection, so a viewer can't post as the user without them pressing Send.

## Versioning

`bspoke: 0` on every envelope. Additions (new methods, events, optional fields) keep the version; a host that lacks a method rejects it with `Unsupported`, so viewers can feature-test. Removing or changing anything bumps the version.

## Coverage of D1

Every item in M10-D1, and where it is:

| D1 | API |
| --- | --- |
| Transport, request/response with ids, events, `bspoke.js` | The wire; `createClient` |
| Host accepts only the viewer's own page | The wire: the host checks the sender |
| Record-shaped: `uri`, `cid`, `author`, `value`, `indexedAt`, several collections | `RecordView`; `records.list({ collection: [...] })` |
| Reactions as their own collection or attached counts (T1 picks) | Attached: `RecordView.reactions`, `reactions` event, `reactions.add`/`remove` |
| Records paged backwards, newest first | `records.list` with `cursor` |
| Live events for every granted collection | `record` event |
| Members, group, the user's DID, read state | `members.list`, `group.get`, `Init.me`, `Init.read`, `members`/`group`/`read` events |
| Theme and Reduce Motion, pushed again on change | `Init.theme`, `Init.reduceMotion`, `theme`/`reduceMotion` events |
| Filters: collection, topic, subject, author | `ListRecordsParams` |
| `indexedAt` is the accepted time | `RecordView.indexedAt` |
| Blocks and takedowns left out | Conventions |
| Launch context with `focus` | `Init.context`; `focus` event |
| Blobs through the host, cached by CID | `blobs.get` |
| Create, update, delete within the grant | `records.create`/`update`/`delete`; `Init.grant`; `NotGranted` |
| Composer: focus, draft text, attach a record, hide, ＋ menu entries | `composer.*`; `composer.menu` event |
| Full-screen images | `images.open` |
| React | `reactions.add`/`remove` |
| Mark read; open a link | `read.mark`; `links.open` |
| Open a record in its viewer | `viewers.open`; `NoViewer` |
| The host's menu for any record | `menu.open` |
| Pending sends with thumbnails and states | `PendingSend`; `send`/`send.removed` events; `sends.retry`/`discard` |
| Composer and keyboard heights | `Init.layout`; `layout` event |
| Errors as `{ error, message }` | `ApiError`; `BspokeError` |
| What viewers can't do | Loading |

## What the host still needs (M11 onwards)

- **Read state:** the backend keeps none yet. Until it does, `Init.read` is empty and `read.mark` does nothing.
- **Generic records:** the backend serves only chat messages today; `records.list` for other collections, with the four filters, needs the generic storage in D1.
- **Lexicon resolution** at run time, to check records in collections the app doesn't know.
- **CIDs before writing:** the host computes a record's CID locally (DAG-CBOR) so `records.create` can return it while queued.
