import { Drawer } from 'expo-router/drawer';
import { getDefaultHeaderHeight } from 'expo-router/react-navigation';
import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';

import { GroupDrawer } from '@/components/group-drawer';
import { YouButton } from '@/components/header-buttons';

/**
 * A top-level group's screen, Home and the no-groups screen, under the
 * group drawer (1.1-D3):
 * the square at top left or a swipe from the left edge opens it (on Android
 * with gesture navigation the edge is the system's back gesture, so only
 * the square). Every group is the same route with its own space, so back
 * from Home returns to the group, and back from a group leaves the app.
 */
// Room under the header's square and pill, which nearly fill the default bar.
const HEADER_GAP = 8;

export default function DrawerLayout() {
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  // The bar grows by the gap and its contents keep their place above it.
  const under = { paddingBottom: HEADER_GAP };
  return (
    <Drawer
      drawerContent={(props) => <GroupDrawer {...props} />}
      backBehavior="history"
      // The mockups' 316pt panel, narrower on small phones.
      screenOptions={{
        headerRight: () => <YouButton />,
        headerTitleAlign: 'left',
        headerStyle: { height: getDefaultHeaderHeight(frame, false, insets.top) + HEADER_GAP },
        headerLeftContainerStyle: under,
        headerTitleContainerStyle: under,
        headerRightContainerStyle: under,
        drawerStyle: { width: 316, maxWidth: '85%' },
      }}>
      <Drawer.Screen name="g/[space]" options={{ title: '' }} />
      <Drawer.Screen name="home" options={{ title: 'Home' }} />
      <Drawer.Screen name="welcome" options={{ title: 'bspoke' }} />
    </Drawer>
  );
}
