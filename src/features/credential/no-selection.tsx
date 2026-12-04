import { Key01Icon } from '@hugeicons/core-free-icons';

import { MOD_KEY } from '@/lib/media';
import { EmptyState } from '@/ui/empty-state';
import { Kbd } from '@/ui/kbd';

/** The detail pane before anything is picked. */
export function NoSelection() {
  return (
    <EmptyState icon={Key01Icon} title="Pick a credential">
      <span className="inline-flex flex-wrap items-center justify-center gap-1.5">
        Or press <Kbd>{`${MOD_KEY}K`}</Kbd> to find one, <Kbd>N</Kbd> to add one.
      </span>
    </EmptyState>
  );
}
