import { router, Stack } from 'expo-router';
import { Platform, Pressable } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { HeaderMaxFontScale, Spacing } from '@/constants/theme';

// iOS sheets have no back button; swiping down isn't obvious, so they get a
// Cancel. Android's modals keep their back arrow.
const modal = (title: string) => ({
  title,
  presentation: 'modal' as const,
  headerLeft:
    Platform.OS === 'ios'
      ? () => (
          <Pressable onPress={() => router.back()} accessibilityRole="button" hitSlop={Spacing.two}>
            <ThemedText maxFontSizeMultiplier={HeaderMaxFontScale}>Cancel</ThemedText>
          </Pressable>
        )
      : undefined,
});

export default function GroupsLayout() {
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: 'Groups' }} />
      <Stack.Screen name="new" options={modal('New group')} />
      <Stack.Screen name="[space]" options={{ title: '' }} />
      <Stack.Screen name="chat" options={{ title: '' }} />
      <Stack.Screen name="add-topic" options={modal('Add topic')} />
      <Stack.Screen name="new-subgroup" options={modal('New subgroup')} />
      <Stack.Screen name="report" options={modal('Report message')} />
      <Stack.Screen name="reports" options={{ title: 'Reports' }} />
    </Stack>
  );
}
