// Validates the generated schemas against realistic bspoke records, including
// at:space URIs and space refs as our PDS returns them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jsonToLex } from '@atproto/lex'
import { social } from '../src/index.ts'

const authority = 'did:plc:4l47hjzcimnaw32hda3bszem'
const member = 'did:plc:chnico7jc2ks2x5roas632ka'
const space = `at:space/${authority}/social.bspoke.group/s1-test`
const messageUri = `${space}/${member}/social.bspoke.chat.message/3n3x7xqjtpc2e`
const cid = 'bafyreidg56eo7zynf6ihz4xb627vwoqf5idnevkmwp7sxc4tijg6xngbu4'
const now = new Date().toISOString()

const { chat, group } = social.bspoke

test('chat message: minimal, with topic, reply and record embed', () => {
  chat.message.$parse({ $type: chat.message.$type, text: 'hi', createdAt: now })
  const full = chat.message.$parse({ $type: chat.message.$type, 
    text: 'see the itinerary',
    topic: 'trip-planning',
    reply: { root: { uri: messageUri, cid }, parent: { uri: messageUri, cid } },
    embeds: [{ $type: 'social.bspoke.chat.message#recordEmbed', record: { uri: messageUri, cid } }],
    createdAt: now,
  })
  assert.ok(chat.message.$matches(full), JSON.stringify(chat.message.$safeValidate(full)))
})

test('chat message: image embed with and without aspect ratio', () => {
  // As the PDS returns it in JSON; jsonToLex turns the $link into a CID.
  const image = jsonToLex({ $type: 'blob', ref: { $link: 'bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy' }, mimeType: 'image/gif', size: 516111 })
  const embed = (extra: object) => [{ $type: 'social.bspoke.chat.message#imageEmbed', image, alt: 'a party', ...extra }]
  const withRatio = { $type: chat.message.$type, text: '', embeds: embed({ aspectRatio: { width: 220, height: 124 } }), createdAt: now }
  assert.ok(chat.message.$matches(chat.message.$parse(withRatio)), JSON.stringify(chat.message.$safeValidate(withRatio)))
  assert.ok(chat.message.$matches(chat.message.$parse({ ...withRatio, embeds: embed({}) })))
  assert.equal(chat.message.$matches({ ...withRatio, embeds: embed({ aspectRatio: { width: 0, height: 124 } }) }), false)
  assert.equal(chat.message.$matches({ ...withRatio, embeds: embed({ aspectRatio: { width: 220 } }) }), false)
})

test('chat message: rejects bad topic slug and over-long text', () => {
  assert.equal(chat.message.$matches({ $type: chat.message.$type, text: 'x', topic: 'has spaces', createdAt: now }), false)
  assert.equal(chat.message.$matches({ $type: chat.message.$type, text: 'x'.repeat(20001), createdAt: now }), false)
  assert.equal(chat.message.$matches({ $type: chat.message.$type, text: 'no date' }), false)
})

test('message view with reactions', () => {
  const view = {
    uri: messageUri,
    author: { did: member, isMember: true },
    text: 'hi',
    topic: 'general',
    createdAt: now,
    sentAt: now,
    reactions: [
      { emoji: '🎉', count: 2, reactors: [{ did: member, rkey: '3n3x7xqjtpc2f' }, { did: authority, rkey: '3n3x7xqjtpc2g' }] },
      { emoji: '👍', count: 1, reactors: [{ did: member, rkey: '3n3x7xqjtpc2h' }] },
    ],
  }
  assert.ok(chat.defs.messageView.$matches(view), JSON.stringify(chat.defs.messageView.$safeValidate(view)))
  assert.ok(chat.defs.messageView.$matches({ ...view, reactions: undefined }))
  const bad = (r: object) => chat.defs.messageView.$matches({ ...view, reactions: [{ ...view.reactions[0], ...r }] })
  assert.equal(bad({ emoji: '🎉🎉' }), false)
  assert.equal(bad({ count: 0 }), false)
  assert.equal(bad({ reactors: [{ did: member }] }), false)
})

test('message view with images', () => {
  const image = { cid: 'bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy', mimeType: 'image/gif', alt: 'a party', aspectRatio: { width: 220, height: 124 } }
  const view = { uri: messageUri, author: { did: member, isMember: true }, text: '', topic: 'general', createdAt: now, sentAt: now, images: [image] }
  assert.ok(chat.defs.messageView.$matches(view), JSON.stringify(chat.defs.messageView.$safeValidate(view)))
  assert.ok(chat.defs.messageView.$matches({ ...view, images: [{ cid: image.cid, mimeType: 'image/jpeg' }] }))
  const bad = (i: object) => chat.defs.messageView.$matches({ ...view, images: [{ ...image, ...i }] })
  assert.equal(bad({ cid: 'not-a-cid' }), false)
  assert.equal(bad({ mimeType: undefined }), false)
  assert.equal(bad({ aspectRatio: { width: 0, height: 124 } }), false)
  assert.equal(chat.defs.messageView.$matches({ ...view, images: Array(11).fill(image) }), false)
})

test('getImage parameters', () => {
  const params = chat.getImage.$params
  assert.ok(params.$matches({ message: messageUri, cid }))
  assert.equal(params.$matches({ message: messageUri }), false)
  assert.equal(params.$matches({ message: messageUri, cid: 'not-a-cid' }), false)
})

test('aliases in author and member views, and the profile methods', () => {
  const author = { did: member, handle: 's1a.bspoke.social', displayName: 'Anil 🌱', isMember: true }
  assert.ok(chat.defs.authorView.$matches(author), JSON.stringify(chat.defs.authorView.$safeValidate(author)))
  assert.ok(chat.defs.authorView.$matches({ did: member, isMember: true }))
  assert.equal(chat.defs.authorView.$matches({ ...author, displayName: 'x'.repeat(65) }), false)
  assert.ok(group.defs.memberView.$matches({ did: member, handle: 's1a.bspoke.social', displayName: 'Anil', joinedAt: now }))
  assert.ok(chat.putProfile.$input.schema.$matches({ displayName: 'Anil' }))
  assert.ok(chat.putProfile.$input.schema.$matches({}))
  assert.equal(chat.putProfile.$input.schema.$matches({ displayName: '👍'.repeat(65) }), false)
  assert.ok(chat.getProfile.$output.schema.$matches({ displayName: 'Anil' }))
})

test('group icons', () => {
  const view = { space, name: 'Book club', icon: cid, owner: member, createdAt: now }
  assert.ok(group.defs.groupView.$matches(view), JSON.stringify(group.defs.groupView.$safeValidate(view)))
  assert.equal(group.defs.groupView.$matches({ ...view, icon: 'not-a-cid' }), false)
  assert.ok(group.getIcon.$params.$matches({ space, cid }))
  assert.equal(group.getIcon.$params.$matches({ space }), false)
  assert.ok(group.putIcon.$params.$matches({ space }))
  assert.equal(group.putIcon.$params.$matches({ space: 'not a space' }), false)
  assert.ok(group.deleteIcon.$input.schema.$matches({ space }))
})

test('reaction', () => {
  assert.ok(chat.reaction.$matches(chat.reaction.$parse({ $type: chat.reaction.$type, subject: { uri: messageUri, cid }, emoji: '🎉', createdAt: now })))
  assert.equal(chat.reaction.$matches({ $type: chat.reaction.$type, subject: { uri: messageUri, cid }, emoji: '🎉🎉', createdAt: now }), false)
})

test('group profile, subgroup and member use space refs and DIDs', () => {
  assert.ok(group.profile.$matches(group.profile.$parse({ $type: group.profile.$type, name: 'Trip', parent: space, secret: true, createdAt: now })))
  assert.equal(group.profile.$matches({ $type: group.profile.$type, name: 'Trip', parent: 'not a space', createdAt: now }), false)
  assert.ok(group.subgroup.$matches(group.subgroup.$parse({ $type: group.subgroup.$type, space, name: 'Tahoe', createdAt: now })))
  assert.ok(group.member.$matches(group.member.$parse({ $type: group.member.$type, subject: member, roles: ['3n3x7xqjtpc2e'], invitedBy: authority, joinedAt: now })))
  assert.equal(group.member.$matches({ $type: group.member.$type, subject: 'alice', joinedAt: now }), false)
})

test('topic, role and app install', () => {
  assert.ok(group.topic.$matches(group.topic.$parse({ $type: group.topic.$type, name: 'General', position: 0, createdAt: now })))
  assert.ok(group.role.$matches(group.role.$parse({ $type: group.role.$type, name: 'Admin', color: '#7c3aed', position: 1, permissions: ['admin', 'moderate'], createdAt: now })))
  const install = group.appInstall.$parse({ $type: group.appInstall.$type, 
    clientId: 'https://polls.example/oauth-client-metadata.json',
    displayName: 'Polls',
    collections: ['community.poll.*'],
    defaultFor: ['community.poll.poll'],
    actions: ['read', 'create'],
    installedBy: member,
    installedAt: now,
  })
  assert.ok(group.appInstall.$matches(install), JSON.stringify(group.appInstall.$safeValidate(install)))
})

test('space type is generated with its member collections', () => {
  assert.equal(social.bspoke.group.$spaceType, 'social.bspoke.group')
})

test('viewer: a lexicon set, the HTML as a blob, and capabilities that can grow', () => {
  const viewer = social.bspoke.viewer
  const html = jsonToLex({ $type: 'blob', ref: { $link: 'bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy' }, mimeType: 'text/html', size: 31822 })
  const base = {
    $type: viewer.$type,
    name: 'Big text',
    lexicons: [{ nsid: 'social.bspoke.chat.message' }, { nsid: 'social.bspoke.chat.reaction' }],
    apiVersion: 0,
    html,
    createdAt: now,
  }
  assert.ok(viewer.$matches(viewer.$parse(base)), JSON.stringify(viewer.$safeValidate(base)))
  const full = { ...base, description: 'Larger messages', capabilities: {}, source: 'https://github.com/maya/viewers/blob/main/big-text.html' }
  assert.ok(viewer.$matches(viewer.$parse(full)), JSON.stringify(viewer.$safeValidate(full)))
  // A later version's capability still parses (objects are open), which is why
  // apps must refuse capabilities they don't know rather than rely on the schema.
  assert.ok(viewer.$matches({ ...base, capabilities: { network: ['api.song.link'] } }))
  assert.equal(viewer.$matches({ ...base, lexicons: [] }), false)
  assert.equal(viewer.$matches({ ...base, lexicons: [{ nsid: 'chat' }] }), false)
  assert.equal(viewer.$matches({ ...base, apiVersion: -1 }), false)
  assert.equal(viewer.$matches({ ...base, name: '' }), false)
  const { html: _, ...noHtml } = base
  assert.equal(viewer.$matches(noHtml), false)
})
