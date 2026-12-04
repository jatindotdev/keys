import { cn } from '@/lib/cn';

const TONES = {
  default: 'border-hairline text-secondary',
  onAction: 'border-on-action/30 text-on-action',
} as const;

/**
 * A key cap for shortcut hints. Hidden on touch screens, which have no keyboard.
 * Pass `tone="onAction"` inside a primary button: `cn` doesn't merge classes, so a
 * colour passed through `className` would lose to the default one.
 */
export function Kbd({
  children,
  className,
  tone = 'default',
}: {
  children: string;
  className?: string;
  tone?: keyof typeof TONES;
}) {
  return (
    <kbd
      className={cn(
        'inline-flex min-w-4.5 h-4.5 items-center justify-center rounded-xs border px-1',
        'font-sans text-micro font-medium [@media(pointer:coarse)]:hidden',
        TONES[tone],
        className,
      )}
    >
      {children}
    </kbd>
  );
}
