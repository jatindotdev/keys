import { Tag } from '@/ui/tag';

/**
 * How soon something expires, only once it matters: within the warning window, or
 * past. Expired reads in the danger tone; soon in the warning tone.
 */
export function ExpiryTag({
  days,
  warningDays,
  compact,
}: {
  days: number | undefined;
  warningDays: number;
  compact?: boolean;
}) {
  if (days === undefined || days > warningDays) return null;
  if (days < 0) return <Tag tone="danger">{compact ? 'Expired' : `Expired ${-days} d ago`}</Tag>;
  if (days === 0) return <Tag tone="danger">Expires today</Tag>;
  return <Tag tone="warning">{compact ? `${days} d` : `Expires in ${days} d`}</Tag>;
}
