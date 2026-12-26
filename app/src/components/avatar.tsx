import { StyleSheet, Text, View } from 'react-native';

import { AVATAR_TEXT, avatarColor, initials } from '@/lib/avatar';

const SIZES = { tiny: 18, list: 28, person: 32, header: 40, large: 48, profile: 72 } as const;
export type AvatarSize = keyof typeof SIZES;

type Props = {
  /** What picks the colour: a group's space or a person's DID. */
  id: string;
  /** A group's name or a person's handle. */
  name: string;
  size: AvatarSize;
  /** Groups are rounded squares (two initials); people are circles (one). */
  kind: 'group' | 'person';
};

/**
 * Initials on a colour from the ID. Decorative: the name is always next to
 * it or in the label of the button around it. The box has a fixed size, so
 * the text doesn't grow with the system text size.
 */
export function Avatar({ id, name, size, kind }: Props) {
  const px = SIZES[size];
  const text = initials(name, kind === 'person' ? 1 : 2);
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.box,
        {
          width: px,
          height: px,
          borderRadius: kind === 'person' ? px / 2 : px / 4,
          backgroundColor: avatarColor(id),
        },
      ]}>
      <Text
        allowFontScaling={false}
        numberOfLines={1}
        style={[styles.text, { fontSize: Math.round(px * (text.length > 1 && kind === 'group' ? 0.38 : 0.42)) }]}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
  text: { color: AVATAR_TEXT, fontWeight: '700' },
});
