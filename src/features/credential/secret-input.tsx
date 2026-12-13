import { ViewIcon, ViewOffIcon } from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { cn } from '@/lib/cn';
import { IconButton } from '@/ui/button';
import { TextArea, TextInput } from '@/ui/field';
import { useHideWhenAway } from '@/ui/use-reveal';

/**
 * A value input that hides secrets until shown. Single-line secrets are password
 * inputs that password managers are told to ignore; multi-line ones (PEM blocks)
 * are masked with `-webkit-text-security`, as a text area has no password type.
 * A shown secret hides again when the user looks away (`useHideWhenAway`), but not
 * on a timer, so it never hides mid-typing.
 */
export function SecretInput({
  label,
  secret,
  multiline,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  secret: boolean;
  multiline?: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const [shown, setShown] = useState(false);
  useHideWhenAway(shown, () => setShown(false));
  const hidden = secret && !shown;
  const common = {
    value,
    placeholder,
    autoComplete: 'off',
    spellCheck: false,
    'aria-label': label,
    'data-1p-ignore': true,
    'data-lpignore': 'true',
    'data-bwignore': true,
  } as const;
  return (
    <div className="flex items-start gap-1">
      {multiline ? (
        <TextArea
          {...common}
          rows={4}
          onChange={(event) => onChange(event.currentTarget.value)}
          className={cn('value text-callout', hidden && '[-webkit-text-security:disc]')}
        />
      ) : (
        <TextInput
          {...common}
          type={hidden ? 'password' : 'text'}
          onChange={(event) => onChange(event.currentTarget.value)}
          className="value"
        />
      )}
      {secret && (
        <IconButton
          icon={shown ? ViewOffIcon : ViewIcon}
          label={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={shown}
          onClick={() => setShown((s) => !s)}
          className="mt-px shrink-0"
        />
      )}
    </div>
  );
}
