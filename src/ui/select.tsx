import { Select as BaseSelect } from '@base-ui/react/select';
import { ArrowDown01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import type { ReactNode } from 'react';

import { cn } from '@/lib/cn';

import { Icon } from './icon';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** Drawn before the label in the menu, such as a project's dot. */
  icon?: ReactNode;
}

/** The kit select: a filled trigger and a menu that grows from it. */
export function Select<T extends string>({
  value,
  onChange,
  options,
  label,
  mono,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  /** The accessible name when no visible label is tied to it. */
  label?: string;
  mono?: boolean;
  className?: string;
}) {
  return (
    <BaseSelect.Root
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
      items={options}
    >
      <BaseSelect.Trigger
        aria-label={label}
        className={cn(
          'pressable inline-flex h-(--size-select-height) transition-[background-color,transform] duration-(--keys-duration-press) ease-out min-w-(--size-select-min-width) items-center justify-between gap-2',
          'rounded-control border border-hairline bg-raised pl-(--size-select-padding-leading) pr-2 text-body text-primary',
          'hover:bg-card data-popup-open:outline-(length:--border-open-ring) data-popup-open:outline-open-ring max-md:min-h-(--size-touch-target)',
          mono && 'value',
          className,
        )}
      >
        <BaseSelect.Value />
        <BaseSelect.Icon className="text-secondary">
          <Icon icon={ArrowDown01Icon} size="row" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50">
          <BaseSelect.Popup className="popup min-w-(--anchor-width) rounded-menu border border-hairline bg-menu p-1 shadow-menu outline-none">
            {options.map((option) => (
              <BaseSelect.Item
                key={option.value}
                value={option.value}
                className={cn(
                  'flex h-(--size-select-row-height) cursor-default items-center gap-(--size-select-row-icon-gap) rounded-menu-row px-(--size-select-row-padding-x) text-body text-primary outline-none',
                  'data-highlighted:bg-highlight',
                  mono && 'value',
                )}
              >
                <span className="flex w-(--size-select-check-slot) justify-center">
                  <BaseSelect.ItemIndicator>
                    <Icon icon={Tick02Icon} size="row" />
                  </BaseSelect.ItemIndicator>
                </span>
                {option.icon}
                <BaseSelect.ItemText>{option.label}</BaseSelect.ItemText>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
