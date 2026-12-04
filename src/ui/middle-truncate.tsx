import { cn } from '@/lib/cn';

/** How many characters at the end always show by default. */
const DEFAULT_TAIL = 10;

/**
 * One line of text cut in the middle when it doesn't fit: the start shrinks with an
 * ellipsis and the last `tail` characters always show. For values, URLs, emails and file
 * names, which tell apart at their ends (an extension, a `-v2`, a token's last digits).
 * The full text is the tooltip.
 */
export function MiddleTruncate({
  text,
  tail = DEFAULT_TAIL,
  className,
}: {
  text: string;
  tail?: number;
  className?: string;
}) {
  const cut = Math.max(text.length - tail, 0);
  return (
    <span className={cn('flex min-w-0', className)} title={text}>
      <span className="truncate">{text.slice(0, cut)}</span>
      <span className="shrink-0 whitespace-pre">{text.slice(cut)}</span>
    </span>
  );
}
