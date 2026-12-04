import { Toaster as Sonner } from 'sonner';

/** Toasts in the kit's look: the menu surface, a hairline, the menu shadow. */
export function Toaster() {
  return (
    <Sonner
      position="bottom-center"
      gap={8}
      toastOptions={{
        unstyled: false,
        classNames: {
          toast: '!bg-menu !text-primary !border-hairline !shadow-menu !rounded-menu !font-sans',
          description: '!text-secondary',
          actionButton: '!bg-action !text-on-action',
        },
      }}
    />
  );
}
