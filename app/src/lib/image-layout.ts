// How a message's images are laid out in its bubble (M8 T6). No native
// imports, so the tests can run it in Node.

/** Widest an image block gets in a bubble, in points (GIFs too: M6-D3 says about 240). */
export const IMAGES_WIDTH = 240;
/** Gap between tiles in a grid. */
export const IMAGES_GAP = 4;
// A single image's height is kept between these multiples of its width, so
// a panorama or a long screenshot doesn't take over the chat; the rest is
// cropped (contentFit cover).
const MIN_HEIGHT = 0.5;
const MAX_HEIGHT = 4 / 3;

export type Tile = { width: number; height: number };

/**
 * The size of each image's tile, in order. One image: the full width, as
 * tall as its aspect ratio says (within limits; square if unknown). Several:
 * square tiles two to a row (2-by-2 for four; a third or single last one
 * spans the row).
 */
export function layoutImages(ratios: (number | undefined)[], width = IMAGES_WIDTH): Tile[] {
  if (ratios.length === 0) return [];
  if (ratios.length === 1) {
    const r = ratios[0];
    const height = r && r > 0 ? width / r : width;
    return [{ width, height: Math.round(Math.min(Math.max(height, width * MIN_HEIGHT), width * MAX_HEIGHT)) }];
  }
  const half = (width - IMAGES_GAP) / 2;
  return ratios.map((_, i) => {
    const lastAlone = i === ratios.length - 1 && ratios.length % 2 === 1;
    return lastAlone ? { width, height: half } : { width: half, height: half };
  });
}

/** An imageView's aspect ratio (width over height), if it has a usable one. */
export function ratioOf(aspectRatio?: { width: number; height: number }): number | undefined {
  return aspectRatio && aspectRatio.width > 0 && aspectRatio.height > 0 ? aspectRatio.width / aspectRatio.height : undefined;
}
