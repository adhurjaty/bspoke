import { Image } from 'expo-image';
import { setStatusBarStyle } from 'expo-status-bar';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, Linking, Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import {
  GestureDetector,
  GestureHandlerRootView,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { imageLabel, type ShownImage } from '@/components/message-images';
import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { saveToPhotos, shareImage } from '@/lib/images';

const MAX_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;

/**
 * A message's images full screen (M8 T6): swipe between them, pinch or
 * double-tap to zoom, and save or share the one showing. Images are keyed by
 * CID, so they come from expo-image's cache when already loaded in the chat.
 */
export function ImageViewer({
  images,
  index,
  onClose,
}: {
  images: ShownImage[];
  /** The image to open at; the viewer is hidden when null. */
  index: number | null;
  onClose: () => void;
}) {
  const open = index !== null;
  // Light status bar text on the black viewer. On iOS a modal keeps the
  // style from before it presented until JS changes it afterwards, so it's
  // set once the modal shows (onShow) and put back when it closes.
  useEffect(() => {
    if (open) return () => setStatusBarStyle('auto', false);
  }, [open]);

  return (
    <Modal
      visible={open}
      onShow={() => setStatusBarStyle('light', false)}
      animationType="fade"
      onRequestClose={onClose}
      supportedOrientations={['portrait', 'landscape']}
      statusBarTranslucent>
      <GestureHandlerRootView style={styles.root}>
        {/* Mounted only while open, so each opening starts at its image, unzoomed. */}
        {index !== null && images[index] && <Viewer images={images} initial={index} onClose={onClose} />}
      </GestureHandlerRootView>
    </Modal>
  );
}

function Viewer({ images, initial, onClose }: { images: ShownImage[]; initial: number; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [current, setCurrent] = useState(initial);
  const [zoomed, setZoomed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(noteTimer.current), []);

  const show = (text: string) => {
    clearTimeout(noteTimer.current);
    setNote(text);
    noteTimer.current = setTimeout(() => setNote(null), 2000);
  };
  const image = images[current];

  const save = async () => {
    try {
      const result = await saveToPhotos(image.key, image.mimeType);
      if (result === 'saved') show('Saved to Photos');
      else if (result === 'notLoaded') show('Wait for it to load, then try again');
      else
        Alert.alert('Can’t save to Photos', 'bspoke needs permission to add photos. You can allow it in Settings.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open Settings', onPress: () => Linking.openSettings() },
        ]);
    } catch {
      show('Couldn’t save it. Try again.');
    }
  };
  const share = async () => {
    try {
      if (!(await shareImage(image.key, image.mimeType))) show('Wait for it to load, then try again');
    } catch {
      show('Couldn’t share it. Try again.');
    }
  };

  return (
    <>
      <FlatList
        data={images}
        keyExtractor={(i) => i.key}
        horizontal
        pagingEnabled
        scrollEnabled={!zoomed && images.length > 1}
        showsHorizontalScrollIndicator={false}
        initialScrollIndex={initial}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        onMomentumScrollEnd={(e) => setCurrent(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item, index: i }) => (
          <ZoomPage image={item} width={width} height={height} active={i === current} onZoom={setZoomed} />
        )}
      />
      <View style={[styles.top, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={12} style={styles.button}>
          <SymbolView name={{ ios: 'xmark', android: 'close' }} size={20} tintColor="#fff" />
        </Pressable>
        {images.length > 1 && (
          <Text style={styles.count} accessibilityLabel={`Image ${current + 1} of ${images.length}`}>
            {current + 1} of {images.length}
          </Text>
        )}
        <View style={styles.button} />
      </View>
      {note && (
        <View style={[styles.note, { bottom: insets.bottom + 88 }]} pointerEvents="none" accessibilityLiveRegion="polite">
          <Text style={styles.noteText}>{note}</Text>
        </View>
      )}
      <View style={[styles.bottom, { paddingBottom: insets.bottom + 12 }]}>
        <Pressable onPress={save} accessibilityRole="button" accessibilityLabel="Save to Photos" hitSlop={8} style={styles.action}>
          <SymbolView name={{ ios: 'square.and.arrow.down', android: 'download' }} size={22} tintColor="#fff" />
          <Text style={styles.actionText}>Save</Text>
        </Pressable>
        <Pressable onPress={share} accessibilityRole="button" accessibilityLabel="Share" hitSlop={8} style={styles.action}>
          <SymbolView name={{ ios: 'square.and.arrow.up', android: 'share' }} size={22} tintColor="#fff" />
          <Text style={styles.actionText}>Share</Text>
        </Pressable>
      </View>
    </>
  );
}

/** One image, zoomable. Zoom resets when it's swiped away. */
function ZoomPage({
  image,
  width,
  height,
  active,
  onZoom,
}: {
  image: ShownImage;
  width: number;
  height: number;
  active: boolean;
  onZoom: (zoomed: boolean) => void;
}) {
  const reduceMotion = useReduceMotion();
  const [zoomed, setZoomed] = useState(false);
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const savedX = useSharedValue(0);
  const savedY = useSharedValue(0);

  // The image's size on screen at scale 1 (contentFit contain), which bounds
  // how far a zoomed image moves: never past its own edges.
  const ratio = image.ratio ?? width / height;
  const shownW = Math.min(width, height * ratio);
  const shownH = shownW / ratio;

  const report = useCallback(
    (z: boolean) => {
      setZoomed(z);
      onZoom(z);
    },
    [onZoom],
  );

  const reset = useCallback(() => {
    scale.set(withTiming(1));
    savedScale.set(1);
    x.set(withTiming(0));
    y.set(withTiming(0));
    savedX.set(0);
    savedY.set(0);
  }, [scale, savedScale, x, y, savedX, savedY]);

  // Paging is off while zoomed, so this is for safety: a page swiped away
  // shows unzoomed when it comes back.
  useEffect(() => {
    if (!active) reset();
  }, [active, reset]);

  const pinch = usePinchGesture({
    onUpdate: (e) => {
      'worklet';
      scale.set(Math.min(Math.max(savedScale.get() * e.scale, 0.8), MAX_SCALE));
    },
    onDeactivate: () => {
      'worklet';
      if (scale.get() <= 1.01) {
        scale.set(withTiming(1));
        x.set(withTiming(0));
        y.set(withTiming(0));
        savedScale.set(1);
        savedX.set(0);
        savedY.set(0);
        scheduleOnRN(report, false);
        return;
      }
      savedScale.set(scale.get());
      // Keep the image covering the screen after zooming out a little.
      const maxX = Math.max((shownW * scale.get() - width) / 2, 0);
      const maxY = Math.max((shownH * scale.get() - height) / 2, 0);
      x.set(withTiming(Math.min(Math.max(x.get(), -maxX), maxX)));
      y.set(withTiming(Math.min(Math.max(y.get(), -maxY), maxY)));
      savedX.set(Math.min(Math.max(x.get(), -maxX), maxX));
      savedY.set(Math.min(Math.max(y.get(), -maxY), maxY));
      scheduleOnRN(report, true);
    },
  });

  // Moves a zoomed image; off when not zoomed, so swipes page instead.
  const pan = usePanGesture({
    enabled: zoomed,
    maxPointers: 1,
    onUpdate: (e) => {
      'worklet';
      const maxX = Math.max((shownW * scale.get() - width) / 2, 0);
      const maxY = Math.max((shownH * scale.get() - height) / 2, 0);
      x.set(Math.min(Math.max(savedX.get() + e.translationX, -maxX), maxX));
      y.set(Math.min(Math.max(savedY.get() + e.translationY, -maxY), maxY));
    },
    onDeactivate: () => {
      'worklet';
      savedX.set(x.get());
      savedY.set(y.get());
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: () => {
      'worklet';
      if (scale.get() > 1.01) {
        scale.set(withTiming(1));
        x.set(withTiming(0));
        y.set(withTiming(0));
        savedScale.set(1);
        savedX.set(0);
        savedY.set(0);
        scheduleOnRN(report, false);
      } else {
        scale.set(withTiming(DOUBLE_TAP_SCALE));
        savedScale.set(DOUBLE_TAP_SCALE);
        scheduleOnRN(report, true);
      }
    },
  });

  const gestures = useSimultaneousGestures(pinch, pan, doubleTap);
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: scale.get() }],
  }));

  return (
    <GestureDetector gesture={gestures}>
      <Animated.View style={[{ width, height }, style]}>
        <Image
          key={reduceMotion ? 'still' : 'moving'}
          source={image.source}
          recyclingKey={image.key}
          autoplay={!reduceMotion}
          contentFit="contain"
          style={StyleSheet.absoluteFill}
          accessible
          accessibilityLabel={imageLabel(image)}
          accessibilityHint="Pinch or double-tap to zoom"
        />
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  top: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  button: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.4)' },
  count: { color: '#fff', fontSize: 15, fontWeight: '600' },
  bottom: { position: 'absolute', bottom: 0, left: 0, right: 0, flexDirection: 'row', justifyContent: 'space-around', paddingTop: 12, backgroundColor: 'rgba(0,0,0,0.4)' },
  action: { alignItems: 'center', gap: 4, minWidth: 72 },
  actionText: { color: '#fff', fontSize: 13 },
  note: { position: 'absolute', alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: 'rgba(40,40,40,0.9)' },
  noteText: { color: '#fff', fontSize: 14 },
});
