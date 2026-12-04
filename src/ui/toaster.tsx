import { Toaster as Sonner } from 'sonner';

import { useIsPhone } from '@/lib/media';

/** Space between stacked toasts: the kit's `space.s`. */
const TOAST_GAP = 8;

/** On a phone, toasts sit this far below the top edge, and clear of the notch. */
const PHONE_OFFSET = { top: 'max(var(--space-l), env(safe-area-inset-top))' };

/**
 * Toasts in the kit's look on a solid surface, so nothing shows through. On a
 * wide screen they sit bottom right, clear of centred sheets and their buttons;
 * on a phone at the top, since sheets and the tab bar own the bottom, and swipe
 * away upward, the way they came in. They follow Keys' appearance setting
 * (Sonner's own icons and close button default to light otherwise).
 */
export function Toaster({ theme }: { theme: 'system' | 'light' | 'dark' }) {
  const phone = useIsPhone();
  return (
    <Sonner
      position={phone ? 'top-center' : 'bottom-right'}
      theme={theme}
      gap={TOAST_GAP}
      mobileOffset={PHONE_OFFSET}
      toastOptions={{
        classNames: {
          toast: '!bg-base !text-primary !border-hairline !shadow-menu !rounded-menu !font-sans',
          description: '!text-secondary',
          actionButton: '!bg-action !text-on-action',
        },
      }}
    />
  );
}
