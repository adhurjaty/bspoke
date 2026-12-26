import { router, useFocusEffect, useNavigation } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { DrawerButton, GroupTitle } from '@/components/header-buttons';
import { KeyboardScrollView } from '@/components/keyboard-scroll-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getGroups } from '@/lib/api';
import { inviteCodeFromLink, setPendingInvite } from '@/lib/invite';
import { useSession } from '@/lib/session';

/**
 * No groups yet, as in the mockups. Groups are invite-only, so instead of
 * offering to create one (refused outside every group) it explains invites
 * and takes a pasted link, which runs the same join screen as opening it.
 */
export default function Welcome() {
  const theme = useTheme();
  const navigation = useNavigation();
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;

  // Back (the drawer keeps history) or a link can bring someone here after
  // they've joined: the opener sends them to a group instead.
  useFocusEffect(
    useCallback(() => {
      if (!session) return;
      let live = true;
      getGroups(session).then(
        (r) => live && r.groups.length > 0 && router.replace('/'),
        () => {}, // stay here
      );
      return () => {
        live = false;
      };
    }, [session]),
  );
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    navigation.setOptions({
      headerTitle: () => <GroupTitle name="bspoke" />,
      headerLeft: () => (
        <DrawerButton label="Menu">
          <View style={[styles.tile, { backgroundColor: theme.backgroundElement }]}>
            <SymbolView name={{ ios: 'line.3.horizontal', android: 'menu' }} size={20} tintColor={theme.text} />
          </View>
        </DrawerButton>
      ),
    });
  }, [navigation, theme]);

  const join = () => {
    const code = inviteCodeFromLink(link.trim());
    if (!code) {
      setError('That isn’t an invite link. It looks like bspoke.social/i/ followed by a code.');
      return;
    }
    setError(null);
    setLink('');
    setPendingInvite(code); // the join screen takes it from here
  };

  return (
    <ThemedView style={styles.container}>
      <KeyboardScrollView contentContainerStyle={styles.content}>
        <View style={[styles.icon, { backgroundColor: theme.accentSoft }]}>
          <SymbolView name={{ ios: 'envelope.open', android: 'drafts' }} size={30} tintColor={theme.accent} />
        </View>
        <ThemedText type="subtitle" accessibilityRole="header" style={styles.title}>
          You’re not in a group yet
        </ThemedText>
        <ThemedText themeColor="textSecondary" style={styles.body}>
          Groups on bspoke are invite-only. Open the invite link a friend sent you and you’ll land in their group.
        </ThemedText>
        <View style={styles.field}>
          <ThemedText type="smallBold" nativeID="invite-label">
            Or paste an invite link
          </ThemedText>
          <TextInput
            value={link}
            onChangeText={(v) => {
              setLink(v);
              setError(null);
            }}
            onSubmitEditing={join}
            placeholder="bspoke.social/i/…"
            placeholderTextColor={theme.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            accessibilityLabel="Invite link"
            accessibilityLabelledBy="invite-label"
            style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
          />
          {error && (
            <ThemedText type="small" style={{ color: theme.danger }} accessibilityLiveRegion="polite">
              {error}
            </ThemedText>
          )}
        </View>
        <Pressable
          onPress={join}
          disabled={!link.trim()}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: theme.text, opacity: !link.trim() ? 0.4 : pressed ? 0.7 : 1 },
          ]}>
          <ThemedText type="smallBold" style={{ color: theme.background }}>
            Join
          </ThemedText>
        </Pressable>
      </KeyboardScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.five,
    gap: Spacing.three,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  tile: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  icon: { width: 64, height: 64, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 26, lineHeight: 31 },
  body: { lineHeight: 24 },
  field: { gap: Spacing.one + Spacing.half, marginTop: Spacing.two },
  input: { borderRadius: 12, padding: 14, fontSize: 16 },
  button: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
