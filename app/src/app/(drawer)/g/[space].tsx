import { useLocalSearchParams } from 'expo-router';

import { GroupScreen } from '@/components/group-screen';

/** A top-level group, the drawer's main screen. */
export default function TopLevelGroup() {
  const { space } = useLocalSearchParams<{ space: string }>();
  return <GroupScreen space={space} />;
}
