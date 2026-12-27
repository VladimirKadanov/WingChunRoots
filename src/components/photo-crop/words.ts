// The words of the visible-part editor (ADR 0102), apart from it so that the control panel can hand
// its own (Bulgarian for administrators, ADR 0043) and the pages stay English.

export interface CropWords {
  title: string;
  hint: string;
  zoom: string;
  sliders: string;
  across: string;
  down: string;
  cancel: string;
  save: string;
  saving: string;
  close: string;
  offline: string;
}

export const CROP_WORDS: CropWords = {
  title: 'Choose the visible part',
  hint: 'Drag the photo and zoom. The circle is your profile picture; the lineage cards show the whole square. Opening the picture still shows all of it.',
  zoom: 'Zoom',
  sliders: 'Move without dragging',
  across: 'Left to right',
  down: 'Top to bottom',
  cancel: 'Cancel',
  save: 'Save',
  saving: 'Saving…',
  close: 'Close',
  offline: 'The connection failed. Try again.',
};
