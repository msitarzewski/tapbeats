/**
 * Small dense numerics for modal analysis. Matrices are row-major Float64Arrays;
 * complex ones keep separate real and imaginary parts.
 */

export interface CMatrix {
  readonly rows: number;
  readonly cols: number;
  readonly re: Float64Array;
  readonly im: Float64Array;
}

export function createCMatrix(rows: number, cols: number): CMatrix {
  return {
    rows,
    cols,
    re: new Float64Array(rows * cols),
    im: new Float64Array(rows * cols),
  };
}

/** Deterministic uniform generator in [-1, 1) */
export function createNoise(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  };
}

/**
 * In-place Cholesky factor (lower triangle) of a symmetric positive matrix.
 * Returns false when the matrix is not numerically positive definite.
 */
export function cholesky(a: Float64Array, n: number): boolean {
  for (let j = 0; j < n; j++) {
    let diag = a[j * n + j] ?? 0;
    for (let k = 0; k < j; k++) {
      const v = a[j * n + k] ?? 0;
      diag -= v * v;
    }
    if (!(diag > 0)) return false;
    const root = Math.sqrt(diag);
    a[j * n + j] = root;
    for (let i = j + 1; i < n; i++) {
      let sum = a[i * n + j] ?? 0;
      for (let k = 0; k < j; k++) sum -= (a[i * n + k] ?? 0) * (a[j * n + k] ?? 0);
      a[i * n + j] = sum / root;
    }
  }
  return true;
}

/** Solve L·Lᵀ·x = b in place, given the factor from `cholesky` */
export function choleskySolve(l: Float64Array, n: number, b: Float64Array): void {
  for (let i = 0; i < n; i++) {
    let sum = b[i] ?? 0;
    for (let k = 0; k < i; k++) sum -= (l[i * n + k] ?? 0) * (b[k] ?? 0);
    b[i] = sum / (l[i * n + i] ?? 1);
  }
  for (let i = n - 1; i >= 0; i--) {
    let sum = b[i] ?? 0;
    for (let k = i + 1; k < n; k++) sum -= (l[k * n + i] ?? 0) * (b[k] ?? 0);
    b[i] = sum / (l[i * n + i] ?? 1);
  }
}

/** Modified Gram-Schmidt on the columns of q */
function orthonormalize(q: CMatrix): void {
  const { rows, cols, re, im } = q;
  for (let j = 0; j < cols; j++) {
    // Twice is enough: the second pass removes what cancellation left behind
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < j; k++) {
        let dr = 0;
        let di = 0;
        for (let i = 0; i < rows; i++) {
          const kr = re[i * cols + k] ?? 0;
          const ki = im[i * cols + k] ?? 0;
          const jr = re[i * cols + j] ?? 0;
          const ji = im[i * cols + j] ?? 0;
          dr += kr * jr + ki * ji;
          di += kr * ji - ki * jr;
        }
        for (let i = 0; i < rows; i++) {
          const kr = re[i * cols + k] ?? 0;
          const ki = im[i * cols + k] ?? 0;
          re[i * cols + j] = (re[i * cols + j] ?? 0) - (kr * dr - ki * di);
          im[i * cols + j] = (im[i * cols + j] ?? 0) - (kr * di + ki * dr);
        }
      }
    }
    let norm = 0;
    for (let i = 0; i < rows; i++) {
      norm += (re[i * cols + j] ?? 0) ** 2 + (im[i * cols + j] ?? 0) ** 2;
    }
    const scale = norm > 1e-300 ? 1 / Math.sqrt(norm) : 0;
    for (let i = 0; i < rows; i++) {
      re[i * cols + j] = (re[i * cols + j] ?? 0) * scale;
      im[i * cols + j] = (im[i * cols + j] ?? 0) * scale;
    }
  }
}

function multiply(a: CMatrix, b: CMatrix): CMatrix {
  const out = createCMatrix(a.rows, b.cols);
  for (let i = 0; i < a.rows; i++) {
    for (let k = 0; k < a.cols; k++) {
      const ar = a.re[i * a.cols + k] ?? 0;
      const ai = a.im[i * a.cols + k] ?? 0;
      for (let j = 0; j < b.cols; j++) {
        const br = b.re[k * b.cols + j] ?? 0;
        const bi = b.im[k * b.cols + j] ?? 0;
        const o = i * b.cols + j;
        out.re[o] = (out.re[o] ?? 0) + ar * br - ai * bi;
        out.im[o] = (out.im[o] ?? 0) + ar * bi + ai * br;
      }
    }
  }
  return out;
}

export interface Eigen {
  /** Descending */
  readonly values: Float64Array;
  /** Matching eigenvectors in columns */
  readonly vectors: CMatrix;
}

/** Cyclic Jacobi eigendecomposition of a Hermitian matrix */
export function hermitianEigen(input: CMatrix): Eigen {
  const n = input.rows;
  const re = Float64Array.from(input.re);
  const im = Float64Array.from(input.im);
  const v = createCMatrix(n, n);
  for (let i = 0; i < n; i++) v.re[i * n + i] = 1;

  /** Columns p, q of m become (c·p - s·e^{-iθ}·q, s·e^{iθ}·p + c·q) */
  const rotateColumns = (
    mr: Float64Array,
    mi: Float64Array,
    p: number,
    q: number,
    c: number,
    sr: number,
    si: number,
  ): void => {
    for (let k = 0; k < n; k++) {
      const pr = mr[k * n + p] ?? 0;
      const pi = mi[k * n + p] ?? 0;
      const qr = mr[k * n + q] ?? 0;
      const qi = mi[k * n + q] ?? 0;
      mr[k * n + p] = c * pr - (sr * qr + si * qi);
      mi[k * n + p] = c * pi - (sr * qi - si * qr);
      mr[k * n + q] = sr * pr - si * pi + c * qr;
      mi[k * n + q] = sr * pi + si * pr + c * qi;
    }
  };

  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    let total = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const e = (re[i * n + j] ?? 0) ** 2 + (im[i * n + j] ?? 0) ** 2;
        total += e;
        if (i !== j) off += e;
      }
    }
    if (off <= 1e-26 * total) break;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const ar = re[p * n + q] ?? 0;
        const ai = im[p * n + q] ?? 0;
        const mag = Math.hypot(ar, ai);
        if (mag < 1e-300) continue;
        const theta = ((re[q * n + q] ?? 0) - (re[p * n + p] ?? 0)) / (2 * mag);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(1 + theta * theta));
        const c = 1 / Math.sqrt(1 + t * t);
        const sr = (t * c * ar) / mag;
        const si = (t * c * ai) / mag;
        rotateColumns(re, im, p, q, c, sr, si);
        for (let k = 0; k < n; k++) {
          const pr = re[p * n + k] ?? 0;
          const pi = im[p * n + k] ?? 0;
          const qr = re[q * n + k] ?? 0;
          const qi = im[q * n + k] ?? 0;
          re[p * n + k] = c * pr - (sr * qr - si * qi);
          im[p * n + k] = c * pi - (sr * qi + si * qr);
          re[q * n + k] = sr * pr + si * pi + c * qr;
          im[q * n + k] = sr * pi - si * pr + c * qi;
        }
        rotateColumns(v.re, v.im, p, q, c, sr, si);
      }
    }
  }

  const order = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => (re[b * n + b] ?? 0) - (re[a * n + a] ?? 0),
  );
  const values = new Float64Array(n);
  const vectors = createCMatrix(n, n);
  order.forEach((from, to) => {
    values[to] = re[from * n + from] ?? 0;
    for (let i = 0; i < n; i++) {
      vectors.re[i * n + to] = v.re[i * n + from] ?? 0;
      vectors.im[i * n + to] = v.im[i * n + from] ?? 0;
    }
  });
  return { values, vectors };
}

/**
 * Leading `count` eigenpairs of a Hermitian matrix by block power iteration.
 * Signal eigenvalues stand well clear of noise, so this converges in a few steps and
 * costs far less than a full decomposition.
 */
export function dominantEigen(a: CMatrix, count: number, iterations = 8): Eigen {
  const cols = Math.min(count, a.rows);
  let q = createCMatrix(a.rows, cols);
  const random = createNoise(1);
  for (let i = 0; i < q.re.length; i++) {
    q.re[i] = random();
    q.im[i] = random();
  }
  orthonormalize(q);
  for (let it = 0; it < iterations; it++) {
    q = multiply(a, q);
    orthonormalize(q);
  }
  const aq = multiply(a, q);
  const small = createCMatrix(cols, cols);
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < cols; j++) {
      let sr = 0;
      let si = 0;
      for (let k = 0; k < a.rows; k++) {
        const qr = q.re[k * cols + i] ?? 0;
        const qi = q.im[k * cols + i] ?? 0;
        const br = aq.re[k * cols + j] ?? 0;
        const bi = aq.im[k * cols + j] ?? 0;
        sr += qr * br + qi * bi;
        si += qr * bi - qi * br;
      }
      small.re[i * cols + j] = sr;
      small.im[i * cols + j] = si;
    }
  }
  const inner = hermitianEigen(small);
  return { values: inner.values, vectors: multiply(q, inner.vectors) };
}

/** Eigenvalues of a general complex matrix: Hessenberg reduction, then shifted QR */
export function complexEigenvalues(input: CMatrix): { re: Float64Array; im: Float64Array } {
  const n = input.rows;
  const re = Float64Array.from(input.re);
  const im = Float64Array.from(input.im);
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  const abs1 = (i: number, j: number): number =>
    Math.abs(re[i * n + j] ?? 0) + Math.abs(im[i * n + j] ?? 0);

  for (let m = 1; m < n - 1; m++) {
    let pivot = m;
    for (let i = m + 1; i < n; i++) if (abs1(i, m - 1) > abs1(pivot, m - 1)) pivot = i;
    if (abs1(pivot, m - 1) === 0) continue;
    if (pivot !== m) {
      for (const part of [re, im]) {
        for (let j = 0; j < n; j++) {
          const t = part[pivot * n + j] ?? 0;
          part[pivot * n + j] = part[m * n + j] ?? 0;
          part[m * n + j] = t;
        }
        for (let i = 0; i < n; i++) {
          const t = part[i * n + pivot] ?? 0;
          part[i * n + pivot] = part[i * n + m] ?? 0;
          part[i * n + m] = t;
        }
      }
    }
    const pr = re[m * n + m - 1] ?? 0;
    const pi = im[m * n + m - 1] ?? 0;
    const pd = pr * pr + pi * pi;
    for (let i = m + 1; i < n; i++) {
      const xr = re[i * n + m - 1] ?? 0;
      const xi = im[i * n + m - 1] ?? 0;
      if (xr === 0 && xi === 0) continue;
      const yr = (xr * pr + xi * pi) / pd;
      const yi = (xi * pr - xr * pi) / pd;
      for (let j = m - 1; j < n; j++) {
        const br = re[m * n + j] ?? 0;
        const bi = im[m * n + j] ?? 0;
        re[i * n + j] = (re[i * n + j] ?? 0) - (yr * br - yi * bi);
        im[i * n + j] = (im[i * n + j] ?? 0) - (yr * bi + yi * br);
      }
      for (let k = 0; k < n; k++) {
        const br = re[k * n + i] ?? 0;
        const bi = im[k * n + i] ?? 0;
        re[k * n + m] = (re[k * n + m] ?? 0) + (yr * br - yi * bi);
        im[k * n + m] = (im[k * n + m] ?? 0) + (yr * bi + yi * br);
      }
      re[i * n + m - 1] = 0;
      im[i * n + m - 1] = 0;
    }
  }

  let hi = n - 1;
  let stuck = 0;
  const cosines = new Float64Array(n);
  const sinRe = new Float64Array(n);
  const sinIm = new Float64Array(n);
  while (hi >= 0) {
    let lo = hi;
    while (lo > 0 && abs1(lo, lo - 1) > 1e-14 * (abs1(lo, lo) + abs1(lo - 1, lo - 1))) lo--;
    if (lo === hi || stuck > 60) {
      outRe[hi] = re[hi * n + hi] ?? 0;
      outIm[hi] = im[hi * n + hi] ?? 0;
      hi--;
      stuck = 0;
      continue;
    }
    // Wilkinson shift: the eigenvalue of the trailing 2x2 closest to its corner
    const ar = re[(hi - 1) * n + hi - 1] ?? 0;
    const ai = im[(hi - 1) * n + hi - 1] ?? 0;
    const br = re[(hi - 1) * n + hi] ?? 0;
    const bi = im[(hi - 1) * n + hi] ?? 0;
    const cr = re[hi * n + hi - 1] ?? 0;
    const ci = im[hi * n + hi - 1] ?? 0;
    const dr = re[hi * n + hi] ?? 0;
    const di = im[hi * n + hi] ?? 0;
    const hr = (ar - dr) / 2;
    const hii = (ai - di) / 2;
    const qr = hr * hr - hii * hii + br * cr - bi * ci;
    const qi = 2 * hr * hii + br * ci + bi * cr;
    const mag = Math.hypot(qr, qi);
    let rr = Math.sqrt(Math.max(0, (mag + qr) / 2));
    let ri = Math.sqrt(Math.max(0, (mag - qr) / 2)) * (qi < 0 ? -1 : 1);
    if (hr * rr + hii * ri > 0) {
      rr = -rr;
      ri = -ri;
    }
    stuck++;
    // An occasional off-target shift breaks cycles
    const kick = stuck % 11 === 10 ? abs1(hi, hi - 1) : 0;
    const shiftR = dr + hr + rr + kick;
    const shiftI = di + hii + ri;
    for (let i = lo; i <= hi; i++) {
      re[i * n + i] = (re[i * n + i] ?? 0) - shiftR;
      im[i * n + i] = (im[i * n + i] ?? 0) - shiftI;
    }
    for (let k = lo; k < hi; k++) {
      const xr = re[k * n + k] ?? 0;
      const xi = im[k * n + k] ?? 0;
      const yr = re[(k + 1) * n + k] ?? 0;
      const yi = im[(k + 1) * n + k] ?? 0;
      const xm = Math.hypot(xr, xi);
      const norm = Math.hypot(xm, yr, yi);
      let c = 1;
      let sr = 0;
      let si = 0;
      if (norm > 0) {
        if (xm === 0) {
          c = 0;
          sr = 1;
        } else {
          // s = (x/|x|)·conj(y)/norm keeps c real
          c = xm / norm;
          sr = (xr * yr + xi * yi) / (xm * norm);
          si = (xi * yr - xr * yi) / (xm * norm);
        }
      }
      cosines[k] = c;
      sinRe[k] = sr;
      sinIm[k] = si;
      for (let j = k; j <= hi; j++) {
        const pr = re[k * n + j] ?? 0;
        const pi = im[k * n + j] ?? 0;
        const wr = re[(k + 1) * n + j] ?? 0;
        const wi = im[(k + 1) * n + j] ?? 0;
        re[k * n + j] = c * pr + sr * wr - si * wi;
        im[k * n + j] = c * pi + sr * wi + si * wr;
        re[(k + 1) * n + j] = c * wr - (sr * pr + si * pi);
        im[(k + 1) * n + j] = c * wi - (sr * pi - si * pr);
      }
    }
    for (let k = lo; k < hi; k++) {
      const c = cosines[k] ?? 1;
      const sr = sinRe[k] ?? 0;
      const si = sinIm[k] ?? 0;
      for (let i = lo; i <= Math.min(k + 1, hi); i++) {
        const pr = re[i * n + k] ?? 0;
        const pi = im[i * n + k] ?? 0;
        const wr = re[i * n + k + 1] ?? 0;
        const wi = im[i * n + k + 1] ?? 0;
        re[i * n + k] = c * pr + sr * wr + si * wi;
        im[i * n + k] = c * pi + sr * wi - si * wr;
        re[i * n + k + 1] = c * wr - (sr * pr - si * pi);
        im[i * n + k + 1] = c * wi - (sr * pi + si * pr);
      }
    }
    for (let i = lo; i <= hi; i++) {
      re[i * n + i] = (re[i * n + i] ?? 0) + shiftR;
      im[i * n + i] = (im[i * n + i] ?? 0) + shiftI;
    }
  }
  return { re: outRe, im: outIm };
}

/** A complex pole per sample: exp(-damp + i·omega) */
export interface Pole {
  readonly omega: number;
  readonly damp: number;
}

/**
 * ESPRIT: the poles of a sum of damped complex exponentials, from the shift invariance
 * of its signal subspace. `maxOrder` bounds the model; the order actually used is the
 * number of eigenvalues standing clear of the noise ones.
 */
export function esprit(re: Float64Array, im: Float64Array, maxOrder: number): Pole[] {
  const total = re.length;
  const m = Math.min(48, Math.floor(total * 0.45));
  if (m < 4) return [];
  const windows = total - m + 1;
  const r = createCMatrix(m, m);
  // The first row and column are summed directly; the rest follow by sliding the sums
  for (let j = 0; j < m; j++) {
    let sr = 0;
    let si = 0;
    for (let n = 0; n < windows; n++) {
      const ar = re[n] ?? 0;
      const ai = im[n] ?? 0;
      const br = re[n + j] ?? 0;
      const bi = im[n + j] ?? 0;
      sr += ar * br + ai * bi;
      si += ai * br - ar * bi;
    }
    for (let i = 0; i + j < m; i++) {
      const p = i * m + i + j;
      const q = (i + j) * m + i;
      r.re[p] = sr;
      r.im[p] = si;
      r.re[q] = sr;
      r.im[q] = -si;
      const inR = re[windows + i] ?? 0;
      const inI = im[windows + i] ?? 0;
      const jnR = re[windows + i + j] ?? 0;
      const jnI = im[windows + i + j] ?? 0;
      const outR = re[i] ?? 0;
      const outI = im[i] ?? 0;
      const jutR = re[i + j] ?? 0;
      const jutI = im[i + j] ?? 0;
      sr += inR * jnR + inI * jnI - (outR * jutR + outI * jutI);
      si += inI * jnR - inR * jnI - (outI * jutR - outR * jutI);
    }
  }
  const keep = Math.min(maxOrder + 2, m - 1);
  const { values, vectors } = dominantEigen(r, keep);
  let trace = 0;
  for (let i = 0; i < m; i++) trace += r.re[i * m + i] ?? 0;
  if (!(trace > 0)) return [];
  let captured = 0;
  for (const v of values) captured += v;
  const noise = Math.max((trace - captured) / (m - keep), trace * 1e-12);
  let order = 0;
  while (order < Math.min(maxOrder, m - 2) && (values[order] ?? 0) > 5 * noise) order++;
  if (order === 0) return [];

  // Φ = pinv(U without last row)·(U without first row). U is orthonormal, so the
  // pseudo-inverse reduces to a rank-one correction.
  const cols = vectors.cols;
  const phi = createCMatrix(order, order);
  let tail = 0;
  for (let k = 0; k < order; k++) {
    tail += (vectors.re[(m - 1) * cols + k] ?? 0) ** 2 + (vectors.im[(m - 1) * cols + k] ?? 0) ** 2;
  }
  if (tail > 1 - 1e-9) return [];
  for (let i = 0; i < order; i++) {
    for (let j = 0; j < order; j++) {
      let sr = 0;
      let si = 0;
      for (let k = 0; k < m - 1; k++) {
        const ar = vectors.re[k * cols + i] ?? 0;
        const ai = vectors.im[k * cols + i] ?? 0;
        const br = vectors.re[(k + 1) * cols + j] ?? 0;
        const bi = vectors.im[(k + 1) * cols + j] ?? 0;
        sr += ar * br + ai * bi;
        si += ar * bi - ai * br;
      }
      phi.re[i * order + j] = sr;
      phi.im[i * order + j] = si;
    }
  }
  for (let j = 0; j < order; j++) {
    let sr = 0;
    let si = 0;
    for (let k = 0; k < order; k++) {
      const lr = vectors.re[(m - 1) * cols + k] ?? 0;
      const li = vectors.im[(m - 1) * cols + k] ?? 0;
      const pr = phi.re[k * order + j] ?? 0;
      const pi = phi.im[k * order + j] ?? 0;
      sr += lr * pr - li * pi;
      si += lr * pi + li * pr;
    }
    sr /= 1 - tail;
    si /= 1 - tail;
    for (let i = 0; i < order; i++) {
      const lr = vectors.re[(m - 1) * cols + i] ?? 0;
      const li = -(vectors.im[(m - 1) * cols + i] ?? 0);
      phi.re[i * order + j] = (phi.re[i * order + j] ?? 0) + lr * sr - li * si;
      phi.im[i * order + j] = (phi.im[i * order + j] ?? 0) + lr * si + li * sr;
    }
  }
  const eig = complexEigenvalues(phi);
  const poles: Pole[] = [];
  for (let i = 0; i < order; i++) {
    const zr = eig.re[i] ?? 0;
    const zi = eig.im[i] ?? 0;
    const mag = Math.hypot(zr, zi);
    if (mag > 1e-6 && Number.isFinite(mag)) {
      poles.push({ omega: Math.atan2(zi, zr), damp: -Math.log(mag) });
    }
  }
  return poles;
}

/** Damped sinusoid exp(-damp·n)·(c·cos(omega·n) + s·sin(omega·n)) */
export interface DampedPartial extends Pole {
  readonly c: number;
  readonly s: number;
}

const MIN_DAMP = 1e-6;

/** Σ n^p·w^n for p = 0, 1, 2 and n < count, with w = exp(-damp + i·omega) */
function powerSums(damp: number, omega: number, count: number, out: Float64Array): void {
  const mag = Math.exp(-damp);
  const wr = mag * Math.cos(omega);
  const wi = mag * Math.sin(omega);
  const ur = 1 - wr;
  const ui = -wi;
  const u2 = ur * ur + ui * ui;
  if (Math.sqrt(u2) * count < 1e-3) {
    out[0] = count;
    out[1] = 0;
    out[2] = (count * (count - 1)) / 2;
    out[3] = 0;
    out[4] = ((count - 1) * count * (2 * count - 1)) / 6;
    out[5] = 0;
    return;
  }
  const endMag = Math.exp(-damp * count);
  const ar = endMag * Math.cos(omega * count);
  const ai = endMag * Math.sin(omega * count);
  const br = ar * wr - ai * wi;
  const bi = ar * wi + ai * wr;
  const cr = br * wr - bi * wi;
  const ci = br * wi + bi * wr;
  // v = 1 / (1 - w)
  const vr = ur / u2;
  const vi = -ui / u2;
  const v2r = vr * vr - vi * vi;
  const v2i = 2 * vr * vi;
  const v3r = v2r * vr - v2i * vi;
  const v3i = v2r * vi + v2i * vr;
  const s0r = 1 - ar;
  const s0i = -ai;
  out[0] = s0r * vr - s0i * vi;
  out[1] = s0r * vi + s0i * vr;
  const s1r = wr - count * ar + (count - 1) * br;
  const s1i = wi - count * ai + (count - 1) * bi;
  out[2] = s1r * v2r - s1i * v2i;
  out[3] = s1r * v2i + s1i * v2r;
  const k0 = count * count;
  const k1 = 2 * count * count - 2 * count - 1;
  const k2 = (count - 1) * (count - 1);
  const s2r = wr + wr * wr - wi * wi - k0 * ar + k1 * br - k2 * cr;
  const s2i = wi + 2 * wr * wi - k0 * ai + k1 * bi - k2 * ci;
  out[4] = s2r * v3r - s2i * v3i;
  out[5] = s2r * v3i + s2i * v3r;
}

interface Normal {
  /** 4K x 4K; per partial the columns are cos, sin, n·cos, n·sin */
  readonly gram: Float64Array;
  readonly proj: Float64Array;
}

function buildNormal(x: Float64Array, poles: readonly Pole[]): Normal {
  const k = poles.length;
  const size = 4 * k;
  const gram = new Float64Array(size * size);
  const proj = new Float64Array(size);
  const sum = new Float64Array(6);
  const diff = new Float64Array(6);
  const count = x.length;
  const put = (r: number, c: number, e: number): void => {
    gram[r * size + c] = e;
    gram[c * size + r] = e;
  };
  // Working in units of `scale` samples keeps the n-weighted columns well conditioned
  const scale = 1 / 256;
  poles.forEach((a, i) => {
    const mag = Math.exp(-a.damp);
    const zr = mag * Math.cos(a.omega);
    const zi = mag * Math.sin(a.omega);
    const stop = Math.min(count, Math.ceil(16 / a.damp));
    let wr = 1;
    let wi = 0;
    let pc = 0;
    let ps = 0;
    let qc = 0;
    let qs = 0;
    for (let n = 0; n < stop; n++) {
      const v = x[n] ?? 0;
      const vr = v * wr;
      const vi = v * wi;
      pc += vr;
      ps += vi;
      qc += n * vr;
      qs += n * vi;
      const t = wr * zr - wi * zi;
      wi = wr * zi + wi * zr;
      wr = t;
    }
    proj[4 * i] = pc;
    proj[4 * i + 1] = ps;
    proj[4 * i + 2] = qc * scale;
    proj[4 * i + 3] = qs * scale;
    for (let j = i; j < k; j++) {
      const b = poles[j];
      if (b === undefined) continue;
      powerSums(a.damp + b.damp, a.omega + b.omega, count, sum);
      powerSums(a.damp + b.damp, a.omega - b.omega, count, diff);
      for (let u = 0; u < 2; u++) {
        for (let v = 0; v < 2; v++) {
          const p = u + v;
          const f = p === 0 ? 0.5 : p === 1 ? 0.5 * scale : 0.5 * scale * scale;
          const sr = sum[2 * p] ?? 0;
          const si = sum[2 * p + 1] ?? 0;
          const dr = diff[2 * p] ?? 0;
          const di = diff[2 * p + 1] ?? 0;
          const row = 4 * i + 2 * u;
          const col = 4 * j + 2 * v;
          put(row, col, f * (sr + dr));
          put(row + 1, col + 1, f * (dr - sr));
          put(row + 1, col, f * (si + di));
          put(row, col + 1, f * (si - di));
        }
      }
    }
  });
  return { gram, proj };
}

interface Linear {
  readonly coef: Float64Array;
  /** Energy of x the partials account for */
  readonly explained: number;
  readonly factor: Float64Array;
}

function solveAmplitudes(normal: Normal, k: number): Linear | null {
  const size = 4 * k;
  const n = 2 * k;
  const g = new Float64Array(n * n);
  const rhs = new Float64Array(n);
  const at = (i: number): number => 4 * (i >> 1) + (i & 1);
  for (let i = 0; i < n; i++) {
    rhs[i] = normal.proj[at(i)] ?? 0;
    for (let j = 0; j < n; j++) g[i * n + j] = normal.gram[at(i) * size + at(j)] ?? 0;
    // A trace of ridge stops near-duplicate partials from taking huge opposite amplitudes
    g[i * n + i] = (g[i * n + i] ?? 0) * (1 + 1e-7) + 1e-30;
  }
  if (!cholesky(g, n)) return null;
  const coef = Float64Array.from(rhs);
  choleskySolve(g, n, coef);
  let explained = 0;
  for (let i = 0; i < n; i++) explained += (coef[i] ?? 0) * (rhs[i] ?? 0);
  return { coef, explained, factor: g };
}

export interface PartialFit {
  readonly partials: DampedPartial[];
  /** Per partial: how much energy would go unexplained if it alone were removed */
  readonly marginal: Float64Array;
}

/**
 * Least-squares fit of damped sinusoids to x, refining the poles by Levenberg-Marquardt.
 * Every inner product between damped sinusoids is a geometric series, so one iteration
 * costs a single pass over the signal per partial whatever its length.
 */
export function fitPartials(
  x: Float64Array,
  initial: readonly Pole[],
  iterations: number,
): PartialFit {
  let poles = initial.map((p) => ({ omega: p.omega, damp: Math.max(MIN_DAMP, p.damp) }));
  const k = poles.length;
  const empty = { partials: [], marginal: new Float64Array(0) };
  if (k === 0 || x.length < 8) return empty;
  let normal = buildNormal(x, poles);
  let linear = solveAmplitudes(normal, k);
  if (linear === null) return empty;
  const size = 4 * k;
  let lambda = 1e-3;

  for (let it = 0; it < iterations && lambda < 1e6; it++) {
    const { coef } = linear;
    // Jacobian columns are combinations of the four basis columns of each partial:
    // ∂c: cos, ∂s: sin, ∂damp: -(c·n·cos + s·n·sin), ∂omega: s·n·cos - c·n·sin
    const mix = new Float64Array(size * 2);
    for (let i = 0; i < k; i++) {
      const c = coef[2 * i] ?? 0;
      const s = coef[2 * i + 1] ?? 0;
      mix[8 * i] = 1;
      mix[8 * i + 3] = 1;
      mix[8 * i + 4] = -c;
      mix[8 * i + 5] = -s;
      mix[8 * i + 6] = s;
      mix[8 * i + 7] = -c;
    }
    const jtj = new Float64Array(size * size);
    const grad = new Float64Array(size);
    for (let a = 0; a < size; a++) {
      const ra = 4 * (a >> 2) + ((a & 3) >> 1) * 2;
      const a0 = mix[2 * a] ?? 0;
      const a1 = mix[2 * a + 1] ?? 0;
      let g = a0 * (normal.proj[ra] ?? 0) + a1 * (normal.proj[ra + 1] ?? 0);
      for (let j = 0; j < k; j++) {
        for (let q = 0; q < 2; q++) {
          const col = 4 * j + q;
          g -=
            (coef[2 * j + q] ?? 0) *
            (a0 * (normal.gram[ra * size + col] ?? 0) +
              a1 * (normal.gram[(ra + 1) * size + col] ?? 0));
        }
      }
      grad[a] = g;
      for (let b = a; b < size; b++) {
        const rb = 4 * (b >> 2) + ((b & 3) >> 1) * 2;
        const b0 = mix[2 * b] ?? 0;
        const b1 = mix[2 * b + 1] ?? 0;
        const e =
          a0 *
            (b0 * (normal.gram[ra * size + rb] ?? 0) +
              b1 * (normal.gram[ra * size + rb + 1] ?? 0)) +
          a1 *
            (b0 * (normal.gram[(ra + 1) * size + rb] ?? 0) +
              b1 * (normal.gram[(ra + 1) * size + rb + 1] ?? 0));
        jtj[a * size + b] = e;
        jtj[b * size + a] = e;
      }
    }
    for (let a = 0; a < size; a++) {
      jtj[a * size + a] = (jtj[a * size + a] ?? 0) * (1 + lambda) + 1e-30;
    }
    if (!cholesky(jtj, size)) {
      lambda *= 10;
      continue;
    }
    choleskySolve(jtj, size, grad);
    let largest = 0;
    const next = poles.map((p, i) => {
      // Trust region: a pole may move by about its own bandwidth per step
      const reach = 0.7 * p.damp;
      const dDamp = Math.max(-reach, Math.min(reach, (grad[4 * i + 2] ?? 0) / 256));
      const dOmega = Math.max(-2 * reach, Math.min(2 * reach, (grad[4 * i + 3] ?? 0) / 256));
      largest = Math.max(largest, Math.abs(dDamp) / p.damp, Math.abs(dOmega) / p.damp);
      return {
        damp: Math.max(MIN_DAMP, p.damp + dDamp),
        omega: Math.max(1e-5, Math.min(Math.PI - 1e-5, p.omega + dOmega)),
      };
    });
    const nextNormal = buildNormal(x, next);
    const nextLinear = solveAmplitudes(nextNormal, k);
    if (nextLinear === null || !(nextLinear.explained > linear.explained)) {
      lambda *= 8;
      continue;
    }
    poles = next;
    normal = nextNormal;
    linear = nextLinear;
    lambda = Math.max(1e-7, lambda / 6);
    if (largest < 1e-4) break;
  }

  const { coef, factor } = linear;
  const n = 2 * k;
  const marginal = new Float64Array(k);
  for (let i = 0; i < k; i++) {
    // Energy lost without partial i = aᵀ·[(G⁻¹)ᵢᵢ]⁻¹·a
    const e0 = new Float64Array(n);
    const e1 = new Float64Array(n);
    e0[2 * i] = 1;
    e1[2 * i + 1] = 1;
    choleskySolve(factor, n, e0);
    choleskySolve(factor, n, e1);
    const p = e0[2 * i] ?? 0;
    const q = e0[2 * i + 1] ?? 0;
    const r = e1[2 * i + 1] ?? 0;
    const det = p * r - q * q;
    const c = coef[2 * i] ?? 0;
    const s = coef[2 * i + 1] ?? 0;
    marginal[i] = det > 0 ? (r * c * c - 2 * q * c * s + p * s * s) / det : 0;
  }
  return {
    partials: poles.map((p, i) => ({ ...p, c: coef[2 * i] ?? 0, s: coef[2 * i + 1] ?? 0 })),
    marginal,
  };
}

/** Add gain·partial(n + offset) to out for every n in range */
export function addPartial(out: Float64Array, p: DampedPartial, gain: number, offset = 0): void {
  const mag = Math.exp(-p.damp);
  const zr = mag * Math.cos(p.omega);
  const zi = mag * Math.sin(p.omega);
  const start = gain * Math.exp(-p.damp * offset);
  let wr = start * Math.cos(p.omega * offset);
  let wi = start * Math.sin(p.omega * offset);
  const stop = Math.min(out.length, Math.ceil(24 / p.damp) - offset);
  for (let n = 0; n < stop; n++) {
    out[n] = (out[n] ?? 0) + p.c * wr + p.s * wi;
    const t = wr * zr - wi * zi;
    wi = wr * zi + wi * zr;
    wr = t;
  }
}
