// Letters typed between the opening of the search palette and the focus of its field (staging test
// 2026-12-29, ADR 0109). The palette's code loads on first use, so on a first opening the field can
// be some hundred milliseconds away, and the letters went nowhere.

const WAIT_MS = 5000;
let stop = () => {};

/** Hands `onText` the text so far (`start` and each letter after it) until a dialog has the focus, Escape or 5 s. */
export function catchEarlyKeys(onText: (text: string) => void, start = ''): void {
  stop();
  let typed = start;
  const until = Date.now() + WAIT_MS;
  const early = (event: KeyboardEvent) => {
    const { key } = event;
    if (Date.now() > until || key === 'Escape' || document.activeElement?.closest('[role=dialog]')) {
      stop();
    } else if (key.length === 1 && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      onText((typed += key));
    }
  };
  stop = () => window.removeEventListener('keydown', early, true);
  onText(typed);
  window.addEventListener('keydown', early, true);
}

export function dropEarlyKeys(): void {
  stop();
}
