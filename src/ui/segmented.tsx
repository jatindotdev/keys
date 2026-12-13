import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';

import { cn } from '@/lib/cn';

/** The kit's segmented control: one choice from a few, as a row of pills. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string }[];
  label: string;
  className?: string;
}) {
  return (
    <ToggleGroup
      value={[value]}
      onValueChange={(next: string[]) => {
        const picked = options.find((option) => option.value === next[0]);
        if (picked) onChange(picked.value);
      }}
      aria-label={label}
      className={cn('inline-flex rounded-control bg-track p-0.5', className)}
    >
      {options.map((option) => (
        <Toggle
          key={option.value}
          value={option.value}
          className="pressable touch-hit h-6 rounded-sm px-2.5 max-md:min-w-(--size-touch-target) text-callout font-medium text-secondary transition-[background-color,color,box-shadow,transform] duration-(--motion-duration-hover) ease-out data-pressed:bg-pill data-pressed:text-primary data-pressed:shadow-knob"
        >
          {option.label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
