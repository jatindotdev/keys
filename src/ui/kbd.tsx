import { cn } from '@/lib/cn';

/** A key cap for shortcut hints. Hidden on touch screens, which have no keyboard. */
export function Kbd({ children, className }: { children: string; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex min-w-4.5 h-4.5 items-center justify-center rounded-xs border border-hairline px-1',
        'font-sans text-micro font-medium text-secondary [@media(pointer:coarse)]:hidden',
        className,
      )}
    >
      {children}
    </kbd>
  );
}
