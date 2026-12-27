// The ids of the books-and-articles forms (ADR 0100), from the page's id stem: one add form, and one
// change, tie and untie form per work. Fixed ids, so a post without JavaScript comes back to its
// form (src/server/forms/flash.ts). Pure TypeScript, for the pages and their Server Actions.

export const addFormId = (prefix: string) => `${prefix}-add`;
export const editFormId = (prefix: string, id: string) => `${prefix}-edit-${id}`;
export const tieFormId = (prefix: string, id: string) => `${prefix}-tie-${id}`;
export const untieFormId = (prefix: string, id: string) => `${prefix}-untie-${id}`;
/** ADR 0104: "Link as the author" for one suggested profile of one work. */
export const authorFormId = (prefix: string, id: string, personId: string) => `${prefix}-author-${id}-${personId}`;
/** The name of the catalogue search field in the page's address. */
export const SEARCH_PARAM = 'works-q';
