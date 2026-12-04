import { cn } from '@/lib/cn';

/** The Keys mark and name, set in the studio's brand face. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-2 font-brand text-page font-extrabold tracking-tight text-primary',
        className,
      )}
    >
      {/* The simplified drawing: the full seal loses its keyhole this small. */}
      <img src="/favicon.svg" alt="" className="size-7" />
      Keys
    </span>
  );
}
