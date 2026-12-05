// Publish our lexicon schemas as com.atproto.lexicon.schema records in the
// lexicons.bspoke.social repo, so OAuth servers and other apps can resolve
// them (NSID authority -> DNS TXT _lexicon.<domain> -> publisher DID -> record).
//
//   node publish.mjs            dry run: show what would change, check DNS
//   node publish.mjs --apply    write changed schemas
//
// Credentials: LEX_HANDLE / LEX_PASSWORD from ~/.config/bspoke/test-accounts.env
// (override the path with BSPOKE_ACCOUNTS). Nothing secret is printed.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { resolveTxt } from 'node:dns/promises'
import { homedir } from 'node:os'

const PDS = 'https://pds.bspoke.social'
const apply = process.argv.includes('--apply')
const env = Object.fromEntries(
  readFileSync(process.env.BSPOKE_ACCOUNTS ?? join(homedir(), '.config/bspoke/test-accounts.env'), 'utf8')
    .split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
)

// Key-order-independent JSON, since the PDS returns records with sorted keys.
const canon = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x))

const files = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]))
const schemas = files('schemas').filter((f) => f.endsWith('.json')).map((f) => {
  const doc = JSON.parse(readFileSync(f, 'utf8'))
  const expected = relative('schemas', f).replace(/\.json$/, '').split('/').join('.')
  if (doc.id !== expected) throw new Error(`${f}: id ${doc.id} doesn't match its path (${expected})`)
  return doc
})

const xrpc = async (method, { token, body, params } = {}) => {
  const res = await fetch(`${PDS}/xrpc/${method}${params ? '?' + new URLSearchParams(params) : ''}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  })
  const out = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, out }
}

const session = (await xrpc('com.atproto.server.createSession', { body: { identifier: env.LEX_HANDLE, password: env.LEX_PASSWORD } })).out
if (!session.accessJwt) throw new Error('publisher sign-in failed')
console.log(`publisher: ${session.handle} (${session.did})${apply ? '' : ' [dry run]'}`)

// DNS: every NSID authority needs _lexicon.<authority domain> -> publisher DID.
const authorities = [...new Set(schemas.map((s) => s.id.split('.').slice(0, -1).reverse().join('.')))]
let dnsOk = true
for (const domain of authorities) {
  const txt = await resolveTxt(`_lexicon.${domain}`).catch(() => [])
  const ok = txt.some((r) => r.join('') === `did=${session.did}`)
  dnsOk &&= ok
  console.log(`dns  _lexicon.${domain}: ${ok ? 'ok' : `MISSING (add TXT "did=${session.did}")`}`)
}

let changed = 0
for (const doc of schemas) {
  const record = { $type: 'com.atproto.lexicon.schema', ...doc }
  const cur = await xrpc('com.atproto.repo.getRecord', { params: { repo: session.did, collection: 'com.atproto.lexicon.schema', rkey: doc.id } })
  const { $type, ...curDoc } = cur.ok ? cur.out.value : {}
  if (cur.ok && canon(curDoc) === canon(doc)) {
    console.log(`same ${doc.id}`)
    continue
  }
  changed++
  console.log(`${cur.ok ? 'update' : 'new   '} ${doc.id}`)
  if (apply) {
    const put = await xrpc('com.atproto.repo.putRecord', {
      token: session.accessJwt,
      body: { repo: session.did, collection: 'com.atproto.lexicon.schema', rkey: doc.id, record },
    })
    if (!put.ok) throw new Error(`${doc.id}: ${put.status} ${JSON.stringify(put.out)}`)
  }
}
console.log(`${changed} to publish${apply ? ' (published)' : ''}${dnsOk ? '' : '; some DNS records are missing, so those schemas will not resolve yet'}`)
