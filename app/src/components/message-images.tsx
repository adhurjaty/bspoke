import { Image, type ImageSource } from 'expo-image';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Spacing } from '@/constants/theme';
import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { useTheme } from '@/hooks/use-theme';
import { imageUrl, type MessageView } from '@/lib/api';
import { IMAGES_GAP, IMAGES_WIDTH, layoutImages, ratioOf } from '@/lib/image-layout';

/** An image to show in a bubble: where it loads from and what it is. */
export type ShownImage = {
  /** Stable per image (the CID, or the local file for one still sending). */
  key: string;
  /** Not yet known (no token for getImage yet): a placeholder is shown. */
  source?: ImageSource;
  mimeType: string;
  ratio?: number;
  alt?: string;
};

/**
 * A message's images, loaded through getImage with auth (useImageAuth's
 * header; placeholders until there is one) and cached by CID.
 */
export function shownImages(m: MessageView, auth: Record<string, string> | null): ShownImage[] {
  return (m.images ?? []).map((i) => ({
    key: i.cid,
    mimeType: i.mimeType,
    alt: i.alt,
    ratio: ratioOf(i.aspectRatio),
    source: auth ? { uri: imageUrl(m.uri, i.cid), headers: auth, cacheKey: i.cid } : undefined,
  }));
}

/** A spoken name for an image: its alt text, or what it is. */
export function imageLabel(image: Pick<ShownImage, 'alt' | 'mimeType'>): string {
  if (image.alt) return image.alt;
  return image.mimeType === 'image/gif' ? 'GIF' : 'Photo';
}

/**
 * A message's images in its bubble, sized before they load (M8 T6). Tapping
 * one calls onOpen with its index; a long-press goes to onLongPress, so the
 * message's actions still open from its images.
 */
export function MessageImages({
  images,
  onOpen,
  onLongPress,
}: {
  images: ShownImage[];
  onOpen?: (index: number) => void;
  onLongPress?: () => void;
}) {
  const tiles = layoutImages(images.map((i) => i.ratio), IMAGES_WIDTH);
  return (
    <View style={styles.grid}>
      {images.map((image, i) => (
        <Tile key={image.key} image={image} size={tiles[i]} onPress={onOpen && (() => onOpen(i))} onLongPress={onLongPress} />
      ))}
    </View>
  );
}

function Tile({
  image,
  size,
  onPress,
  onLongPress,
}: {
  image: ShownImage;
  size: { width: number; height: number };
  onPress?: () => void;
  onLongPress?: () => void;
}) {
  const theme = useTheme();
  const reduceMotion = useReduceMotion();
  const [failed, setFailed] = useState(false);
  const label = imageLabel(image);
  return (
    <Pressable
      onPress={failed ? () => setFailed(false) : onPress}
      onLongPress={onLongPress}
      disabled={!onPress && !onLongPress && !failed}
      accessibilityRole={onPress ? 'imagebutton' : 'image'}
      accessibilityLabel={label}
      accessibilityHint={onPress ? 'Opens it full screen' : undefined}
      style={[styles.tile, size, { backgroundColor: theme.backgroundElement }]}>
      {!image.source ? null : failed ? (
        <View style={styles.failed} accessibilityLabel={`${label} couldn’t be loaded`}>
          <SymbolView name={{ ios: 'photo', android: 'broken_image' }} size={24} tintColor={theme.textSecondary} />
        </View>
      ) : (
        <Image
          // Remounted when reduce motion changes: autoplay is read only on load.
          key={reduceMotion ? 'still' : 'moving'}
          source={image.source}
          recyclingKey={image.key}
          autoplay={!reduceMotion}
          contentFit="cover"
          transition={150}
          onError={() => setFailed(true)}
          style={StyleSheet.absoluteFill}
          accessible={false}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: IMAGES_GAP, width: IMAGES_WIDTH },
  tile: { borderRadius: Spacing.two, overflow: 'hidden' },
  failed: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
