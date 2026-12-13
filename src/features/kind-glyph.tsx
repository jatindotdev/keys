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
import { type ReactNode, useState } from 'react';

import { CUSTOM_KIND_COLOUR, kind } from '@/core/kinds';
import { bundledLogo, iconHost, type Website } from '@/core/logos';
import type { CredentialVersion, CustomKind } from '@/core/model';
import { cn } from '@/lib/cn';
import { Icon, type IconSvgElement } from '@/ui/icon';

import { ICON_PATH } from '../../shared/icons';
import { colourStyle } from './tags/tag-visuals';

/**
 * One glyph per kind, drawn in the kind's colour (`KindDef.colour`, one of the 12 tag
 * colours) on its tint, so the list reads at a glance. A credential with a logo
 * (`CredentialGlyph`) shows the logo in the tile and this glyph as its corner badge.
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

const TILE = {
  regular: { tile: 'size-8 rounded-sm', logo: 'size-5', badge: '-right-1 -bottom-1 size-4' },
  large: { tile: 'size-12 rounded-card', logo: 'size-8', badge: '-right-1.5 -bottom-1.5 size-5' },
} as const;

type GlyphSize = keyof typeof TILE;

function kindVisual(kindId: string, customKinds: CustomKind[]) {
  return {
    icon: KIND_ICONS[kindId] ?? CUSTOM_ICON,
    style: colourStyle(kind(kindId, customKinds)?.colour ?? CUSTOM_KIND_COLOUR),
  };
}

/** The kind's own glyph on a tile tinted in its colour. */
export function KindGlyph({
  kindId,
  customKinds,
  size = 'regular',
}: {
  kindId: string;
  customKinds: CustomKind[];
  size?: GlyphSize;
}) {
  const { icon, style } = kindVisual(kindId, customKinds);
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center bg-(--tag-tint) text-(--tag-fg)',
        TILE[size].tile,
      )}
      style={style}
      aria-hidden
    >
      <Icon icon={icon} size={size === 'regular' ? 'large' : 'glyph'} />
    </span>
  );
}

/** A logo in the tile. The image keeps its place while it loads, so nothing moves. */
function LogoImage({ src, className }: { src: string; className: string }) {
  return <img src={src} alt="" loading="lazy" className={cn('object-contain', className)} />;
}

/** The logo's tile, with the kind glyph in its corner. */
function LogoTile({
  kindId,
  customKinds,
  size,
  plate,
  children,
}: {
  kindId: string;
  customKinds: CustomKind[];
  size: GlyphSize;
  plate?: boolean;
  children: ReactNode;
}) {
  const { icon, style } = kindVisual(kindId, customKinds);
  const { tile, badge } = TILE[size];
  return (
    <span className={cn('relative inline-flex shrink-0', tile)} aria-hidden>
      <span
        className={cn(
          'inline-flex size-full items-center justify-center rounded-[inherit] border border-hairline bg-raised',
          plate && 'dark:bg-(--keys-logo-plate)',
        )}
      >
        {children}
      </span>
      <span className={cn('absolute rounded-full bg-base p-px', badge)}>
        <span
          className="flex size-full items-center justify-center rounded-full bg-(--tag-tint) text-(--tag-fg)"
          style={style}
        >
          <Icon icon={icon} size="badge" />
        </span>
      </span>
    </span>
  );
}

/**
 * A website's own icon, through the Worker. The kind glyph holds the tile until the
 * image has loaded, and stays when there's none.
 */
function SiteGlyph({
  host,
  kindId,
  customKinds,
  size,
}: {
  host: string;
  kindId: string;
  customKinds: CustomKind[];
  size: GlyphSize;
}) {
  const [state, setState] = useState<'loading' | 'loaded' | 'missing'>('loading');
  const glyph = <KindGlyph kindId={kindId} customKinds={customKinds} size={size} />;
  if (state === 'missing') return glyph;
  return (
    <span className={cn('relative inline-flex shrink-0', TILE[size].tile)} aria-hidden>
      {state === 'loading' && glyph}
      <span className={cn('absolute inset-0', state === 'loading' && 'opacity-0')}>
        <LogoTile kindId={kindId} customKinds={customKinds} size={size} plate>
          <img
            src={`${ICON_PATH}?domain=${encodeURIComponent(host)}`}
            alt=""
            loading="lazy"
            onLoad={() => setState('loaded')}
            onError={() => setState('missing')}
            className={cn('rounded-xs object-contain', TILE[size].logo)}
          />
        </LogoTile>
      </span>
    </span>
  );
}

/**
 * A credential's mark: its provider's or website's bundled logo, else (with `remote`)
 * the website's own icon, each with the kind glyph in the corner; else the glyph alone.
 */
export function CredentialGlyph({
  version,
  customKinds,
  size = 'regular',
  remote = true,
}: {
  version: Website & Pick<CredentialVersion, 'provider'>;
  customKinds: CustomKind[];
  size?: GlyphSize;
  /** Off while the website is being typed, so half a host name is never asked for. */
  remote?: boolean;
}) {
  const logo = bundledLogo(version, customKinds);
  const shared = { kindId: version.kind, customKinds, size };
  if (!logo) {
    const host = remote ? iconHost(version, customKinds) : undefined;
    return host ? <SiteGlyph key={host} host={host} {...shared} /> : <KindGlyph {...shared} />;
  }
  const box = TILE[size].logo;
  return (
    <LogoTile {...shared} plate={logo.plate}>
      <LogoImage src={logo.src} className={cn(box, logo.darkSrc && 'dark:hidden')} />
      {logo.darkSrc && <LogoImage src={logo.darkSrc} className={cn(box, 'hidden dark:block')} />}
    </LogoTile>
  );
}
