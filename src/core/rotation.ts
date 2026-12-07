/** The rotation reminder intervals the editor offers and `keys rotate` takes, in days. */
export const ROTATION_DAYS = [30, 60, 90, 180, 365] as const;

/** The interval the editor starts at when the reminder is turned on. */
export const DEFAULT_ROTATION_DAYS = 90;

export function isRotationDays(days: number): days is (typeof ROTATION_DAYS)[number] {
  return (ROTATION_DAYS as readonly number[]).includes(days);
}
