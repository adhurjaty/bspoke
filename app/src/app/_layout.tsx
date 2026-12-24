import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useColorScheme } from 'react-native';

import { AcceptTerms } from '@/components/accept-terms';
import { AnimatedSplashOverlay } from '@/components/animated-icon';
import AppTabs from '@/components/app-tabs';
import { ChooseHandle } from '@/components/choose-handle';
import { JoinInvite } from '@/components/join-invite';
import { SignIn } from '@/components/sign-in';
import { usePendingInvite } from '@/lib/invite';
import { useNotificationTaps, usePushRegistration } from '@/lib/push';
import { SessionProvider, useSession } from '@/lib/session';
import { useTermsAccepted } from '@/lib/terms';

SplashScreen.preventAutoHideAsync();

export default function TabLayout() {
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
  // The join screen sits over the tabs (not instead of them) so that joining
  // can navigate to the group.
  return (
    <>
      <AppTabs />
      <Notifications />
      {invite && <JoinInvite code={invite} />}
    </>
  );
}

// Mounted with the tabs, so the router is ready when a tap navigates.
function Notifications() {
  const { state } = useSession();
  usePushRegistration(state.status === 'signedIn' ? state.session : null);
  useNotificationTaps();
  return null;
}
