import { useEffect, useMemo, useState } from 'react';

import { parseTotp } from '@/core/totp';
import { copySecret } from '@/lib/clipboard';
import { cn } from '@/lib/cn';
import { CopyButton } from '@/ui/copy-button';
import { RevealButton } from '@/ui/secret-value';
import { useReveal } from '@/ui/use-reveal';

const MS_PER_SECOND = 1000;
/** The ring's radius in the 20-unit viewBox. */
const RING_RADIUS = 8;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
/** A hidden code shows this many dots in each group, whatever its length. */
const HIDDEN_GROUP = '•••';

/**
 * The current one-time code, with a ring that empties as it runs out. The ring
 * moves linearly, since it measures time. The code is hidden like any secret until
 * revealed (`useReveal`); Copy works without revealing it.
 */
// @action credential.totp
export function TotpCode({ seed, clearAfterSeconds }: { seed: string; clearAfterSeconds: number }) {
  const totp = useMemo(() => parseTotp(seed), [seed]);
  const reveal = useReveal();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MS_PER_SECOND);
    return () => clearInterval(timer);
  }, []);
  if (!totp) return <p className="text-danger">This one-time code seed can’t be read.</p>;
  const code = totp.generate({ timestamp: now });
  const periodMs = totp.period * MS_PER_SECOND;
  const left = periodMs - (now % periodMs);
  const half = Math.floor(code.length / 2);
  // The first tick of a new period refills the ring at once; easing it back would sweep it
  // backwards for a second while the new code is already showing.
  const refilled = left > periodMs - MS_PER_SECOND;
  return (
    <div className="flex items-center gap-4 rounded-card bg-card px-4 py-3">
      <div className="flex flex-col">
        <span className="text-callout text-secondary">One-time code</span>
        {/* The ring sits on the code's line, centred on it, so it never moves when revealing. */}
        <span className="flex items-center gap-(--space-m)">
          <span className="value grid text-title font-medium tracking-widest *:col-start-1 *:row-start-1">
            {/* Holds the shown code's width, so a longer code than the dots doesn't shift the ring. */}
            <span className="invisible" aria-hidden>
              {'0'.repeat(half)}&#8201;{'0'.repeat(code.length - half)}
            </span>
            <span
              className={reveal.visible ? 'text-primary' : 'text-secondary select-none'}
              aria-live="off"
              aria-label={reveal.visible ? undefined : 'One-time code, hidden'}
            >
              {reveal.visible ? (
                <>
                  {code.slice(0, half)}&#8201;{code.slice(half)}
                </>
              ) : (
                <>
                  {HIDDEN_GROUP}&#8201;{HIDDEN_GROUP}
                </>
              )}
            </span>
          </span>
          <svg
            viewBox="0 0 20 20"
            className="size-6 shrink-0 -rotate-90 text-action"
            aria-label={`${Math.ceil(left / MS_PER_SECOND)} seconds left`}
            role="img"
          >
            <circle
              cx="10"
              cy="10"
              r={RING_RADIUS}
              fill="none"
              className="stroke-track"
              strokeWidth="2.5"
            />
            <circle
              cx="10"
              cy="10"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={RING_CIRCUMFERENCE * (1 - left / periodMs)}
              className={cn(
                // design-ok: the ring moves in step with the clock, one second at a time
                'transition-[stroke-dashoffset] duration-1000 ease-linear motion-reduce:transition-none',
                refilled && 'transition-none',
              )}
            />
          </svg>
        </span>
      </div>
      <span className="flex-1" />
      <span className="flex items-center gap-1">
        <RevealButton visible={reveal.visible} label="code" reveal={reveal} />
        <CopyButton label="Copy code" onCopy={() => copySecret(code, 'Code', clearAfterSeconds)} />
      </span>
    </div>
  );
}
