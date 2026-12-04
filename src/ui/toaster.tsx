import { Toaster as Sonner } from 'sonner';

import { useIsPhone } from '@/lib/media';

/** Space between stacked toasts: the kit's `space.s`. */
const TOAST_GAP = 8;

/**
 * Toasts in the kit's look on a solid surface, so nothing shows through. On a
 * wide screen they sit bottom right, clear of centred sheets and their buttons;
 * on a phone at the top, since sheets and the tab bar own the bottom.
 */
export function Toaster() {
  const phone = useIsPhone();
  return (
    <Sonner
      position={phone ? 'top-center' : 'bottom-right'}
      gap={TOAST_GAP}
      toastOptions={{
        unstyled: false,
        classNames: {
          toast: '!bg-base !text-primary !border-hairline !shadow-menu !rounded-menu !font-sans',
          description: '!text-secondary',
          actionButton: '!bg-action !text-on-action',
        },
      }}
    />
  );
}
