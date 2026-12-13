import {
  BotIcon,
  CommandLineIcon,
  ContainerIcon,
  CustomFieldIcon,
  Database01Icon,
  EncryptIcon,
  File01Icon,
  FileKeyIcon,
  FileScriptIcon,
  FolderKeyIcon,
  Key02Icon,
  LicenseIcon,
  LifebuoyIcon,
  LockPasswordIcon,
  Login01Icon,
  Mail01Icon,
  Note01Icon,
  PinCodeIcon,
  ServerStack01Icon,
  ShieldUserIcon,
  SignatureIcon,
  SmartPhone01Icon,
  Certificate01Icon,
  TokenSquareIcon,
  WebhookIcon,
} from '@hugeicons/core-free-icons';

import { CUSTOM_KIND_COLOUR, kind } from '@/core/kinds';
import type { CustomKind } from '@/core/model';
import { cn } from '@/lib/cn';
import { Icon, type IconSvgElement } from '@/ui/icon';

import { colourStyle } from './tags/tag-visuals';

/**
 * One glyph per kind, drawn in the kind's colour (`KindDef.colour`, one of the 12 tag
 * colours) on its tint, so the list reads at a glance. No brand logos: an Apple key is a
 * phone, not an apple (kit gap 9).
 */
export const KIND_ICONS: Readonly<Record<string, IconSvgElement>> = {
  token: TokenSquareIcon,
  login: Login01Icon,
  password: LockPasswordIcon,
  'access-key': Key02Icon,
  'oauth-client': ShieldUserIcon,
  'license-key': LicenseIcon,
  'webhook-secret': WebhookIcon,
  'signing-key': SignatureIcon,
  'apple.p8': SmartPhone01Icon,
  'ssh.key': CommandLineIcon,
  'gpg.key': EncryptIcon,
  totp: PinCodeIcon,
  'recovery-codes': LifebuoyIcon,
  'tls.certificate': Certificate01Icon,
  pkcs12: FileKeyIcon,
  'android.keystore': FolderKeyIcon,
  'gcp.service-account': BotIcon,
  'docker.registry': ContainerIcon,
  'database.url': Database01Icon,
  smtp: Mail01Icon,
  kubeconfig: ServerStack01Icon,
  'env.bundle': FileScriptIcon,
  note: Note01Icon,
  'generic.file': File01Icon,
};

/** Custom kinds, and kinds this build doesn't know. */
const CUSTOM_ICON = CustomFieldIcon;

/** The kind's own glyph on a tile tinted in its colour. */
export function KindGlyph({
  kindId,
  customKinds,
  size = 'regular',
}: {
  kindId: string;
  customKinds: CustomKind[];
  size?: 'regular' | 'large';
}) {
  const def = kind(kindId, customKinds);
  const icon = KIND_ICONS[kindId] ?? CUSTOM_ICON;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center bg-(--tag-tint) text-(--tag-fg)',
        size === 'regular' ? 'size-8 rounded-sm' : 'size-12 rounded-card',
      )}
      style={colourStyle(def?.colour ?? CUSTOM_KIND_COLOUR)}
      aria-hidden
    >
      <Icon icon={icon} size={size === 'regular' ? 'large' : 'glyph'} />
    </span>
  );
}
