import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useColorScheme } from 'react-native';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import AppTabs from '@/components/app-tabs';
import { ChooseHandle } from '@/components/choose-handle';
import { SignIn } from '@/components/sign-in';
import { SessionProvider, useSession } from '@/lib/session';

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
  if (state.status === 'restoring') return null;
  if (state.status !== 'signedIn') return <SignIn />;
  return state.handle === 'ok' ? <AppTabs /> : <ChooseHandle />;
}
