// CPU reference separable 2D DFT and single linear physics step (dev/test only, never imported by src/).
const TAU = Math.PI * 2;

function dft1d(inRe, inIm, outRe, outIm, N, dir) {
  for (let k = 0; k < N; k++) {
    let sr = 0, si = 0;
    const base = (dir * TAU * k) / N;
    for (let n = 0; n < N; n++) {
      const ang = base * n;
      const c = Math.cos(ang), s = Math.sin(ang);
      sr += inRe[n] * c - inIm[n] * s;
      si += inRe[n] * s + inIm[n] * c;
    }
    const scale = dir > 0 ? 1 / N : 1;
    outRe[k] = sr * scale;
    outIm[k] = si * scale;
  }
}

export function refDft2d(complexData, N, inverse = false) {
  const dir = inverse ? 1 : -1;
  const tmpRe = new Float64Array(N * N);
  const tmpIm = new Float64Array(N * N);
  const rInRe = new Float64Array(N), rInIm = new Float64Array(N);
  const rOutRe = new Float64Array(N), rOutIm = new Float64Array(N);

  for (let y = 0; y < N; y++) {
    const o = y * N;
    for (let x = 0; x < N; x++) {
      rInRe[x] = complexData[(o + x) * 2];
      rInIm[x] = complexData[(o + x) * 2 + 1];
    }
    dft1d(rInRe, rInIm, rOutRe, rOutIm, N, dir);
    for (let x = 0; x < N; x++) {
      tmpRe[o + x] = rOutRe[x];
      tmpIm[o + x] = rOutIm[x];
    }
  }

  const out = new Float32Array(2 * N * N);
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      rInRe[y] = tmpRe[y * N + x];
      rInIm[y] = tmpIm[y * N + x];
    }
    dft1d(rInRe, rInIm, rOutRe, rOutIm, N, dir);
    for (let y = 0; y < N; y++) {
      out[(y * N + x) * 2] = rOutRe[y];
      out[(y * N + x) * 2 + 1] = rOutIm[y];
    }
  }
  return out;
}

// Analytical growth rate sigma(k) from Lu et al. 2021 (dimensionless model units).
export function refGrowthRate(k, lsat, A = 3, B = 1.5, threshold = 0.5) {
  const kl = k * lsat;
  return (1 / (1 - threshold)) * (kl * kl) * (B - A * kl) / (1 + kl * kl);
}
