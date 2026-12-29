// The true top of a menu slot whose menu sticks to the window (/dashboard, /admin; staging test
// 2026-12-29, ADR 0109). After a navigation Next.js scrolls to the top unless the new segment's top
// is already on screen; it asks the menu's slot first, and a sticky menu is always on screen, so the
// next page opened as far down as the last one was left. This empty element, which does not stick,
// says where the slot really begins. Nothing is shown and nothing moves.

export function ScrollStart() {
  return <span aria-hidden="true" data-scroll-start="" />;
}
