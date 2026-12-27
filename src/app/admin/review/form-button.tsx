'use client';
'use no memo';

// The submit button of the review forms (./forms.tsx, ./record-forms.tsx).

import { buttonVariants } from '@/components/ui/button-variants';
import { cx } from '@/lib/cx';

export function Button({ pending, label, pendingLabel, variant = 'secondary' }: { pending: boolean; label: string; pendingLabel: string; variant?: 'secondary' | 'ink' | 'danger' | 'primary' }) {
  return (
    <button
      type="submit"
      aria-disabled={pending || undefined}
      onClick={(event) => {
        if (pending) event.preventDefault();
      }}
      // Full width on a phone, every decision button alike (M10a review, screens-10).
      className={cx(buttonVariants({ variant }), 'w-full sm:w-auto sm:min-w-40')}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}
