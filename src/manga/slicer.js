/**
 * NovelLens AI — Tall Webtoon Image Slicer & Coordinate Remapper (v2.1).
 * Splits tall vertical webtoon strips (> 2200px) into overlapping slices so Gemini Vision
 * reads small dialogue sharply, then remaps normalized 0..1000 bounding boxes back to the
 * original full image and deduplicates overlapping bubbles in the overlap seam.
 */

export const DEFAULT_SLICE_THRESHOLD_PX = 2200;
export const DEFAULT_MAX_SLICE_HEIGHT_PX = 1600;
export const DEFAULT_SLICE_OVERLAP_PX = 140;

/**
 * Plans vertical slices for an image of given height.
 * Returns [{ index, yStart, yEnd, height }] covering [0..imageHeight].
 */
export function planVerticalSlices(
  imageHeight,
  {
    thresholdPx = DEFAULT_SLICE_THRESHOLD_PX,
    maxSliceHeightPx = DEFAULT_MAX_SLICE_HEIGHT_PX,
    overlapPx = DEFAULT_SLICE_OVERLAP_PX
  } = {}
) {
  if (!imageHeight || imageHeight <= 0) return [];
  if (imageHeight <= thresholdPx) {
    return [{ index: 0, yStart: 0, yEnd: imageHeight, height: imageHeight }];
  }

  const slices = [];
  const step = Math.max(200, maxSliceHeightPx - overlapPx);
  let y = 0;
  let idx = 0;

  while (y < imageHeight) {
    const yEnd = Math.min(imageHeight, y + maxSliceHeightPx);
    slices.push({
      index: idx++,
      yStart: y,
      yEnd,
      height: yEnd - y
    });
    if (yEnd >= imageHeight) break;
    y += step;
  }

  return slices;
}

/**
 * Converts normalized [ymin, xmin, ymax, xmax] (0..1000) coordinates from a slice
 * back into normalized 0..1000 coordinates of the full tall image.
 */
export function remapSliceRegionsToFullImage(regions, slice, fullHeight) {
  if (!Array.isArray(regions) || !slice || !fullHeight || fullHeight <= 0) return [];
  const sliceH = slice.height || slice.yEnd - slice.yStart;
  if (sliceH <= 0) return [];

  return regions
    .filter((r) => r && Array.isArray(r.box_2d) && r.box_2d.length === 4)
    .map((r) => {
      const [ymin, xmin, ymax, xmax] = r.box_2d.map((v) => Math.max(0, Math.min(1000, Number(v) || 0)));
      const absY1 = slice.yStart + (ymin / 1000) * sliceH;
      const absY2 = slice.yStart + (ymax / 1000) * sliceH;
      const fullYmin = Math.max(0, Math.min(1000, Math.round((absY1 / fullHeight) * 1000)));
      const fullYmax = Math.max(0, Math.min(1000, Math.round((absY2 / fullHeight) * 1000)));
      return {
        ...r,
        box_2d: [fullYmin, xmin, fullYmax, xmax]
      };
    });
}

function computeBoxIoU(a, b) {
  const [ay1, ax1, ay2, ax2] = a;
  const [by1, bx1, by2, bx2] = b;
  const ix1 = Math.max(ax1, bx1);
  const iy1 = Math.max(ay1, by1);
  const ix2 = Math.min(ax2, bx2);
  const iy2 = Math.min(ay2, by2);
  const interW = Math.max(0, ix2 - ix1);
  const interH = Math.max(0, iy2 - iy1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;

  const areaA = Math.max(1, (ax2 - ax1) * (ay2 - ay1));
  const areaB = Math.max(1, (bx2 - bx1) * (by2 - by1));
  return interArea / (areaA + areaB - interArea);
}

/**
 * Deduplicates overlapping speech bubbles that appeared in both sides of a slice seam.
 * Keeps the region with longer/more complete translated text when IoU >= threshold.
 */
export function deduplicateOverlappingRegions(regions, iouThreshold = 0.45) {
  if (!Array.isArray(regions) || regions.length <= 1) return Array.isArray(regions) ? regions : [];

  const kept = [];
  for (const cand of regions) {
    if (!cand || !Array.isArray(cand.box_2d) || cand.box_2d.length !== 4) continue;
    let merged = false;
    for (let i = 0; i < kept.length; i++) {
      const iou = computeBoxIoU(kept[i].box_2d, cand.box_2d);
      if (iou >= iouThreshold) {
        // Keep whichever translation is richer/more complete
        if ((cand.translatedText || '').length > (kept[i].translatedText || '').length) {
          kept[i] = cand;
        }
        merged = true;
        break;
      }
    }
    if (!merged) kept.push(cand);
  }
  return kept;
}
