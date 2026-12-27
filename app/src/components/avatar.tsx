import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { iconUrl } from '@/lib/api';
import { AVATAR_TEXT, avatarColor, initials } from '@/lib/avatar';
import { useSession } from '@/lib/session';
import { useImageAuth } from '@/lib/use-image-auth';

const GET_ICON = 'social.bspoke.group.getIcon';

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
  /** A group's icon (its CID, M8-D6), shown over the initials once it loads. */
  icon?: string;
};

/**
 * Initials on a colour from the ID. Decorative: the name is always next to
 * it or in the label of the button around it. The box has a fixed size, so
 * the text doesn't grow with the system text size.
 */
export function Avatar({ id, name, size, kind, icon }: Props) {
  const px = SIZES[size];
  const text = initials(name, kind === 'person' ? 1 : 2);
  const radius = kind === 'person' ? px / 2 : px / 4;
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.box,
        {
          width: px,
          height: px,
          borderRadius: radius,
          backgroundColor: avatarColor(id),
        },
      ]}>
      <Text
        allowFontScaling={false}
        numberOfLines={1}
        style={[styles.text, { fontSize: Math.round(px * (text.length > 1 && kind === 'group' ? 0.38 : 0.42)) }]}>
        {text}
      </Text>
      {icon && kind === 'group' && <Icon space={id} cid={icon} radius={radius} />}
    </View>
  );
}

/** The icon over the initials; nothing until it has loaded, or if it can't. */
function Icon({ space, cid, radius }: { space: string; cid: string; radius: number }) {
  const { state } = useSession();
  const auth = useImageAuth(state.status === 'signedIn' ? state.session : null, GET_ICON);
  const [failed, setFailed] = useState<string | null>(null);
  if (!auth || failed === cid) return null;
  return (
    <Image
      source={{ uri: iconUrl(space, cid), headers: auth, cacheKey: cid }}
      recyclingKey={cid}
      contentFit="cover"
      transition={150}
      onError={() => setFailed(cid)}
      style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
    />
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  text: { color: AVATAR_TEXT, fontWeight: '700' },
});
