// M0 spike S2: atproto OAuth and Spaces calls from an Expo dev build.
// Sign in, write a record to the S1 test space, get a service-auth token for
// our backend, force a token refresh, sign out. Results show on screen and
// are logged to Metro as "S2 ..." lines.
import { useMemo, useState } from 'react'
import { Button, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { ExpoOAuthClient, type OAuthSession } from '@atproto/oauth-client-expo'
import clientMetadata from './oauth-client-metadata.json'

const SPACE = 'at:space/did:plc:4l47hjzcimnaw32hda3bszem/social.bspoke.group/s1-test'
const BACKEND = 'did:web:api.bspoke.social#bspoke_api'
const LXM = 'social.bspoke.feed.getHome'

const client = new ExpoOAuthClient({ clientMetadata, handleResolver: 'https://bsky.social' })

function decodeJwt(token: string) {
  const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
  return JSON.parse(globalThis.atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)))
}

async function xrpc(session: OAuthSession, method: string, init?: RequestInit) {
  const res = await session.fetchHandler(`/xrpc/${method}`, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${method.split('?')[0]}: ${res.status} ${body.error ?? ''} ${body.message ?? ''}`)
  return body
}

export default function App() {
  const [handle, setHandle] = useState('s1a.bspoke.social')
  const [session, setSession] = useState<OAuthSession | null>(null)
  const [lines, setLines] = useState<string[]>([])
  const log = (ok: boolean | null, msg: string) => {
    const line = `${ok === null ? '·' : ok ? 'PASS' : 'FAIL'} ${msg}`
    console.log(`S2 [${Platform.OS}] ${line}`)
    setLines((l) => [...l, line])
  }
  const step = (name: string, fn: () => Promise<string>) => async () => {
    try {
      log(true, `${name}: ${await fn()}`)
    } catch (e) {
      log(false, `${name}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const actions = useMemo(
    () => ({
      signIn: step('sign in', async () => {
        const s = await client.signIn(handle.trim())
        setSession(s)
        const info = await s.getTokenInfo()
        return `${s.did} via ${s.serverMetadata.issuer}; scope: ${info.scope}`
      }),
      write: step('space write', async () => {
        const out = await xrpc(session!, 'com.atproto.space.createRecord', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            space: SPACE,
            repo: session!.did,
            collection: 'social.bspoke.chat.message',
            record: {
              $type: 'social.bspoke.chat.message',
              text: `hello from Expo on ${Platform.OS} via OAuth`,
              topic: 'general',
              createdAt: new Date().toISOString(),
            },
          }),
        })
        return out.uri
      }),
      serviceAuth: step('getServiceAuth', async () => {
        const exp = Math.floor(Date.now() / 1000) + 600
        const q = new URLSearchParams({ aud: BACKEND, lxm: LXM, exp: String(exp) })
        const { token } = await xrpc(session!, `com.atproto.server.getServiceAuth?${q}`)
        const c = decodeJwt(token)
        console.log(`S2 [${Platform.OS}] SERVICE_AUTH_TOKEN ${token}`)
        if (c.iss !== session!.did || c.aud !== BACKEND || c.lxm !== LXM) throw new Error(`unexpected claims ${JSON.stringify(c)}`)
        return `iss=${c.iss} aud=${c.aud} lxm=${c.lxm}`
      }),
      refresh: step('forced refresh', async () => {
        const s = await client.restore(session!.did, true)
        setSession(s)
        const info = await s.getTokenInfo()
        return `new token expires ${info.expiresAt?.toISOString()}`
      }),
      signOut: step('sign out', async () => {
        await session!.signOut()
        setSession(null)
        return 'session revoked'
      }),
    }),
    [handle, session],
  )

  return (
    <SafeAreaView style={styles.root}>
      <Text style={styles.title}>bspoke S2 spike</Text>
      <TextInput style={styles.input} value={handle} onChangeText={setHandle} autoCapitalize="none" autoCorrect={false} placeholder="handle" />
      <View style={styles.buttons}>
        <Button title="Sign in" onPress={actions.signIn} disabled={!!session} />
        <Button title="Write" onPress={actions.write} disabled={!session} />
        <Button title="Service auth" onPress={actions.serviceAuth} disabled={!session} />
        <Button title="Refresh" onPress={actions.refresh} disabled={!session} />
        <Button title="Sign out" onPress={actions.signOut} disabled={!session} />
      </View>
      <ScrollView style={styles.log}>
        {lines.map((l, i) => (
          <Text key={i} selectable style={[styles.line, l.startsWith('FAIL') && styles.fail]}>
            {l}
          </Text>
        ))}
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: 16, paddingTop: 48 },
  title: { fontSize: 20, fontWeight: '600', marginBottom: 12 },
  input: { borderWidth: 1, borderColor: '#999', borderRadius: 6, padding: 8, marginBottom: 8 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginBottom: 12 },
  log: { flex: 1 },
  line: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 11, marginBottom: 6 },
  fail: { color: '#b00020' },
})
