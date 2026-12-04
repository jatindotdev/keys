import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Tick02Icon } from '@hugeicons/core-free-icons';

import { Icon } from './icon';

export function Checkbox({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <BaseCheckbox.Root
      checked={checked}
      onCheckedChange={onChange}
      aria-label={label}
      className="pressable inline-flex size-4 shrink-0 items-center justify-center rounded-xs border border-boundary bg-base text-on-action data-checked:border-action data-checked:bg-action max-md:size-5"
    >
      <BaseCheckbox.Indicator className="flex">
        <Icon icon={Tick02Icon} size="body" />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}
