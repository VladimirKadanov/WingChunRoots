import { describe, expect, it } from 'vitest';

import { centredCrop, clampCrop, cropRect, maxZoom, moveCrop, zoomCrop } from './photo-crop';

describe('the visible part of a photo', () => {
  it('starts as the largest square in the middle', () => {
    expect(cropRect(centredCrop(1000, 600), 1000, 600)).toEqual({ left: 200, top: 0, side: 600 });
    expect(cropRect(centredCrop(600, 1000), 600, 1000)).toEqual({ left: 0, top: 200, side: 600 });
  });

  it('stays inside the photo, however far it is moved', () => {
    const start = centredCrop(1000, 600);
    expect(cropRect(moveCrop(start, 9, 9, 1000, 600), 1000, 600)).toEqual({ left: 400, top: 0, side: 600 });
    expect(cropRect(moveCrop(start, -9, -9, 1000, 600), 1000, 600)).toEqual({ left: 0, top: 0, side: 600 });
    expect(cropRect({ x: 1, y: 1, size: 0.5 }, 1000, 600)).toEqual({ left: 700, top: 300, side: 300 });
  });

  it('zooms around the same middle, and back out inside the photo', () => {
    const close = zoomCrop(centredCrop(1000, 600), 2, 1000, 600);
    expect(cropRect(close, 1000, 600)).toEqual({ left: 350, top: 150, side: 300 });
    const corner = moveCrop(close, 1, 1, 1000, 600);
    expect(cropRect(zoomCrop(corner, 1, 1000, 600), 1000, 600)).toEqual({ left: 400, top: 0, side: 600 });
  });

  it('never goes under the smallest rendition or past the closest zoom', () => {
    expect(maxZoom(4000, 3000)).toBe(4);
    expect(maxZoom(192, 400)).toBe(2);
    expect(maxZoom(96, 96)).toBe(1);
    expect(cropRect({ x: 0, y: 0, size: 0.001 }, 192, 400).side).toBe(96);
    expect(clampCrop({ x: 0, y: 0, size: 0.001 }, 4000, 3000).size).toBe(0.25);
  });

  it('cuts the same part of the original and of its smaller copy', () => {
    const crop = { x: 0.1, y: 0.25, size: 0.5 };
    expect(cropRect(crop, 4000, 2000)).toEqual({ left: 400, top: 500, side: 1000 });
    expect(cropRect(crop, 400, 200)).toEqual({ left: 40, top: 50, side: 100 });
  });
});
