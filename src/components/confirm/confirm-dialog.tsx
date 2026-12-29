'use client';

// The window of confirm-host.tsx: the question, what happens, and two buttons. The button that does
// nothing comes first and takes the focus, so Enter alone never confirms.

import { type ReactNode, useRef, useState } from 'react';

import { buttonVariants } from '@/components/ui/button-variants';
import { Dialog } from '@/components/ui/dialog';

let asked = 0;

/**
 * Asks before `send` posts the form; `words` are the attributes of confirm-first.tsx. A picture's
 * Remove gives only the question (`data-confirm="Remove the logo?"`): the rest is the same for all.
 */
export function ask(form: HTMLFormElement, words: DOMStringMap, send: () => void, show: (dialog: ReactNode) => void) {
  // A required field is still empty: the form says so itself, and there is nothing to confirm yet.
  if ([...form.elements].some((field) => (field as HTMLInputElement).validity?.valueMissing)) send();
  else show(<ConfirmDialog key={(asked += 1)} words={words} send={() => form.isConnected && send()} />);
}

/**
 * Runs `then` once the closing window has taken its history entry back (useBackToClose steps the
 * browser back): Next.js drops a Server Action that is under way when that happens.
 */
function afterStepBack(then: () => void) {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    window.removeEventListener('popstate', run);
    then();
  };
  const timer = setTimeout(run, 500);
  window.addEventListener('popstate', run);
}

function ConfirmDialog({ words, send }: { words: DOMStringMap; send: () => void }) {
  const [open, setOpen] = useState(true);
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      initialFocus={keep}
      title={words.confirm}
      description={words.confirmText ?? 'It is deleted for good.'}
      closeLabel={words.confirmNo}
      footer={
        <>
          <button ref={keep} type="button" className={buttonVariants({ variant: 'secondary' })} onClick={() => setOpen(false)} data-testid="confirm-no">
            {words.confirmNo ?? 'Go back'}
          </button>
          <button
            type="button"
            className={buttonVariants({ variant: 'primary' })}
            onClick={() => {
              if (!open) return;
              afterStepBack(send);
              setOpen(false);
            }}
            data-testid="confirm-yes"
          >
            {words.confirmYes ?? words.confirm?.replace('?', '')}
          </button>
        </>
      }
    />
  );
}
