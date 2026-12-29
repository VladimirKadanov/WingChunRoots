'use client';
// No React Compiler memoisation: small, and on pages at their script budget (plan §5.8 (c)).
'use no memo';
'use no memo';

// Keeps what was typed in the other forms of the element it is put in, and says so
// (./keep-typed-fields.ts, loaded after hydration: the pages are at their JavaScript budget).
// `stamp` is new for every answer of the page.

import { useEffect, useRef } from 'react';

export function KeepTyped({ stamp, note }: { stamp: string; note: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const status = ref.current!;
    const watching = import('./keep-typed-fields').then((m) => m.keepTyped(status, note));
    return () => void watching.then((stop) => stop());
  }, [stamp, note]);
  return <p ref={ref} role="status" className="text-sm text-fg-muted" data-testid="typed-kept" />;
}
