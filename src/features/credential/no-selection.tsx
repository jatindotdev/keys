import { Key01Icon } from '@hugeicons/core-free-icons';

import { MOD_KEY } from '@/lib/media';
import { EmptyState } from '@/ui/empty-state';
import { Kbd } from '@/ui/kbd';

import { useReadOnly } from '../vault-hooks';

/**
 * The detail pane before anything is picked. Centred on the window, not the pane, so it stays
 * put when the read-only banner takes the bottom of the pane.
 */
export function NoSelection() {
  const readOnly = useReadOnly();
  return (
    <div className="relative flex-1 overflow-hidden">
      <div className="absolute inset-x-0 top-[50dvh] flex -translate-y-1/2">
        <EmptyState icon={Key01Icon} title="Pick a credential">
          {/* Shortcuts only mean something with a keyboard; touch screens hide the key caps, so the whole line goes. */}
          <span className="inline-flex flex-wrap items-center justify-center gap-1.5 [@media(pointer:coarse)]:hidden">
            Or press <Kbd>{`${MOD_KEY}K`}</Kbd>{' '}
            {readOnly ? (
              'to find one.'
            ) : (
              <>
                to find one, <Kbd>N</Kbd> to add one.
              </>
            )}
          </span>
        </EmptyState>
      </div>
    </div>
  );
}
