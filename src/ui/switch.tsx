import { Switch as BaseSwitch } from '@base-ui/react/switch';

/**
 * The kit switch. The knob moves on a short ease-out; no bounce. Off, the knob is white on `switchOff`
 * (`--keys-knob-off`); on, it takes `switchKnob`, the solid's label colour: near-black in dark, where white on the
 * glowing solid is about 2.3:1.
 */
export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <BaseSwitch.Root
      checked={checked}
      onCheckedChange={onChange}
      aria-label={label}
      className="pressable relative inline-flex h-(--size-switch-height) w-(--size-switch-width) shrink-0 rounded-pill bg-(--color-role-switch-off) p-(--size-switch-inset) transition-[background-color,transform] duration-(--keys-duration-pop-in) ease-out data-checked:bg-action"
    >
      <BaseSwitch.Thumb className="block size-(--size-switch-knob) rounded-pill bg-knob-off shadow-knob transition-[background-color,transform] duration-(--keys-duration-pop-in) ease-out data-checked:bg-knob data-checked:translate-x-[calc(var(--size-switch-width)-var(--size-switch-knob)-2*var(--size-switch-inset))]" />
    </BaseSwitch.Root>
  );
}
