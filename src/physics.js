// Zero-dependency all-pairs Verlet spring solver matching Toxiclibs VerletPhysics2D.
// Uses flat Float32Arrays for high-speed 60fps simulation up to 200+ nodes.

import { PHYSICS_DEFAULTS } from './config.js';

export class VerletEngine {
  constructor(options = {}) {
    this.drag = options.drag ?? PHYSICS_DEFAULTS.drag;
    this.minLen = options.minLen ?? PHYSICS_DEFAULTS.minLen;
    this.baseMaxLen = options.baseMaxLen ?? PHYSICS_DEFAULTS.baseMaxLen;
    this.lenPerNode = options.lenPerNode ?? PHYSICS_DEFAULTS.lenPerNode;
    this.activeStiffness = options.activeStiffness ?? PHYSICS_DEFAULTS.activeStiffness;
    this.zeroStiffness = options.zeroStiffness ?? PHYSICS_DEFAULTS.zeroStiffness;
    this.zeroLenMultiplier = options.zeroLenMultiplier ?? PHYSICS_DEFAULTS.zeroLenMultiplier;

    this.n = 0;
    this.maxLen = this.baseMaxLen;
    this.x = new Float32Array(0);
    this.y = new Float32Array(0);
    this.px = new Float32Array(0);
    this.py = new Float32Array(0);
    this.locked = new Uint8Array(0);

    // Flat spring arrays for cache-friendly O(E) relaxation
    this.springCount = 0;
    this.sA = new Int32Array(0);
    this.sB = new Int32Array(0);
    this.sLen = new Float32Array(0);
    this.sStr = new Float32Array(0);
  }

  scoreToLength(score) {
    return this.maxLen - score * (this.maxLen - this.minLen);
  }

  /**
   * Load nodes and upper-triangle edges into the Verlet solver.
   * Uses existing node (x, y) if provided, otherwise deterministic golden-angle spiral.
   */
  load(nodes, edges) {
    const n = nodes.length;
    this.n = n;
    this.maxLen = Math.max(this.baseMaxLen, this.lenPerNode * n);

    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    this.locked = new Uint8Array(n);

    const spread = Math.max(40, Math.sqrt(n) * 26);
    const goldenAngle = 2.399963229728653;
    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      let nx = node.x;
      let ny = node.y;
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
        const r = spread * Math.sqrt((i + 0.5) / Math.max(1, n));
        const theta = i * goldenAngle;
        nx = Math.cos(theta) * r;
        ny = Math.sin(theta) * r;
      }
      this.x[i] = nx;
      this.y[i] = ny;
      this.px[i] = nx;
      this.py[i] = ny;
      this.locked[i] = node.locked ? 1 : 0;
    }

    // Build all-pairs springs (matches Cluster.buildEdges in Network_Explorer_1_0.java)
    const count = edges.length;
    this.springCount = count;
    this.sA = new Int32Array(count);
    this.sB = new Int32Array(count);
    this.sLen = new Float32Array(count);
    this.sStr = new Float32Array(count);

    for (let k = 0; k < count; k++) {
      const e = edges[k];
      this.sA[k] = e.i;
      this.sB[k] = e.j;
      const baseLen = this.scoreToLength(e.score);
      if (e.score > 0) {
        this.sLen[k] = baseLen;
        this.sStr[k] = this.activeStiffness;
      } else {
        this.sLen[k] = baseLen * this.zeroLenMultiplier;
        this.sStr[k] = this.zeroStiffness;
      }
    }
  }

  setNodeLock(index, isLocked) {
    if (index < 0 || index >= this.n) return;
    this.locked[index] = isLocked ? 1 : 0;
    if (isLocked) {
      this.px[index] = this.x[index];
      this.py[index] = this.y[index];
    }
  }

  setNodePosition(index, nx, ny) {
    if (index < 0 || index >= this.n) return;
    this.x[index] = nx;
    this.y[index] = ny;
    this.px[index] = nx;
    this.py[index] = ny;
  }

  /**
   * Perform one Verlet integration + spring relaxation tick.
   * Returns total kinetic movement (sum of |dx| + |dy|) for convergence checks.
   */
  step() {
    const n = this.n;
    if (n === 0) return 0;

    const x = this.x;
    const y = this.y;
    const px = this.px;
    const py = this.py;
    const locked = this.locked;
    const keep = 1 - this.drag;

    // 1. Verlet velocity integration with global drag
    for (let i = 0; i < n; i++) {
      if (locked[i]) {
        px[i] = x[i];
        py[i] = y[i];
        continue;
      }
      const vx = (x[i] - px[i]) * keep;
      const vy = (y[i] - py[i]) * keep;
      px[i] = x[i];
      py[i] = y[i];
      x[i] += vx;
      y[i] += vy;
    }

    // 2. All-pairs VerletSpring2D relaxation (exact Toxiclibs invWeight behavior)
    const count = this.springCount;
    const sA = this.sA;
    const sB = this.sB;
    const sLen = this.sLen;
    const sStr = this.sStr;
    const EPS = 1e-6;

    for (let k = 0; k < count; k++) {
      const a = sA[k];
      const b = sB[k];
      const lockA = locked[a];
      const lockB = locked[b];
      if (lockA && lockB) continue;

      const dx = x[b] - x[a];
      const dy = y[b] - y[a];
      const dist = Math.hypot(dx, dy) + EPS;
      const invSum = (lockA ? 0 : 1) + (lockB ? 0 : 1);
      const normDist = ((dist - sLen[k]) / (dist * invSum)) * sStr[k];
      const ox = dx * normDist;
      const oy = dy * normDist;

      if (!lockA) {
        x[a] += ox;
        y[a] += oy;
      }
      if (!lockB) {
        x[b] -= ox;
        y[b] -= oy;
      }
    }

    let energy = 0;
    for (let i = 0; i < n; i++) {
      if (!locked[i]) {
        energy += Math.abs(x[i] - px[i]) + Math.abs(y[i] - py[i]);
      }
    }
    return energy;
  }

  /**
   * Compute axis-aligned bounding box and center of all nodes.
   */
  getBounds() {
    if (this.n === 0) {
      return { minX: 0, maxX: 0, minY: 0, maxY: 0, cx: 0, cy: 0, width: 0, height: 0, diameter: 0 };
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < this.n; i++) {
      const xi = this.x[i];
      const yi = this.y[i];
      if (xi < minX) minX = xi;
      if (xi > maxX) maxX = xi;
      if (yi < minY) minY = yi;
      if (yi > maxY) maxY = yi;
    }
    const width = maxX - minX;
    const height = maxY - minY;
    return {
      minX, maxX, minY, maxY,
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      width,
      height,
      diameter: Math.max(width, height, 1),
    };
  }

  /**
   * Shift all node coordinates so the bounding box center sits at (0, 0).
   */
  recenter() {
    const { cx, cy } = this.getBounds();
    for (let i = 0; i < this.n; i++) {
      this.x[i] -= cx;
      this.y[i] -= cy;
      this.px[i] -= cx;
      this.py[i] -= cy;
    }
  }

  /**
   * Copy live positions back into a node array for serialization.
   */
  syncToNodes(nodes) {
    for (let i = 0; i < this.n && i < nodes.length; i++) {
      nodes[i].x = Math.round(this.x[i] * 100) / 100;
      nodes[i].y = Math.round(this.y[i] * 100) / 100;
    }
  }
}
