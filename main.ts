import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { abs, exp, hypot, log, log1p, log2, max, min, round } = Math;
const clip = (x: number, a: number, b: number) => max(a, min(b, x));

const W = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => 1 / log2(i + 2));
const WS = [0];
for (let i = 0; i < 10; i++) WS.push(WS[i] + W[i]);

function med(a: number[]): number {
  const s = a.slice().sort((x, y) => x - y);
  const n = s.length;
  return !n ? 0 : n & 1 ? s[n >> 1] : 0.5 * (s[(n >> 1) - 1] + s[n >> 1]);
}

function ols(pts: [number, number][]) {
  const n = pts.length;
  if (n < 2) return [0, pts[0]?.[1] ?? 0, 0];
  let sx = 0, sy = 0, sxx = 0, sxy = 0, sse = 0;
  for (const [x, y] of pts) {
    sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  const slope = (n * sxy - sx * sy) / max(1e-9, n * sxx - sx * sx);
  const inter = (sy - slope * sx) / n;
  for (const [x, y] of pts) sse += (y - inter - slope * x) ** 2;
  return [slope, inter, sse];
}

function rank(games: any[]): string[] {
  const est: number[] = [];
  for (const g of games) {
    const dv = g?.daily_visits;
    if (g?.visits >= 25000 && dv?.length >= 4 && dv[0] > 0) {
      const z = dv.map((v: number) => log(max(1, v)));
      let mj = 0;
      for (let t = 1; t < z.length; t++) mj = max(mj, abs(z[t] - z[t - 1]));
      if (mj < 1.2) est.push(ols(z.map((y: number, i: number) => [i - z.length + 1, y]))[0]);
    }
  }
  const ns = est.length;
  const mu = ns ? med(est) * (ns < 10 ? ns / (ns + 10) : 1) : 0;

  const scored: [number, string][] = [];
  for (const g of games) {
    const vis = Number(g?.visits);
    if (!(vis < 25000)) continue;
    const dv: number[] = Array.isArray(g.daily_visits) ? g.daily_visits : [];
    const dsr = max(1, Number(g.days_since_release) || dv.length || 1);
    const act = dv.slice(max(0, dv.length - dsr));
    const k = act.length;
    const zr = act.map((v) => log(max(0, Number(v) || 0) + 1));

    let si = -1, sm = 0;
    for (let j = 1; j < k; j++) {
      const jump = zr[j] - zr[j - 1];
      if (jump > 1.2 && jump > sm) { sm = jump; si = j; }
    }

    const pts: [number, number][] = [];
    for (let j = 0; j < k; j++) {
      if (si < 2 || j < si || j > si + 4) pts.push([j - k + 1, zr[j] - mu * j]);
    }
    const [slope, inter, sse] = ols(pts);
    const n = pts.length;
    const lvl = inter + mu * (k - 1);
    const svar = ((sse + 0.16) / (n + 2)) / max(0.5, (n * (n * n - 1)) / 12);
    const seb = (0.015 / (0.015 + svar)) * slope;

    const fav = max(0, Number(g.favorites) || 0);
    const sess = clip(Number(g.avg_session_min) || 0, 0, 20);
    const df = min(0.11, (fav + 3) / (max(0, vis) + 60)) - 0.05;
    const ds = log1p(sess) - 2.6;
    const cold = 1 - clip((dsr - 1) / 6, 0, 1);

    const phi = 0.7 + 0.295 / (1 + exp(-(0.86 + 10 * df + 1.24 * ds)));
    const ir = clip(seb - 0.06 * cold * (lvl - 7), -0.35, 0.45);
    const mr = 0.66 * mu;

    let se = 0, cp = 0, pp = 1;
    for (let h = 1; h <= 30; h++) {
      pp *= phi; cp += pp;
      se += exp(min(20, ir * cp + mr * h));
    }
    const m30 = lvl + log(se);
    const sig = hypot(0.6, 0.72 * cold);
    const prob = 1 / (1 + exp(1.702 * ((log(max(1, 100000 - vis)) - m30) / sig)));
    if (Number.isFinite(prob)) scored.push([prob, String(g.id)]);
  }

  scored.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]));
  let pe = 1, et = 0;
  for (const [p] of scored) { pe *= 1 - p; et += p; }
  if (!scored.length || mu < -0.017 || pe > 0.55) return [];

  const top = scored.slice(0, 10);
  const en = clip(round(et), 1, 10);
  let bk = 1, bsc = -1, gain = 0;
  for (let k = 1; k <= top.length; k++) {
    gain += W[k - 1] * top[k - 1][0];
    const sc = gain / WS[max(k, en)];
    if (sc > bsc) { bsc = sc; bk = k; }
  }
  return top.slice(0, bk).map((r) => r[1]);
}

const inDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(outDir, { recursive: true });
for (const name of readdirSync(inDir).sort()) {
  if (!name.endsWith('.in')) continue;
  const snap = JSON.parse(readFileSync(join(inDir, name), 'utf8'));
  writeFileSync(join(outDir, name.replace(/\.in$/, '.out')), JSON.stringify(rank(Array.isArray(snap?.games) ? snap.games : [])));
}
