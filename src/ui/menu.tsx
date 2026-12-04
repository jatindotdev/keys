import { Menu as BaseMenu } from '@base-ui/react/menu';
import type { ReactElement, ReactNode } from 'react';

import { cn } from '@/lib/cn';

import { Icon, type IconSvgElement } from './icon';
import { Kbd } from './kbd';

export interface MenuAction {
  label: string;
  icon?: IconSvgElement;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/** A list of actions that grows from its trigger. `null` entries draw a separator. */
export function Menu({
  trigger,
  actions,
  align = 'end',
}: {
  trigger: ReactElement;
  actions: (MenuAction | null)[];
  align?: 'start' | 'end';
}) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={4} align={align} className="z-50">
          <BaseMenu.Popup className="popup min-w-(--size-menu-panel-width) rounded-menu border border-hairline bg-menu p-1 shadow-menu outline-none">
            {actions.map((action, index) =>
              action ? (
                <BaseMenu.Item
                  key={action.label}
                  disabled={action.disabled}
                  onClick={action.onSelect}
                  className={cn(
                    'flex h-(--size-select-row-height) cursor-default items-center gap-2.5 rounded-(--keys-radius-menu-row) px-2.5 text-body outline-none',
                    'data-highlighted:bg-highlight data-disabled:opacity-(--keys-disabled-opacity) max-md:h-(--size-touch-target)',
                    action.danger ? 'text-danger' : 'text-primary',
                  )}
                >
                  {action.icon && <Icon icon={action.icon} size="row" />}
                  <span className="flex-1">{action.label}</span>
                  {action.shortcut && <Kbd>{action.shortcut}</Kbd>}
                </BaseMenu.Item>
              ) : (
                // oxlint-disable-next-line react/no-array-index-key -- separators have no identity
                <BaseMenu.Separator key={`separator-${index}`} className="my-1 h-px bg-hairline" />
              ),
            )}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export function MenuSection({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pt-2 pb-1 text-caption font-medium text-secondary">{children}</div>;
}
