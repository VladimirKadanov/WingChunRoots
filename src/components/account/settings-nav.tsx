// The section navigation of the Settings area (usability review 2026-11): one row of links that
// every settings page renders on the server, so the area reads as one place and adds no client
// JavaScript to routes that sit near their budget. On phones one button names the section you are in
// and opens the list, like the dashboard's menu (staging test 2026-12-29: a row of pills scrolled
// sideways and hid half of the sections); from 768 px a row of tabs over a rule. The current page is
// marked with aria-current, a heavier weight and a bar or an underline, never colour alone. The way
// back to the dashboard comes first, since these pages have no dashboard menu beside them. Profile is edited at /dashboard/profile, where it has always been; the row only
// leads there.

import Link from 'next/link';

import { ArrowLeftIcon, ChevronDownIcon } from '@/components/icons';
import { cx } from '@/lib/cx';

export type SettingsSection = 'overview' | 'profile' | 'security' | 'plan' | 'notifications' | 'privacy';

/** The sections in order: the short label of the row, and the page. */
export const SETTINGS_SECTIONS: readonly { key: SettingsSection; label: string; href: string }[] = [
  { key: 'overview', label: 'Overview', href: '/account' },
  { key: 'profile', label: 'Profile', href: '/dashboard/profile' },
  { key: 'security', label: 'Sign-in & security', href: '/account/security' },
  { key: 'plan', label: 'Plan & billing', href: '/account/plan' },
  { key: 'notifications', label: 'Notifications', href: '/account/notifications' },
  { key: 'privacy', label: 'Privacy', href: '/account/privacy' },
];

export function SettingsNav({ current, className }: { current: SettingsSection; className?: string }) {
  return (
    <div className={className}>
      <p>
        <Link href="/dashboard" className="link inline-flex min-h-11 items-center gap-1.5 text-sm" data-testid="settings-dashboard-link">
          <ArrowLeftIcon size={16} />
          Your dashboard
        </Link>
      </p>
      <nav aria-label="Settings" data-testid="settings-nav" className="mt-1">
        <details className="group/settings md:hidden" data-testid="settings-menu">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-sm border border-border-strong bg-surface-1 px-4 select-none hover:bg-surface-3 [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 truncate">
              <span className="text-fg-muted">Settings · </span>
              <span className="font-semibold">{SETTINGS_SECTIONS.find((section) => section.key === current)!.label}</span>
            </span>
            <ChevronDownIcon size={18} className="shrink-0 transition-transform group-open/settings:rotate-180 motion-reduce:transition-none" />
          </summary>
          <ul className="mt-2 grid gap-0.5 rounded-sm border border-border-subtle bg-surface-1 py-2">
            {SETTINGS_SECTIONS.map((section) => (
              <li key={section.key}>
                <Link
                  href={section.href}
                  aria-current={section.key === current ? 'page' : undefined}
                  className="flex min-h-11 items-center px-4 text-ui text-fg-muted hover:bg-surface-3 hover:text-fg aria-[current=page]:bg-surface-3 aria-[current=page]:font-semibold aria-[current=page]:text-fg aria-[current=page]:shadow-[inset_2px_0_0_var(--fg)]"
                >
                  {section.label}
                </Link>
              </li>
            ))}
          </ul>
        </details>
        <ul className="hidden flex-wrap gap-x-6 border-b border-border-subtle md:flex">
          {SETTINGS_SECTIONS.map((section) => {
            const here = section.key === current;
            return (
              <li key={section.key} className="shrink-0">
                <Link
                  href={section.href}
                  aria-current={here ? 'page' : undefined}
                  className={cx(
                    '-mb-px inline-flex min-h-11 items-center border-b-2 px-0.5 text-ui whitespace-nowrap',
                    here ? 'border-fg font-semibold text-fg' : 'border-transparent text-fg-muted hover:border-border-strong hover:text-fg',
                  )}
                >
                  {section.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
