import {
  Alert02Icon,
  AlertCircleIcon,
  CheckmarkCircle02Icon,
  InformationCircleIcon,
} from '@hugeicons/core-free-icons';
import { Toaster as Sonner } from 'sonner';

import { useIsPhone } from '@/lib/media';

import { Icon } from './icon';

/** Space between stacked toasts: the kit's `space.s`. */
const TOAST_GAP = 8;

/**
 * On a phone, toasts sit just above the tab bar. At the top they covered the
 * detail header's Back and Edit while they showed.
 */
const PHONE_OFFSET = {
  bottom: 'calc(var(--keys-phone-tabbar) + env(safe-area-inset-bottom) + var(--space-s))',
};

const ICONS = {
  success: <Icon icon={CheckmarkCircle02Icon} />,
  error: <Icon icon={AlertCircleIcon} />,
  warning: <Icon icon={Alert02Icon} />,
  info: <Icon icon={InformationCircleIcon} />,
};

/**
 * One-line pills, as wide as their text, at the bottom centre; on a phone just
 * above the tab bar, swiping away downward, the way they came in. They're listed
 * apart rather than stacked, since pills of different widths don't nest. The pill
 * itself is styled in `styles/index.css`. They follow Keys' appearance setting
 * (Sonner's own colours default to light otherwise).
 */
export function Toaster({ theme }: { theme: 'system' | 'light' | 'dark' }) {
  const phone = useIsPhone();
  return (
    <Sonner
      position="bottom-center"
      theme={theme}
      gap={TOAST_GAP}
      expand
      icons={ICONS}
      offset={phone ? PHONE_OFFSET : undefined}
      mobileOffset={PHONE_OFFSET}
    />
  );
}
