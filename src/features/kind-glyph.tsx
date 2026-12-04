import {
  Certificate01Icon,
  File01Icon,
  Key01Icon,
  ServerStack01Icon,
  UserIcon,
} from '@hugeicons/core-free-icons';

import { type Family, kind } from '@/core/kinds';
import type { CustomKind } from '@/core/model';
import { cn } from '@/lib/cn';
import { Icon, type IconSvgElement } from '@/ui/icon';

/** One glyph per family of kinds, so the list reads at a glance without brand logos (kit gap 9). */
export const FAMILY_ICONS: Record<Family, IconSvgElement> = {
  secret: Key01Icon,
  account: UserIcon,
  certificate: Certificate01Icon,
  infrastructure: ServerStack01Icon,
  file: File01Icon,
};

/** The kind's family glyph on a tinted tile. */
export function KindGlyph({
  kindId,
  customKinds,
  size = 'regular',
}: {
  kindId: string;
  customKinds: CustomKind[];
  size?: 'regular' | 'large';
}) {
  const family = kind(kindId, customKinds)?.family ?? 'secret';
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-sm bg-card text-secondary',
        size === 'regular' ? 'size-8' : 'size-12 rounded-card',
      )}
      aria-hidden
    >
      <Icon
        icon={FAMILY_ICONS[family]}
        size={size === 'regular' ? 'large' : 'empty'}
        className={size === 'large' ? 'scale-60' : undefined}
      />
    </span>
  );
}
