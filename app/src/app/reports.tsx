import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { ImageViewer } from '@/components/image-viewer';
import { MessageImages, shownImages, type ShownImage } from '@/components/message-images';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { dismissReports, getReports, removeMember, takedown, type ReportView } from '@/lib/api';
import { apiErrorMessage } from '@/lib/errors';
import { personNameWithHandle, type Person } from '@/lib/names';
import { useSession } from '@/lib/session';
import { useImageAuth } from '@/lib/use-image-auth';

const REASON: Record<string, string> = { spam: 'Spam', harassment: 'Harassment', other: 'Something else' };

/**
 * The owner's queue of reported messages, one card per message with every
 * report on it. Take down hides the message in bspoke (M4-D2).
 */
export default function ReportsScreen() {
  const { space } = useLocalSearchParams<{ space: string }>();
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  const theme = useTheme();
  const [reports, setReports] = useState<ReportView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // The reported message's images (getImage lets the owner and moderators see them).
  const imageAuth = useImageAuth(session);
  const [viewing, setViewing] = useState<{ images: ShownImage[]; index: number } | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      setReports((await getReports(session, space)).reports);
      setError(null);
    } catch (e) {
      setError(apiErrorMessage(e, 'load reports'));
    }
  }, [session, space]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // Group by message, newest report first (the order getReports returns).
  const byMessage: { uri: string; reports: ReportView[] }[] = [];
  for (const r of reports ?? []) {
    const g = byMessage.find((x) => x.uri === r.message.uri);
    if (g) g.reports.push(r);
    else byMessage.push({ uri: r.message.uri, reports: [r] });
  }

  const act = async (action: string, fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      Alert.alert(`Couldn't ${action}`, apiErrorMessage(e, action));
    } finally {
      setBusy(false);
    }
  };

  const confirmTakedown = (r: ReportView) =>
    Alert.alert('Take this message down?', 'It’s hidden in bspoke for everyone, including later edits. The author’s copy stays in their account.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Take down', style: 'destructive', onPress: () => act('take it down', () => takedown(session!, space, r.message.uri)) },
    ]);

  const confirmRemove = (r: ReportView) => {
    const name = person(r.message.author);
    Alert.alert(`Remove ${name}?`, 'They leave the group (and its subgroups). Their messages stay unless you take them down.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => act('remove them', () => removeMember(session!, space, r.message.author.did)) },
    ]);
  };

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  return (
    <ThemedView style={styles.container}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
        {error && <ThemedText type="small">{error}</ThemedText>}
        {reports === null && !error && <ActivityIndicator />}
        {reports?.length === 0 && (
          <ThemedText type="small" themeColor="textSecondary">
            No open reports.
          </ThemedText>
        )}
        {byMessage.map(({ uri, reports: rs }) => {
          const m = rs[0].message;
          return (
            <View key={uri} style={[styles.card, { backgroundColor: theme.backgroundElement }]}>
              <ThemedText type="small" themeColor="textSecondary">
                {person(m.author)}
                {m.author.isMember ? '' : ' (removed)'} · #{m.topic}
              </ThemedText>
              {m.images?.length ? (
                <MessageImages
                  images={shownImages(m, imageAuth)}
                  onOpen={(index) => setViewing({ images: shownImages(m, imageAuth), index })}
                />
              ) : null}
              {m.text ? <ThemedText>{m.text}</ThemedText> : null}
              {rs.map((r) => (
                <ThemedText key={r.id} type="small" themeColor="textSecondary">
                  {REASON[r.reason] ?? r.reason}, reported by {person(r.reporter)}
                  {r.note ? `: “${r.note}”` : ''}
                </ThemedText>
              ))}
              <View style={styles.row}>
                <Action label="Dismiss" disabled={busy} onPress={() => act('dismiss it', () => dismissReports(session!, space, uri))} />
                <Action label="Take down" disabled={busy} onPress={() => confirmTakedown(rs[0])} />
                {m.author.isMember && m.author.did !== session?.did && (
                  <Action label="Remove member" disabled={busy} onPress={() => confirmRemove(rs[0])} />
                )}
              </View>
            </View>
          );
        })}
      </ScrollView>
      <ImageViewer images={viewing?.images ?? []} index={viewing?.index ?? null} onClose={() => setViewing(null)} />
    </ThemedView>
  );
}

function Action({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" hitSlop={Spacing.one} style={{ opacity: disabled ? 0.4 : 1 }}>
      <ThemedText type="linkPrimary">{label}</ThemedText>
    </Pressable>
  );
}

function person(a: Person): string {
  return personNameWithHandle(a);
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: Spacing.three, gap: Spacing.three },
  card: { borderRadius: Spacing.three, padding: Spacing.three, gap: Spacing.two },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.four, marginTop: Spacing.one },
});
