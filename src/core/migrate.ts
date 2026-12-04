import {
  DEFAULT_SETTINGS,
  isTagColour,
  TAG_COLOURS,
  type Tag,
  type TagColour,
  VAULT_FORMAT,
  type VaultDoc,
} from './model';

/**
 * Upgrading older vault documents to the current shape, in memory, every time one is
 * read. Pure and deterministic: two devices upgrading the same document get the same
 * tags with the same ids, so a save that races another device merges cleanly
 * (`rebase` in `merge.ts` matches tags and versions by id).
 *
 * Format 1 to 2 (see `VAULT_FORMAT` in `model.ts`):
 * - each project becomes a tag with the same id and name, the nearest new colour to
 *   its hue, and the folder icon;
 * - each distinct label (trimmed, compared without case) becomes a tag with the tag
 *   icon and a colour picked from its name. A label spelled like a project joins that
 *   project's tag instead. Its id is `label:` and the lowercased label, so every
 *   device makes the same one;
 * - every version, history included, gets `tags`: its project first, then its labels,
 *   without repeats. `project` and `labels` are removed, so a save writes only the new
 *   shape. A project id with no project (one deleted before) is kept as a tag id, so
 *   history can still say it was in "a deleted tag".
 */

/** The icon a project becomes. */
export const PROJECT_TAG_ICON = 'folder';
/** The icon a label becomes. */
export const LABEL_TAG_ICON = 'tag';
/** The id prefix of a tag made from a label. */
export const LABEL_TAG_PREFIX = 'label:';

/** The hue of each tag colour, for mapping old project hues. Matches `gen-colours.mjs`. */
export const TAG_COLOUR_HUES: Record<TagColour, number> = {
  lime: 130,
  green: 150,
  emerald: 168,
  teal: 188,
  cyan: 210,
  sky: 235,
  blue: 258,
  indigo: 276,
  violet: 294,
  purple: 312,
  magenta: 330,
  slate: 255,
};

/** Degrees round the colour wheel. */
const FULL_TURN = 360;

/** The tag colour nearest an old project hue. Slate is grey, so it's never the nearest hue. */
export function nearestColour(hue: number): TagColour {
  const wrapped = ((hue % FULL_TURN) + FULL_TURN) % FULL_TURN;
  let best: TagColour = 'lime';
  let bestDistance = Infinity;
  for (const colour of TAG_COLOURS) {
    if (colour === 'slate') continue;
    const d = Math.abs(TAG_COLOUR_HUES[colour] - wrapped);
    const distance = Math.min(d, FULL_TURN - d);
    if (distance < bestDistance) {
      best = colour;
      bestDistance = distance;
    }
  }
  return best;
}

/** A colour for a label tag, from its name, so the same label gets the same colour everywhere. */
export function colourForName(name: string): TagColour {
  let hash = 0;
  for (const ch of name.toLowerCase()) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return TAG_COLOURS[hash % TAG_COLOURS.length] ?? 'slate';
}

interface LegacyProject {
  id: string;
  name: string;
  hue: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function legacyProjects(value: unknown): LegacyProject[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((p: unknown) =>
    isRecord(p) && typeof p.id === 'string' && typeof p.name === 'string'
      ? [{ id: p.id, name: p.name, hue: typeof p.hue === 'number' ? p.hue : 0 }]
      : [],
  );
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
}

/** Tags as stored, with anything malformed dropped and unknown colours kept as slate. */
function readTags(value: unknown): Tag[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((t: unknown) =>
    isRecord(t) && typeof t.id === 'string' && typeof t.name === 'string'
      ? [
          {
            id: t.id,
            name: t.name,
            icon: typeof t.icon === 'string' ? t.icon : LABEL_TAG_ICON,
            colour: isTagColour(t.colour) ? t.colour : 'slate',
          },
        ]
      : [],
  );
}

/** Each version's tag ids: its project, then its labels' tags, without repeats. */
function versionTags(
  v: Record<string, unknown>,
  labelTag: (label: string) => string | undefined,
): string[] {
  const out: string[] = [];
  if (typeof v.project === 'string' && v.project) out.push(v.project);
  for (const label of stringList(v.labels)) {
    const id = labelTag(label);
    if (id) out.push(id);
  }
  return [...new Set(out)];
}

/**
 * The document in the current shape. `doc` is a parsed format 1 or 2 document that
 * already passed the shape check (`format`, `credentials`, `settings`). Never mutates
 * it. Fields a format 2 document lacks (`tags` on the vault or on a version) are
 * filled in, so a reader never meets a missing list.
 */
export function upgradeVault(doc: Record<string, unknown>): VaultDoc {
  const source = structuredClone(doc);
  const projects = legacyProjects(source.projects);
  const tags: Tag[] = readTags(source.tags);
  const byName = new Map<string, string>();
  const known = new Set(tags.map((t) => t.id));
  for (const p of projects) {
    if (!known.has(p.id)) {
      tags.push({ id: p.id, name: p.name, icon: PROJECT_TAG_ICON, colour: nearestColour(p.hue) });
      known.add(p.id);
    }
    byName.set(p.name.trim().toLowerCase(), p.id);
  }

  const labelTag = (label: string): string | undefined => {
    const name = label.trim();
    if (!name) return undefined;
    const key = name.toLowerCase();
    const existing = byName.get(key);
    if (existing) return existing;
    const id = `${LABEL_TAG_PREFIX}${key}`;
    if (!known.has(id)) {
      tags.push({ id, name, icon: LABEL_TAG_ICON, colour: colourForName(key) });
      known.add(id);
    }
    byName.set(key, id);
    return id;
  };

  const credentials = isRecord(source.credentials) ? source.credentials : {};
  for (const credential of Object.values(credentials)) {
    if (!isRecord(credential) || !Array.isArray(credential.versions)) continue;
    for (const raw of credential.versions as unknown[]) {
      if (!isRecord(raw)) continue;
      raw.tags = [...new Set([...stringList(raw.tags), ...versionTags(raw, labelTag)])];
      delete raw.project;
      delete raw.labels;
    }
  }

  delete source.projects;
  const settings = isRecord(source.settings) ? source.settings : {};
  const upgraded = {
    ...source,
    format: VAULT_FORMAT,
    credentials,
    tags,
    customKinds: Array.isArray(source.customKinds) ? source.customKinds : [],
    slots: Array.isArray(source.slots) ? source.slots : [],
    settings: { ...DEFAULT_SETTINGS, ...settings },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusted: encrypted to our own key, shape-checked by `decodeVault`, and every list filled in above
  return upgraded as unknown as VaultDoc;
}
