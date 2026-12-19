import { LABEL_MIN_CHARS } from './visuals.js';

// Screen-space label placement shared by node labels and link labels.
// Pure geometry (no canvas), so placement rules are unit-testable and identical
// for the live map, SVG export, and print.

// Node label box: text runs right from the item's center; the box starts 2px left of it,
// adds 6px of padding, and is never narrower than 24px of text.
const NODE_LABEL_LEAD_PX = 2;
const NODE_LABEL_PAD_PX = 6;
const NODE_LABEL_MIN_TEXT_PX = 24;

/** On-screen box width of a node label showing `chars` characters. */
export function nodeLabelBoxWidth(chars, charW) {
  return Math.max(NODE_LABEL_MIN_TEXT_PX, chars * charW) + NODE_LABEL_PAD_PX;
}

/**
 * 2D Oriented Bounding Box (OBB) overlap test via the Separating Axis Theorem (SAT).
 * Each box is defined by center (cx, cy), unit local X axis (ux, uy), and half-extents (hw, hh).
 */
export function obbIntersects(cx1, cy1, ux1, uy1, hw1, hh1, cx2, cy2, ux2, uy2, hw2, hh2) {
  const dx = cx2 - cx1;
  const dy = cy2 - cy1;
  const c = Math.abs(ux1 * ux2 + uy1 * uy2);
  const s = Math.abs(-ux1 * uy2 + uy1 * ux2);

  if (Math.abs(dx * ux1 + dy * uy1) >= hw1 + hw2 * c + hh2 * s) return false;
  if (Math.abs(-dx * uy1 + dy * ux1) >= hh1 + hw2 * s + hh2 * c) return false;
  if (Math.abs(dx * ux2 + dy * uy2) >= hw2 + hw1 * c + hh1 * s) return false;
  if (Math.abs(-dx * uy2 + dy * ux2) >= hh2 + hw1 * s + hh1 * c) return false;
  return true;
}

const BOX_STRIDE = 7; // [cx, cy, ux, uy, hw, hh, boundingRadius]

/**
 * Registry of placed label boxes for one frame. Reused across frames (reset(), no per-frame
 * allocation once grown). Each box may carry an owner id so a label can ignore its own boxes.
 */
export class LabelBoxes {
  constructor(capacity = 64) {
    this._boxes = new Float32Array(capacity * BOX_STRIDE);
    this._owners = new Int32Array(capacity);
    this.count = 0;
  }

  reset() {
    this.count = 0;
  }

  push(cx, cy, ux, uy, hw, hh, owner = -1) {
    if (this.count >= this._owners.length) {
      const boxes = new Float32Array(this._boxes.length * 2);
      boxes.set(this._boxes);
      this._boxes = boxes;
      const owners = new Int32Array(this._owners.length * 2);
      owners.set(this._owners);
      this._owners = owners;
    }
    const b = this._boxes;
    const off = this.count * BOX_STRIDE;
    b[off] = cx;
    b[off + 1] = cy;
    b[off + 2] = ux;
    b[off + 3] = uy;
    b[off + 4] = hw;
    b[off + 5] = hh;
    b[off + 6] = Math.hypot(hw, hh);
    this._owners[this.count] = owner;
    this.count++;
  }

  /** True if the box overlaps any placed box (fast bounding-circle reject, then exact SAT). */
  isBlocked(cx, cy, ux, uy, hw, hh) {
    const b = this._boxes;
    const end = this.count * BOX_STRIDE;
    const r1 = Math.hypot(hw, hh);
    for (let p = 0; p < end; p += BOX_STRIDE) {
      const dx = b[p] - cx;
      const dy = b[p + 1] - cy;
      const rSum = r1 + b[p + 6];
      if (dx * dx + dy * dy >= rSum * rSum) continue;
      if (obbIntersects(cx, cy, ux, uy, hw, hh, b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5])) return true;
    }
    return false;
  }

  /**
   * Free horizontal room (px) to the right of `left` on the row [cy - hh, cy + hh] before the
   * nearest placed box, ignoring boxes owned by `owner`. Returns 0 if a box covers `left`, and
   * Infinity if nothing is in the way. Rotated boxes count by their axis-aligned extent (conservative).
   */
  freeWidthRight(left, cy, hh, owner = -1) {
    const b = this._boxes;
    let free = Infinity;
    for (let k = 0; k < this.count; k++) {
      if (this._owners[k] === owner && owner !== -1) continue;
      const p = k * BOX_STRIDE;
      const ux = Math.abs(b[p + 2]);
      const uy = Math.abs(b[p + 3]);
      const extX = b[p + 4] * ux + b[p + 5] * uy;
      const extY = b[p + 4] * uy + b[p + 5] * ux;
      if (b[p + 1] - extY >= cy + hh || b[p + 1] + extY <= cy - hh) continue; // different row
      const boxLeft = b[p] - extX;
      const boxRight = b[p] + extX;
      if (boxRight <= left) continue; // entirely to the left
      if (boxLeft <= left) return 0; // covers the label's start
      if (boxLeft - left < free) free = boxLeft - left;
    }
    return free;
  }
}

/**
 * Decide how many characters each node label shows.
 *
 * Labels arrive in placement order (priority labels first, then by importance) in `labels`:
 *   { count, left: Float32Array, cy: Float32Array, fullChars: Int32Array, priority: Uint8Array }
 * where `left` is the label's anchor (item center x) and `cy` its row center, in screen px.
 * Writes characters to show into `out` (Int32Array): fullChars = whole label, fewer = truncate
 * with an ellipsis to that length (including the ellipsis), 0 = hidden.
 *
 * Rules:
 *   1. Priority labels (pinned, hovered, focused) always show in full and reserve their full box.
 *   2. Every other label reserves a stub of LABEL_MIN_CHARS (or its full length if shorter).
 *      When `allowHide` (large graphs), a stub that collides with an earlier box is hidden.
 *   3. Each shown non-priority label then extends right until the next reserved box on its row,
 *      truncating if needed. If not even a stub fits (only possible without `allowHide`),
 *      the label shows in full, as small graphs always have.
 * Boxes are left in `boxes` (owner = label slot) so later passes, such as link labels, avoid them.
 */
export function layoutNodeLabels(boxes, labels, out, { charW, halfH, allowHide }) {
  const { count, left, cy, fullChars, priority } = labels;

  // Pass 1: reserve priority labels in full and everyone else's stub.
  for (let k = 0; k < count; k++) {
    const full = fullChars[k];
    const reserve = priority[k] ? full : Math.min(full, LABEL_MIN_CHARS);
    const hw = nodeLabelBoxWidth(reserve, charW) * 0.5;
    const cx = left[k] - NODE_LABEL_LEAD_PX + hw;
    if (allowHide && !priority[k] && boxes.isBlocked(cx, cy[k], 1, 0, hw, halfH)) {
      out[k] = 0;
      continue;
    }
    boxes.push(cx, cy[k], 1, 0, hw, halfH, k);
    out[k] = reserve;
  }

  // Pass 2: extend shown labels right to the next reserved box on their row.
  // (Priority labels and labels no longer than a stub already show in full.)
  for (let k = 0; k < count; k++) {
    const full = fullChars[k];
    if (out[k] === 0 || full <= out[k]) continue;
    const start = left[k] - NODE_LABEL_LEAD_PX;
    const free = boxes.freeWidthRight(start, cy[k], halfH, k);
    let chars;
    if (nodeLabelBoxWidth(full, charW) <= free) {
      chars = full;
    } else {
      const fit = Math.floor((free - NODE_LABEL_PAD_PX) / charW);
      chars = fit >= LABEL_MIN_CHARS ? fit : (allowHide ? LABEL_MIN_CHARS : full);
    }
    out[k] = chars;
    if (chars > LABEL_MIN_CHARS) {
      const hw = nodeLabelBoxWidth(chars, charW) * 0.5;
      boxes.push(start + hw, cy[k], 1, 0, hw, halfH, k);
    }
  }
}

// Link labels sit centered on the visible rim-to-rim span of their link. They need this much
// clear span beyond the text so the label never touches either circle.
const LINK_LABEL_SPAN_PAD_PX = 10;

/**
 * Most characters a link label may show along a link whose visible span is `spanPx`, capped at
 * `maxChars`. Returns 0 when not even LABEL_MIN_CHARS fit, so the label should be hidden.
 */
export function linkLabelSpanChars(spanPx, charW, maxChars) {
  const fit = Math.floor((spanPx - LINK_LABEL_SPAN_PAD_PX) / charW);
  return fit < LABEL_MIN_CHARS ? 0 : Math.min(maxChars, fit);
}

/**
 * Place a label centered at (cx, cy) along unit axis (ux, uy), shrinking it symmetrically when it
 * would overlap a placed box. Box half-width for c characters is c * charW / 2 + padX.
 * Tries the full `chars` first (one check in the common case); if blocked, binary-searches the
 * largest count in [max(minChars, LABEL_MIN_CHARS), chars - 1] that fits. That search is exact
 * because a centered box contains every smaller one with the same center, so "fits" only flips once.
 * Pushes the chosen box and returns its character count, or returns 0 (nothing pushed) if even the
 * shortest allowed label is blocked.
 */
export function placeCenteredLabel(boxes, cx, cy, ux, uy, halfH, charW, padX, chars, minChars = LABEL_MIN_CHARS) {
  const halfCharW = charW * 0.5;
  if (!boxes.isBlocked(cx, cy, ux, uy, chars * halfCharW + padX, halfH)) {
    boxes.push(cx, cy, ux, uy, chars * halfCharW + padX, halfH);
    return chars;
  }
  let lo = Math.max(LABEL_MIN_CHARS, minChars);
  let hi = chars - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (boxes.isBlocked(cx, cy, ux, uy, mid * halfCharW + padX, halfH)) {
      hi = mid - 1;
    } else {
      best = mid;
      lo = mid + 1;
    }
  }
  if (best > 0) boxes.push(cx, cy, ux, uy, best * halfCharW + padX, halfH);
  return best;
}
