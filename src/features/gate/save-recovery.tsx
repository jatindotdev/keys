import { Copy01Icon, Download01Icon, PrinterIcon } from '@hugeicons/core-free-icons';
import { useId, useState } from 'react';

import { copySecret } from '@/lib/clipboard';
import { Button } from '@/ui/button';
import { Checkbox } from '@/ui/checkbox';

import { GateLayout, StepTitle } from './gate-layout';

/** Seconds before a copied recovery key is cleared from the clipboard. */
const RECOVERY_CLIPBOARD_SECONDS = 60;

export function groupsOf(key: string): string[] {
  return key.split('-');
}

function RecoveryKeyBlock({ recoveryKey }: { recoveryKey: string }) {
  return (
    <div className="value grid grid-cols-2 gap-x-4 gap-y-2 rounded-card border border-hairline bg-card p-4 text-section text-primary sm:grid-cols-4">
      {groupsOf(recoveryKey).map((group, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- groups can repeat; their place is their identity
        <span key={index} className="flex items-baseline gap-2">
          <span className="w-4 text-right text-caption text-secondary tabular">{index + 1}</span>
          {group}
        </span>
      ))}
    </div>
  );
}

/** Shows a new recovery key once, with the ways to keep it. Setup and replacing share it. */
export function SaveRecovery({
  title,
  lead,
  recoveryKey,
  onNext,
  onCancel,
  steady,
}: {
  title: string;
  lead: string;
  recoveryKey: string;
  onNext: () => void;
  onCancel?: () => void;
  /** See `GateLayout`. */
  steady?: boolean;
}) {
  const [saved, setSaved] = useState(false);
  const checkboxId = useId();

  function download() {
    const text = `Keys recovery key\n\n${recoveryKey}\n\nThis opens your vault if every passkey is lost. Keep it offline.\nWith the age tool: age -d keys/recovery.age (type the key above).\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'keys-recovery-key.txt';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <GateLayout steady={steady}>
      <div className="flex flex-col gap-2">
        <StepTitle>{title}</StepTitle>
        <p className="leading-reading text-secondary">{lead}</p>
      </div>
      <RecoveryKeyBlock recoveryKey={recoveryKey} />
      <div className="flex flex-wrap gap-2">
        <Button icon={PrinterIcon} onClick={() => window.print()}>
          Print
        </Button>
        <Button icon={Download01Icon} onClick={download}>
          Download
        </Button>
        <Button
          icon={Copy01Icon}
          onClick={() => void copySecret(recoveryKey, 'Recovery key', RECOVERY_CLIPBOARD_SECONDS)}
        >
          Copy
        </Button>
      </div>
      <label htmlFor={checkboxId} className="flex items-center gap-2.5 text-primary">
        <Checkbox
          id={checkboxId}
          checked={saved}
          onChange={setSaved}
          label="I saved my recovery key"
        />
        I saved my recovery key
      </label>
      <div className="flex items-center gap-3 max-md:flex-wrap">
        <Button
          variant="primary"
          size="hero"
          disabled={!saved}
          onClick={onNext}
          className="max-md:flex-1"
        >
          Continue
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </GateLayout>
  );
}
