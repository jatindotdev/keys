import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import type { ReactElement, ReactNode } from 'react';

/** How long the pointer rests before the first tooltip opens. */
const OPEN_DELAY_MS = 500;

/**
 * Wrap the app once: after the first tooltip opens, neighbouring ones open
 * instantly with no animation, so moving along a toolbar feels quick.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return <BaseTooltip.Provider delay={OPEN_DELAY_MS}>{children}</BaseTooltip.Provider>;
}

/** A small label for an icon-only control, with its shortcut. Never on touch screens. */
export function Tooltip({
  label,
  shortcut,
  children,
}: {
  label: string;
  shortcut?: ReactNode;
  children: ReactElement;
}) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner sideOffset={6}>
          <BaseTooltip.Popup className="popup tooltip flex items-center gap-1.5 rounded-sm bg-menu px-2 py-1 text-callout text-primary shadow-menu border border-hairline [@media(pointer:coarse)]:hidden">
            {label}
            {shortcut}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
