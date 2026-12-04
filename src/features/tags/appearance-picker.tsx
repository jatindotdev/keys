import { Popover } from '@base-ui/react/popover';
import { Tick02Icon } from '@hugeicons/core-free-icons';
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';

import { isTagColour, TAG_COLOURS, type Tag } from '@/core/model';
import { cn } from '@/lib/cn';
import { Icon } from '@/ui/icon';

import { TAG_ICON_GROUPS } from './tag-icons';
import { colourStyle, TAG_COLOUR_NAMES, TagTile } from './tag-visuals';

/**
 * Moves focus within a grid of radio buttons by arrow keys, by where the buttons are
 * drawn: left and right step through the order, up and down go to the nearest button in
 * the row above or below (group headings break the icon grid into uneven rows). Moving
 * also selects, as radio groups do. Nothing animates.
 */
function onGridKey(event: KeyboardEvent<HTMLElement>, select: (value: string) => void) {
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const current = items.findIndex((el) => el === document.activeElement);
  if (current < 0) return;
  const here = items[current]?.getBoundingClientRect();
  if (!here) return;
  let next: HTMLButtonElement | undefined;
  switch (event.key) {
    case 'ArrowRight':
      next = items[Math.min(current + 1, items.length - 1)];
      break;
    case 'ArrowLeft':
      next = items[Math.max(current - 1, 0)];
      break;
    case 'Home':
      next = items[0];
      break;
    case 'End':
      next = items.at(-1);
      break;
    case 'ArrowDown':
    case 'ArrowUp': {
      const down = event.key === 'ArrowDown';
      const rows = items
        .map((el) => ({ el, box: el.getBoundingClientRect() }))
        .filter(({ box }) => (down ? box.top > here.bottom - 1 : box.bottom < here.top + 1));
      if (rows.length === 0) break;
      const rowTop = down
        ? Math.min(...rows.map((r) => r.box.top))
        : Math.max(...rows.map((r) => r.box.top));
      const row = rows.filter((r) => r.box.top === rowTop);
      next = row.reduce((best, r) =>
        Math.abs(r.box.left - here.left) < Math.abs(best.box.left - here.left) ? r : best,
      ).el;
      break;
    }
    default:
      return;
  }
  event.preventDefault();
  if (next && next !== items[current]) {
    next.focus();
    const value = next.dataset.value;
    if (value) select(value);
  }
}

function Swatch({
  value,
  checked,
  label,
  onSelect,
  children,
  className,
}: {
  value: string;
  checked: boolean;
  label: string;
  onSelect: (value: string) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={label}
      title={label}
      data-value={value}
      tabIndex={checked ? 0 : -1}
      onClick={() => onSelect(value)}
      className={cn(
        'relative inline-flex size-8 items-center justify-center rounded-sm outline-offset-1 hover:bg-card',
        'max-md:size-(--size-touch-target)',
        checked && 'bg-highlight',
        className,
      )}
    >
      {children}
    </button>
  );
}

/**
 * The tag's icon and colour chooser: a tile that opens a popover with the 12 colours
 * and the grouped icons, each a keyboard-navigable grid.
 */
export function AppearancePicker({
  value,
  onChange,
  name,
}: {
  value: Pick<Tag, 'icon' | 'colour'>;
  onChange: (next: Pick<Tag, 'icon' | 'colour'>) => void;
  /** The tag's name, for the trigger's accessible label. */
  name: string;
}) {
  const id = useId();
  const colourGrid = useRef<HTMLDivElement>(null);
  const setColour = (colour: string) => {
    if (isTagColour(colour)) onChange({ ...value, colour });
  };
  const setIcon = (icon: string) => onChange({ ...value, icon });
  const iconAlone = TAG_ICON_GROUPS.some((g) => g.icons.some((i) => i.id === value.icon));
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`Icon and colour${name ? ` for ${name}` : ''}`}
        className="pressable inline-flex rounded-sm outline-offset-2 hover:brightness-95 data-popup-open:outline-(length:--border-open-ring) data-popup-open:outline-open-ring"
      >
        <TagTile
          tag={value}
          className="size-(--size-field-height) max-md:size-(--size-touch-target)"
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="start" className="z-[60]">
          <Popover.Popup
            initialFocus={colourGrid}
            className="popup flex max-h-(--available-height) w-(--keys-appearance-width) max-w-(--available-width) flex-col gap-3 overflow-y-auto rounded-menu border border-hairline bg-menu p-3 shadow-menu outline-none"
          >
            <section className="flex flex-col gap-1.5">
              <h3 className="text-caption font-medium text-secondary" id={`${id}-colour`}>
                Colour
              </h3>
              <div
                ref={colourGrid}
                role="radiogroup"
                aria-labelledby={`${id}-colour`}
                tabIndex={-1}
                onFocus={(e) => {
                  // The popup focuses the group; hand focus to the checked swatch.
                  if (e.target === e.currentTarget)
                    e.currentTarget.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
                }}
                onKeyDown={(e) => onGridKey(e, setColour)}
                className="grid grid-cols-6 gap-1 outline-none"
              >
                {TAG_COLOURS.map((colour) => (
                  <Swatch
                    key={colour}
                    value={colour}
                    checked={value.colour === colour}
                    label={TAG_COLOUR_NAMES[colour]}
                    onSelect={setColour}
                  >
                    <span
                      style={colourStyle(colour)}
                      className="inline-flex size-5 items-center justify-center rounded-pill bg-(--tag-dot) text-(--tag-tint)"
                    >
                      {value.colour === colour && <Icon icon={Tick02Icon} size="body" />}
                    </span>
                  </Swatch>
                ))}
              </div>
            </section>
            <section className="flex flex-col gap-1.5">
              <h3 className="text-caption font-medium text-secondary" id={`${id}-icon`}>
                Icon
              </h3>
              <div
                role="radiogroup"
                tabIndex={-1}
                aria-labelledby={`${id}-icon`}
                style={colourStyle(value.colour)}
                onKeyDown={(e) => onGridKey(e, setIcon)}
                className="flex flex-wrap gap-x-2 gap-y-1.5"
              >
                {TAG_ICON_GROUPS.map((group, index) => (
                  <div key={group.label} className="flex flex-col gap-0.5">
                    <span className="text-micro text-secondary" aria-hidden>
                      {group.label}
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {group.icons.map((option, i) => (
                        <Swatch
                          key={option.id}
                          value={option.id}
                          checked={
                            value.icon === option.id || (!iconAlone && index === 0 && i === 0)
                          }
                          label={`${group.label}: ${option.label}`}
                          onSelect={setIcon}
                          className={cn(
                            value.icon === option.id
                              ? 'bg-(--tag-tint) text-(--tag-fg)'
                              : 'text-secondary',
                          )}
                        >
                          <Icon icon={option.icon} size="large" />
                        </Swatch>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
