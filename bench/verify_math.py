#!/usr/bin/env python3
"""
Independent Python verification of Prosegrain's numerical primitives:
Wasserstein-1 (1D Earth Mover's), base-2 Jensen-Shannon divergence/distance,
bidirectional MTLD (0.72), Burrows' Delta, Cosine Delta, and tie-aware ROC-AUC.
Runs with Python stdlib only (zero external packages required).
"""
import json
import math
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def py_wasserstein1(u, v):
    us = sorted(u)
    vs = sorted(v)
    pts = sorted(set(us + vs))
    iu = iv = 0
    nu, nv = len(us), len(vs)
    dist = 0.0
    for k in range(len(pts) - 1):
        x, nx = pts[k], pts[k + 1]
        while iu < nu and us[iu] <= x:
            iu += 1
        while iv < nv and vs[iv] <= x:
            iv += 1
        dist += abs(iu / nu - iv / nv) * (nx - x)
    return dist


def py_jsd_base2(p, q):
    sp, sq = sum(p), sum(q)
    pn = [x / sp for x in p]
    qn = [x / sq for x in q]
    jsd = 0.0
    for a, b in zip(pn, qn):
        m = 0.5 * (a + b)
        if a > 0:
            jsd += 0.5 * a * math.log2(a / m)
        if b > 0:
            jsd += 0.5 * b * math.log2(b / m)
    return jsd


def py_mtld_oneway(tokens, threshold=0.72):
    factors = 0.0
    count = 0
    seen = set()
    for t in tokens:
        count += 1
        seen.add(t)
        if len(seen) / count <= threshold:
            factors += 1.0
            count = 0
            seen.clear()
    if count > 0:
        ttr = len(seen) / count
        factors += max(0.0, min(1.0, (1.0 - ttr) / (1.0 - threshold)))
    return None if factors <= 0 else len(tokens) / factors


def py_mtld(tokens, threshold=0.72):
    f = py_mtld_oneway(tokens, threshold)
    b = py_mtld_oneway(list(reversed(tokens)), threshold)
    return (f + b) / 2.0


def py_burrows_delta(a, b):
    return sum(abs(x - y) for x, y in zip(a, b)) / len(a)


def py_cosine_delta(a, b):
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return 1.0 - dot / (na * nb)


def py_roc_auc(scores, labels):
    pos = [s for s, l in zip(scores, labels) if l]
    neg = [s for s, l in zip(scores, labels) if not l]
    wins = 0.0
    for p in pos:
        for n in neg:
            if p > n:
                wins += 1.0
            elif p == n:
                wins += 0.5
    return wins / (len(pos) * len(neg))


def main():
    u = [4, 7, 12, 15, 19, 28, 34]
    v = [9, 11, 16, 18, 22, 24]
    p = [0.1, 0.25, 0.35, 0.2, 0.1, 0.0]
    q = [0.05, 0.15, 0.3, 0.25, 0.15, 0.1]
    tokens = [f"w{(i * 7 + (i // 5)) % 23}" for i in range(150)]
    za = [0.4, -1.2, 0.8, 1.5, -0.3]
    zb = [-0.2, 0.9, 0.5, -1.1, 0.6]
    scores = [0.95, 0.72, 0.72, 0.41, 0.30, 0.12]
    labels = [True, True, False, True, False, False]

    node_code = f"""
import {{ wasserstein1, jensenShannonDivergence, jensenShannonDistance, computeMTLD, burrowsDelta, cosineDelta, rocAuc }} from './packages/core/dist/index.js';
console.log(JSON.stringify({{
  w1: wasserstein1({json.dumps(u)}, {json.dumps(v)}),
  jsd: jensenShannonDivergence({json.dumps(p)}, {json.dumps(q)}),
  jsdist: jensenShannonDistance({json.dumps(p)}, {json.dumps(q)}),
  mtld: computeMTLD({json.dumps(tokens)}, 0.72, 100).value,
  burrows: burrowsDelta({json.dumps(za)}, {json.dumps(zb)}),
  cosine: cosineDelta({json.dumps(za)}, {json.dumps(zb)}),
  auc: rocAuc({json.dumps(scores)}, {json.dumps(labels)}, true)
}}));
"""
    out = subprocess.check_output(["node", "--input-type=module", "-e", node_code], cwd=ROOT, text=True)
    ts = json.loads(out)

    expected = {
        "w1": py_wasserstein1(u, v),
        "jsd": py_jsd_base2(p, q),
        "jsdist": math.sqrt(py_jsd_base2(p, q)),
        "mtld": round(py_mtld(tokens, 0.72), 3),
        "burrows": py_burrows_delta(za, zb),
        "cosine": py_cosine_delta(za, zb),
        "auc": py_roc_auc(scores, labels),
    }

    for k, exp in expected.items():
        got = ts[k]
        tol = 1e-3 if k == "mtld" else 1e-10
        assert abs(got - exp) <= tol, f"Mismatch on {k}: TS={got} vs Python={exp}"
        print(f"  OK {k:8s}: TS={got:.10f} == Python={exp:.10f}")
    print("All 7 numerical primitives independently verified between TypeScript and Python.")


if __name__ == "__main__":
    main()
