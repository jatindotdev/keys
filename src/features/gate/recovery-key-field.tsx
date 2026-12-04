import {
  ArrowRight02Icon,
  Loading03Icon,
  ViewIcon,
  ViewOffSlashIcon,
} from '@hugeicons/core-free-icons';
import { Fragment, useState, type Ref } from 'react';

import { IconButton } from '@/ui/button';
import { Icon } from '@/ui/icon';
import { normalizeRecoveryKey, RECOVERY_KEY_CHARS } from '@/vault/recovery';

/** The printed key: seven groups of four. */
const GROUP = 4;
const GROUPS = RECOVERY_KEY_CHARS / GROUP;
/** Where the key wraps to a second row on a narrow screen: four groups, then three. */
const WRAP_AFTER = 3;

/**
 * Whether `char` can be in a recovery key, by `normalizeRecoveryKey`'s own rule (a key made of
 * only that character is a key), so the field can't drift from the parser.
 */
function isKeyCharacter(char: string): boolean {
  return normalizeRecoveryKey(char.repeat(RECOVERY_KEY_CHARS)) !== undefined;
}

/**
 * What's typed, as the field keeps it: capitals, without the spaces and dashes the parser
 * ignores, and no longer than a key. Characters keys never use are kept, so the field can
 * point at them.
 */
export function normalizeTyped(typed: string): string {
  return typed.toUpperCase().replaceAll(/[\s-]/g, '').slice(0, RECOVERY_KEY_CHARS);
}

function firstBad(key: string): string | undefined {
  return key.split('').find((char) => !isKeyCharacter(char));
}

/** The printed form when the key is whole and valid, ready to unlock with. */
export function completeKey(key: string): string | undefined {
  return normalizeRecoveryKey(key);
}

/**
 * The field's calm hint for the status line: a character keys never use, or that every group
 * is in. Undefined while typing.
 */
export function recoveryHint(key: string): { text: string; bad: boolean } | undefined {
  const bad = firstBad(key);
  if (bad !== undefined)
    return { text: `Keys never use “${bad}”. Check your saved page.`, bad: true };
  if (completeKey(key)) return { text: 'All seven groups are in.', bad: false };
  return undefined;
}

/**
 * The recovery key typed on the lock screen, drawn as the printed key (Arca's
 * `RecoveryKeyField`): seven groups of four in the code font, a pin under each group that sets
 * when the group is complete, and the next empty slot's tick as the only cursor. Visible while
 * typing, since it's copied from paper, with an eye to hide it. A real input lies over the
 * characters, so typing, paste, the phone's keyboard and screen readers all work; copying out
 * of it is refused. Enter submits, through `onSubmit`.
 */
export function RecoveryKeyField({
  value,
  onChange,
  onSubmit,
  busy,
  inputRef,
}: {
  /** What's typed, from `normalizeTyped`. */
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  busy: boolean;
  inputRef: Ref<HTMLInputElement>;
}) {
  const [hidden, setHidden] = useState(false);
  const ready = completeKey(value) !== undefined && !busy;
  const chars = value.split('');

  return (
    <div className="rk" data-complete={completeKey(value) ? '' : undefined}>
      <div className="rk-groups" aria-hidden>
        {Array.from({ length: GROUPS }, (_, group) => {
          const cells = chars.slice(group * GROUP, group * GROUP + GROUP);
          const set = cells.length === GROUP && cells.every(isKeyCharacter);
          return (
            <Fragment key={group}>
              <div className="rk-group">
                <div className="rk-cells">
                  {Array.from({ length: GROUP }, (_cell, k) => {
                    const index = group * GROUP + k;
                    const char = chars[index];
                    return (
                      <span
                        key={k}
                        className="rk-cell"
                        data-empty={char === undefined ? '' : undefined}
                        data-caret={index === chars.length ? '' : undefined}
                        data-bad={char !== undefined && !isKeyCharacter(char) ? '' : undefined}
                      >
                        {char === undefined ? '' : hidden ? '•' : char}
                      </span>
                    );
                  })}
                </div>
                <span className="rk-pin" data-set={set ? '' : undefined} />
              </div>
              {group < GROUPS - 1 && (
                <span className={group === WRAP_AFTER ? 'rk-dash rk-dash-wrap' : 'rk-dash'}>-</span>
              )}
              {group === WRAP_AFTER && <span className="rk-break" />}
            </Fragment>
          );
        })}
      </div>
      <input
        ref={inputRef}
        className="rk-input"
        value={value}
        aria-label={`Recovery key, ${RECOVERY_KEY_CHARS} characters`}
        aria-invalid={firstBad(value) !== undefined}
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        onChange={(event) => onChange(normalizeTyped(event.currentTarget.value))}
        // The field draws its own characters and its cursor is always the next empty slot, so
        // typing always goes at the end.
        onSelect={(event) => {
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onCopy={(event) => event.preventDefault()}
        onCut={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (ready) onSubmit();
          }
        }}
      />
      <div className="rk-tools">
        <IconButton
          icon={hidden ? ViewOffSlashIcon : ViewIcon}
          label={hidden ? 'Show the key' : 'Hide the key'}
          onClick={() => setHidden(!hidden)}
        />
        <button
          type="button"
          className="rk-submit pressable"
          data-ready={ready || busy ? '' : undefined}
          disabled={!ready}
          aria-label="Unlock"
          onClick={onSubmit}
        >
          <Icon
            icon={busy ? Loading03Icon : ArrowRight02Icon}
            size="row"
            className={busy ? 'rk-spin' : undefined}
          />
        </button>
      </div>
    </div>
  );
}
