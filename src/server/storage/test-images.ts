// Test images for the evidence tests (milestone M10a): built here because only src/server/storage
// may import sharp (ESLint, modulePackages). Every image is generated, flat colour, with fictional
// metadata: a camera named "DemoCam" and a GPS position that points at no real place of the pilot.
// Only tests import this file.

import { crc32 } from 'node:zlib';

import sharp from 'sharp';

/** A flat-colour image of `width` x `height` in `format`, with no metadata. */
export async function plainImage(format: 'jpeg' | 'png' | 'webp', width = 64, height = 48): Promise<Uint8Array> {
  const image = sharp({ create: { width, height, channels: 3, background: { r: 180, g: 40, b: 30 } } });
  const buffer = await (format === 'jpeg' ? image.jpeg() : format === 'png' ? image.png() : image.webp()).toBuffer();
  return new Uint8Array(buffer);
}

/** ADR 0102: a 480 × 360 JPEG as YouTube's, a 16:9 red picture between black bands. */
export async function bandedJpeg(): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = sharp({ create: { width: 480, height: 360, channels: 3, background: '#000000' } });
  return new Uint8Array(await canvas.composite([{ input: Buffer.from(await plainImage('png', 480, 270)) }]).jpeg().toBuffer());
}

/** The fictional camera name and GPS reference written into the test EXIF block. */
export const TEST_EXIF_CAMERA = 'DemoCam';

/**
 * A little-endian TIFF block as EXIF carries it: IFD0 with Make = DemoCam and a GPSInfo pointer,
 * and a GPS IFD with latitude 12°34'56" N and longitude 65°43'21" E (fictional).
 */
export function exifTiff(): Uint8Array {
  const buf = new Uint8Array(148);
  const view = new DataView(buf.buffer);
  const ascii = (offset: number, text: string) => [...text].forEach((c, i) => (buf[offset + i] = c.charCodeAt(0)));
  // Header: "II", 42, IFD0 at 8.
  ascii(0, 'II');
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  const entry = (offset: number, tag: number, type: number, count: number, value: number) => {
    view.setUint16(offset, tag, true);
    view.setUint16(offset + 2, type, true);
    view.setUint32(offset + 4, count, true);
    view.setUint32(offset + 8, value, true);
  };
  // IFD0 (8..38): Make (ASCII, 8 bytes at 38), GPSInfo (LONG, the GPS IFD at 46); no next IFD.
  view.setUint16(8, 2, true);
  entry(10, 0x010f, 2, 8, 38);
  entry(22, 0x8825, 4, 1, 46);
  view.setUint32(34, 0, true);
  ascii(38, `${TEST_EXIF_CAMERA}\0`);
  // GPS IFD (46..100): LatitudeRef "N", Latitude (3 RATIONAL at 100), LongitudeRef "E", Longitude (at 124).
  view.setUint16(46, 4, true);
  entry(48, 0x0001, 2, 2, 0);
  ascii(56, 'N\0');
  entry(60, 0x0002, 5, 3, 100);
  entry(72, 0x0003, 2, 2, 0);
  ascii(80, 'E\0');
  entry(84, 0x0004, 5, 3, 124);
  view.setUint32(96, 0, true);
  const rationals = (offset: number, values: number[]) =>
    values.forEach((v, i) => {
      view.setUint32(offset + i * 8, v, true);
      view.setUint32(offset + i * 8 + 4, 1, true);
    });
  rationals(100, [12, 34, 56]);
  rationals(124, [65, 43, 21]);
  return buf;
}

/** A JPEG with the EXIF block above (camera and GPS position) in an APP1 segment after SOI. */
export async function jpegWithGps(width = 64, height = 48): Promise<Uint8Array> {
  const jpeg = await plainImage('jpeg', width, height);
  const tiff = exifTiff();
  const header = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0]); // "Exif\0\0"
  const length = 2 + header.length + tiff.length;
  const app1 = new Uint8Array([0xff, 0xe1, length >> 8, length & 0xff, ...header, ...tiff]);
  return new Uint8Array([...jpeg.subarray(0, 2), ...app1, ...jpeg.subarray(2)]);
}

/** A PNG with the same EXIF block in an eXIf chunk before IDAT. */
export async function pngWithGps(width = 64, height = 48): Promise<Uint8Array> {
  const png = await plainImage('png', width, height);
  const tiff = exifTiff();
  const type = new TextEncoder().encode('eXIf');
  const chunk = new Uint8Array(12 + tiff.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, tiff.length);
  chunk.set(type, 4);
  chunk.set(tiff, 8);
  view.setUint32(8 + tiff.length, crc32(Buffer.concat([type, tiff])) >>> 0);
  // After the 8-byte signature and the 25-byte IHDR chunk.
  const at = 8 + 25;
  return new Uint8Array([...png.subarray(0, at), ...chunk, ...png.subarray(at)]);
}

/** What sharp reads of an image: its format, size and whether it carries EXIF, XMP, IPTC or ICC. */
export async function imageFacts(bytes: Uint8Array) {
  const meta = await sharp(bytes).metadata();
  return {
    format: meta.format,
    width: meta.width,
    height: meta.height,
    exif: meta.exif !== undefined,
    xmp: meta.xmp !== undefined,
    iptc: meta.iptc !== undefined,
  };
}

/** Whether `needle` occurs in `bytes` (an ASCII marker such as "Exif" or the camera name). */
export function containsAscii(bytes: Uint8Array, needle: string): boolean {
  return Buffer.from(bytes).includes(Buffer.from(needle, 'latin1'));
}

/**
 * M14: a 200 x 100 JPEG whose left half is red and right half blue, with EXIF orientation 6
 * ("turn 90° clockwise to show"): shown upright it is 100 x 200, red on top and blue below.
 */
export async function orientedJpeg(): Promise<Uint8Array> {
  const half = (r: number, b: number) => sharp({ create: { width: 100, height: 100, channels: 3, background: { r, g: 0, b } } }).png().toBuffer();
  const image = sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 0, g: 0, b: 0 } } }).composite([
    { input: await half(255, 0), left: 0, top: 0 },
    { input: await half(0, 255), left: 100, top: 0 },
  ]);
  const jpeg = new Uint8Array(await image.jpeg({ quality: 95 }).toBuffer());
  // An EXIF block of its own (no sharp option that keeps metadata, M10a): IFD0 with one entry,
  // Orientation (SHORT) = 6, in an APP1 segment after SOI.
  const tiff = new Uint8Array(26);
  const view = new DataView(tiff.buffer);
  tiff.set([0x49, 0x49], 0); // "II"
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, 1, true);
  view.setUint16(10, 0x0112, true);
  view.setUint16(12, 3, true);
  view.setUint32(14, 1, true);
  view.setUint16(18, 6, true);
  view.setUint32(22, 0, true);
  const header = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0]); // "Exif\0\0"
  const length = 2 + header.length + tiff.length;
  const app1 = new Uint8Array([0xff, 0xe1, length >> 8, length & 0xff, ...header, ...tiff]);
  return new Uint8Array([...jpeg.subarray(0, 2), ...app1, ...jpeg.subarray(2)]);
}

/** ADR 0103: a photo of 400 x 200: the left half red, the right half blue. */
export async function twoHalves(): Promise<Uint8Array> {
  const blue = await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 0, g: 0, b: 255 } } }).png().toBuffer();
  const image = sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 255, g: 0, b: 0 } } }).composite([{ input: blue, left: 200, top: 0 }]);
  return new Uint8Array(await image.png().toBuffer());
}

/** M14: the colour of one pixel of an image, as [r, g, b]. */
export async function pixelAt(bytes: Uint8Array, x: number, y: number): Promise<[number, number, number]> {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
}

/** M16: the opacity of one pixel of an image (0 to 255; 255 for an image without alpha). */
export async function alphaAt(bytes: Uint8Array, x: number, y: number): Promise<number> {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return data[(y * info.width + x) * info.channels + 3]!;
}
