import { Alert02Icon } from '@hugeicons/core-free-icons';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/ui/button';
import { Confirm } from '@/ui/dialog';
import { Icon } from '@/ui/icon';
import { useSession } from '@/vault/react';
import { NewestChangedError, OpenFailedError, UntriedCopiesError } from '@/vault/session';
import type { ReadOnly } from '@/vault/types';

import { formatDateTime } from '../credential/format';
import { lookFurtherLabel } from '../gate/open-question';

export function readOnlyText(why: ReadOnly): string {
  const { shown } = why;
  if (why.reason === 'damaged') {
    const { untried } = why;
    const left =
      untried === 0
        ? ''
        : untried === 1
          ? ' One copy in between wasn’t tried yet.'
          : ` ${untried} copies in between weren’t tried yet.`;
    return `Read only. This is copy ${shown.version}, from ${formatDateTime(shown.savedAt)}. The newest, copy ${why.damaged.version}, can’t be opened.${left}`;
  }
  const what =
    why.change === 'older'
      ? `The server went back to copy ${why.server.version}. This is copy ${shown.version}`
      : `The server now has another copy ${why.server.version}. This is the one you opened`;
  return `Read only. ${what}, from ${formatDateTime(shown.savedAt)}. Copy what you need, then lock Keys to choose.`;
}

/** The button that makes the older copy on screen the newest, and the question it asks first. */
// @action copy.make-newest
export function MakeNewest({ why }: { why: Extract<ReadOnly, { reason: 'damaged' }> }) {
  const { session } = useSession();
  const [asking, setAsking] = useState(false);
  const { damaged, shown } = why;

  async function make() {
    try {
      const done = await session.makeNewest();
      toast.success(
        done === 'saved'
          ? `Copy ${damaged.version + 1} is the newest now`
          : `Copy ${damaged.version} opens after all. Nothing was saved.`,
      );
    } catch (error) {
      const saysWhy =
        error instanceof NewestChangedError ||
        error instanceof OpenFailedError ||
        error instanceof UntriedCopiesError;
      toast.error(saysWhy ? error.message : 'Couldn’t save. Check your connection and try again.');
    }
  }

  return (
    <>
      <Button size="small" onClick={() => setAsking(true)}>
        Make it the newest
      </Button>
      <Confirm
        open={asking}
        onOpenChange={setAsking}
        title={`Make copy ${shown.version} the newest?`}
        description={`You lose any change saved after ${formatDateTime(shown.savedAt)}. Copy ${damaged.version} stays stored, but Keys can’t open it.`}
        confirmLabel="Make it the newest"
        onConfirm={() => void make()}
      />
    </>
  );
}

/** Tries copies between the one on screen and the damaged newest; they may hold newer changes. */
// @action copy.look-further
function LookFurther({ untried, onDone }: { untried: number; onDone: () => void }) {
  const { session } = useSession();
  const [busy, setBusy] = useState(false);

  async function look() {
    if (busy) return;
    setBusy(true);
    try {
      await session.lookFurther();
      onDone();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Couldn’t look further. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button size="small" focusableWhenDisabled disabled={busy} onClick={() => void look()}>
      {lookFurtherLabel(untried)}
    </Button>
  );
}

/**
 * Stays while the open vault can only be read. It sits under the page, so nothing above
 * moves when it appears. Right after unlocking it takes focus, so it's read out first;
 * later, the status line announces it and focus stays where it is.
 */
export function ReadOnlyBanner() {
  const { snapshot, session } = useSession();
  const { readOnly } = snapshot;
  const box = useRef<HTMLElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <>
      <p role="status" className="sr-only">
        {readOnly && readOnlyText(readOnly)}
      </p>
      {readOnly && (
        <section
          ref={box}
          tabIndex={-1}
          aria-label={readOnlyText(readOnly)}
          className="mt-auto flex shrink-0 items-center gap-3 border-t border-hairline bg-warning-fill px-4 py-3 text-warning-text outline-none max-md:flex-wrap"
        >
          <Icon icon={Alert02Icon} size="large" className="shrink-0" />
          <p className="tabular min-w-0 flex-1 text-pretty">{readOnlyText(readOnly)}</p>
          <div className="flex shrink-0 max-md:w-full max-md:justify-end">
            {readOnly.reason === 'damaged' ? (
              readOnly.untried > 0 ? (
                <LookFurther untried={readOnly.untried} onDone={() => box.current?.focus()} />
              ) : (
                <MakeNewest why={readOnly} />
              )
            ) : (
              <Button size="small" onClick={() => session.lock()}>
                Lock
              </Button>
            )}
          </div>
        </section>
      )}
    </>
  );
}
