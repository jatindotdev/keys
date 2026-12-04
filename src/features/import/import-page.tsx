import {
  ArrowLeft01Icon,
  CheckmarkCircle02Icon,
  FileTextIcon,
  FolderOpenIcon,
  Upload01Icon,
} from '@hugeicons/core-free-icons';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { toast } from 'sonner';

import { appendVersion, currentVersion } from '@/core/merge';
import { newId, type CredentialVersion, type FileRef, type Project } from '@/core/model';
import {
  recognizeFilesReport,
  recognizeText,
  type Candidate,
  type Skipped,
} from '@/core/recognize';
import { cn } from '@/lib/cn';
import { Button } from '@/ui/button';
import { Checkbox } from '@/ui/checkbox';
import { TextArea } from '@/ui/field';
import { Icon } from '@/ui/icon';
import { Select, type SelectOption } from '@/ui/select';
import { ProjectDot } from '@/ui/tag';
import { useSession } from '@/vault/react';

import { PROJECT_HUES } from '../projects/new-project';
import { useVault } from '../vault-hooks';
import {
  BY_FOLDER,
  folderDefaults,
  folderOf,
  groupByFolder,
  groupChoice,
  newChoice,
  NO_CHOICES,
  NO_PROJECT,
  normalizeName,
  pendingInUse,
  pendingKey,
  rowChoice,
  type FolderGroup,
  type PendingProject,
  type ProjectChoices,
} from './projects';
import {
  batchByFolder,
  hasFiles,
  listDrop,
  listPicked,
  readBatch,
  yieldToBrowser,
  type Listing,
} from './read-drop';
import { ReviewRow, type ReviewItem } from './review-row';

/**
 * Files recognised per pass. Small enough that a pass never blocks input for
 * long, large enough that a whole folder of siblings usually lands together.
 */
const BATCH_FILES = 40;

const HUES = PROJECT_HUES.map((h) => h.hue);

type Stage =
  | { kind: 'pick' }
  | { kind: 'reading'; done: number; total: number }
  | { kind: 'review' }
  | { kind: 'importing'; done: number; total: number }
  | { kind: 'done'; imported: number; project?: string; created: number };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function toItem(candidate: Candidate): ReviewItem {
  return { candidate, include: true, nameEdited: false, clashChoice: 'skip' };
}

/** Renames repeats among the new candidates and those already in review (" 2", " 3"). */
function dedupeAgainst(existing: ReviewItem[], incoming: Candidate[]): Candidate[] {
  const seen = new Map<string, number>();
  for (const item of existing) {
    const key = item.candidate.name.toLowerCase();
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return incoming.map((c) => {
    const key = c.name.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n > 1 ? { ...c, name: `${c.name} ${n}` } : c;
  });
}

/** Whether an item goes in when Import is pressed. */
function willImport(item: ReviewItem, clash: boolean): boolean {
  return (
    item.include &&
    item.candidate.questions.length === 0 &&
    item.candidate.name.trim() !== '' &&
    !(clash && item.clashChoice === 'skip')
  );
}

/** The picker's choices: no project, every project, then the new ones this import would make. */
function projectOptions(
  projects: readonly Project[],
  pending: readonly PendingProject[],
): SelectOption<string>[] {
  return [
    {
      value: NO_PROJECT,
      label: 'None',
      // A hollow dot, so "None" lines up with the projects and reads as no colour.
      icon: <span aria-hidden className="size-2 shrink-0 rounded-pill border border-boundary" />,
    },
    ...projects.map((p) => ({ value: p.id, label: p.name, icon: <ProjectDot hue={p.hue} /> })),
    ...pending.map((p) => ({
      value: newChoice(p.key),
      label: `New project: ${p.name}`,
      icon: <ProjectDot hue={p.hue} />,
    })),
  ];
}

/** The new credential's first version, from a reviewed candidate and its stored files. */
function firstVersion(
  c: Candidate,
  files: Record<string, FileRef>,
  project: string | undefined,
): Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'> {
  const v: Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'> = {
    kind: c.kind,
    name: c.name.trim(),
    labels: [],
    notes: '',
    fields: c.fields,
    files,
    env: c.env,
    importedFrom: c.source,
  };
  if (c.provider) v.provider = c.provider;
  if (c.providerCredential) v.providerCredential = c.providerCredential;
  if (project) v.project = project;
  if (c.environment) v.environment = c.environment;
  if (c.expiresAt) v.expiresAt = c.expiresAt;
  if (c.expiresSource) v.expiresSource = c.expiresSource;
  return v;
}

/**
 * Import: drop files or folders (or paste a `.env` or a token), review what Keys
 * recognised, answer what the files can't say, then save them all in one go.
 * Everything is read in this tab; only encrypted files and the encrypted vault
 * leave it.
 */
export function ImportPage() {
  const vault = useVault();
  const { session } = useSession();
  const navigate = useNavigate();
  const [stage, setStage] = useState<Stage>({ kind: 'pick' });
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const [choices, setChoices] = useState<ProjectChoices>(NO_CHOICES);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const stopReading = useRef(false);

  const groups = useMemo(() => groupByFolder(items, (i) => i.candidate.source), [items]);
  const { defaults, pending } = useMemo(
    () =>
      folderDefaults(
        groups.map((g) => g.folder),
        vault.projects,
        HUES,
      ),
    [groups, vault.projects],
  );
  const choiceOf = (item: ReviewItem) =>
    rowChoice(item.candidate.id, folderOf(item.candidate.source), choices, defaults);

  /** Names already used in each project (lowercased, keyed by project id or `NO_PROJECT`), for clash flags. */
  const takenNames = useMemo(() => {
    const byProject = new Map<string, Set<string>>();
    for (const credential of Object.values(vault.credentials)) {
      const v = currentVersion(credential);
      if (v.deleted) continue;
      const key = v.project ?? NO_PROJECT;
      const names = byProject.get(key) ?? new Set<string>();
      names.add(v.name.trim().toLowerCase());
      byProject.set(key, names);
    }
    return byProject;
  }, [vault.credentials]);

  const clashes = (item: ReviewItem) =>
    takenNames.get(choiceOf(item))?.has(item.candidate.name.trim().toLowerCase()) ?? false;
  const needAnswer = items.filter((i) => i.include && i.candidate.questions.length > 0).length;
  const chosen = items.filter((i) => willImport(i, clashes(i)));
  const allIncluded = items.length > 0 && items.every((i) => i.include);

  // A file dropped beside the drop target (on the sidebar, say) would make the browser open it
  // and leave Keys. While this page is open, such drops do nothing.
  useEffect(() => {
    function block(event: globalThis.DragEvent) {
      if (hasFiles(event.dataTransfer)) event.preventDefault();
    }
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  const accepting = stage.kind === 'pick' || stage.kind === 'review';

  function add(candidates: Candidate[], newSkips: Skipped[]) {
    setItems((current) => [...current, ...dedupeAgainst(current, candidates).map(toItem)]);
    setSkipped((current) => [...current, ...newSkips]);
  }

  /** Reads and recognises in folder-sized batches, yielding between them so the page stays responsive. */
  async function read(listing: Listing) {
    const total = listing.files.length;
    stopReading.current = false;
    if (total > 0) setStage({ kind: 'reading', done: 0, total });
    let done = 0;
    const found: Candidate[] = [];
    const skips: Skipped[] = [...listing.skipped];
    const stopped = () => stopReading.current;
    // One batch at a time, yielding between, is the point: it keeps the page responsive.
    for (const batch of batchByFolder(listing.files, BATCH_FILES)) {
      if (stopped()) break;
      try {
        // oxlint-disable-next-line no-await-in-loop
        const report = await recognizeFilesReport(await readBatch(batch));
        found.push(...report.candidates);
        skips.push(...report.skipped);
      } catch {
        skips.push(...batch.map((f) => ({ path: f.path, reason: 'couldn’t be read' })));
      }
      done += batch.length;
      setStage({ kind: 'reading', done, total });
      // oxlint-disable-next-line no-await-in-loop
      await yieldToBrowser();
    }
    add(found, skips);
    setStage({ kind: 'review' });
  }

  async function readPasted(text: string) {
    try {
      const candidates = await recognizeText(text);
      if (candidates.length === 0) {
        toast.error('Nothing to import in that text.');
        return false;
      }
      add(candidates, []);
      setStage({ kind: 'review' });
      return true;
    } catch {
      toast.error('Couldn’t read that text.');
      return false;
    }
  }

  /** Encrypts each chosen candidate's files, then adds every credential in one save. */
  async function runImport() {
    const picked = chosen;
    if (picked.length === 0) return;
    const pickedChoices = picked.map(choiceOf);
    const creating = pendingInUse(pending, pickedChoices).map((p) => ({ ...p, id: newId() }));
    const projectFor = (choice: string) => {
      const key = pendingKey(choice);
      if (key) return creating.find((p) => p.key === key)?.id;
      return choice === NO_PROJECT ? undefined : choice;
    };
    setStage({ kind: 'importing', done: 0, total: picked.length });
    try {
      const prepared: { candidate: Candidate; files: Record<string, FileRef> }[] = [];
      for (const [index, item] of picked.entries()) {
        const files: Record<string, FileRef> = {};
        for (const [name, bytes] of Object.entries(item.candidate.files)) {
          // Sequential so the progress line counts honestly and memory stays flat on big imports.
          // oxlint-disable-next-line no-await-in-loop
          files[name] = { id: await session.putFile(bytes), size: bytes.length };
        }
        prepared.push({ candidate: item.candidate, files });
        setStage({ kind: 'importing', done: index + 1, total: picked.length });
      }
      const resolved = pickedChoices.map(projectFor);
      let created = 0;
      let saved: (string | undefined)[] = [];
      await session.save((draft) => {
        // On a conflict this runs again on the newer vault; a project made there under the
        // same name in the meantime is reused rather than doubled.
        const ids = new Map<string, string>();
        created = 0;
        for (const p of creating) {
          const same = draft.projects.find((q) => normalizeName(q.name) === p.key);
          if (same) ids.set(p.id, same.id);
          else {
            draft.projects.push({ id: p.id, name: p.name, hue: p.hue });
            created += 1;
          }
        }
        saved = resolved.map((id) => id && (ids.get(id) ?? id));
        for (const [index, { candidate, files }] of prepared.entries()) {
          const credential = { id: newId(), versions: [] };
          appendVersion(credential, firstVersion(candidate, files, saved[index]), []);
          draft.credentials[credential.id] = credential;
        }
      });
      const shared = new Set(saved);
      const project = shared.size === 1 ? [...shared][0] : undefined;
      setStage({ kind: 'done', imported: prepared.length, project, created });
      setItems([]);
      setSkipped([]);
      setChoices(NO_CHOICES);
    } catch {
      toast.error('Couldn’t import. Nothing was added. Check your connection and try again.');
      setStage({ kind: 'review' });
    }
  }

  function reset() {
    setItems([]);
    setSkipped([]);
    setChoices(NO_CHOICES);
    setStage({ kind: 'pick' });
  }

  const dropHandlers = {
    onDragEnter(event: DragEvent) {
      if (!accepting || !hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    },
    onDragOver(event: DragEvent) {
      if (!accepting || !hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave() {
      if (dragDepth.current === 0) return;
      dragDepth.current -= 1;
      if (dragDepth.current === 0) setDragging(false);
    },
    onDrop(event: DragEvent) {
      if (!accepting || !hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      void listDrop(event.dataTransfer).then(read, () =>
        toast.error('Couldn’t read what was dropped.'),
      );
    },
  };

  return (
    <div {...dropHandlers} className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-(--keys-detail-max) flex-1 flex-col gap-5 px-6 pt-5 pb-12 max-md:px-4 max-md:pt-[max(env(safe-area-inset-top),var(--space-l))]">
        <header className="flex flex-col gap-1">
          <Link
            to="/"
            className="pressable -ml-2 flex items-center gap-1 self-start rounded-control px-2 py-1 text-link md:hidden"
          >
            <Icon icon={ArrowLeft01Icon} size="large" />
            Vault
          </Link>
          <h1 className="text-page font-semibold text-primary">Import</h1>
          <p className="text-secondary">
            Keys reads files here, in this tab. Only encrypted copies are stored.
          </p>
        </header>

        {stage.kind === 'pick' && (
          <PickStep
            dragging={dragging}
            onListing={(listing) => void read(listing)}
            onPaste={readPasted}
          />
        )}

        {stage.kind === 'reading' && (
          <Progress
            label={`Reading ${stage.done} of ${plural(stage.total, 'file', 'files')}…`}
            done={stage.done}
            total={stage.total}
            action={
              <Button size="small" variant="ghost" onClick={() => (stopReading.current = true)}>
                Stop
              </Button>
            }
          />
        )}

        {stage.kind === 'importing' && (
          <Progress
            label={
              stage.done < stage.total
                ? `Encrypting ${stage.done + 1} of ${stage.total}…`
                : `Saving ${plural(stage.total, 'credential', 'credentials')}…`
            }
            done={stage.done}
            total={stage.total}
          />
        )}

        {stage.kind === 'review' && (
          <ReviewStep
            items={items}
            skipped={skipped}
            needAnswer={needAnswer}
            chosenCount={chosen.length}
            allIncluded={allIncluded}
            groups={groups}
            pending={pending}
            choices={choices}
            defaults={defaults}
            onChoices={setChoices}
            clashes={clashes}
            onItem={(next) =>
              setItems((current) =>
                current.map((i) => (i.candidate.id === next.candidate.id ? next : i)),
              )
            }
            onAll={(include) => setItems((current) => current.map((i) => ({ ...i, include })))}
            onListing={(listing) => void read(listing)}
            onImport={() => void runImport()}
            onReset={reset}
          />
        )}

        {stage.kind === 'done' && (
          <div
            className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center"
            role="status"
          >
            <span className="text-success">
              <Icon icon={CheckmarkCircle02Icon} size="empty" />
            </span>
            <h2 className="text-section font-semibold text-primary">
              {plural(stage.imported, 'credential', 'credentials')} imported
            </h2>
            <p className="text-secondary">
              {stage.project
                ? `Added to ${vault.projects.find((p) => p.id === stage.project)?.name ?? 'the project'}.`
                : 'They’re in your vault now.'}
              {stage.created > 0 && ` ${plural(stage.created, 'new project', 'new projects')}.`}
            </p>
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() =>
                  void navigate({
                    to: '/',
                    search: stage.project ? { project: stage.project } : {},
                  })
                }
              >
                Show them
              </Button>
              <Button onClick={reset}>Import more</Button>
            </div>
          </div>
        )}
      </div>

      {stage.kind === 'review' && (
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-panel',
            'border-(length:--border-focus-ring) border-dashed border-action bg-base/85 solid:bg-base text-section font-medium text-primary',
            'transition-opacity ease-out',
            // In as the drag arrives, out faster once it leaves or drops.
            dragging
              ? 'opacity-100 duration-(--keys-duration-pop-in)'
              : 'opacity-0 duration-(--keys-duration-pop-out)',
          )}
        >
          Drop to add them
        </div>
      )}
    </div>
  );
}

/** A calm progress line: what's happening in words, and a thin bar. */
function Progress({
  label,
  done,
  total,
  action,
}: {
  label: string;
  done: number;
  total: number;
  action?: ReactNode;
}) {
  return (
    <div
      className="flex flex-col gap-2 rounded-card bg-card px-4 py-3"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="tabular text-callout text-primary">{label}</span>
        {action}
      </div>
      <div className="h-1 overflow-hidden rounded-pill bg-track">
        <div
          className="h-full origin-left rounded-pill bg-action transition-transform duration-(--motion-duration-fade) ease-out"
          style={{ transform: `scaleX(${total === 0 ? 0 : done / total})` }}
        />
      </div>
    </div>
  );
}

/** Sets the non-standard `webkitdirectory` attribute React doesn't type. */
function folderPicker(input: HTMLInputElement | null) {
  input?.setAttribute('webkitdirectory', '');
}

function PickStep({
  dragging,
  onListing,
  onPaste,
}: {
  dragging: boolean;
  onListing: (listing: Listing) => void;
  onPaste: (text: string) => Promise<boolean>;
}) {
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [reading, setReading] = useState(false);

  async function submitPaste() {
    if (!text.trim() || reading) return;
    setReading(true);
    const ok = await onPaste(text);
    setReading(false);
    if (ok) setText('');
  }

  function picked(input: HTMLInputElement) {
    if (input.files && input.files.length > 0) onListing(listPicked(input.files));
    input.value = '';
  }

  return (
    <>
      <section
        aria-label="Drop files"
        className={cn(
          'flex flex-col items-center gap-4 rounded-panel px-6 py-12 text-center',
          'border-(length:--border-focus-ring) border-dashed transition-colors duration-(--motion-duration-hover)',
          dragging ? 'border-action bg-highlight' : 'border-boundary',
        )}
      >
        <span
          className={cn(
            'transition-colors duration-(--motion-duration-hover)',
            dragging ? 'text-action' : 'text-secondary',
          )}
        >
          <Icon icon={Upload01Icon} size="empty" />
        </span>
        <div className="flex max-w-(--size-onboarding-text-width) flex-col gap-1">
          <h2 className="text-section font-semibold text-primary">
            {dragging ? 'Drop to read them' : 'Drop files or folders'}
          </h2>
          <p className="text-pretty leading-reading text-secondary">
            Keys, certificates, keystores, service accounts, tokens and .env files. Folders are read
            with what’s inside.
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="primary" icon={Upload01Icon} onClick={() => filesInput.current?.click()}>
            Choose files
          </Button>
          <Button icon={FolderOpenIcon} onClick={() => folderInput.current?.click()}>
            Choose folder
          </Button>
        </div>
        <input
          ref={filesInput}
          type="file"
          multiple
          hidden
          onChange={(e) => picked(e.currentTarget)}
          aria-label="Choose files"
        />
        <input
          ref={(el) => {
            folderInput.current = el;
            folderPicker(el);
          }}
          type="file"
          hidden
          onChange={(e) => picked(e.currentTarget)}
          aria-label="Choose folder"
        />
      </section>

      <section aria-label="Paste text" className="flex flex-col gap-2">
        <label
          htmlFor="import-paste"
          className="flex items-center gap-1.5 text-callout font-medium text-secondary"
        >
          <Icon icon={FileTextIcon} size="row" />
          Or paste a .env file or a single token
        </label>
        <TextArea
          id="import-paste"
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          rows={4}
          spellCheck={false}
          autoComplete="off"
          placeholder="STRIPE_SECRET_KEY=sk_live_…"
          className="value text-callout"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void submitPaste();
            }
          }}
        />
        <Button
          className="self-end"
          disabled={!text.trim() || reading}
          onClick={() => void submitPaste()}
        >
          {reading ? 'Reading…' : 'Read text'}
        </Button>
      </section>
    </>
  );
}

function ReviewStep({
  items,
  skipped,
  needAnswer,
  chosenCount,
  allIncluded,
  groups,
  pending,
  choices,
  defaults,
  onChoices,
  clashes,
  onItem,
  onAll,
  onListing,
  onImport,
  onReset,
}: {
  items: ReviewItem[];
  skipped: Skipped[];
  needAnswer: number;
  chosenCount: number;
  allIncluded: boolean;
  groups: FolderGroup<ReviewItem>[];
  pending: PendingProject[];
  choices: ProjectChoices;
  defaults: Record<string, string>;
  onChoices: (choices: ProjectChoices) => void;
  clashes: (item: ReviewItem) => boolean;
  onItem: (item: ReviewItem) => void;
  onAll: (include: boolean) => void;
  onListing: (listing: Listing) => void;
  onImport: () => void;
  onReset: () => void;
}) {
  const vault = useVault();
  const moreInput = useRef<HTMLInputElement>(null);
  const allId = useId();
  const [showSkipped, setShowSkipped] = useState(false);
  const options = projectOptions(vault.projects, pending);
  const topOptions = [
    {
      value: BY_FOLDER,
      label: 'By folder',
      icon: <span aria-hidden className="size-2 shrink-0" />,
    },
    ...options,
  ];
  const summary = [
    `${items.length} found`,
    needAnswer > 0 ? `${needAnswer} ${needAnswer === 1 ? 'needs' : 'need'} an answer` : undefined,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col">
          <h2 className="tabular text-section font-semibold text-primary" aria-live="polite">
            {summary}
          </h2>
          {skipped.length > 0 && (
            <button
              type="button"
              aria-expanded={showSkipped}
              onClick={() => setShowSkipped((s) => !s)}
              className="self-start text-callout text-link hover:underline"
            >
              {plural(skipped.length, 'file', 'files')} skipped
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 text-callout text-secondary max-md:w-full max-md:justify-between">
          <span aria-hidden>Set all</span>
          <Select
            label="Set all projects"
            value={choices.top}
            onChange={(top) => onChoices({ ...choices, top })}
            options={topOptions}
          />
        </div>
      </div>

      {showSkipped && skipped.length > 0 && (
        <ul
          className="flex flex-col gap-1 rounded-card bg-card px-4 py-3 text-caption"
          aria-label="Skipped files"
        >
          {skipped.map((s) => (
            <li key={`${s.path}-${s.reason}`} className="flex min-w-0 gap-2">
              <span className="value min-w-0 truncate text-primary">{s.path}</span>
              <span className="shrink-0 text-secondary">{s.reason}</span>
            </li>
          ))}
        </ul>
      )}

      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-card bg-card px-6 py-10 text-center">
          <p className="text-primary">Nothing Keys recognises in there.</p>
          <Button onClick={onReset}>Try other files</Button>
        </div>
      ) : (
        <div className="flex flex-col rounded-card bg-card">
          <div className="flex items-center gap-3 border-b border-hairline px-4 py-2">
            <Checkbox
              id={allId}
              checked={allIncluded}
              onChange={onAll}
              label={allIncluded ? 'Import none' : 'Import all'}
            />
            <label htmlFor={allId} className="flex-1 text-callout text-secondary">
              {allIncluded ? 'All selected' : 'Select all'}
            </label>
            <Button
              size="small"
              variant="ghost"
              icon={Upload01Icon}
              onClick={() => moreInput.current?.click()}
            >
              Add files
            </Button>
            <input
              ref={moreInput}
              type="file"
              multiple
              hidden
              aria-label="Add files"
              onChange={(e) => {
                const input = e.currentTarget;
                if (input.files && input.files.length > 0) onListing(listPicked(input.files));
                input.value = '';
              }}
            />
          </div>
          {groups.map((group) => {
            const groupValue = groupChoice(group.folder, choices, defaults);
            const fallback = groupChoice(group.folder, { ...choices, groups: {} }, defaults);
            const path = group.folder ? `${group.folder}/` : 'No folder';
            return (
              <section
                key={group.folder}
                aria-label={group.folder ? `Folder ${path}` : path}
                className="flex flex-col border-b border-hairline last:border-b-0"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-hairline bg-raised px-4 py-2">
                  <span className="flex min-w-0 flex-1 items-baseline gap-2 text-callout">
                    <span
                      className={cn(
                        'min-w-0 truncate font-medium',
                        group.folder ? 'value text-primary' : 'text-secondary',
                      )}
                    >
                      {path}
                    </span>
                    <span className="tabular shrink-0 text-secondary">{group.items.length}</span>
                  </span>
                  <ProjectPicker
                    label={
                      group.folder
                        ? `Project for folder ${path}`
                        : 'Project for files with no folder'
                    }
                    value={groupValue}
                    options={options}
                    onChange={(value) =>
                      onChoices({
                        ...choices,
                        groups: { ...choices.groups, [group.folder]: value },
                      })
                    }
                    onReset={
                      choices.groups[group.folder] !== undefined && groupValue !== fallback
                        ? () => {
                            const { [group.folder]: _, ...rest } = choices.groups;
                            onChoices({ ...choices, groups: rest });
                          }
                        : undefined
                    }
                  />
                </div>
                <ul className="flex flex-col divide-y divide-hairline">
                  {group.items.map((item) => {
                    const rowValue = choices.rows[item.candidate.id] ?? groupValue;
                    return (
                      <ReviewRow
                        key={item.candidate.id}
                        item={item}
                        clash={clashes(item)}
                        clashOutsideProjects={rowValue === NO_PROJECT}
                        customKinds={vault.customKinds}
                        warningDays={vault.settings.expiryWarningDays}
                        onChange={onItem}
                        project={
                          <ProjectPicker
                            label={`Project for ${item.candidate.name}`}
                            value={rowValue}
                            options={options}
                            onChange={(value) =>
                              onChoices({
                                ...choices,
                                rows: { ...choices.rows, [item.candidate.id]: value },
                              })
                            }
                            onReset={
                              rowValue === groupValue
                                ? undefined
                                : () => {
                                    const { [item.candidate.id]: _, ...rest } = choices.rows;
                                    onChoices({ ...choices, rows: rest });
                                  }
                            }
                          />
                        }
                      />
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      <footer className="sticky bottom-0 -mx-2 flex flex-wrap items-center justify-end gap-3 rounded-card bg-base/90 px-2 py-3 backdrop-blur-xl solid:bg-base solid:backdrop-blur-none">
        {needAnswer > 0 && (
          <span className="mr-auto text-callout text-secondary">
            {needAnswer === 1
              ? 'Answer the question above to import it.'
              : 'Answer the questions above to import those.'}
          </span>
        )}
        <Button variant="ghost" onClick={onReset}>
          Start over
        </Button>
        <Button variant="primary" disabled={chosenCount === 0} onClick={onImport}>
          {chosenCount === 0 ? 'Import' : `Import ${chosenCount}`}
        </Button>
      </footer>
    </>
  );
}

/** A compact project picker with a quiet Reset when it differs from what it would inherit. */
function ProjectPicker({
  label,
  value,
  options,
  onChange,
  onReset,
}: {
  label: string;
  value: string;
  options: SelectOption<string>[];
  onChange: (value: string) => void;
  onReset?: () => void;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2 max-md:w-full">
      <Select
        compact
        label={label}
        value={value}
        onChange={onChange}
        options={options}
        className="max-w-(--size-menu-panel-width) max-md:max-w-none max-md:flex-1"
      />
      {onReset && (
        <button
          type="button"
          onClick={onReset}
          aria-label={`Reset ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
          className="shrink-0 rounded-sm px-1 text-callout text-secondary hover:text-primary max-md:min-h-(--size-touch-target) max-md:px-2"
        >
          Reset
        </button>
      )}
    </span>
  );
}
