import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { Drawer } from '@base-ui/react/drawer';
import type { ReactNode } from 'react';

import { cn } from '@/lib/cn';
import { useIsPhone } from '@/lib/media';

import { Button } from './button';

const SCRIM = 'fixed inset-0 z-40 bg-scrim';

/**
 * A modal task: centred on a wide screen (it scales in from the middle, as modals
 * have no trigger to grow from), a bottom sheet on a phone that follows the finger
 * and can be flicked away. The motion is `.sheet-modal` and `.drawer` in
 * `index.css`. Pass `instant` when a keyboard shortcut opened it: keyboard actions
 * never animate.
 */
export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width = 'regular',
  instant,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'confirm' | 'regular' | 'wide';
  instant?: boolean;
}) {
  const phone = useIsPhone();
  if (phone) {
    return (
      <Drawer.Root open={open} onOpenChange={onOpenChange} swipeDirection="down">
        <Drawer.Portal>
          <Drawer.Backdrop className={cn(SCRIM, 'drawer-scrim', instant && 'instant')} />
          <Drawer.Viewport className="fixed inset-0 z-50 flex items-end">
            <Drawer.Popup
              className={cn(
                'drawer flex max-h-[92dvh] w-full flex-col rounded-t-panel bg-base shadow-window outline-none',
                // Phones without a home indicator report no inset; the sheet still keeps a gap at the edge.
                'pb-[max(env(safe-area-inset-bottom),var(--space-s))]',
                instant && 'instant',
              )}
            >
              <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-pill bg-track" aria-hidden />
              <Drawer.Content className="flex min-h-0 flex-1 flex-col">
                <header className="px-5 pt-3 pb-2">
                  <Drawer.Title className="text-panel font-semibold tracking-(--type-panel-title-tracking) text-balance text-primary">
                    {title}
                  </Drawer.Title>
                  {description && (
                    <Drawer.Description className="mt-1 text-pretty text-secondary">
                      {description}
                    </Drawer.Description>
                  )}
                </header>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">
                  {children}
                </div>
                {footer && (
                  <footer className="flex flex-col-reverse gap-4 border-t border-hairline px-5 py-3">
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
        <BaseDialog.Backdrop className={cn(SCRIM, 'sheet-scrim', instant && 'instant')} />
        <BaseDialog.Popup
          className={cn(
            'fixed top-1/2 left-1/2 z-50 flex max-h-[min(85dvh,var(--size-settings-window-max-height))] -translate-x-1/2 -translate-y-1/2 flex-col',
            'sheet-modal rounded-panel bg-base shadow-window border border-hairline outline-none',
            instant && 'instant',
            width === 'confirm' && 'w-(--size-sheet-confirmation-width)',
            width === 'regular' && 'w-(--size-sheet-width)',
            width === 'wide' &&
              'w-[min(calc(100vw-var(--space-xxl)*2),calc(var(--size-sheet-width)*1.5))]',
          )}
        >
          <header className="px-6 pt-5 pb-3">
            <BaseDialog.Title className="text-panel font-semibold tracking-(--type-panel-title-tracking) text-balance text-primary">
              {title}
            </BaseDialog.Title>
            {description && (
              <BaseDialog.Description className="mt-1 text-pretty text-secondary">
                {description}
              </BaseDialog.Description>
            )}
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5">{children}</div>
          {footer && (
            <footer className="flex flex-wrap justify-end gap-2 border-t border-hairline px-6 py-3">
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
