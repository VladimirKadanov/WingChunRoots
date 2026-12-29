'use client';

// The app shell's one listener for confirm-first.tsx. A form whose submit button, or anything around
// it, carries `data-confirm` is held before React sees it, and sent only after the reader confirms.
// It is on every page, so it is kept this small: the window and its rules (confirm-dialog.tsx) load
// when they are first needed.

import { type ReactNode, useEffect, useState } from 'react';

export function ConfirmHost() {
  const [dialog, setDialog] = useState<ReactNode>(null);
  useEffect(() => {
    let confirmed = false;
    const hold = (event: SubmitEvent) => {
      const form = event.target as HTMLFormElement;
      const button = event.submitter;
      const words = (button ?? form).closest<HTMLElement>('[data-confirm]')?.dataset;
      if (!words || confirmed) return;
      event.preventDefault();
      event.stopPropagation();
      const send = () => {
        confirmed = true;
        form.requestSubmit(button);
        confirmed = false;
      };
      import('./confirm-dialog').then(
        (m) => m.ask(form, words, send, setDialog),
        // The window did not load (a tab older than a deploy): the browser's own question, never none.
        () => window.confirm(words.confirm) && send(),
      );
    };
    // On window, in the capture phase: before React, which listens on the document.
    window.addEventListener('submit', hold, true);
    return () => window.removeEventListener('submit', hold, true);
  }, []);
  return dialog;
}
