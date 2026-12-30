// Letters typed between the opening of the search palette and the focus of its field (staging test
// 2026-12-29, ADR 0109). The palette's code loads on first use, so on a first opening the field can
// be some hundred milliseconds away, and the letters went nowhere.

const WAIT_MS = 5000;
let stop = () => {};

const EVENTS = ['keydown', 'focusin', 'pointerdown'] as const;

/**
 * Hands `onText` the text so far (`start` and each letter after it) until a dialog has the focus,
 * a press anywhere, Escape or 5 s: a letter typed into the page after that belongs to the page.
 */
export function catchEarlyKeys(onText: (text: string) => void, start = ''): void {
  stop();
  let typed = start;
  const until = Date.now() + WAIT_MS;
  const early = (event: Event) => {
    const { key = '', ctrlKey, metaKey } = event as KeyboardEvent;
    if (event.type === 'pointerdown' || Date.now() > until || key === 'Escape' || document.activeElement?.closest('[role=dialog]')) {
      stop();
    } else if (key.length === 1 && !ctrlKey && !metaKey) {
      event.preventDefault();
      onText((typed += key));
    }
  };
  stop = () => EVENTS.forEach((type) => window.removeEventListener(type, early, true));
  onText(typed);
  EVENTS.forEach((type) => window.addEventListener(type, early, true));
}

export function dropEarlyKeys(): void {
  stop();
}
