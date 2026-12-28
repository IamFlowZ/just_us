/**
 * Text as SVG paths, from the site's own font file (M2-29 §3.3). The jobs image has no system fonts,
 * so SVG `<text>` renders empty boxes there and a different face on a laptop; outlines render the
 * same pixels everywhere. Build time only.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { create, type Font, type Glyph, type PathCommand } from 'fontkitten';
import { ShareImageFontError, ShareImageTextError } from '../errors.js';

/** The self-hosted latin upright face; its default weight is 400 (fontkitten cannot vary a woff2). */
export const BODY_FONT_SPECIFIER =
  '@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2';

export interface PositionedText {
  readonly text: string;
  readonly fontSizePixels: number;
  readonly x: number;
  readonly baselineY: number;
  readonly fill: `#${string}`;
}

export interface OutlinedText {
  /** One <path>; coordinates rounded to 2 decimals. */
  readonly svgPath: string;
  readonly widthPixels: number;
}

/** An ink box in font units, y upwards. */
export interface InkBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface GlyphOutliner {
  /** Font units per em: converts a `measure` result to a font size. */
  readonly unitsPerEm: number;
  /** Throws ShareImageTextError when a character has no glyph. */
  outline(text: PositionedText): OutlinedText;
  /** Bounding box in font units, for centring the monogram. Throws as `outline` does, and for text without ink. */
  measure(text: string): InkBounds;
}

const SVG_COMMAND_LETTERS = {
  moveTo: 'M',
  lineTo: 'L',
  quadraticCurveTo: 'Q',
  bezierCurveTo: 'C',
  closePath: 'Z',
} as const satisfies Readonly<Record<PathCommand['command'], string>>;

/** The .notdef glyph every font draws for a character it lacks (the "tofu" box). */
const MISSING_GLYPH_ID = 0;

function roundToHundredths(value: number): number {
  return Math.round(value * 100) / 100;
}

interface PlacedGlyph {
  readonly glyph: Glyph;
  /** The pen position before the glyph, in font units. */
  readonly penX: number;
}

/** Glyphs in reading order without kerning, plus the total advance in font units. */
function layOut(
  font: Font,
  text: string,
): { readonly glyphs: readonly PlacedGlyph[]; readonly advance: number } {
  let penX = 0;
  const glyphs = font.glyphsForString(text).map((glyph): PlacedGlyph => {
    if (glyph.id === MISSING_GLYPH_ID) {
      throw new ShareImageTextError(text, 'the site font has no glyph for one of its characters');
    }
    const placed = { glyph, penX };
    penX += glyph.advanceWidth;
    return placed;
  });
  return { glyphs, advance: penX };
}

/** Pure over an already parsed font. */
export function createGlyphOutliner(font: Font): GlyphOutliner {
  return {
    unitsPerEm: font.unitsPerEm,
    outline({ text, fontSizePixels, x, baselineY, fill }) {
      const scale = fontSizePixels / font.unitsPerEm;
      const { glyphs, advance } = layOut(font, text);
      const segments = glyphs.flatMap(({ glyph, penX }) =>
        glyph.path.commands.map(({ command, args }) => {
          // Arguments alternate x and y; a font's y axis points up and SVG's points down.
          const coordinates = args.map((value, index) =>
            roundToHundredths(
              index % 2 === 0 ? x + (penX + value) * scale : baselineY - value * scale,
            ),
          );
          return `${SVG_COMMAND_LETTERS[command]}${coordinates.join(' ')}`;
        }),
      );
      return {
        svgPath: `<path fill="${fill}" d="${segments.join('')}"/>`,
        widthPixels: advance * scale,
      };
    },
    measure(text) {
      const boxes = layOut(font, text)
        .glyphs.filter(({ glyph }) => glyph.path.commands.length > 0)
        .map(({ glyph, penX }) => ({
          minX: penX + glyph.bbox.minX,
          minY: glyph.bbox.minY,
          maxX: penX + glyph.bbox.maxX,
          maxY: glyph.bbox.maxY,
        }));
      if (boxes.length === 0) {
        throw new ShareImageTextError(text, 'it has no visible glyph to measure');
      }
      return {
        minX: Math.min(...boxes.map((box) => box.minX)),
        minY: Math.min(...boxes.map((box) => box.minY)),
        maxX: Math.max(...boxes.map((box) => box.maxX)),
        maxY: Math.max(...boxes.map((box) => box.maxY)),
      };
    },
  };
}

/** Reads and parses one font file. Throws ShareImageFontError when it is missing, unreadable or a collection. */
export function loadGlyphOutliner(fontSpecifier: string): GlyphOutliner {
  let font: ReturnType<typeof create>;
  try {
    font = create(readFileSync(createRequire(import.meta.url).resolve(fontSpecifier)));
  } catch (error) {
    throw new ShareImageFontError(fontSpecifier, 'it cannot be read', error);
  }
  if (font.isCollection) {
    throw new ShareImageFontError(fontSpecifier, 'it is a font collection, not one font');
  }
  return createGlyphOutliner(font);
}

/** Reads the self-hosted latin upright woff2 at its default weight, 400. */
export function loadBodyFontOutliner(): GlyphOutliner {
  return loadGlyphOutliner(BODY_FONT_SPECIFIER);
}
