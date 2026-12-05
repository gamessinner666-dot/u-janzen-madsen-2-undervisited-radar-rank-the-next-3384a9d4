import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const W = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => 1 / Math.log2(i + 2));
const WSUM = [0];
for (let i = 0; i < 10; i++) WSUM.push(WSUM[i] + W[i]);

function median(arr: number[]): number {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

function ols(pts: [number, number][]): { slope: number; intercept: number; sse: number } {
  const n = pts.length;
  if (n < 2) return { slope: 0, intercept: pts[0]?.[1] ?? 0, sse: 0 };
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of pts) {
    sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  const slope = (n * sxy - sx * sy) / Math.max(1e-9, n * sxx - sx * sx);
  const intercept = (sy - slope * sx) / n;
  let sse = 0;
  for (const [x, y] of pts) {
    const e = y - (intercept + slope * x);
    sse += e * e;
  }
  return { slope, intercept, sse };
}

function fitSeq(z: number[]): { slope: number; intercept: number; sse: number } {
  return ols(z.map((y, i) => [i - (z.length - 1), y]));
}

function rankSnapshot(games: any[]): string[] {
  const estSlopes: number[] = [];
  for (const g of games) {
    const dv = g?.daily_visits;
    if (g?.visits >= 25000 && Array.isArray(dv) && dv.length >= 4 && dv[0] > 0) {
      const z = dv.map((v: number) => Math.log(Math.max(1, v)));
      let maxJump = 0;
      for (let t = 1; t < z.length; t++) maxJump = Math.max(maxJump, Math.abs(z[t] - z[t - 1]));
      if (maxJump < 1.2) estSlopes.push(fitSeq(z).slope);
    }
  }
  const nS = estSlopes.length;
  const muMacro = nS ? median(estSlopes) * (nS < 10 ? nS / (nS + 10) : 1) : 0;

  const scored: { id: string; prob: number }[] = [];
  for (const g of games) {
    if (!(g?.visits < 25000)) continue;
    const dv: number[] = Array.isArray(g.daily_visits) ? g.daily_visits : [];
    const L = dv.length;
    const dsr = Math.max(1, Number(g.days_since_release) || L || 1);
    const act = dv.slice(Math.max(0, L - dsr));
    const k = act.length;
    const zRaw = act.map((v) => Math.log(Math.max(0, Number(v) || 0) + 1));
    const zIdio = zRaw.map((z, j) => z - muMacro * j);

    let spikeIdx = -1;
    let spikeMag = 0;
    for (let j = 1; j < k; j++) {
      const jump = zRaw[j] - zRaw[j - 1];
      if (jump > 1.2 && jump > spikeMag) {
        spikeMag = jump;
        spikeIdx = j;
      }
    }

    let levelRaw = zRaw[k - 1] ?? 0;
    let slopeRaw = 0;
    let slopeVar = 1;

    if (spikeIdx >= 2) {
      const pre = zIdio.slice(0, spikeIdx);
      const pf = fitSeq(pre);
      if (k - spikeIdx <= 5) {
        levelRaw = pf.intercept + pf.slope * (k - spikeIdx) + muMacro * (k - 1);
        slopeRaw = pf.slope;
        slopeVar = ((pf.sse + 0.16) / (pre.length + 2)) / Math.max(0.5, (pre.length * (pre.length * pre.length - 1)) / 12);
      } else {
        const pts: [number, number][] = [];
        for (let j = 0; j < k; j++) if (j < spikeIdx || j > spikeIdx + 3) pts.push([j - (k - 1), zIdio[j]]);
        if (pts.length >= 2) {
          const ef = ols(pts);
          slopeRaw = ef.slope;
          levelRaw = ef.intercept + muMacro * (k - 1);
          slopeVar = 0.04 / pts.length;
        }
      }
    } else {
      const zc = zIdio.slice();
      if (k >= 5) {
        const meds = new Array<number>(k).fill(0);
        const res: number[] = [];
        for (let j = 1; j < k - 1; j++) {
          meds[j] = median([zIdio[j - 1], zIdio[j], zIdio[j + 1]]);
          res.push(Math.abs(zIdio[j] - meds[j]));
        }
        const mad = Math.max(0.1, 1.48 * median(res));
        for (let j = 1; j < k - 1; j++) {
          const d = zIdio[j] - meds[j];
          if (Math.abs(d) > 3 * mad) zc[j] = meds[j] + Math.sign(d) * 2.5 * mad;
        }
      }
      const fit = fitSeq(zc);
      slopeRaw = fit.slope;
      levelRaw = fit.intercept + muMacro * (k - 1);
      slopeVar = ((fit.sse + 0.16) / (k + 2)) / Math.max(0.5, (k * (k * k - 1)) / 12);
    }

    const slopeEB = (0.015 / (0.015 + slopeVar)) * slopeRaw;
    const fav = Math.max(0, Number(g.favorites) || 0);
    const vis = Math.max(0, Number(g.visits) || 0);
    const sess = Math.min(35, Math.max(0, Number(g.avg_session_min) || 0));
    const df = (fav + 3) / (vis + 60) - 0.05;
    const ds = Math.log1p(sess) - 2.65;
    const cold = 1 - Math.max(0, Math.min(1, (dsr - 1) / 6));

    const phi = 0.7 + 0.295 / (1 + Math.exp(-(0.86 + 6.2 * df + 0.58 * ds)));
    const idioRate = Math.max(-0.35, Math.min(0.45, 1.02 * slopeEB + 0.14 * df + 0.026 * ds - 0.05 * cold * (levelRaw - 7)));
    const macRate = 0.65 * muMacro;

    let sumExp = 0;
    let cumPhi = 0;
    let phiPow = 1;
    for (let h = 1; h <= 30; h++) {
      phiPow *= phi;
      cumPhi += phiPow;
      sumExp += Math.exp(Math.min(20, idioRate * cumPhi + macRate * h));
    }
    const mu30 = levelRaw + Math.log(sumExp);
    const sigma = Math.hypot(0.66, 0.72 * cold);
    const logRem = Math.log(Math.max(1, 100000 - vis));
    const prob = 1 / (1 + Math.exp(1.702 * ((logRem - mu30) / sigma)));
    if (Number.isFinite(prob)) scored.push({ id: String(g.id), prob });
  }

  scored.sort((a, b) => b.prob - a.prob || a.id.localeCompare(b.id));
  let pEmpty = 1;
  let expT = 0;
  for (const r of scored) {
    pEmpty *= 1 - r.prob;
    expT += r.prob;
  }
  if (!scored.length || muMacro < -0.017 || pEmpty > 0.55) return [];

  const top = scored.slice(0, 10);
  const estN = Math.max(1, Math.min(10, Math.round(expT)));
  let bestK = 1;
  let bestSc = -1;
  let gain = 0;
  for (let k = 1; k <= top.length; k++) {
    gain += W[k - 1] * top[k - 1].prob;
    const sc = gain / WSUM[Math.max(k, estN)];
    if (sc > bestSc) {
      bestSc = sc;
      bestK = k;
    }
  }
  return top.slice(0, bestK).map((r) => r.id);
}

const inDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(outDir, { recursive: true });
for (const name of readdirSync(inDir).sort()) {
  if (!name.endsWith('.in')) continue;
  const snap = JSON.parse(readFileSync(join(inDir, name), 'utf8'));
  const ranked = rankSnapshot(Array.isArray(snap?.games) ? snap.games : []);
  writeFileSync(join(outDir, name.replace(/\.in$/, '.out')), JSON.stringify(ranked));
}
