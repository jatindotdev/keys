import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Tick02Icon } from '@hugeicons/core-free-icons';

import { Icon } from './icon';

export function Checkbox({
  checked,
  onChange,
  label,
  id,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  /** Lets a visible `<label htmlFor>` toggle the box when its text is clicked. */
  id?: string;
}) {
  return (
    <BaseCheckbox.Root
      id={id}
      checked={checked}
      onCheckedChange={onChange}
      aria-label={label}
      className="pressable relative inline-flex size-4 shrink-0 before:absolute before:-inset-2 before:content-[''] items-center justify-center rounded-xs border border-boundary bg-base text-on-action data-checked:border-action data-checked:bg-action max-md:size-5"
    >
      <BaseCheckbox.Indicator className="flex">
        <Icon icon={Tick02Icon} size="body" />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}
