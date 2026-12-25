import type { MtldResult } from "./types.js";

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]!;
  }
  return sum / values.length;
}

export function stdDev(values: readonly number[], sample = false): number {
  if (values.length === 0) return 0;
  if (sample && values.length < 2) return 0;
  const m = mean(values);
  let sumSq = 0;
  for (let i = 0; i < values.length; i++) {
    const d = values[i]! - m;
    sumSq += d * d;
  }
  const denom = sample ? values.length - 1 : values.length;
  return Math.sqrt(sumSq / denom);
}

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0]!;
  const pos = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

export function median(values: readonly number[]): number {
  return quantile(values, 0.5);
}

/**
 * Median Absolute Deviation scaled by 1.4826 for normal-distribution consistency.
 */
export function scaledMad(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const med = median(values);
  const absDevs = values.map((v) => Math.abs(v - med));
  return 1.4826 * median(absDevs);
}

export function robustZ(value: number, center: number, madScaled: number, floor: number): number {
  const scale = Math.max(madScaled, floor);
  return (value - center) / scale;
}

/**
 * Coefficient of Variation: SD / mean, range [0, Infinity).
 */
export function coefficientOfVariation(values: readonly number[]): number {
  const m = mean(values);
  if (m <= 0) return 0;
  return stdDev(values, false) / m;
}

/**
 * Goh-Barabasi burstiness parameter: B = (SD - mean) / (SD + mean), range [-1, 1].
 */
export function burstinessIndex(values: readonly number[]): number {
  const m = mean(values);
  const s = stdDev(values, false);
  if (s + m === 0) return 0;
  return (s - m) / (s + m);
}

/**
 * Sequential variation: mean absolute difference between adjacent observations.
 */
export function meanAdjacentDiff(values: readonly number[]): number {
  if (values.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < values.length; i++) {
    sum += Math.abs(values[i]! - values[i - 1]!);
  }
  return sum / (values.length - 1);
}

/**
 * Exact 1D Wasserstein-1 (Earth Mover's) distance between two empirical distributions.
 * Computed as the integral of |F_u(t) - F_v(t)| dt over the sorted union of support points.
 * Matches scipy.stats.wasserstein_distance(u, v).
 */
export function wasserstein1(u: readonly number[], v: readonly number[]): number {
  if (u.length === 0 || v.length === 0) return 0;
  const us = [...u].sort((a, b) => a - b);
  const vs = [...v].sort((a, b) => a - b);

  // Merge sorted arrays to walk every interval [x_k, x_{k+1}]
  const all: number[] = [];
  let i = 0;
  let j = 0;
  while (i < us.length && j < vs.length) {
    if (us[i]! <= vs[j]!) {
      all.push(us[i++]!);
    } else {
      all.push(vs[j++]!);
    }
  }
  while (i < us.length) all.push(us[i++]!);
  while (j < vs.length) all.push(vs[j++]!);

  let iu = 0;
  let iv = 0;
  let distance = 0;
  const nU = us.length;
  const nV = vs.length;

  for (let k = 0; k < all.length - 1; k++) {
    const x = all[k]!;
    const nextX = all[k + 1]!;
    while (iu < nU && us[iu]! <= x) iu++;
    while (iv < nV && vs[iv]! <= x) iv++;
    const delta = nextX - x;
    if (delta > 0) {
      const cdfU = iu / nU;
      const cdfV = iv / nV;
      distance += Math.abs(cdfU - cdfV) * delta;
    }
  }
  return distance;
}

/**
 * Base-2 Jensen-Shannon divergence (in bits, range [0, 1]) with explicit 0*log(0) = 0 handling.
 */
export function jensenShannonDivergence(pRaw: readonly number[], qRaw: readonly number[]): number {
  const n = Math.min(pRaw.length, qRaw.length);
  if (n === 0) return 0;

  let sumP = 0;
  let sumQ = 0;
  for (let i = 0; i < n; i++) {
    sumP += Math.max(0, pRaw[i]!);
    sumQ += Math.max(0, qRaw[i]!);
  }
  if (sumP === 0 && sumQ === 0) return 0;
  if (sumP === 0 || sumQ === 0) return 1;

  let jsd = 0;
  for (let i = 0; i < n; i++) {
    const p = Math.max(0, pRaw[i]!) / sumP;
    const q = Math.max(0, qRaw[i]!) / sumQ;
    const m = 0.5 * (p + q);
    if (p > 0 && m > 0) {
      jsd += 0.5 * p * Math.log2(p / m);
    }
    if (q > 0 && m > 0) {
      jsd += 0.5 * q * Math.log2(q / m);
    }
  }
  return clamp(jsd, 0, 1);
}

/**
 * Jensen-Shannon distance: sqrt(JSD_base2), range [0, 1].
 * Matches scipy.spatial.distance.jensenshannon(p, q, base=2).
 */
export function jensenShannonDistance(p: readonly number[], q: readonly number[]): number {
  return Math.sqrt(jensenShannonDivergence(p, q));
}

function mtldOneWay(tokens: readonly string[], threshold: number): number | null {
  let factors = 0;
  let tokenCount = 0;
  const types = new Set<string>();

  for (let i = 0; i < tokens.length; i++) {
    tokenCount++;
    types.add(tokens[i]!);
    const ttr = types.size / tokenCount;
    if (ttr <= threshold) {
      factors += 1;
      tokenCount = 0;
      types.clear();
    }
  }

  if (tokenCount > 0) {
    const ttr = types.size / tokenCount;
    const partial = (1 - ttr) / (1 - threshold);
    factors += clamp(partial, 0, 1);
  }

  if (factors <= 0) {
    return null;
  }
  return tokens.length / factors;
}

/**
 * Bidirectional Measure of Textual Lexical Diversity (McCarthy & Jarvis, 2010)
 * at TTR threshold 0.72 with partial factor handling and a minimum token gate.
 */
export function computeMTLD(
  tokens: readonly string[],
  threshold = 0.72,
  minTokens = 100
): MtldResult {
  if (tokens.length < minTokens) {
    return {
      status: "unavailable",
      reason: `Requires at least ${minTokens} tokens (observed ${tokens.length}).`,
      threshold,
      minTokens,
      tokenCount: tokens.length,
      forward: null,
      backward: null,
      value: null,
    };
  }

  const fwd = mtldOneWay(tokens, threshold);
  const rev = mtldOneWay([...tokens].reverse(), threshold);

  if (fwd === null || rev === null) {
    return {
      status: "unavailable",
      reason: "Zero effective MTLD factors (text TTR never dropped below 1.0).",
      threshold,
      minTokens,
      tokenCount: tokens.length,
      forward: fwd,
      backward: rev,
      value: null,
    };
  }

  return {
    status: "available",
    threshold,
    minTokens,
    tokenCount: tokens.length,
    forward: round(fwd, 3),
    backward: round(rev, 3),
    value: round((fwd + rev) / 2, 3),
  };
}

/**
 * Burrows' Delta: mean absolute difference between standardized feature vectors.
 */
export function burrowsDelta(zA: readonly number[], zB: readonly number[]): number | null {
  const n = Math.min(zA.length, zB.length);
  if (n === 0) return null;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += Math.abs(zA[i]! - zB[i]!);
  }
  return sum / n;
}

/**
 * Cosine Delta (Evert et al., 2017): 1 - cosine(zA, zB).
 * Returns null (unavailable) when either standardized vector has zero norm.
 */
export function cosineDelta(zA: readonly number[], zB: readonly number[]): number | null {
  const n = Math.min(zA.length, zB.length);
  if (n === 0) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < n; i++) {
    const a = zA[i]!;
    const b = zB[i]!;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA <= 1e-12 || normB <= 1e-12) {
    return null;
  }
  const cos = clamp(dot / (Math.sqrt(normA) * Math.sqrt(normB)), -1, 1);
  return 1 - cos;
}

/**
 * Exact tie-aware ROC-AUC via Mann-Whitney U statistic.
 * Positive class has label === true. Higher score favors positive if higherIsPositive is true.
 */
export function rocAuc(
  scores: readonly number[],
  labels: readonly boolean[],
  higherIsPositive = true
): number | null {
  if (scores.length !== labels.length || scores.length === 0) return null;
  const pos: number[] = [];
  const neg: number[] = [];
  for (let i = 0; i < scores.length; i++) {
    const s = higherIsPositive ? scores[i]! : -scores[i]!;
    if (labels[i]) pos.push(s);
    else neg.push(s);
  }
  if (pos.length === 0 || neg.length === 0) return null;

  let wins = 0;
  for (let i = 0; i < pos.length; i++) {
    const p = pos[i]!;
    for (let j = 0; j < neg.length; j++) {
      const n = neg[j]!;
      if (p > n) wins += 1;
      else if (p === n) wins += 0.5;
    }
  }
  return wins / (pos.length * neg.length);
}

export interface ConfusionSummary {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  accuracy: number;
}

export function confusionAtThreshold(
  scores: readonly number[],
  labels: readonly boolean[],
  threshold: number,
  higherIsPositive = true
): ConfusionSummary {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (let i = 0; i < scores.length; i++) {
    const predicted = higherIsPositive ? scores[i]! >= threshold : scores[i]! <= threshold;
    const actual = Boolean(labels[i]);
    if (predicted && actual) tp++;
    else if (predicted && !actual) fp++;
    else if (!predicted && !actual) tn++;
    else fn++;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const accuracy = scores.length > 0 ? (tp + tn) / scores.length : 0;
  return { tp, fp, tn, fn, precision, recall, f1, accuracy };
}

/**
 * Fixed sentence-length bins for Jensen-Shannon cadence diagnostics:
 * [1-5], [6-10], [11-15], [16-20], [21-25], [26-32], [33-42], [43+]
 */
export const CADENCE_BIN_EDGES: readonly number[] = [5, 10, 15, 20, 25, 32, 42] as const;

export function sentenceLengthHistogram(lengths: readonly number[]): number[] {
  const counts = new Array<number>(CADENCE_BIN_EDGES.length + 1).fill(0);
  if (lengths.length === 0) return counts;
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i]!;
    let bin = CADENCE_BIN_EDGES.length;
    for (let b = 0; b < CADENCE_BIN_EDGES.length; b++) {
      if (len <= CADENCE_BIN_EDGES[b]!) {
        bin = b;
        break;
      }
    }
    counts[bin]! += 1;
  }
  return counts.map((c) => c / lengths.length);
}
