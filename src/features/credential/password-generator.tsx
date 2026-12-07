import { Slider } from '@base-ui/react/slider';
import { RefreshIcon } from '@hugeicons/core-free-icons';
import { useState, type ReactNode } from 'react';

import {
  DEFAULT_PASSWORD_OPTIONS,
  estimateStrength,
  generatePassword,
  PASSPHRASE_WORDS_MAX,
  PASSPHRASE_WORDS_MIN,
  PASSWORD_LENGTH_MAX,
  PASSWORD_LENGTH_MIN,
  type PasswordMode,
  type PasswordOptions,
  type StrengthLabel,
} from '@/core/password';
import { cn } from '@/lib/cn';
import { Button, IconButton } from '@/ui/button';
import { Segmented } from '@/ui/segmented';
import { Switch } from '@/ui/switch';

const MODES: readonly { value: PasswordMode; label: string }[] = [
  { value: 'characters', label: 'Characters' },
  { value: 'passphrase', label: 'Passphrase' },
];

const STRENGTH_TONES: Record<StrengthLabel, string> = {
  Weak: 'text-danger',
  Fair: 'text-warning-text',
  Strong: 'text-good',
  'Very strong': 'text-good',
};

/**
 * Makes a password or passphrase for the credential editor. Every option change makes a new value at once,
 * so what's shown always matches the options; "Use" hands it to the editor. Nothing here animates: the
 * slider moves with arrow keys, and keyboard changes stay instant.
 */
// @action password.characters
// @action password.passphrase
// @action password.options
export function PasswordGenerator({
  onUse,
}: {
  /** Gets the options too, so the editor can rate the password as the generator did. */
  onUse: (password: string, options: PasswordOptions) => void;
}) {
  const [options, setOptions] = useState<PasswordOptions>(DEFAULT_PASSWORD_OPTIONS);
  const [password, setPassword] = useState(() => generatePassword(DEFAULT_PASSWORD_OPTIONS));
  const strength = estimateStrength(password, options);

  const change = (patch: Partial<PasswordOptions>) => {
    const next = { ...options, ...patch };
    setOptions(next);
    setPassword(generatePassword(next));
  };

  const passphrase = options.mode === 'passphrase';

  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-card bg-card p-3">
      <Segmented
        label="Kind of password"
        value={options.mode}
        onChange={(mode) => change({ mode })}
        options={MODES}
        className="self-start"
      />

      <div className="flex min-w-0 items-center gap-1 rounded-control border border-hairline bg-base py-1 pr-1 pl-3">
        <span className="value min-w-0 flex-1 text-body break-all text-primary select-all">
          {password}
        </span>
        <IconButton
          icon={RefreshIcon}
          label="New password"
          onClick={() => setPassword(generatePassword(options))}
        />
        <Button variant="primary" size="small" onClick={() => onUse(password, options)}>
          Use
        </Button>
      </div>

      {passphrase ? (
        <>
          <Range
            label="Words"
            value={options.words}
            min={PASSPHRASE_WORDS_MIN}
            max={PASSPHRASE_WORDS_MAX}
            onChange={(words) => change({ words })}
          />
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <Toggle
              label="Capitalize"
              checked={options.capitalize}
              onChange={(capitalize) => change({ capitalize })}
            />
            <Toggle
              label="Add a digit"
              checked={options.includeDigit}
              onChange={(includeDigit) => change({ includeDigit })}
            />
          </div>
        </>
      ) : (
        <>
          <Range
            label="Length"
            value={options.length}
            min={PASSWORD_LENGTH_MIN}
            max={PASSWORD_LENGTH_MAX}
            onChange={(length) => change({ length })}
          />
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <Toggle
              label="Letters"
              checked={options.letters}
              onChange={(letters) => change({ letters })}
            />
            <Toggle
              label="Digits"
              checked={options.digits}
              onChange={(digits) => change({ digits })}
            />
            <Toggle
              label="Symbols"
              checked={options.symbols}
              onChange={(symbols) => change({ symbols })}
            />
            <Toggle
              label="Avoid look-alikes"
              checked={options.avoidLookAlikes}
              onChange={(avoidLookAlikes) => change({ avoidLookAlikes })}
            />
          </div>
        </>
      )}

      <p className="text-caption text-secondary tabular">
        <span className={cn('font-medium', STRENGTH_TONES[strength.label])}>{strength.label}</span>
        {` · ${Math.round(strength.bits)} bits`}
      </p>
    </div>
  );
}

/** A labelled switch. The whole row is the label, so the text toggles it too. */
function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-callout text-primary select-none">
      <Switch checked={checked} onChange={onChange} label={label} />
      {label}
    </label>
  );
}

/**
 * A labelled whole-number slider with its value beside the label. No transitions on the thumb or the
 * fill, so arrow keys and drags move it instantly. On a phone the control is a full touch target tall.
 */
function Range({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <Slider.Root
      value={value}
      min={min}
      max={max}
      step={1}
      onValueChange={(next) => onChange(next)}
      className="flex flex-col gap-1"
    >
      <div className="flex items-center justify-between text-callout">
        <Slider.Label className="text-primary">{label}</Slider.Label>
        <Slider.Value className="value text-secondary" />
      </div>
      <Slider.Control className="flex h-5 touch-none items-center select-none max-md:h-(--size-touch-target)">
        <Slider.Track className="h-1 w-full rounded-pill bg-track">
          <Slider.Indicator className="rounded-pill bg-action" />
          <Slider.Thumb className="size-(--size-switch-knob) rounded-pill bg-knob-off shadow-knob has-focus-visible:outline-(length:--border-focus-ring) has-focus-visible:outline-offset-(length:--border-focus-offset) has-focus-visible:outline-focus" />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  );
}
