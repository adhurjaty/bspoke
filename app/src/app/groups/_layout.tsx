import { Stack } from 'expo-router';

export default function GroupsLayout() {
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: 'Groups' }} />
      <Stack.Screen name="new" options={{ title: 'New group', presentation: 'modal' }} />
      <Stack.Screen name="[space]" options={{ title: '' }} />
      <Stack.Screen name="chat" options={{ title: '' }} />
      <Stack.Screen name="add-topic" options={{ title: 'Add topic', presentation: 'modal' }} />
      <Stack.Screen name="new-subgroup" options={{ title: 'New subgroup', presentation: 'modal' }} />
    </Stack>
  );
}
