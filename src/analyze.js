// CPU windowed 2D spectrum analyser (dependency-free).
const PI = Math.PI, TAU = PI * 2;

function fft1(r, m, n) {
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1;
    for (; j & b; b >>= 1) j ^= b;
    if (i < (j ^= b)) { let t = r[i]; r[i] = r[j]; r[j] = t; t = m[i]; m[i] = m[j]; m[j] = t; }
  }
  for (let l = 2; l <= n; l <<= 1) {
    const h = l >> 1, a = -TAU / l, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += l) {
      let cr = 1, ci = 0;
      for (let j = 0; j < h; j++) {
        const u = i + j, v = u + h, vr = r[v] * cr - m[v] * ci, vi = r[v] * ci + m[v] * cr;
        r[v] = r[u] - vr; m[v] = m[u] - vi; r[u] += vr; m[u] += vi;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

export function analyzeSpectrum(h, N, cell, win) {
  const mk = N - 1;
  let han = win != null, W = win || N;
  if (!han) {
    let s = 0, q = 0;
    for (let i = 0; i < N; i++) {
      s += (h[i * N] - h[i * N + mk]) ** 2 + (h[i] - h[mk * N + i]) ** 2;
      q += (h[i * N + 1] - h[i * N]) ** 2 + (h[N + i] - h[i]) ** 2;
    }
    if (q > 0 && s > 4 * q) { han = true; W = Math.min(N, 256); }
  }
  const wn = Float64Array.from({ length: W }, (_, i) => (han ? 0.5 - 0.5 * Math.cos((TAU * i) / W) : 1));
  const P = new Float64Array(W * W), re = new Float64Array(W * W), im = new Float64Array(W * W);
  const tr = new Float64Array(W), ti = new Float64Array(W);
  const st = [];
  if (!han) st.push(0);
  else for (let s = 0, lim = W < N ? N - W : N - 1; s <= lim; s += W >> 1) st.push(s);

  const axis = (s1, s2, acc) => {
    for (let a = 0; a < W; a++) {
      for (let b = 0; b < W; b++) { const k = a * s1 + b * s2; tr[b] = re[k]; ti[b] = im[k]; }
      fft1(tr, ti, W);
      for (let b = 0; b < W; b++) {
        const k = a * s1 + b * s2;
        if (acc) P[k] += tr[b] * tr[b] + ti[b] * ti[b];
        else { re[k] = tr[b]; im[k] = ti[b]; }
      }
    }
  };

  for (const sy of st) for (const sx of st) {
    let mn = 0;
    for (let y = 0; y < W; y++) for (let x = 0, r = ((sy + y) & mk) * N; x < W; x++) mn += h[r + ((sx + x) & mk)];
    mn /= W * W;
    for (let y = 0; y < W; y++) for (let x = 0, r = ((sy + y) & mk) * N; x < W; x++) {
      re[y * W + x] = (h[r + ((sx + x) & mk)] - mn) * wn[y] * wn[x]; im[y * W + x] = 0;
    }
    axis(W, 1, 0);
    axis(1, W, 1);
  }

  const dk = TAU / (W * cell), hf = W >> 1, wm = W - 1;
  let best = -1, pkx = dk, pkz = 0;
  for (let v = 0; v < W; v++) for (let u = 0, kv = v <= hf ? v : v - W; u <= hf; u++) {
    if ((u === 0 && kv <= 0) || u * u + kv * kv < 2) continue;
    let sm = 0;
    for (let dv = -1; dv <= 1; dv++) for (let du = -1, rv = ((v + dv) & wm) * W; du <= 1; du++) sm += P[rv + ((u + du) & wm)];
    if (sm > best) { best = sm; pkx = u * dk; pkz = kv * dk; }
  }
  const kp = Math.hypot(pkx, pkz), pp = Math.atan2(pkz, pkx);
  let ws = 0, wp = 0, ks = 0, k1 = 0, k2 = 0, c2 = 0, s2 = 0, c2w = 0, s2w = 0;
  for (let v = 0; v < W; v++) for (let u = 0, kz = (v <= hf ? v : v - W) * dk; u <= hf; u++) {
    if (u === 0 && kz <= 0) continue;
    const kx = u * dk, k = Math.hypot(kx, kz), phi = Math.atan2(kz, kx), p = P[v * W + u];
    if (k < 0.5 * kp || k > 1.5 * kp || Math.abs(((phi - pp + 1.5 * PI) % PI) - 0.5 * PI) > PI * 0.25 || p <= 0) continue;
    const w = p / k, q = w * p, co = (kx * kx - kz * kz) / (k * k), si = (2 * kx * kz) / (k * k);
    ws += w; wp += q; ks += q * k; k1 += w * k; k2 += w * k * k;
    c2 += q * co; s2 += q * si; c2w += w * co; s2w += w * si;
  }
  if (wp <= 0) return { wavelength: Infinity, orientationDeg: 0, bandwidth: 0, spreadDeg: 0 };
  const kM = ks / wp, pM = 0.5 * Math.atan2(s2, c2), R = Math.min(1, Math.hypot(c2w, s2w) / ws);
  return {
    wavelength: TAU / kM,
    orientationDeg: (((pM * 180) / PI + 90) % 180 + 180) % 180,
    bandwidth: Math.sqrt(Math.max(0, k2 / ws - (k1 / ws) ** 2)),
    spreadDeg: (0.5 * Math.sqrt(Math.max(0, -2 * Math.log(Math.max(R, 1e-9)))) * 180) / PI,
  };
}
