import { useEffect, useRef, useState } from 'react';

import { fileNameError } from '@/core/files';
import type { FileRef } from '@/core/model';
import { TextInput } from '@/ui/field';

/**
 * Renames an attached file in place: Enter saves, Escape cancels, and leaving
 * the field saves a valid name or cancels. Names follow `fileNameError`, the
 * rule `keys file-rename` uses too.
 */
// @action file.rename
export function FileNameInput({
  name,
  files,
  onRename,
  onCancel,
}: {
  name: string;
  files: Readonly<Record<string, FileRef>>;
  /** Called with the trimmed new name, which may equal `name`. */
  onRename: (next: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  /** Set once saved or cancelled, so the blur that follows does nothing. */
  const done = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  function save(): boolean {
    const problem = fileNameError(value, files, name);
    if (problem) {
      setError(problem);
      return false;
    }
    done.current = true;
    onRename(value.trim());
    return true;
  }

  function cancel() {
    done.current = true;
    onCancel();
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <TextInput
        ref={inputRef}
        value={value}
        aria-label={`New name for ${name}`}
        aria-invalid={error ? true : undefined}
        data-invalid={error ? '' : undefined}
        spellCheck={false}
        autoComplete="off"
        className="value"
        onChange={(event) => {
          setValue(event.currentTarget.value);
          setError(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            // Enter renames the file; it must not submit the editor.
            event.preventDefault();
            save();
          } else if (event.key === 'Escape') {
            // Escape leaves the rename; it must not close the editor.
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
        onBlur={() => {
          if (done.current) return;
          if (!save()) cancel();
        }}
      />
      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
