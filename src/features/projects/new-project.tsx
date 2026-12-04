import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Delete02Icon } from '@hugeicons/core-free-icons';
import { useId, useState } from 'react';
import { toast } from 'sonner';

import { currentVersion } from '@/core/merge';
import { newId, type Project } from '@/core/model';
import { Button } from '@/ui/button';
import { Confirm, Sheet } from '@/ui/dialog';
import { FormField, TextInput } from '@/ui/field';
import { ProjectDot } from '@/ui/tag';
import { useSession } from '@/vault/react';

import { setUi, useUi } from '../ui-state';
import { useVault } from '../vault-hooks';

/**
 * The hues a project can pick, spaced around the colour wheel so neighbours in the
 * sidebar stay easy to tell apart. Names are the swatches' accessible names.
 */
export const PROJECT_HUES: readonly { hue: number; name: string }[] = [
  { hue: 25, name: 'Red' },
  { hue: 60, name: 'Orange' },
  { hue: 95, name: 'Yellow' },
  { hue: 145, name: 'Green' },
  { hue: 185, name: 'Teal' },
  { hue: 230, name: 'Blue' },
  { hue: 270, name: 'Indigo' },
  { hue: 310, name: 'Purple' },
  { hue: 350, name: 'Pink' },
];

/** The hue used when every swatch is taken: the first one. */
const DEFAULT_HUE = 25;

/** The first hue no project uses yet, so a new project stands out without picking. */
function freeHue(projects: readonly Project[]): number {
  const used = new Set(projects.map((p) => p.hue));
  return PROJECT_HUES.find((h) => !used.has(h.hue))?.hue ?? DEFAULT_HUE;
}

export interface NewProjectSheetProps {
  /**
   * Controlled use, for opening it from inside another sheet (the editor): a sheet
   * rendered inside another one nests properly, so pressing in it doesn't count as
   * pressing outside the first. Without these it follows `useUi().newProject`.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Called with the new project's id after it's saved. */
  onCreated?: (id: string) => void;
  /** Edit this project instead: rename it, recolour it or delete it. */
  projectId?: string;
}

/** Creates a project (a name and a colour), or edits one when given `projectId`. */
export function NewProjectSheet({
  open,
  onOpenChange,
  onCreated,
  projectId,
}: NewProjectSheetProps) {
  const ui = useUi();
  const controlled = open !== undefined;
  const isOpen = controlled ? open : ui.newProject;
  const setOpen = (next: boolean) =>
    controlled ? onOpenChange?.(next) : setUi({ newProject: next });
  // A fresh form each time it opens; the key changes only on opening, so closing
  // keeps the content in place while the sheet animates out.
  const [opened, setOpened] = useState({ open: isOpen, count: 0 });
  if (opened.open !== isOpen) setOpened({ open: isOpen, count: opened.count + (isOpen ? 1 : 0) });

  return (
    <ProjectForm
      key={opened.count}
      open={isOpen}
      setOpen={setOpen}
      onCreated={onCreated}
      projectId={projectId}
    />
  );
}

function ProjectForm({
  open,
  setOpen,
  onCreated,
  projectId,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  onCreated?: (id: string) => void;
  projectId?: string;
}) {
  const vault = useVault();
  const { session } = useSession();
  const formId = useId();
  const existing = projectId ? vault.projects.find((p) => p.id === projectId) : undefined;
  const [name, setName] = useState(existing?.name ?? '');
  const [hue, setHue] = useState(existing?.hue ?? freeHue(vault.projects));
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const trimmed = name.trim();
  const taken = vault.projects.some(
    (p) => p.id !== existing?.id && p.name.toLowerCase() === trimmed.toLowerCase(),
  );
  const error = !trimmed
    ? 'Give the project a name.'
    : taken
      ? 'A project already has this name.'
      : undefined;
  const inUse = existing
    ? Object.values(vault.credentials).filter((c) => currentVersion(c).project === existing.id)
        .length
    : 0;

  async function submit() {
    setSubmitted(true);
    if (error || saving) return;
    setSaving(true);
    const id = existing?.id ?? newId();
    try {
      await session.save((draft) => {
        const current = draft.projects.find((p) => p.id === id);
        if (current) {
          current.name = trimmed;
          current.hue = hue;
        } else {
          draft.projects.push({ id, name: trimmed, hue });
        }
      });
      setOpen(false);
      if (!existing) onCreated?.(id);
    } catch {
      toast.error('Couldn’t save the project. Try again.');
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!existing) return;
    try {
      await session.save((draft) => {
        draft.projects = draft.projects.filter((p) => p.id !== existing.id);
      });
      setOpen(false);
      toast.success(`${existing.name} deleted`);
    } catch {
      toast.error('Couldn’t delete the project. Try again.');
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={setOpen}
      title={existing ? 'Edit project' : 'New project'}
      width="confirm"
      footer={
        <>
          {existing && (
            <Button
              variant="ghost"
              icon={Delete02Icon}
              className="mr-auto text-danger"
              onClick={() => setConfirmDelete(true)}
            >
              Delete
            </Button>
          )}
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} disabled={saving}>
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
          <TextInput
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            placeholder="Splito"
            autoComplete="off"
          />
        </FormField>
        <div className="flex flex-col gap-1.5">
          <span id={`${formId}-colour`} className="text-callout font-medium text-secondary">
            Colour
          </span>
          <RadioGroup
            value={hue}
            onValueChange={(value) => setHue(value)}
            aria-labelledby={`${formId}-colour`}
            className="flex flex-wrap gap-1"
          >
            {PROJECT_HUES.map((option) => (
              <Radio.Root
                key={option.hue}
                value={option.hue}
                aria-label={option.name}
                className="pressable flex size-8 items-center justify-center rounded-pill outline-offset-0 hover:bg-card data-checked:bg-card data-checked:ring-2 data-checked:ring-boundary max-md:size-(--size-touch-target)"
              >
                <ProjectDot hue={option.hue} className="size-4" />
              </Radio.Root>
            ))}
          </RadioGroup>
        </div>
      </form>
      {existing && (
        <Confirm
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={`Delete ${existing.name}?`}
          description={
            inUse > 0
              ? `${inUse === 1 ? '1 credential is' : `${inUse} credentials are`} in it. They stay in the vault with no project.`
              : 'No credentials are in it.'
          }
          confirmLabel="Delete"
          danger
          onConfirm={() => void remove()}
        />
      )}
    </Sheet>
  );
}
