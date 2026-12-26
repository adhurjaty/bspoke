import { useLocalSearchParams } from 'expo-router';

import { GroupScreen } from '@/components/group-screen';

/** A subgroup, pushed over the group it was opened from. */
export default function Subgroup() {
  const { space } = useLocalSearchParams<{ space: string }>();
  return <GroupScreen space={space} />;
}
