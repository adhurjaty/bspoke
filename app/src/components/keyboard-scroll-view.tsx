import { type ComponentRef, useEffect, useRef } from 'react';
import { Keyboard, Platform, ScrollView, type ScrollViewProps, StyleSheet, TextInput, View } from 'react-native';

import { Spacing } from '@/constants/theme';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';

const android = Platform.OS === 'android';

/**
 * A form's ScrollView that stays clear of the keyboard, by padding its bottom
 * by the keyboard's overlap, so a centred form moves up above it. (On Android,
 * edge to edge, the window doesn't resize.) Then it scrolls as far down as it
 * can while the focused field's top stays in view, so the button under the
 * field shows too when there's room. That also undoes iOS's own scroll to the
 * field, which it makes before the padding and which would leave the form too
 * high.
 *
 * Pass `sheet` for a form in an iOS sheet. A sheet lays out from its own top,
 * so the overlap can't be measured there; UIKit's own keyboard insets for the
 * ScrollView are used instead, and the same scroll follows them.
 */
export function KeyboardScrollView({
  sheet = false,
  style,
  onLayout,
  onContentSizeChange,
  onScroll,
  ...props
}: ScrollViewProps & { sheet?: boolean }) {
  const padded = android || !sheet;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewport = useRef(0);
  const content = useRef(0);
  const offset = useRef(0);

  // `extra`: how far past the content's end the ScrollView can scroll; UIKit's
  // keyboard inset in a sheet.
  const reveal = (extra = 0) => {
    const field = TextInput.State.currentlyFocusedInput();
    const inner = scroll.current?.getInnerViewRef();
    if (!field || !inner) return;
    field.measureLayout(inner, (_x, y) => {
      const top = Math.min(y - Spacing.three, content.current - viewport.current + extra);
      scroll.current?.scrollTo({ y: Math.max(0, top), animated: true });
    });
  };

  const settle = () => {
    const end = Math.max(0, content.current - viewport.current);
    if (offset.current > end) scroll.current?.scrollTo({ y: end, animated: true });
  };

  const { ref, inset } = useKeyboardInset({
    enabled: padded,
    // After the padding has shrunk the scroll view, and after the platform's
    // own scroll to a newly focused field, which would cut ours short.
    onShown: () => setTimeout(reveal, 300),
    // iOS doesn't pull a scroll offset back once the content has shrunk under
    // it, which would leave the form too high once the keyboard is gone.
    onHidden: () => setTimeout(settle, 300),
  });

  // In an iOS sheet UIKit scrolls only far enough to show the field, leaving
  // its button under the keyboard. The sheet reaches the screen's bottom, so
  // its inset is about the keyboard's height.
  useEffect(() => {
    if (padded) return;
    const sub = Keyboard.addListener('keyboardDidShow', (e) => reveal(e.endCoordinates.height));
    return () => sub.remove();
  }, [padded]);

  return (
    <View ref={ref} style={[styles.flex, { paddingBottom: inset }]}>
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={!padded}
        {...props}
        style={[styles.flex, style]}
        onLayout={(e) => {
          viewport.current = e.nativeEvent.layout.height;
          onLayout?.(e);
        }}
        scrollEventThrottle={16}
        onScroll={(e) => {
          offset.current = e.nativeEvent.contentOffset.y;
          onScroll?.(e);
        }}
        onContentSizeChange={(w, h) => {
          content.current = h;
          onContentSizeChange?.(w, h);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
