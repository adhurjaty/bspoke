import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, type View } from 'react-native';

/**
 * How far the keyboard overlaps the view behind `ref`, measured in the window,
 * to pad its bottom by. KeyboardAvoidingView measures against its parent,
 * which is wrong both edge to edge on Android (the window doesn't resize) and
 * under iOS's overlaid bars. Not for inside an iOS sheet, which lays out from
 * its own top. `enabled: false` leaves it at 0. `onShown` runs once the inset
 * is known, `onHidden` once it's back to 0.
 */
export function useKeyboardInset({
  enabled = true,
  onShown,
  onHidden,
}: { enabled?: boolean; onShown?: () => void; onHidden?: () => void } = {}) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [inset, setInset] = useState(0);
  const shown = useRef(onShown);
  const hidden = useRef(onHidden);
  useEffect(() => {
    shown.current = onShown;
    hidden.current = onHidden;
  });
  useEffect(() => {
    if (!enabled) return;
    // iOS announces the keyboard before it moves; Android only once it's up.
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', (e) => {
      // The measured box includes the padding, so this holds while padded too.
      ref.current?.measureInWindow((_x, y, _w, h) => {
        setInset(Math.max(0, y + h - e.endCoordinates.screenY));
        shown.current?.();
      });
    });
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => {
      setInset(0);
      hidden.current?.();
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [enabled]);
  return { ref, inset };
}
