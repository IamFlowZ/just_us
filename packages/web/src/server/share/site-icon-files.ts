/**
 * The committed icon set in public/ (M2-29 §3.4): file names, sizes and how much of the square the
 * mark fills. Shared by the renderer, the page head and check-share-assets, so they cannot disagree.
 * The base layout imports this, so it must stay free of the image renderer. Pure.
 */

/** The taller side of the mark as a share of the square. */
export const ICON_INK_FRACTIONS = {
  /** Browser tabs and launchers that show the square as it is. */
  full: 0.8,
  /** iOS rounds the corners and Android crops to a circle: the mark stays inside 80% of the width. */
  masked: 0.58,
} as const;

export const MANIFEST_ICON_PURPOSES = { any: 'any', maskable: 'maskable' } as const;
export type ManifestIconPurpose =
  (typeof MANIFEST_ICON_PURPOSES)[keyof typeof MANIFEST_ICON_PURPOSES];

export interface PngIconFile {
  readonly fileName: `${string}.png`;
  readonly sizePixels: number;
  readonly inkFraction: number;
  /** Null: linked from the page head instead of the manifest. */
  readonly manifestPurpose: ManifestIconPurpose | null;
}

export const SVG_ICON_FILE_NAME = 'icon.svg' as const;
export const FAVICON_FILE = { fileName: 'favicon.ico', sizePixels: 32 } as const;
export const WEB_MANIFEST_FILE_NAME = 'manifest.webmanifest' as const;

export const APPLE_TOUCH_ICON_FILE = {
  fileName: 'apple-touch-icon.png',
  sizePixels: 180,
  inkFraction: ICON_INK_FRACTIONS.masked,
  manifestPurpose: null,
} as const satisfies PngIconFile;

export const PNG_ICON_FILES: readonly PngIconFile[] = [
  APPLE_TOUCH_ICON_FILE,
  {
    fileName: 'icon-192.png',
    sizePixels: 192,
    inkFraction: ICON_INK_FRACTIONS.full,
    manifestPurpose: MANIFEST_ICON_PURPOSES.any,
  },
  {
    fileName: 'icon-512.png',
    sizePixels: 512,
    inkFraction: ICON_INK_FRACTIONS.full,
    manifestPurpose: MANIFEST_ICON_PURPOSES.any,
  },
  {
    fileName: 'icon-maskable-512.png',
    sizePixels: 512,
    inkFraction: ICON_INK_FRACTIONS.masked,
    manifestPurpose: MANIFEST_ICON_PURPOSES.maskable,
  },
];

/** '32x32', as `sizes` attributes and manifests write it. */
export function iconSizeText(sizePixels: number): `${number}x${number}` {
  return `${sizePixels}x${sizePixels}`;
}
