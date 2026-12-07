import { Combobox } from '@base-ui/react/combobox';
import { Add01Icon, Cancel01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import { useId, useState } from 'react';

import type { Tag } from '@/core/model';
import { findTagByName, makeTag, tagKey } from '@/core/tags';
import { cn } from '@/lib/cn';
import { FIELD_CLASSES } from '@/ui/field';
import { Icon } from '@/ui/icon';

import { tagIcon } from './tag-icons';
import { colourStyle, TagMark } from './tag-visuals';

/** A row in the list: a tag, or the offer to make one from what was typed. */
type Item = Tag & { create?: true };

/** The id prefix of the "New tag" row, never a real tag's id. */
const CREATE_PREFIX = 'create:';

/**
 * Picks any number of tags, with type-to-create. Selected tags are chips inside the field
 * (Backspace removes the last; arrow keys reach the chips); typing filters the list, and a
 * name no tag has offers "New tag: <name>", which `onCreate` turns into a pending tag the
 * caller saves with the rest of its form (`addPendingTags` in `src/core/tags.ts`).
 */
// @action tag.new-while-assigning
export function TagPicker({
  value,
  onChange,
  tags,
  onCreate,
  label,
  placeholder = 'Add tags',
  compact,
  className,
  newTagIds,
}: {
  /** Selected tag ids, in order. */
  value: readonly string[];
  onChange: (ids: string[]) => void;
  /** Every tag that can be picked: the vault's plus the caller's pending ones. */
  tags: readonly Tag[];
  /** Called with a new tag (fresh id, default icon, a free colour) to keep as pending. */
  onCreate: (tag: Tag) => void;
  /** The accessible name when no visible label is tied to it. */
  label: string;
  placeholder?: string;
  /** A slimmer field for import rows. */
  compact?: boolean;
  className?: string;
  /** Tags in `tags` that don't exist yet (import's folder suggestions): listed as "New tag". */
  newTagIds?: ReadonlySet<string>;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const byId = new Map(tags.map((t) => [t.id, t]));
  const selected = value.flatMap((v) => {
    const tag = byId.get(v);
    return tag ? [tag] : [];
  });
  const trimmed = query.trim();
  const exact = findTagByName(trimmed, tags);
  const items: Item[] =
    trimmed && !exact
      ? [
          ...tags,
          {
            id: `${CREATE_PREFIX}${tagKey(trimmed)}`,
            name: trimmed,
            icon: 'tag',
            colour: 'slate',
            create: true,
          },
        ]
      : [...tags];

  function change(next: Item[]) {
    const made = next.find((item) => item.create);
    const ids = next.filter((item) => !item.create).map((item) => item.id);
    if (made) {
      const tag = makeTag(made.name, tags);
      onCreate(tag);
      ids.push(tag.id);
    }
    onChange(ids);
    setQuery('');
  }

  return (
    <Combobox.Root<Item, true>
      multiple
      items={items}
      value={selected}
      onValueChange={(next) => change(next)}
      inputValue={query}
      onInputValueChange={setQuery}
      isItemEqualToValue={(a, b) => a.id === b.id}
      itemToStringLabel={(item) => item.name}
      autoHighlight
    >
      <Combobox.InputGroup
        className={cn(
          FIELD_CLASSES,
          'flex cursor-text flex-wrap items-center gap-1 focus-within:outline-(length:--border-focus-ring) focus-within:outline-focus',
          compact ? 'min-h-(--size-select-height) px-1.5 py-1' : 'px-1.5 py-1',
          className,
        )}
      >
        <Combobox.Chips
          className="flex w-full min-w-0 flex-wrap items-center gap-1"
          aria-label={selected.length > 0 ? 'Selected tags' : undefined}
        >
          {selected.map((tag) => (
            <Combobox.Chip
              key={tag.id}
              style={colourStyle(tag.colour)}
              title={newTagIds?.has(tag.id) ? `New tag: ${tag.name}` : tag.name}
              aria-label={newTagIds?.has(tag.id) ? `New tag: ${tag.name}` : tag.name}
              aria-description="Backspace removes it"
              className="inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-xs bg-(--tag-tint) pl-1 text-callout font-medium text-(--tag-fg) outline-none focus-within:outline-(length:--border-focus-ring) focus-within:outline-focus data-highlighted:outline-(length:--border-focus-ring) data-highlighted:outline-focus"
            >
              <Icon icon={tagIcon(tag.icon)} size="row" />
              <span className="truncate">
                {newTagIds?.has(tag.id) ? `New tag: ${tag.name}` : tag.name}
              </span>
              <Combobox.ChipRemove
                aria-label={`Remove ${tag.name}`}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-xs hover:bg-(--tag-fg)/15"
              >
                <Icon icon={Cancel01Icon} size="body" />
              </Combobox.ChipRemove>
            </Combobox.Chip>
          ))}
          <Combobox.Input
            id={id}
            aria-label={label}
            placeholder={selected.length > 0 ? '' : placeholder}
            className="h-6 min-w-24 flex-1 bg-transparent px-1 text-body text-primary outline-none placeholder:text-secondary max-md:text-(length:--keys-phone-input)"
          />
        </Combobox.Chips>
      </Combobox.InputGroup>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} align="start" className="z-[60]">
          <Combobox.Popup className="popup max-h-(--available-height) w-(--anchor-width) min-w-(--size-menu-panel-width) overflow-y-auto overscroll-contain rounded-menu border border-hairline bg-menu p-1 shadow-menu outline-none">
            <Combobox.Empty className="px-2.5 py-2 text-callout text-secondary empty:hidden">
              {tags.length === 0 ? 'Type a name to make a tag.' : 'No tags match.'}
            </Combobox.Empty>
            <Combobox.List>
              {(item: Item) => (
                <Combobox.Item
                  key={item.id}
                  value={item}
                  className={cn(
                    'flex h-(--size-select-row-height) cursor-default items-center gap-2 rounded-(--keys-radius-menu-row) px-2 text-body text-primary outline-none',
                    'data-highlighted:bg-highlight max-md:h-(--size-touch-target)',
                  )}
                >
                  {item.create ? (
                    <>
                      <span className="flex w-(--size-select-check-slot) justify-center text-secondary">
                        <Icon icon={Add01Icon} size="row" />
                      </span>
                      <span className="min-w-0 truncate">New tag: {item.name}</span>
                    </>
                  ) : (
                    <>
                      <span className="flex w-(--size-select-check-slot) justify-center">
                        <Combobox.ItemIndicator>
                          <Icon icon={Tick02Icon} size="row" />
                        </Combobox.ItemIndicator>
                      </span>
                      <TagMark tag={item} />
                      <span className="min-w-0 truncate" title={item.name}>
                        {newTagIds?.has(item.id) ? `New tag: ${item.name}` : item.name}
                      </span>
                    </>
                  )}
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
