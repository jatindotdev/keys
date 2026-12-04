import { Field } from '@base-ui/react/field';
import { Input } from '@base-ui/react/input';
import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/lib/cn';

/** The kit field: a filled control with a hairline edge and the focus ring. */
export const FIELD_CLASSES = cn(
  'w-full rounded-control bg-raised border border-hairline text-primary placeholder:text-secondary',
  'px-(--size-field-padding-x) py-(--size-field-padding-y) min-h-(--size-field-height)',
  'outline-none focus-visible:outline-(length:--border-focus-ring) focus-visible:outline-focus focus-visible:outline-offset-0',
  'data-invalid:border-danger disabled:opacity-(--keys-disabled-opacity) max-md:min-h-(--size-touch-target)',
);

export function TextInput({
  className,
  ...props
}: Omit<ComponentProps<typeof Input>, 'className'> & { className?: string }) {
  return <Input {...props} className={cn(FIELD_CLASSES, className)} />;
}

export function TextArea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea {...props} className={cn(FIELD_CLASSES, 'resize-y leading-reading', className)} />
  );
}

/** A labelled field with an optional hint and error, wired for screen readers by Base UI. */
export function FormField({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Field.Root invalid={Boolean(error)} className={cn('flex flex-col gap-1.5', className)}>
      <Field.Label className="text-callout font-medium text-secondary">{label}</Field.Label>
      {children}
      {hint && !error && (
        <Field.Description className="text-caption text-secondary">{hint}</Field.Description>
      )}
      {error && (
        <Field.Error match className="text-caption text-danger">
          {error}
        </Field.Error>
      )}
    </Field.Root>
  );
}
