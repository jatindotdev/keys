import { useEffect, useEffectEvent, useState, type PointerEvent } from 'react';

import { cssTimeMs } from '@/lib/css-time';

/**
 * Calls `hide` while `active` when the user looks away: the window loses focus or the tab
 * is hidden. Every shown secret uses it, the editor's included. Locking unmounts the vault
 * (`Gate`), so anything shown starts hidden again after an unlock.
 */
export function useHideWhenAway(active: boolean, hide: () => void) {
  const onAway = useEffectEvent(hide);
  useEffect(() => {
    if (!active) return undefined;
    const onBlur = () => onAway();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onAway();
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active]);
}

/**
 * Whether a secret shows, for `SecretValue` and `TotpCode`. A click (or Return or Space)
 * toggles it; on touch and pen, pressing and holding shows it while held. Once shown it
 * hides again after `motion.duration.revealed` and whenever `useHideWhenAway` says so.
 */
export function useReveal() {
  const [shown, setShown] = useState(false);
  const [peeking, setPeeking] = useState(false);
  const visible = shown || peeking;
  const hide = () => {
    setShown(false);
    setPeeking(false);
  };

  useHideWhenAway(visible, hide);
  useEffect(() => {
    if (!visible) return undefined;
    const timer = setTimeout(() => {
      setShown(false);
      setPeeking(false);
    }, cssTimeMs('--motion-duration-revealed'));
    return () => clearTimeout(timer);
  }, [visible]);

  const stopPeeking = () => setPeeking(false);
  return {
    visible,
    shown,
    /** Props for the Show button. */
    buttonProps: {
      'aria-pressed': shown,
      onClick: () => setShown((s) => !s),
      onPointerDown: (event: PointerEvent) => {
        if (event.pointerType !== 'mouse') setPeeking(true);
      },
      onPointerUp: stopPeeking,
      onPointerCancel: stopPeeking,
      onPointerLeave: stopPeeking,
    },
  };
}
