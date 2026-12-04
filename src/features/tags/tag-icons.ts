import {
  AiBrain01Icon,
  AiChat02Icon,
  Analytics01Icon,
  Briefcase01Icon,
  BrowserIcon,
  ChartLineData01Icon,
  CloudIcon,
  CloudServerIcon,
  CloudUploadIcon,
  CodeIcon,
  CommandLineIcon,
  ComputerIcon,
  ContainerIcon,
  CreditCardIcon,
  Database01Icon,
  FingerPrintIcon,
  Flag01Icon,
  Folder01Icon,
  GameController01Icon,
  GitBranchIcon,
  Globe02Icon,
  HardDriveIcon,
  Home01Icon,
  Key01Icon,
  LaptopIcon,
  Link01Icon,
  LockIcon,
  Mail01Icon,
  Money01Icon,
  Robot01Icon,
  Rocket01Icon,
  ServerStack01Icon,
  Shield01Icon,
  ShoppingCart01Icon,
  SmartPhone01Icon,
  SparklesIcon,
  StarIcon,
  Store01Icon,
  Tablet01Icon,
  Tag01Icon,
  TestTubeIcon,
  Wallet01Icon,
  Watch01Icon,
  WebhookIcon,
} from '@hugeicons/core-free-icons';

import type { IconSvgElement } from '@/ui/icon';

/**
 * The icons a tag can pick, grouped as the chooser shows them. Ids are stored in the
 * vault (`Tag.icon`), so they're permanent: rename the glyph, never the id. No brand
 * logos, like kind glyphs. The order pairs short groups so the chooser lays them out
 * two to a row (Apps and Web, Server and Cloud, Data and Money, AI and Devices).
 */
export const TAG_ICON_GROUPS: readonly {
  label: string;
  icons: readonly { id: string; label: string; icon: IconSvgElement }[];
}[] = [
  {
    label: 'General',
    icons: [
      { id: 'folder', label: 'Folder', icon: Folder01Icon },
      { id: 'tag', label: 'Tag', icon: Tag01Icon },
      { id: 'star', label: 'Star', icon: StarIcon },
      { id: 'flag', label: 'Flag', icon: Flag01Icon },
      { id: 'home', label: 'Home', icon: Home01Icon },
      { id: 'briefcase', label: 'Work', icon: Briefcase01Icon },
      { id: 'rocket', label: 'Launch', icon: Rocket01Icon },
      { id: 'test', label: 'Testing', icon: TestTubeIcon },
    ],
  },
  {
    label: 'Apps',
    icons: [
      { id: 'app', label: 'App', icon: SmartPhone01Icon },
      { id: 'store', label: 'Store', icon: Store01Icon },
      { id: 'game', label: 'Game', icon: GameController01Icon },
      { id: 'mail', label: 'Mail', icon: Mail01Icon },
    ],
  },
  {
    label: 'Web',
    icons: [
      { id: 'globe', label: 'Website', icon: Globe02Icon },
      { id: 'browser', label: 'Browser', icon: BrowserIcon },
      { id: 'link', label: 'Link', icon: Link01Icon },
      { id: 'webhook', label: 'Webhook', icon: WebhookIcon },
    ],
  },
  {
    label: 'Server',
    icons: [
      { id: 'server', label: 'Server', icon: ServerStack01Icon },
      { id: 'terminal', label: 'Terminal', icon: CommandLineIcon },
      { id: 'code', label: 'Code', icon: CodeIcon },
      { id: 'container', label: 'Container', icon: ContainerIcon },
      { id: 'git', label: 'Git', icon: GitBranchIcon },
    ],
  },
  {
    label: 'Cloud',
    icons: [
      { id: 'cloud', label: 'Cloud', icon: CloudIcon },
      { id: 'cloud-upload', label: 'Upload', icon: CloudUploadIcon },
      { id: 'cloud-server', label: 'Hosting', icon: CloudServerIcon },
    ],
  },
  {
    label: 'Data',
    icons: [
      { id: 'database', label: 'Database', icon: Database01Icon },
      { id: 'chart', label: 'Chart', icon: ChartLineData01Icon },
      { id: 'analytics', label: 'Analytics', icon: Analytics01Icon },
      { id: 'drive', label: 'Storage', icon: HardDriveIcon },
    ],
  },
  {
    label: 'Money',
    icons: [
      { id: 'money', label: 'Money', icon: Money01Icon },
      { id: 'card', label: 'Card', icon: CreditCardIcon },
      { id: 'wallet', label: 'Wallet', icon: Wallet01Icon },
      { id: 'cart', label: 'Shop', icon: ShoppingCart01Icon },
    ],
  },
  {
    label: 'AI',
    icons: [
      { id: 'brain', label: 'AI', icon: AiBrain01Icon },
      { id: 'sparkles', label: 'Sparkles', icon: SparklesIcon },
      { id: 'robot', label: 'Bot', icon: Robot01Icon },
      { id: 'chat', label: 'Chat', icon: AiChat02Icon },
    ],
  },
  {
    label: 'Devices',
    icons: [
      { id: 'laptop', label: 'Laptop', icon: LaptopIcon },
      { id: 'desktop', label: 'Desktop', icon: ComputerIcon },
      { id: 'tablet', label: 'Tablet', icon: Tablet01Icon },
      { id: 'watch', label: 'Watch', icon: Watch01Icon },
    ],
  },
  {
    label: 'Security',
    icons: [
      { id: 'key', label: 'Key', icon: Key01Icon },
      { id: 'lock', label: 'Lock', icon: LockIcon },
      { id: 'shield', label: 'Shield', icon: Shield01Icon },
      { id: 'fingerprint', label: 'Fingerprint', icon: FingerPrintIcon },
    ],
  },
];

/** Every tag icon by id. */
export const TAG_ICONS: ReadonlyMap<string, { label: string; icon: IconSvgElement }> = new Map(
  TAG_ICON_GROUPS.flatMap((group) => group.icons.map((i) => [i.id, i] as const)),
);

/** The glyph for a stored icon id; one this build doesn't know draws the folder. */
export function tagIcon(id: string): IconSvgElement {
  return TAG_ICONS.get(id)?.icon ?? Folder01Icon;
}
