# Making a bspoke viewer

A viewer is a single HTML file that draws a bspoke channel: how messages, photos and reactions look. bspoke shows it inside the app. The composer, menus and full-screen photos stay bspoke's own. Anyone can make one, try it on their own phone, publish it, and share a link so friends can install it.

## Start from the default viewer

[`default/index.html`](default/index.html) is the viewer bspoke shows when you haven't chosen another. It's a normal viewer, built only on the public API, so it works as a template:

1. Copy `default/index.html` into your own GitHub repository (or a gist), and change its `<title>`. That's the name bspoke shows.
2. Change what you like. [`examples/sunset.html`](examples/sunset.html) is the default with warm message bubbles, which shows how small a change can be. [`newest-first/index.html`](newest-first/index.html) turns the list upside down.
3. The API is in [`../viewer-api/README.md`](../viewer-api/README.md): `await bspoke.ready()`, then `bspoke.records.list` for the channel's messages, the `record` and `reactions` events as they change, `bspoke.reactions.add`, `bspoke.menu.open`, `bspoke.links.open` and so on. [`../viewer-api/src/protocol.ts`](../viewer-api/src/protocol.ts) lists every request and event with its types.

## Try it on your phone

In a channel, tap **View**, then **Try a viewer from a link…**, and paste the link to your file: a GitHub file page, a raw file, a gist, or any HTTPS address that serves the HTML. The channel shows your viewer on this phone only, with a bar on top:

- **Reload** fetches the file again after you push a change (give GitHub a few seconds).
- **Publish** puts it in your account (below).
- **Stop** goes back to the viewer you had.

If your viewer stops responding or crashes, bspoke falls back to the default and keeps the bar, so you can fix it and reload.

## Publish and share it

**Publish** in the bar uploads the file to your bspoke account as a viewer record (`social.bspoke.viewer`), with a name, an optional description and the link it came from. You agree to the [viewer developer terms](https://bspoke.social/viewer-terms) the first time. bspoke then gives you a link, `https://bspoke.social/v/<you>/<viewer>`, to share in a chat or anywhere else. Anyone who opens it sees what the viewer can do and can install it, then choose it for any channel.

To publish a new version, try it from its link again and tap **Publish**: the link stays the same. People who installed it keep the version they have until they tap **Update** (on the Viewers screen, under You).

## Limits (viewer API v0)

- **One file, at most 1 MB.** Put CSS, JavaScript, fonts and images inside it (`data:` URLs are fine).
- **No network.** A viewer can't load anything from the internet, or send anything to it. Everything comes through `window.bspoke`.
- **Chat only.** Viewers draw chat channels (`social.bspoke.chat.message` and `social.bspoke.chat.reaction`). They read the channel's messages and send messages or reactions as the person using them, only in channels where that person chose them.
- **No frames, windows, or navigation.** Links open through `bspoke.links.open`.
- **Follow the person's settings:** the theme colours and text size in `Init.theme` (and the `theme` event), and Reduce Motion.
- **Keep it accessible:** the default viewer makes each message one screen-reader item with a label, and scrolls the page itself (not an element in it), which Android's TalkBack needs. Keep both if you can.

People can report a viewer, and bspoke can take one down for everyone; see the [viewer developer terms](https://bspoke.social/viewer-terms).
