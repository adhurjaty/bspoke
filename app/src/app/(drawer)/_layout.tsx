import { Drawer } from 'expo-router/drawer';

import { GroupDrawer } from '@/components/group-drawer';
import { YouButton } from '@/components/header-buttons';

/**
 * A top-level group's screen and Home, under the group drawer (1.1-D3):
 * the square at top left or a swipe from the left edge opens it (on Android
 * with gesture navigation the edge is the system's back gesture, so only
 * the square). Every group is the same route with its own space, so back
 * from Home returns to the group, and back from a group leaves the app.
 */
export default function DrawerLayout() {
  return (
    <Drawer
      drawerContent={(props) => <GroupDrawer {...props} />}
      backBehavior="history"
      screenOptions={{ headerRight: () => <YouButton />, headerTitleAlign: 'center' }}>
      <Drawer.Screen name="g/[space]" options={{ title: '' }} />
      <Drawer.Screen name="home" options={{ title: 'Home' }} />
    </Drawer>
  );
}
