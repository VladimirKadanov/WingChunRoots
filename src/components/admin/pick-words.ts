// The words of "Find by name" beside a record address in the control panel (role replay 2026-11-25,
// P2-4; src/components/ui/search-pick.tsx). Shared by the archive editor's forms (client) and the
// review queue's record lookup (server), so it lives outside both.

import type { AdminT } from '@/components/admin/i18n/translate';
import type { ArchivePickWords } from '@/components/admin/archive-pick';
import type { SearchPickWords } from '@/components/ui/search-pick';

export function pickWords(t: AdminT, dialog: string): SearchPickWords {
  return {
    find: t('Find by name'),
    dialog,
    hint: t('Type the name in any spelling. Only public records are found; type the address of any other record.'),
    chosen: t('Chosen: {name}'),
  };
}

/**
 * The words of the archive editor's own "Find by name" (src/components/admin/archive-pick.tsx,
 * docs/adr/0093-archive-walkthrough.md), translated on the server so the browser carries neither
 * the English nor the Bulgarian text.
 */
export function archivePickWords(t: AdminT, label: string): ArchivePickWords {
  return {
    find: t('Find by name'),
    chosen: t('Chosen: {name}'),
    label,
    hint: t('Type the name in any spelling. Every record of the archive is found, shown on the public pages or not.'),
    searching: t('Searching…'),
    none: t('No record matches. Close this and type the name in the field: the form can create the record with the link.'),
    failed: t('The search did not answer. Type the name or the address in the field instead.'),
    member: t('Member’s own record: its links are not entered here.'),
    deceased: t('Deceased'),
    living: t('Living'),
    unknown: t('Life status not known'),
    shown: t('Public'),
    hidden: t('Hidden'),
  };
}
