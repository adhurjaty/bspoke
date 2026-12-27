import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Switch,
  TextInput,
  View,
} from 'react-native';

import { KeyboardScrollView } from '@/components/keyboard-scroll-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { personNameWithHandle } from '@/lib/names';
import { openGroup } from '@/lib/nav';
import { createSubgroup, getMembers, newClientKey, type Member } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';

/**
 * The "New subgroup" sheet: a name, who's in it (members of the parent),
 * and whether it's secret. Opens the subgroup when done.
 */
export default function NewSubgroupScreen() {
  const { parent } = useLocalSearchParams<{ parent: string }>();
  const { state } = useSession();
  const theme = useTheme();
  const session = state.status === 'signedIn' ? state.session : null;
  const [name, setName] = useState('');
  const [members, setMembers] = useState<Member[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [secret, setSecret] = useState(false);
  const [clientKey] = useState(newClientKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSubmit = !busy && name.trim().length > 0;

  useEffect(() => {
    if (!session) return;
    getMembers(session, parent)
      .then(({ members }) => setMembers(members.filter((m) => m.did !== session.did)))
      .catch((e) => setError(apiErrorMessage(e, 'load the members')));
  }, [session, parent]);

  const toggle = (did: string) =>
    setChosen((c) => {
      const next = new Set(c);
      if (!next.delete(did)) next.add(did);
      return next;
    });

  const submit = async () => {
    if (!canSubmit || !session) return;
    setBusy(true);
    setError(null);
    try {
      const g = await createSubgroup(session, { parent, name: name.trim(), members: [...chosen], secret, clientKey });
      router.dismiss();
      openGroup(g);
    } catch (e) {
      setError(apiErrorMessage(e, 'create the subgroup'));
      setBusy(false);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <KeyboardScrollView sheet contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.form}>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Name, e.g. Carpool crew"
          placeholderTextColor={theme.textSecondary}
          maxLength={64}
          autoFocus
          editable={!busy}
          accessibilityLabel="Subgroup name"
          style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
        />

        <View style={[styles.row, styles.card, { backgroundColor: theme.backgroundElement }]}>
          <View style={styles.rowText}>
            <ThemedText type="small">Secret</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {secret ? 'Only the people in it know it exists.' : 'Everyone in the group can see it’s there.'}
            </ThemedText>
          </View>
          <Switch value={secret} onValueChange={setSecret} disabled={busy} accessibilityLabel="Secret" />
        </View>

        <ThemedText type="smallBold">Who’s in it (you, plus)</ThemedText>
        {!members && !error && <ActivityIndicator />}
        {members?.length === 0 && (
          <ThemedText type="small" themeColor="textSecondary">
            Nobody else is in the group yet.
          </ThemedText>
        )}
        {members?.map((m) => {
          const on = chosen.has(m.did);
          return (
            <Pressable
              key={m.did}
              onPress={() => toggle(m.did)}
              disabled={busy}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
              style={[styles.row, styles.card, { backgroundColor: theme.backgroundElement }]}>
              <ThemedText type="small" numberOfLines={1} style={styles.rowText}>
                {personNameWithHandle(m)}
              </ThemedText>
              <ThemedText type="smallBold">{on ? '✓' : ''}</ThemedText>
            </Pressable>
          );
        })}

        <Pressable
          onPress={submit}
          disabled={!canSubmit}
          accessibilityRole="button"
          accessibilityLabel="Create subgroup"
          style={({ pressed }) => [styles.button, { backgroundColor: theme.text, opacity: !canSubmit ? 0.4 : pressed ? 0.7 : 1 }]}>
          {busy ? (
            <ActivityIndicator color={theme.background} />
          ) : (
            <ThemedText type="smallBold" style={{ color: theme.background }}>
              Create subgroup
            </ThemedText>
          )}
        </Pressable>
        {error && <ThemedText type="small">{error}</ThemedText>}
      </KeyboardScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  form: { padding: Spacing.four, gap: Spacing.three },
  input: { borderRadius: Spacing.three, padding: Spacing.three, fontSize: 16 },
  card: { borderRadius: Spacing.three, padding: Spacing.three },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  rowText: { flex: 1, gap: Spacing.half },
  button: { borderRadius: Spacing.three, paddingVertical: Spacing.three, alignItems: 'center' },
});
