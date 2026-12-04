import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { Drawer } from '@base-ui/react/drawer';
import type { ReactNode } from 'react';

import { cn } from '@/lib/cn';
import { useIsPhone } from '@/lib/media';

import { Button } from './button';

const BACKDROP = cn(
  'fixed inset-0 z-40 bg-scrim transition-opacity duration-(--keys-duration-sheet-in) ease-out',
  'data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-(--keys-duration-sheet-out)',
);

/**
 * A modal task: centred on a wide screen (it scales in from the middle, as modals
 * have no trigger to grow from), a bottom sheet on a phone that follows the finger
 * and can be flicked away.
 */
export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width = 'regular',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'confirm' | 'regular' | 'wide';
}) {
  const phone = useIsPhone();
  if (phone) {
    return (
      <Drawer.Root open={open} onOpenChange={onOpenChange} swipeDirection="down">
        <Drawer.Portal>
          <Drawer.Backdrop
            className={cn(
              BACKDROP,
              'opacity-[calc(1-var(--drawer-swipe-progress))] data-swiping:duration-0',
            )}
          />
          <Drawer.Viewport className="fixed inset-0 z-50 flex items-end">
            <Drawer.Popup
              className={cn(
                'flex max-h-[92dvh] w-full flex-col rounded-t-panel bg-base shadow-window outline-none',
                'translate-y-(--drawer-swipe-movement-y) transition-transform duration-(--keys-duration-sheet-in) ease-drawer',
                'data-starting-style:translate-y-full data-ending-style:translate-y-full data-ending-style:duration-(--keys-duration-sheet-out)',
                'data-swiping:select-none data-swiping:duration-0 pb-[env(safe-area-inset-bottom)]',
              )}
            >
              <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-pill bg-track" aria-hidden />
              <Drawer.Content className="flex min-h-0 flex-1 flex-col">
                <header className="px-5 pt-3 pb-2">
                  <Drawer.Title className="text-panel font-semibold text-primary">
                    {title}
                  </Drawer.Title>
                  {description && (
                    <Drawer.Description className="mt-1 text-secondary">
                      {description}
                    </Drawer.Description>
                  )}
                </header>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">
                  {children}
                </div>
                {footer && (
                  <footer className="flex flex-col-reverse gap-2 border-t border-hairline px-5 py-3">
                    {footer}
                  </footer>
                )}
              </Drawer.Content>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.Root>
    );
  }
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={BACKDROP} />
        <BaseDialog.Popup
          className={cn(
            'fixed top-1/2 left-1/2 z-50 flex max-h-[min(85dvh,var(--size-settings-window-max-height))] -translate-x-1/2 -translate-y-1/2 flex-col',
            'rounded-panel bg-base shadow-window border border-hairline outline-none',
            'transition-[opacity,scale] duration-(--keys-duration-pop-in) ease-out',
            'data-starting-style:scale-96 data-starting-style:opacity-0',
            'data-ending-style:scale-98 data-ending-style:opacity-0 data-ending-style:duration-(--keys-duration-pop-out)',
            width === 'confirm' && 'w-(--size-sheet-confirmation-width)',
            width === 'regular' && 'w-(--size-sheet-width)',
            width === 'wide' &&
              'w-[min(calc(100vw-var(--space-xxl)*2),calc(var(--size-sheet-width)*1.5))]',
          )}
        >
          <header className="px-6 pt-5 pb-3">
            <BaseDialog.Title className="text-panel font-semibold text-primary">
              {title}
            </BaseDialog.Title>
            {description && (
              <BaseDialog.Description className="mt-1 text-secondary">
                {description}
              </BaseDialog.Description>
            )}
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5">{children}</div>
          {footer && (
            <footer className="flex justify-end gap-2 border-t border-hairline px-6 py-3">
              {footer}
            </footer>
          )}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/** A destructive or important confirmation, always a small centred sheet. */
export function Confirm({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  danger,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      width="confirm"
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {null}
    </Sheet>
  );
}
