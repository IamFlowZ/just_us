/**
 * One PNG wrapped as an ICO file, for browsers without SVG icon support (M2-29 §3.3). sharp cannot
 * write ICO. The format is a 6-byte ICONDIR, one 16-byte ICONDIRENTRY per image, then the images. Pure.
 */

const ICON_DIRECTORY_BYTES = 6;
const ICON_ENTRY_BYTES = 16;
const ICON_RESOURCE_TYPE = 1;
const COLOUR_PLANES = 1;
/** encodeNeutralPng writes 8-bit greyscale. */
const BITS_PER_PIXEL = 8;

/** ICONDIR + one ICONDIRENTRY + the PNG. Pure. */
export function encodeIco(png: Uint8Array, sizePixels: 32): Uint8Array {
  const headerBytes = ICON_DIRECTORY_BYTES + ICON_ENTRY_BYTES;
  const ico = new Uint8Array(headerBytes + png.byteLength);
  const view = new DataView(ico.buffer);
  // ICONDIR: reserved (0), type, image count. All fields are little-endian.
  view.setUint16(2, ICON_RESOURCE_TYPE, true);
  view.setUint16(4, 1, true);
  // ICONDIRENTRY: width, height, palette size (0), reserved (0), planes, bits, byte length, offset.
  view.setUint8(6, sizePixels);
  view.setUint8(7, sizePixels);
  view.setUint16(10, COLOUR_PLANES, true);
  view.setUint16(12, BITS_PER_PIXEL, true);
  view.setUint32(14, png.byteLength, true);
  view.setUint32(18, headerBytes, true);
  ico.set(png, headerBytes);
  return ico;
}
