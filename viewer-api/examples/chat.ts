// M10 S1's throwaway chat viewer, rewritten on API v0 (T1's check). It draws
// the channel's messages newest at the bottom, pages back through history,
// takes live inserts, edits and deletes, draws pending sends from the host's
// composer, loads images through the host, and leaves menus, full screen,
// links and sending to the host. Type-checked only; not shipped.

import type { Bspoke, ChatImageEmbed, ChatMessage, Init, PendingSend, RecordView } from '../src/index.ts';

declare const bspoke: Bspoke;

const MESSAGE = 'social.bspoke.chat.message';
type Msg = RecordView<ChatMessage>;

const list = document.getElementById('list') as HTMLElement; // column-reverse: scrollTop 0 is the newest
const bubbles = new Map<string, HTMLElement>(); // by record URI
let init: Init;
let cursor: string | undefined;
let loading = false;
let reduceMotion = false;

function name(m: Msg) {
  return m.author.displayName ?? '@' + m.author.handle;
}

function images(m: Msg): ChatImageEmbed[] {
  return (m.value.embeds ?? []).filter((e): e is ChatImageEmbed => e.$type === 'social.bspoke.chat.message#imageEmbed');
}

function draw(m: Msg): HTMLElement {
  const b = document.createElement('div');
  b.className = 'bubble' + (m.author.did === init.me.did ? ' mine' : '');
  b.dataset.uri = m.uri;
  const who = document.createElement('div');
  who.className = 'who';
  who.textContent = `${name(m)} · ${new Date(m.indexedAt).toLocaleString()}${m.editedAt ? ' · edited' : ''}`;
  b.append(who);
  const imgs = images(m);
  imgs.forEach((e, i) => {
    const img = document.createElement('img');
    if (e.aspectRatio) img.style.aspectRatio = `${e.aspectRatio.width} / ${e.aspectRatio.height}`; // keeps its space while loading
    img.alt = e.alt ?? '';
    img.dataset.cid = e.image.ref.$link;
    img.onclick = () => void bspoke.images.open(imgs.map((x) => ({ uri: m.uri, cid: x.image.ref.$link, mimeType: x.image.mimeType })), i);
    seen.observe(img);
    b.append(img);
  });
  const text = document.createElement('div');
  text.textContent = m.value.text; // links: see the click handler below
  b.append(text);
  if (m.reactions?.length) {
    const row = document.createElement('div');
    row.className = 'reactions';
    for (const r of m.reactions) {
      const chip = document.createElement('button');
      chip.className = r.mine ? 'chip mine' : 'chip';
      chip.textContent = `${r.emoji} ${r.count}`;
      chip.onclick = () =>
        void (r.mine ? bspoke.reactions.remove(m.uri, r.emoji) : bspoke.reactions.add({ uri: m.uri, cid: m.cid }, r.emoji));
      row.append(chip);
    }
    b.append(row);
  }
  let press: ReturnType<typeof setTimeout> | undefined;
  b.onpointerdown = () => (press = setTimeout(() => void bspoke.menu.open(m.uri), 500));
  b.onpointerup = b.onpointercancel = () => clearTimeout(press);
  return b;
}

// Images: asked for as they near the screen; the host fetches and caches them.
const seen = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const img = e.target as HTMLImageElement;
      seen.unobserve(img);
      const uri = img.closest<HTMLElement>('.bubble')!.dataset.uri!;
      bspoke.blobs.get({ uri, cid: img.dataset.cid! }).then((url) => {
        img.src = url;
        if (reduceMotion) img.classList.add('still'); // the stylesheet swaps GIFs for a first-frame canvas
      });
    }
  },
  { rootMargin: '600px' },
);

function upsert(m: Msg) {
  const el = draw(m);
  const old = bubbles.get(m.uri);
  if (old) old.replaceWith(el);
  else list.prepend(el); // newest first in a column-reverse list
  bubbles.set(m.uri, el);
  pendingEls.get(m.uri)?.remove();
}

async function older() {
  if (loading || (cursor === undefined && bubbles.size > 0)) return;
  loading = true;
  const page = await bspoke.records.list<ChatMessage>({ collection: MESSAGE, cursor });
  for (const m of page.records) {
    const el = draw(m);
    list.append(el); // older ones go to the top
    bubbles.set(m.uri, el);
  }
  cursor = page.cursor;
  loading = false;
}

// Pending sends from the host's composer: drawn faded until the record arrives.
const pendingEls = new Map<string, HTMLElement>();
function pending(p: PendingSend) {
  if (p.collection !== MESSAGE || p.op !== 'create') return;
  const el = pendingEls.get(p.uri) ?? document.createElement('div');
  el.className = 'bubble mine pending ' + p.state;
  el.dataset.id = p.id;
  el.replaceChildren();
  for (const img of p.images ?? []) {
    const i = document.createElement('img');
    i.src = img.thumbnail;
    i.style.aspectRatio = `${img.width} / ${img.height}`;
    el.append(i);
  }
  const t = document.createElement('div');
  t.textContent = (p.value as ChatMessage | undefined)?.text ?? '';
  el.append(t);
  if (p.state === 'failed') {
    const retry = document.createElement('button');
    retry.textContent = 'Retry';
    retry.onclick = () => void bspoke.sends.retry(p.id);
    el.append(retry);
  }
  if (!pendingEls.has(p.uri)) list.prepend(el);
  pendingEls.set(p.uri, el);
}

function applyTheme(t: Init['theme']) {
  const s = document.documentElement.style;
  for (const [k, v] of Object.entries(t.colors)) s.setProperty('--' + k, v);
  s.fontSize = 16 * t.fontScale + 'px';
  document.documentElement.dataset.scheme = t.scheme;
}

// Links: the host asks before leaving the app.
list.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest('a');
  if (!a) return;
  e.preventDefault();
  void bspoke.links.open(a.href);
});

list.addEventListener('scroll', () => {
  if (list.scrollHeight + list.scrollTop - list.clientHeight < 800) void older(); // scrollTop is negative going up
});

bspoke.on('record', (e) => {
  if (e.op === 'delete') {
    bubbles.get(e.uri)?.remove();
    bubbles.delete(e.uri);
  } else if (e.record.collection === MESSAGE) {
    upsert(e.record as Msg);
  }
});
bspoke.on('reactions', ({ subject, reactions }) => {
  const el = bubbles.get(subject);
  if (!el) return;
  // A real viewer keeps its records; this one re-fetches the one record.
  void bspoke.records.get<ChatMessage>(subject).then((m) => upsert({ ...m, reactions }));
});
bspoke.on('send', pending);
bspoke.on('send.removed', ({ id }) => {
  for (const [uri, el] of pendingEls) if (el.dataset.id === id) (el.remove(), pendingEls.delete(uri));
});
bspoke.on('theme', applyTheme);
bspoke.on('reduceMotion', (r) => {
  reduceMotion = r.reduceMotion;
  document.documentElement.classList.toggle('reduce-motion', reduceMotion);
});
bspoke.on('layout', () => {
  if (list.scrollTop > -40) list.scrollTop = 0; // keep the newest in view when the keyboard comes up
});
bspoke.on('focus', ({ uri }) => bubbles.get(uri)?.scrollIntoView({ block: 'center' }));

async function start() {
  init = await bspoke.ready();
  applyTheme(init.theme);
  reduceMotion = init.reduceMotion;
  document.title = init.group.name;
  init.pending.forEach(pending);
  await older();
  if (init.context.focus) {
    // Page back until the focused record is drawn (a real viewer would cap this).
    while (!bubbles.has(init.context.focus) && cursor) await older();
    bubbles.get(init.context.focus)?.scrollIntoView({ block: 'center' });
  }
  const newest = list.querySelector<HTMLElement>('.bubble[data-uri]');
  if (newest) void bspoke.read.mark(newest.dataset.uri!);
}

void start();
