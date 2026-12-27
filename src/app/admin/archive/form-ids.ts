// The fixed form ids of the archive editor (milestone M26) for a post without JavaScript: the outcome
// address opens the page at that form's message (src/server/forms/flash.ts).

export const LINEAGE_CREATE_FORM = 'archive-lineage-create';
export const RECORD_CREATE_FORM = 'archive-record-create';
export const LINEAGE_EDIT_FORM = 'archive-lineage-edit';
export const LINK_ADD_FORM = 'archive-link-add';
export const LINK_END_FORM = 'archive-link-end';
export const LINK_EDIT_FORM = 'archive-link-edit';
export const RECORD_MERGE_FORM = 'archive-record-merge';
/** Owner feedback 2026-12-11 (ADR 0092): the record page's "Show on the public pages", photos and videos. */
export const RECORD_PUBLISH_FORM = 'archive-record-publish';
export const RECORD_PHOTO_ADD_FORM = 'archive-record-photo-add';
export const RECORD_PHOTO_PROFILE_FORM = 'archive-record-photo-profile';
export const RECORD_PHOTO_REMOVE_FORM = 'archive-record-photo-remove';
export const RECORD_VIDEOS_FORM = 'archive-record-videos';
/** The rows the record's video form offers (archiveEditor.setVideos takes at most PROFILE_VIDEOS_MAX). */
export const RECORD_VIDEO_ROWS = 20;

/** The largest photo of a record, in MB (as a member's gallery photo, src/components/gallery/rpc.tsx MAX_MB). */
export const RECORD_PHOTO_MAX_MB = 5;

/** ADR 0095: "End this part" on a record's page, one form per part (`${RECORD_PART_END_FORM}-<id>`). */
export const RECORD_PART_END_FORM = 'archive-record-part-end';
/** Tester feedback 2026-12-12 (ADR 0094): the record page's ranks, and how many rows the form offers. */
export const RECORD_RANKS_FORM = 'archive-record-ranks';
export const RECORD_RANK_ROWS = 10;
/** Tester feedback 2026-12-16 (ADR 0098): "Teacher not known" on a record's page. */
export const RECORD_TEACHER_UNKNOWN_FORM = 'archive-record-teacher-unknown';
/** ADR 0100: the id stem of the record page's books-and-articles forms (src/components/bibliography). */
export const RECORD_WORKS_PREFIX = 'archive-record-works';
/** ADR 0104: the page of one work of the Library, and the page of one photo of a record. */
export const LIBRARY_WORK_PREFIX = 'archive-library-work';
export const LIBRARY_WORK_REMOVE_FORM = 'archive-library-work-remove';
export const PHOTO_DETAILS_FORM = 'archive-photo-details';
export const photoPersonFormId = (action: 'add' | 'remove', personId: string) => `archive-photo-person-${action}-${personId}`;
