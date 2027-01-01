import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { Platform, Pressable, useColorScheme } from 'react-native';

import { AcceptTerms } from '@/components/accept-terms';
import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { ChooseHandle } from '@/components/choose-handle';
import { JoinInvite } from '@/components/join-invite';
import { SignIn } from '@/components/sign-in';
import { ThemedText } from '@/components/themed-text';
import { HeaderMaxFontScale, Spacing } from '@/constants/theme';
import { captureLaunchInvite, usePendingInvite } from '@/lib/invite';
import { useNotificationTaps, usePushRegistration } from '@/lib/push';
import { SessionProvider, useSession } from '@/lib/session';
import { useViewerChoiceSync } from '@/lib/viewer-choices';
import { useTermsAccepted } from '@/lib/terms';

SplashScreen.preventAutoHideAsync();
captureLaunchInvite();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <SessionProvider>
        <AnimatedSplashOverlay />
        <Root />
      </SessionProvider>
    </ThemeProvider>
  );
}

function Root() {
  const { state } = useSession();
  const invite = usePendingInvite();
  const [accepted, accept] = useTermsAccepted(state.status === 'signedIn' ? state.session.did : null);
  if (state.status === 'restoring') return null;
  if (state.status !== 'signedIn') return <SignIn />;
  if (state.handle !== 'ok') return <ChooseHandle />;
  if (!accepted) return <AcceptTerms onAccept={accept} />;
  // The join screen sits over the app (not instead of it) so that joining
  // can navigate to the group.
  return (
    <>
      <AppStack />
      <Notifications />
      {invite && <JoinInvite code={invite} />}
    </>
  );
}

// Mounted with the app, so the router is ready when a tap navigates.
function Notifications() {
  const { state } = useSession();
  const session = state.status === 'signedIn' ? state.session : null;
  usePushRegistration(session);
  useViewerChoiceSync(session);
  useNotificationTaps(session);
  return null;
}

// iOS sheets have no back button; swiping down isn't obvious, so they get a
// Cancel. Android's modals keep their back arrow.
const modal = (title: string) => ({
  title,
  presentation: 'modal' as const,
  headerTransparent: false,
  headerLeft:
    Platform.OS === 'ios'
      ? () => (
          <Pressable onPress={() => router.back()} accessibilityRole="button" hitSlop={Spacing.two}>
            <ThemedText maxFontSizeMultiplier={HeaderMaxFontScale}>Cancel</ThemedText>
          </Pressable>
        )
      : undefined,
});

/**
 * index picks the group to open (or says there are none); (drawer) holds
 * a top-level group's screen and Home, with the group drawer. Everything
 * opened from them is pushed over the drawer, so back returns to the group.
 */
function AppStack() {
  return (
    // Back shows only the chevron: the screen below is often the drawer,
    // whose route has no title of its own.
    <Stack screenOptions={{ headerBackButtonDisplayMode: 'minimal' }}>
      <Stack.Screen name="index" options={{ title: '' }} />
      {/* The title is only the back button's screen reader label: "(drawer)" otherwise. */}
      <Stack.Screen name="(drawer)" options={{ headerShown: false, title: 'Back' }} />
      <Stack.Screen name="subgroup/[space]" options={{ title: '' }} />
      <Stack.Screen name="chat" options={{ title: '' }} />
      <Stack.Screen name="settings" options={{ title: 'You' }} />
      <Stack.Screen name="blocked" options={{ title: 'Blocked people' }} />
      <Stack.Screen name="group-settings" options={{ title: 'Group settings' }} />
      <Stack.Screen name="reports" options={{ title: 'Reports' }} />
      <Stack.Screen name="new" options={modal('New group')} />
      <Stack.Screen name="add-topic" options={modal('Add topic')} />
      <Stack.Screen name="display-name" options={modal('Display name')} />
      <Stack.Screen name="new-subgroup" options={modal('New subgroup')} />
      <Stack.Screen name="report" options={modal('Report message')} />
    </Stack>
  );
}
