// The drawings of the shell's destinations, rendered on the server and handed to the client links
// (nav-links.tsx) as elements: the sixth destination (the Library, 2026-12-27) would otherwise put
// two routes over their script budget. The house drawing serves Home; the school finder is a map pin
// (docs/adr/0039); Organizations is a banner (docs/adr/0051); the Library is an open book.

import type { ReactNode } from 'react';
import { BookIcon, CalendarIcon, LineageIcon, OrganizationsIcon, PinIcon, SchoolsIcon } from '@/components/icons';
import type { NavItem } from './nav';

export type NavIcons = Partial<Record<NavItem['icon'], ReactNode>>;

/** The five phone tabs. The Me tab's drawing carries the unread count: tab-tail.tsx adds it. */
export const TAB_ICONS: NavIcons = {
  home: <SchoolsIcon size={23} />,
  lineage: <LineageIcon size={23} />,
  schools: <PinIcon size={23} />,
  organizations: <OrganizationsIcon size={23} />,
  events: <CalendarIcon size={23} />,
};

export const RAIL_ICONS: NavIcons = {
  home: <SchoolsIcon size={21} />,
  lineage: <LineageIcon size={21} />,
  schools: <PinIcon size={21} />,
  organizations: <OrganizationsIcon size={21} />,
  events: <CalendarIcon size={21} />,
  library: <BookIcon size={21} />,
};
