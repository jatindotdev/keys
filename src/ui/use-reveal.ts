import { useEffect, useState, type PointerEvent } from 'react';

/** How long a revealed value stays shown: the kit's `motion.duration.revealed`, read from the tokens. */
function revealedMs(): number {
  return Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--motion-duration-revealed'),
  );
}

/**
 * Whether a secret shows, for `SecretValue` and `TotpCode`. A click (or Return or Space)
 * toggles it; on touch and pen, pressing and holding shows it while held. Once shown it
 * hides again after `motion.duration.revealed`, when the window loses focus and when the
 * tab is hidden. Locking unmounts the vault (`Gate`), so it starts hidden after an unlock.
 */
export function useReveal() {
  const [shown, setShown] = useState(false);
  const [peeking, setPeeking] = useState(false);
  const visible = shown || peeking;

  useEffect(() => {
    if (!visible) return undefined;
    const hide = () => {
      setShown(false);
      setPeeking(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hide();
    };
    const timer = setTimeout(hide, revealedMs());
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('blur', hide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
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
