import { Cancel01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import type { CSSProperties, ReactNode } from 'react';

import { isTagColour, type Tag, type TagColour } from '@/core/model';
import { cn } from '@/lib/cn';
import { Icon, type IconSize } from '@/ui/icon';
import { Tag as Label } from '@/ui/tag';

import { tagIcon } from './tag-icons';

/** Lets inline styles set CSS custom properties (`--tag-tint`) without a cast. */
declare module 'react' {
  interface CSSProperties {
    [variable: `--${string}`]: string | number | undefined;
  }
}

/** Accessible names for the 12 colours, in the chooser's order. */
export const TAG_COLOUR_NAMES: Record<TagColour, string> = {
  lime: 'Lime',
  green: 'Green',
  emerald: 'Emerald',
  teal: 'Teal',
  cyan: 'Cyan',
  sky: 'Sky',
  blue: 'Blue',
  indigo: 'Indigo',
  violet: 'Violet',
  purple: 'Purple',
  magenta: 'Magenta',
  slate: 'Slate',
};

const known = (colour: string): TagColour => (isTagColour(colour) ? colour : 'slate');

/**
 * Points `--tag-tint`, `--tag-fg` and `--tag-dot` at one colour's variables
 * (`--keys-tag-<colour>-*` in `index.css`), so children can use `bg-(--tag-tint)` and
 * `text-(--tag-fg)` without a class per colour.
 */
export function colourStyle(colour: string): CSSProperties {
  const c = known(colour);
  return {
    '--tag-tint': `var(--keys-tag-${c}-tint)`,
    '--tag-fg': `var(--keys-tag-${c}-fg)`,
    '--tag-dot': `var(--keys-tag-${c}-dot)`,
  };
}

/** A tag's icon in its colour, without a ground: the sidebar and menus. */
export function TagMark({
  tag,
  size = 'row',
  className,
}: {
  tag: Pick<Tag, 'icon' | 'colour'>;
  size?: IconSize;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      style={colourStyle(tag.colour)}
      className={cn('inline-flex shrink-0 text-(--tag-dot)', className)}
    >
      <Icon icon={tagIcon(tag.icon)} size={size} />
    </span>
  );
}

/** A tag's icon on its tint: the appearance chooser's trigger and settings rows. */
export function TagTile({
  tag,
  className,
}: {
  tag: Pick<Tag, 'icon' | 'colour'>;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      style={colourStyle(tag.colour)}
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-sm bg-(--tag-tint) text-(--tag-fg)',
        className,
      )}
    >
      <Icon icon={tagIcon(tag.icon)} size="large" />
    </span>
  );
}

/**
 * A tag as a chip: icon and name in the tag's foreground on its tint. Long names
 * truncate and keep the full name as a tooltip. `onRemove` adds a remove button.
 */
export function TagChip({
  tag,
  onRemove,
  className,
  children,
}: {
  tag: Pick<Tag, 'icon' | 'colour' | 'name'>;
  onRemove?: () => void;
  className?: string;
  /** Replaces the name, for a chip that's a link or a Base UI part. */
  children?: ReactNode;
}) {
  return (
    <span
      style={colourStyle(tag.colour)}
      title={tag.name}
      className={cn(
        'inline-flex h-6 max-w-full min-w-0 shrink-0 items-center gap-1 rounded-xs bg-(--tag-tint) pr-1.5 pl-1 text-callout font-medium text-(--tag-fg)',
        className,
      )}
    >
      <Icon icon={tagIcon(tag.icon)} size="row" />
      {children ?? <span className="truncate">{tag.name}</span>}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${tag.name}`}
          className="-mr-1 inline-flex size-5 items-center justify-center rounded-xs hover:bg-(--tag-fg)/15"
        >
          <Icon icon={Cancel01Icon} size="body" />
        </button>
      )}
    </span>
  );
}

/**
 * A tag in a filter row, drawn as the list's own labels (`Tag` from `@/ui/tag`) at a small
 * control's height: the tag's tint, or its colour filled solid with a tick once chosen. Short
 * names get a minimum width with the content centred; long names truncate.
 */
export function TagFilterChip({
  tag,
  selected,
}: {
  tag: Pick<Tag, 'icon' | 'colour' | 'name'>;
  selected: boolean;
}) {
  return (
    <Label
      tone={selected ? 'colourStrong' : 'colour'}
      style={colourStyle(tag.colour)}
      size="control"
      className="min-w-(--keys-phone-chip-min) justify-center"
    >
      <Icon icon={selected ? Tick02Icon : tagIcon(tag.icon)} size="body" />
      <span className="truncate">{tag.name}</span>
    </Label>
  );
}
