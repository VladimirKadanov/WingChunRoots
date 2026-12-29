// Bulgarian for the control panel: shell (docs/adr/0043-admin-bulgarian.md).
// Keys are the English text exactly as the components pass it to t(); {name} placeholders stay as they are.

import type { AdminDict } from '../translate';

export const BG_SHELL: AdminDict = {
  'Control panel': 'Контролен панел',
  'Language of the control panel': 'Език на контролния панел',
  'Overview': 'Преглед',
  'Dashboard': 'Табло',
  'Reports': 'Справки',
  'Queues': 'Опашки',
  'Review requests': 'Заявки за преглед',
  'Directory': 'Указател',
  'Accounts': 'Акаунти',
  'Schools': 'Школи',
  'Organizations': 'Организации',
  'Archive': 'Архив',
  'Lineages': 'Линии',
  'People & records': 'Хора и записи',
  'Library': 'Библиотека',
  '{n} open or needing a look': '{n} отворени или за преглед',
  'account deletion requests': 'искания за изтриване на акаунт',

  'Money': 'Плащания',
  'Billing': 'Абонаменти',
  'Plan grants': 'Подарени планове',
  'System': 'Система',
  'System status': 'Състояние на системата',
  'open': 'отворени',
  'problems': 'проблема',
  "Nothing matches.": "Няма съвпадения.",
  "{noun} {first} to {last} of {total}": "{noun} {first} до {last} от {total}",
  "Previous": "Предишна",
  "Page {page} of {pages}": "Страница {page} от {pages}",
  "Next": "Следваща",
  "Cases": "Случаи",
  // Review 2026-11-13 (ADR 0088)
  'Naming requests': 'Заявки за посочване',
};
