// M10 T2's poll viewer, on API v0: lists the channel's polls, tallies votes by
// the counting rules, votes, asks through the composer's ＋ menu, shares a new
// poll into the chat, and closes polls. Type-checked only; not shipped.
// `com.example.poll` stands in for a third party's real NSID.

import type { Bspoke, Init, RecordView } from '../src/index.ts';

declare const bspoke: Bspoke;

const POLL = 'com.example.poll.poll';
const VOTE = 'com.example.poll.vote';

interface Poll {
  question: string;
  options: string[];
  multiple?: boolean;
  closesAt?: string;
  closedAt?: string;
  topic?: string;
  createdAt: string;
}
interface Vote {
  subject: { uri: string; cid: string };
  choices: number[];
  createdAt: string;
}

let init: Init;
const polls = new Map<string, RecordView<Poll>>();
const votes = new Map<string, Map<string, RecordView<Vote>>>(); // poll URI → vote URI → vote

/** The lexicon's counting rules: each member's newest vote, accepted before closing, in range. */
function tally(poll: RecordView<Poll>) {
  const closes = [poll.value.closedAt, poll.value.closesAt].filter(Boolean).sort()[0];
  const newest = new Map<string, RecordView<Vote>>();
  for (const v of votes.get(poll.uri)?.values() ?? []) {
    if (closes && v.indexedAt > closes) continue; // indexedAt, never createdAt
    const prev = newest.get(v.author.did);
    if (!prev || v.indexedAt > prev.indexedAt) newest.set(v.author.did, v);
  }
  const counts = poll.value.options.map(() => 0);
  let mine: RecordView<Vote> | undefined;
  for (const v of newest.values()) {
    const choices = poll.value.multiple ? v.value.choices : v.value.choices.slice(0, 1);
    for (const c of choices) if (c >= 0 && c < counts.length) counts[c]++;
    if (v.author.did === init.me.did) mine = v;
  }
  return { counts, mine, closed: !!closes && new Date().toISOString() > closes };
}

async function loadVotes(pollUris: string[]) {
  for (let i = 0; i < pollUris.length; i += 25) {
    let cursor: string | undefined;
    do {
      const page = await bspoke.records.list<Vote>({ collection: VOTE, subject: pollUris.slice(i, i + 25), limit: 100, cursor });
      for (const v of page.records) addVote(v);
      cursor = page.cursor;
    } while (cursor);
  }
}

function addVote(v: RecordView<Vote>) {
  const m = votes.get(v.value.subject.uri) ?? new Map();
  m.set(v.uri, v);
  votes.set(v.value.subject.uri, m);
}

async function vote(poll: RecordView<Poll>, choice: number) {
  const { mine } = tally(poll);
  const value: Vote = { subject: { uri: poll.uri, cid: poll.cid }, choices: [choice], createdAt: new Date().toISOString() };
  if (mine) await bspoke.records.update(mine.uri, value);
  else await bspoke.records.create(VOTE, value);
}

async function ask(question: string, options: string[]) {
  const value: Poll = { question, options, topic: init.context.topic, createdAt: new Date().toISOString() };
  const { uri, cid } = await bspoke.records.create(POLL, value);
  // Share it into the chat at once (even offline): the host puts a card in the draft; the user presses Send.
  await bspoke.composer.attachRecord({ uri, cid }, '📊 ' + question);
}

async function close(poll: RecordView<Poll>) {
  await bspoke.records.update(poll.uri, { ...poll.value, closedAt: new Date().toISOString() });
}

function render() {
  // Drawing is left out: bars from tally(), a tap calls vote(), long-press calls bspoke.menu.open(uri),
  // the asker sees Close, which calls close().
  void vote;
  void close;
}

bspoke.on('record', (e) => {
  if (e.op === 'delete') {
    polls.delete(e.uri);
    for (const m of votes.values()) m.delete(e.uri);
  } else if (e.record.collection === POLL) {
    polls.set(e.record.uri, e.record as RecordView<Poll>);
  } else if (e.record.collection === VOTE) {
    addVote(e.record as RecordView<Vote>);
  }
  render();
});
bspoke.on('composer.menu', ({ id }) => {
  if (id === 'poll') openForm();
});
bspoke.on('focus', ({ uri }) => scrollTo(uri));

function openForm() {
  // A plain HTML form; its Send calls ask(question, options).
  void ask;
}
function scrollTo(uri: string) {
  void uri;
}

async function start() {
  init = await bspoke.ready();
  await bspoke.composer.addMenuItem({ id: 'poll', label: 'Poll' });
  const page = await bspoke.records.list<Poll>({ collection: POLL });
  for (const p of page.records) polls.set(p.uri, p);
  await loadVotes([...polls.keys()]);
  render();
  if (init.context.focus) scrollTo(init.context.focus);
}

void start();
