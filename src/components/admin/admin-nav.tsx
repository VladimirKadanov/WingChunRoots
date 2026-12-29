// The control panel's navigation (owner request 2026-11-17, docs/adr/0035-control-panel.md): the
// same grouped list on every /admin page. From 1024 px a sidebar beside the page; narrower, one
// button that names the current page and opens the same list, as the dashboard's menu (ADR 0110; it
// was a row of links that scrolled sideways, where the current page was mostly out of sight). The
// current page is marked with aria-current, weight, an ink bar and the surface, never colour
// alone. Rendered on the server with no script of its own, so the admin pages keep their script
// budget (plan §5.8 (c)): the @nav slot (src/app/admin/@nav) knows the address and passes it, and
// only the sections the session may open.

import Link from 'next/link';

import { ChevronDownIcon } from '@/components/icons';
import type { AdminLang, AdminT } from '@/components/admin/i18n/translate';
import { cx } from '@/lib/cx';

export interface AdminNavLink {
  href: string;
  label: string;
  /** Other addresses that belong to this section, when its pages are not below `href`. */
  also?: readonly string[];
  /** A count shown beside the label (open cases, problems), or null. */
  count: number | null;
  /** What the count means, for the accessible name ("37 open"). */
  countLabel?: string;
  /** The count asks for attention (a dashed outline as well as the number). */
  alert?: boolean;
}

export interface AdminNavGroup {
  label: string;
  links: AdminNavLink[];
}

const under = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** The link of the page at `pathname`: the longest address it is at or below (/admin itself only exactly). */
export function currentHref(groups: readonly AdminNavGroup[], pathname: string): string | null {
  let best: string | null = null;
  let length = 0;
  for (const { href, also = [] } of groups.flatMap((g) => g.links)) {
    for (const address of [href, ...also]) {
      const matches = address === '/admin' ? pathname === '/admin' : under(pathname, address);
      if (matches && address.length > length) {
        best = href;
        length = address.length;
      }
    }
  }
  return best;
}

function Count({ link }: { link: AdminNavLink }) {
  if (!link.count) return null;
  return (
    <span
      className={cx(
        'ml-auto inline-flex h-5 min-w-6 items-center justify-center rounded-full border px-1.5 text-xs font-semibold',
        link.alert ? 'border-dashed border-danger text-danger' : 'border-border-strong text-fg',
      )}
    >
      <span aria-hidden="true">{link.count}</span>
      <span className="sr-only">
        , {link.count} {link.countLabel ?? ''}
      </span>
    </span>
  );
}

const LANGUAGES: readonly { lang: AdminLang; label: string }[] = [
  { lang: 'bg', label: 'Български' },
  { lang: 'en', label: 'English' },
];

/**
 * The control panel's language (docs/adr/0043-admin-bulgarian.md), for full administrators only: a plain form
 * posting to /api/admin/language (src/app/api/admin/language/route.ts), so it works with
 * scripts off; the current language is pressed (aria-pressed, weight and an outline, not colour).
 */
function LanguageSwitch({ t, pathname, className }: { t: AdminT; pathname: string; className?: string }) {
  return (
    <form method="post" action="/api/admin/language" className={cx('flex items-center gap-1', className)} aria-label={t('Language of the control panel')}>
      <input type="hidden" name="back" value={pathname} />
      {LANGUAGES.map(({ lang, label }) => (
        <button
          key={lang}
          type="submit"
          name="lang"
          value={lang}
          lang={lang}
          aria-pressed={t.lang === lang}
          className="inline-flex min-h-11 items-center rounded-full border border-transparent px-3 text-sm text-fg-muted hover:text-fg aria-pressed:border-border-strong aria-pressed:font-semibold aria-pressed:text-fg"
        >
          {label}
        </button>
      ))}
    </form>
  );
}

/** The grouped list of links: the sidebar from 1024 px, the menu the phone's button opens below that. */
function Groups({ groups, current }: { groups: AdminNavGroup[]; current: string | null }) {
  return groups.map((group) => (
    <div key={group.label} className="mt-5 first:mt-0 lg:first:mt-5">
      <p className="px-3 pb-1.5 text-xs tracking-[0.08em] text-fg-subtle uppercase">{group.label}</p>
      <ul className="grid gap-0.5">
        {group.links.map((link) => (
          <li key={link.href}>
            <Link
              href={link.href}
              aria-current={current === link.href ? 'page' : undefined}
              className="flex min-h-11 items-center gap-2 rounded-sm px-3 text-ui text-fg-muted hover:bg-surface-3 hover:text-fg aria-[current=page]:bg-surface-3 aria-[current=page]:font-semibold aria-[current=page]:text-fg aria-[current=page]:shadow-[inset_2px_0_0_var(--fg)]"
            >
              {link.label}
              <Count link={link} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  ));
}

export function AdminNav({ groups, pathname, t, canSwitch }: { groups: AdminNavGroup[]; pathname: string; t: AdminT; canSwitch: boolean }) {
  const links = groups.flatMap((g) => g.links);
  const current = currentHref(groups, pathname);
  const here = links.find((l) => l.href === current)?.label;
  const waiting = links.reduce((sum, l) => sum + (l.count ?? 0), 0);
  return (
    <nav aria-label={t('Control panel')} data-testid="admin-nav" className="lg:sticky lg:top-0 lg:max-h-dvh lg:overflow-y-auto lg:overscroll-contain">
      {/* A <details>: no script, so the admin pages keep their script budget. */}
      <details className="group/menu px-page py-2 lg:hidden" data-testid="admin-menu">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-sm border border-border-strong bg-surface-1 px-4 select-none hover:bg-surface-3 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 truncate">
            <span className={here ? 'text-fg-muted' : 'font-semibold'}>{t('Control panel')}</span>
            {here ? <span className="text-fg-muted"> · </span> : null}
            {here ? <span className="font-semibold">{here}</span> : null}
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {waiting > 0 ? (
              <span className="inline-flex h-5 min-w-6 items-center justify-center rounded-full bg-fg px-1.5 text-xs font-semibold text-fg-inverse">
                <span aria-hidden="true">{waiting}</span>
                <span className="sr-only">, {t('{n} open or needing a look', { n: waiting })}</span>
              </span>
            ) : null}
            <ChevronDownIcon size={18} className="transition-transform group-open/menu:rotate-180 motion-reduce:transition-none" />
          </span>
        </summary>
        <div className="mt-2 rounded-sm border border-border-subtle bg-surface-1 py-3">
          {canSwitch ? <LanguageSwitch t={t} pathname={pathname} className="mb-3 px-1" /> : null}
          <Groups groups={groups} current={current} />
        </div>
      </details>
      <div className="hidden px-3 pt-6 pb-10 lg:block">
        <p className="eyebrow px-3">{t('Control panel')}</p>
        {canSwitch ? <LanguageSwitch t={t} pathname={pathname} className="mt-3 px-1" /> : null}
        <Groups groups={groups} current={current} />
      </div>
    </nav>
  );
}
