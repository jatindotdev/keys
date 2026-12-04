import type { ReactNode } from 'react';

import { Icon, type IconSvgElement } from './icon';

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon: IconSvgElement;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <span className="text-secondary">
        <Icon icon={icon} size="empty" />
      </span>
      <div className="flex max-w-(--size-onboarding-text-width) flex-col gap-1">
        <h2 className="text-section font-semibold text-balance text-primary">{title}</h2>
        {children && <p className="text-pretty text-secondary leading-reading">{children}</p>}
      </div>
      {action}
    </div>
  );
}
