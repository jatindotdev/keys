import { Delete02Icon } from '@hugeicons/core-free-icons';
import { useId, useState } from 'react';
import { toast } from 'sonner';

import type { Tag } from '@/core/model';
import { deleteTag, makeTag, tagCounts, tagNameError } from '@/core/tags';
import { Button } from '@/ui/button';
import { Confirm, Sheet } from '@/ui/dialog';
import { FormField, TextInput } from '@/ui/field';
import { useSession } from '@/vault/react';

import { setUi, useUi } from '../ui-state';
import { useReadOnly, useVault } from '../vault-hooks';
import { AppearancePicker } from './appearance-picker';

/** "1 credential", "3 credentials". */
export function credentialCount(n: number): string {
  return n === 1 ? '1 credential' : `${n} credentials`;
}

/**
 * The tag sheet, opened from anywhere through `setUi({ tagSheet })`: a new tag, or an
 * existing one to rename, give another icon or colour, or delete.
 */
export function TagSheet() {
  const ui = useUi();
  const open = ui.tagSheet !== undefined;
  // Keep the last subject while the sheet animates out.
  const [subject, setSubject] = useState(ui.tagSheet);
  const [count, setCount] = useState(0);
  if (ui.tagSheet && ui.tagSheet !== subject) {
    setSubject(ui.tagSheet);
    setCount(count + 1);
  }
  const editId = subject?.mode === 'edit' ? subject.id : undefined;
  return (
    <TagForm
      key={count}
      open={open}
      onClose={() => setUi({ tagSheet: undefined })}
      tagId={editId}
    />
  );
}

/** Opens the delete confirmation for a tag, shared by the sheet and the settings list. */
// @action tag.delete
export function DeleteTagConfirm({
  tag,
  open,
  onOpenChange,
  onDeleted,
}: {
  tag: Tag | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const vault = useVault();
  const { session } = useSession();
  const inUse = tag ? (tagCounts(vault).get(tag.id) ?? 0) : 0;

  async function remove(target: Tag) {
    try {
      await session.save((draft) => {
        deleteTag(draft, target.id);
      });
      onDeleted?.();
      toast.success(`${target.name} deleted`);
    } catch {
      toast.error(`Couldn’t delete ${target.name}. Try again.`);
    }
  }

  return (
    <Confirm
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${tag?.name ?? 'tag'}?`}
      description={
        inUse > 0
          ? `Removes it from ${credentialCount(inUse)}. Nothing else changes.`
          : 'No credentials have it.'
      }
      confirmLabel="Delete"
      danger
      onConfirm={() => {
        if (tag) void remove(tag);
      }}
    />
  );
}

// @action tag.new
// @action tag.rename
// @action tag.appearance
function TagForm({ open, onClose, tagId }: { open: boolean; onClose: () => void; tagId?: string }) {
  const vault = useVault();
  const { session } = useSession();
  const formId = useId();
  const readOnly = useReadOnly();
  const existing = tagId ? vault.tags.find((t) => t.id === tagId) : undefined;
  const [fresh] = useState(() => makeTag('', vault.tags));
  const [name, setName] = useState(existing?.name ?? '');
  const [look, setLook] = useState({
    icon: existing?.icon ?? fresh.icon,
    colour: existing?.colour ?? fresh.colour,
  });
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const trimmed = name.trim();
  const error = tagNameError(trimmed, vault.tags, existing?.id);

  async function submit() {
    setSubmitted(true);
    if (error || saving || readOnly) return;
    setSaving(true);
    const id = existing?.id ?? fresh.id;
    try {
      await session.save((draft) => {
        const current = draft.tags.find((t) => t.id === id);
        if (current) Object.assign(current, { name: trimmed, ...look });
        else draft.tags.push({ id, name: trimmed, ...look });
      });
      onClose();
    } catch {
      toast.error('Couldn’t save the tag. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={existing ? 'Edit tag' : 'New tag'}
      width="confirm"
      footer={
        <>
          {existing && (
            <Button
              variant="ghost"
              icon={Delete02Icon}
              className="mr-auto text-danger"
              disabled={readOnly}
              onClick={() => setConfirmDelete(true)}
            >
              Delete
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} disabled={saving || readOnly}>
            {existing ? 'Save' : 'Create'}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <FormField label="Name" error={submitted ? error : undefined}>
          <div className="flex items-center gap-2">
            <AppearancePicker value={look} onChange={setLook} name={trimmed} />
            <TextInput
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              placeholder="Splito"
              autoComplete="off"
              className="min-w-0 flex-1"
            />
          </div>
        </FormField>
      </form>
      {existing && (
        <DeleteTagConfirm
          tag={existing}
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          onDeleted={onClose}
        />
      )}
    </Sheet>
  );
}
