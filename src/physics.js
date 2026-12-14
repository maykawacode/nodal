// Zero-dependency all-pairs Verlet spring solver matching Toxiclibs VerletPhysics2D.
// Uses flat Float64Arrays with simultaneous force accumulation to eliminate row-order
// bias and rotational limit-cycle drift while staying fast (<1ms/step on 190+ nodes).

import { PHYSICS_DEFAULTS } from './config.js';
import { upperTriangleIndex } from './document.js';

const MAX_SPRING_DISP_PER_TICK = 40;
const MAX_SPRING_DISP_SQ = MAX_SPRING_DISP_PER_TICK * MAX_SPRING_DISP_PER_TICK;

export class VerletEngine {
  constructor(options = {}) {
    this.drag = options.drag ?? PHYSICS_DEFAULTS.drag;
    this.alphaDecay = options.alphaDecay ?? PHYSICS_DEFAULTS.alphaDecay;
    this.alphaMin = options.alphaMin ?? PHYSICS_DEFAULTS.alphaMin;
    this.minLen = options.minLen ?? PHYSICS_DEFAULTS.minLen;
    this.baseMaxLen = options.baseMaxLen ?? PHYSICS_DEFAULTS.baseMaxLen;
    this.lenPerNode = options.lenPerNode ?? PHYSICS_DEFAULTS.lenPerNode;
    this.springStretch = options.springStretch ?? PHYSICS_DEFAULTS.springStretch;
    this.activeStiffness = options.activeStiffness ?? PHYSICS_DEFAULTS.activeStiffness;
    this.zeroStiffness = options.zeroStiffness ?? PHYSICS_DEFAULTS.zeroStiffness;
    this.zeroLenMultiplier = options.zeroLenMultiplier ?? PHYSICS_DEFAULTS.zeroLenMultiplier;

    this.n = 0;
    this.alpha = 0;
    this.maxLen = this.baseMaxLen;
    this.x = new Float64Array(0);
    this.y = new Float64Array(0);
    this.px = new Float64Array(0);
    this.py = new Float64Array(0);
    this.dxAcc = new Float64Array(0);
    this.dyAcc = new Float64Array(0);
    this.locked = new Uint8Array(0);

    // Flat spring arrays for cache-friendly O(E) relaxation
    this.springCount = 0;
    this.sA = new Int32Array(0);
    this.sB = new Int32Array(0);
    this.sLen = new Float64Array(0);
    this.sStr = new Float64Array(0);
  }

  scoreToLength(score) {
    const stretch = this.springStretch || 1.0;
    const minL = this.minLen * stretch;
    const maxL = Math.max(minL, this.maxLen * stretch);
    return maxL - score * (maxL - minL);
  }

  /**
   * Recompute all spring rest lengths and stiffnesses in place from the current
   * parameters without resetting node positions, waking physics smoothly to re-settle.
   */
  refreshSprings(edges, { wakeAlpha = 0.85 } = {}) {
    if (!edges || edges.length !== this.springCount) return false;
    this.maxLen = Math.max(this.baseMaxLen, this.lenPerNode * this.n);
    for (let k = 0; k < this.springCount; k++) {
      const e = edges[k];
      const baseLen = this.scoreToLength(e.score);
      if (e.score > 0) {
        this.sLen[k] = baseLen;
        this.sStr[k] = this.activeStiffness;
      } else {
        this.sLen[k] = baseLen * this.zeroLenMultiplier;
        this.sStr[k] = this.zeroStiffness;
      }
    }
    this.wake(wakeAlpha);
    return true;
  }

  /**
   * Load nodes and upper-triangle edges into the Verlet solver.
   * Uses existing node (x, y) if provided, otherwise deterministic golden-angle spiral.
   * Pass { initialAlpha: 0 } when restoring settled/saved layouts so unlocked nodes do not drift.
   */
  load(nodes, edges, { initialAlpha = 1.0 } = {}) {
    const n = nodes.length;
    this.n = n;
    this.maxLen = Math.max(this.baseMaxLen, this.lenPerNode * n);

    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.px = new Float64Array(n);
    this.py = new Float64Array(n);
    this.dxAcc = new Float64Array(n);
    this.dyAcc = new Float64Array(n);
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
    this.sLen = new Float64Array(count);
    this.sStr = new Float64Array(count);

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

    this.alpha = Math.max(0, Math.min(1, Number(initialAlpha) || 0));
  }

  /**
   * Wake the simulation back up to full (or given) cooling energy.
   */
  wake(targetAlpha = 1.0) {
    this.alpha = Math.max(this.alpha, Math.max(0, Math.min(1, targetAlpha)));
  }

  isSleeping() {
    return this.alpha <= 0;
  }

  /**
   * "Snow globe" shake: reset alpha to 1.0 and apply a zero-mean random velocity
   * impulse to unlocked nodes so trapped clusters can pop out of local minima and
   * re-settle cleanly. Returns the number of unlocked nodes jostled.
   */
  shake(magnitude = null) {
    const n = this.n;
    if (n === 0) return 0;

    const freeIndices = [];
    for (let i = 0; i < n; i++) {
      if (!this.locked[i]) freeIndices.push(i);
    }
    if (freeIndices.length === 0) return 0;

    const strength = magnitude ?? Math.min(55, Math.max(16, this.maxLen * 0.08));
    const kx = new Float32Array(freeIndices.length);
    const ky = new Float32Array(freeIndices.length);
    let meanX = 0;
    let meanY = 0;

    for (let m = 0; m < freeIndices.length; m++) {
      const angle = Math.random() * Math.PI * 2;
      const r = (0.4 + Math.random() * 0.6) * strength;
      const vx = Math.cos(angle) * r;
      const vy = Math.sin(angle) * r;
      kx[m] = vx;
      ky[m] = vy;
      meanX += vx;
      meanY += vy;
    }

    // Subtract mean impulse when >1 node is free so the cluster stays centered
    if (freeIndices.length > 1) {
      meanX /= freeIndices.length;
      meanY /= freeIndices.length;
    } else {
      meanX = 0;
      meanY = 0;
    }

    for (let m = 0; m < freeIndices.length; m++) {
      const idx = freeIndices[m];
      this.px[idx] = this.x[idx] - (kx[m] - meanX);
      this.py[idx] = this.y[idx] - (ky[m] - meanY);
    }

    this.alpha = 1.0;
    return freeIndices.length;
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
   * Update a single spring's target rest length & stiffness in place so
   * interactive score sliders move the live graph smoothly without resetting positions.
   */
  updateEdgeScore(i, j, score) {
    if (i === j || i < 0 || j < 0 || i >= this.n || j >= this.n) return false;
    const a = Math.min(i, j);
    const b = Math.max(i, j);
    const s = Math.max(0, Math.min(1, Number(score) || 0));

    // Try canonical upper-triangle index first (O(1)), fall back to linear scan
    let k = upperTriangleIndex(this.n, a, b);
    if (k < 0 || k >= this.springCount || this.sA[k] !== a || this.sB[k] !== b) {
      k = -1;
      for (let idx = 0; idx < this.springCount; idx++) {
        if (this.sA[idx] === a && this.sB[idx] === b) {
          k = idx;
          break;
        }
      }
    }
    if (k === -1) return false;

    const baseLen = this.scoreToLength(s);
    if (s > 0) {
      this.sLen[k] = baseLen;
      this.sStr[k] = this.activeStiffness;
    } else {
      this.sLen[k] = baseLen * this.zeroLenMultiplier;
      this.sStr[k] = this.zeroStiffness;
    }
    this.wake(1.0);
    return true;
  }

  /**
   * Perform one Verlet integration + spring relaxation tick with alpha cooling.
   * Automatically enters sleep (0 movement, 0 CPU) once alpha drops below alphaMin.
   * Pass { cool: false } while dragging or warm-starting to hold energy steady.
   * Returns total kinetic movement (sum of |dx| + |dy|) for convergence checks.
   */
  step({ cool = true } = {}) {
    const n = this.n;
    if (n === 0 || this.alpha <= 0) return 0;

    const x = this.x;
    const y = this.y;
    const px = this.px;
    const py = this.py;
    const locked = this.locked;
    const alpha = this.alpha;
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

    // 2. Simultaneous all-pairs VerletSpring2D relaxation scaled by alpha cooling.
    // Accumulating into scratch buffers eliminates row-order bias & rotational drift.
    const count = this.springCount;
    const sA = this.sA;
    const sB = this.sB;
    const sLen = this.sLen;
    const sStr = this.sStr;
    const dxAcc = this.dxAcc;
    const dyAcc = this.dyAcc;
    dxAcc.fill(0);
    dyAcc.fill(0);

    // Guard simultaneous Jacobi stability on dense large graphs (N > 100)
    const stabilityScale = n > 100 ? Math.min(1, 1.5 / (n * this.activeStiffness)) : 1;
    const alphaScaled = alpha * stabilityScale;
    const EPS = 1e-6;

    for (let k = 0; k < count; k++) {
      const a = sA[k];
      const b = sB[k];
      const lockA = locked[a];
      const lockB = locked[b];
      if (lockA && lockB) continue;

      const dx = x[b] - x[a];
      const dy = y[b] - y[a];
      const dist = Math.sqrt(dx * dx + dy * dy) + EPS;
      const invSum = (lockA ? 0 : 1) + (lockB ? 0 : 1);
      const normDist = ((dist - sLen[k]) / (dist * invSum)) * sStr[k] * alphaScaled;
      const ox = dx * normDist;
      const oy = dy * normDist;

      if (!lockA) {
        dxAcc[a] += ox;
        dyAcc[a] += oy;
      }
      if (!lockB) {
        dxAcc[b] -= ox;
        dyAcc[b] -= oy;
      }
    }

    let energy = 0;
    for (let i = 0; i < n; i++) {
      if (!locked[i]) {
        let ax = dxAcc[i];
        let ay = dyAcc[i];
        const magSq = ax * ax + ay * ay;
        if (magSq > MAX_SPRING_DISP_SQ) {
          const s = MAX_SPRING_DISP_PER_TICK / Math.sqrt(magSq);
          ax *= s;
          ay *= s;
        }
        x[i] += ax;
        y[i] += ay;
        energy += Math.abs(x[i] - px[i]) + Math.abs(y[i] - py[i]);
      }
    }

    // 3. Cool alpha smoothly and snap to a clean rest when below alphaMin
    if (cool) {
      this.alpha *= this.alphaDecay;
      if (this.alpha < this.alphaMin) {
        this.alpha = 0;
        for (let i = 0; i < n; i++) {
          px[i] = x[i];
          py[i] = y[i];
        }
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
   * Compute total weighted spring stress energy sum(s_k * (d_k - L_k)^2).
   * Lower stress corresponds to a cleaner, better-balanced equilibrium layout.
   */
  computeStress() {
    const count = this.springCount;
    const x = this.x;
    const y = this.y;
    const sA = this.sA;
    const sB = this.sB;
    const sLen = this.sLen;
    const sStr = this.sStr;
    let total = 0;
    for (let k = 0; k < count; k++) {
      const dx = x[sB[k]] - x[sA[k]];
      const dy = y[sB[k]] - y[sA[k]];
      const diff = Math.hypot(dx, dy) - sLen[k];
      total += sStr[k] * diff * diff;
    }
    return total;
  }

  /**
   * Solve a clean, deterministic, lowest-stress equilibrium layout by evaluating
   * several untangled candidate seeds in an isolated scratch solver and returning
   * the recentered coordinates of the best-balanced result.
   */
  async solveBalancedLayout(drawOrder = null, cancelled = () => false) {
    const n = this.n;
    if (n === 0) {
      return { x: new Float64Array(0), y: new Float64Array(0), stress: 0 };
    }

    const trial = new VerletEngine({
      drag: this.drag,
      alphaDecay: this.alphaDecay,
      alphaMin: this.alphaMin,
      minLen: this.minLen,
      baseMaxLen: this.baseMaxLen,
      lenPerNode: this.lenPerNode,
      springStretch: this.springStretch,
      activeStiffness: this.activeStiffness,
      zeroStiffness: this.zeroStiffness,
      zeroLenMultiplier: this.zeroLenMultiplier,
    });
    trial.n = n;
    trial.maxLen = this.maxLen;
    trial.x = new Float64Array(n);
    trial.y = new Float64Array(n);
    trial.px = new Float64Array(n);
    trial.py = new Float64Array(n);
    trial.dxAcc = new Float64Array(n);
    trial.dyAcc = new Float64Array(n);
    trial.locked = new Uint8Array(n); // all unlocked for unbiased global balance
    trial.springCount = this.springCount;
    trial.sA = this.sA;
    trial.sB = this.sB;
    trial.sLen = this.sLen;
    trial.sStr = this.sStr;

    const hasOrder = Array.isArray(drawOrder) && drawOrder.length === n;
    const docOrder = Array.from({ length: n }, (_, i) => i);
    const hubOrder = hasOrder ? drawOrder : docOrder;
    const revHubOrder = hubOrder.slice().reverse();
    const stride = n > 7 ? 7 : 3;
    const stridedOrder = Array.from({ length: n }, (_, i) => (i * stride) % n);
    // Guarantee stridedOrder is a valid permutation (gcd(stride, n) === 1 fallback)
    const seen = new Uint8Array(n);
    let permValid = true;
    for (let i = 0; i < n; i++) {
      if (seen[stridedOrder[i]]) { permValid = false; break; }
      seen[stridedOrder[i]] = 1;
    }

    const candidates = [
      { kind: 'spiral', order: hubOrder },
      { kind: 'spiral', order: docOrder },
      { kind: 'circle', order: hubOrder },
    ];
    if (n <= 90) {
      candidates.push({ kind: 'spiral', order: revHubOrder });
      if (permValid) candidates.push({ kind: 'spiral', order: stridedOrder });
    }

    const spread = Math.max(40, Math.sqrt(n) * 26);
    const circleR = Math.max(80, this.maxLen * 0.45);
    const goldenAngle = 2.399963229728653;
    const hotSteps = n <= 50 ? 60 : (n <= 100 ? 40 : 25);
    const coolSteps = n <= 50 ? 55 : (n <= 100 ? 35 : 22);

    let bestStress = Infinity;
    let bestX = new Float64Array(n);
    let bestY = new Float64Array(n);

    // Let input run between small batches. The trial never moves the live graph.
    let deadline = performance.now() + 5;
    const yieldToInput = async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      deadline = performance.now() + 5;
    };

    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      const ord = cand.order;
      for (let rank = 0; rank < n; rank++) {
        const idx = ord[rank];
        let nx;
        let ny;
        if (cand.kind === 'circle') {
          const theta = (rank / Math.max(1, n)) * Math.PI * 2;
          nx = Math.cos(theta) * circleR;
          ny = Math.sin(theta) * circleR;
        } else {
          const r = spread * Math.sqrt((rank + 0.5) / Math.max(1, n));
          const theta = rank * goldenAngle;
          nx = Math.cos(theta) * r;
          ny = Math.sin(theta) * r;
        }
        trial.x[idx] = nx;
        trial.y[idx] = ny;
        trial.px[idx] = nx;
        trial.py[idx] = ny;
      }

      trial.alpha = 1.0;
      for (let step = 0; step < hotSteps + coolSteps && !trial.isSleeping(); step++) {
        trial.step({ cool: step >= hotSteps });
        if (performance.now() >= deadline) {
          await yieldToInput();
          if (cancelled()) return null;
        }
      }

      const stress = trial.computeStress();
      if (stress < bestStress) {
        bestStress = stress;
        trial.recenter();
        bestX.set(trial.x);
        bestY.set(trial.y);
      }
    }

    // Finish cooling the single winning candidate to full rest so its bounding box
    // matches the settled live-expansion equilibrium accurately.
    trial.x.set(bestX);
    trial.y.set(bestY);
    trial.px.set(bestX);
    trial.py.set(bestY);
    trial.alpha = Math.max(this.alphaMin * 2, 0.35);
    let extra = 0;
    while (!trial.isSleeping() && extra < 220) {
      trial.step({ cool: true });
      extra++;
      if (performance.now() >= deadline) {
        await yieldToInput();
        if (cancelled()) return null;
      }
    }
    trial.recenter();
    bestX.set(trial.x);
    bestY.set(trial.y);
    bestStress = trial.computeStress();

    return { x: bestX, y: bestY, stress: bestStress };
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

/**
 * Detects a quick left-right or up-down camera shake during mouse-down panning
 * while ignoring smooth panning and small hand tremors.
 */
export class ShakeDetector {
  constructor(options = {}) {
    this.minSwingPx = options.minSwingPx ?? 24;
    this.windowMs = options.windowMs ?? 450;
    this.requiredReversals = options.requiredReversals ?? 2;
    this.cooldownMs = options.cooldownMs ?? 220;
    this.reset(0, 0, 0);
  }

  reset(x = 0, y = 0, t = 0) {
    this.lastX = x;
    this.lastY = y;
    this.lastTriggerMs = -Infinity;
    this.axisX = { committedDir: 0, travel: 0, reversals: [] };
    this.axisY = { committedDir: 0, travel: 0, reversals: [] };
  }

  _updateAxis(axis, delta, t) {
    if (delta === 0) return false;
    const dir = delta > 0 ? 1 : -1;

    if (axis.committedDir === 0) {
      if (axis.travel !== 0 && Math.sign(axis.travel) !== dir) {
        axis.travel = delta;
      } else {
        axis.travel += delta;
      }
      if (Math.abs(axis.travel) >= this.minSwingPx) {
        axis.committedDir = dir;
        axis.travel = 0;
      }
    } else if (dir === axis.committedDir) {
      // Continuing in same direction cancels any small opposite tremor
      axis.travel = 0;
    } else {
      // Moving opposite to committed direction: require full swing to confirm reversal
      axis.travel += delta;
      if (Math.abs(axis.travel) >= this.minSwingPx) {
        axis.committedDir = dir;
        axis.travel = 0;
        axis.reversals.push(t);
      }
    }

    const cutoff = t - this.windowMs;
    while (axis.reversals.length > 0 && axis.reversals[0] < cutoff) {
      axis.reversals.shift();
    }
    return axis.reversals.length >= this.requiredReversals;
  }

  /**
   * Feed a pointer sample during camera pan. Returns true when a shake gesture fires.
   */
  update(x, y, t) {
    const dx = x - this.lastX;
    const dy = y - this.lastY;
    this.lastX = x;
    this.lastY = y;

    const shookX = this._updateAxis(this.axisX, dx, t);
    const shookY = this._updateAxis(this.axisY, dy, t);

    if ((shookX || shookY) && t - this.lastTriggerMs >= this.cooldownMs) {
      this.lastTriggerMs = t;
      // Keep the most recent reversal so continuous shaking can re-trigger smoothly
      if (this.axisX.reversals.length > 1) this.axisX.reversals = [this.axisX.reversals[this.axisX.reversals.length - 1]];
      if (this.axisY.reversals.length > 1) this.axisY.reversals = [this.axisY.reversals[this.axisY.reversals.length - 1]];
      return true;
    }
    return false;
  }
}
