import React, { useState } from "react";
import type { CadenceStats, FeatureDeviation } from "@prosegrain/core";

const BIN_LABELS = ["1–5w", "6–10w", "11–15w", "16–20w", "21–25w", "26–32w", "33–42w", "43+w"];

export function CadenceOverlayChart({
  reference,
  draft,
  referenceLabel = "Reference corpus",
}: {
  reference: CadenceStats;
  draft: CadenceStats;
  referenceLabel?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const maxVal = Math.max(
    0.25,
    ...reference.lengthBins,
    ...draft.lengthBins
  );

  const width = 560;
  const height = 195;
  const padL = 42;
  const padR = 16;
  const padT = 24;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const groupW = plotW / BIN_LABELS.length;
  const barW = Math.max(8, groupW * 0.34);

  return (
    <div className="card card-white">
      <div className="card-header">
        <div>
          <h3 className="subsection-title" style={{ marginBottom: 2 }}>
            Sentence-Length Cadence Overlay (Shared Axes)
          </h3>
          <div className="muted" style={{ fontSize: "0.78rem" }}>
            {referenceLabel} median <strong className="mono">{reference.median}w</strong> vs. Draft median{" "}
            <strong className="mono">{draft.median}w</strong>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setShowTable((v) => !v)}
          aria-expanded={showTable}
        >
          {showTable ? "Hide table" : "Text equivalent"}
        </button>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: "100%", height: "auto", display: "block" }}
        role="img"
        aria-label={`Sentence length distribution comparing reference (median ${reference.median} words) and draft (median ${draft.median} words)`}
      >
        <title>Reference vs Draft Sentence Length Cadence Histogram</title>
        <line x1={padL} y1={padT + plotH} x2={width - padR} y2={padT + plotH} stroke="#BDB3A0" />
        <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="#BDB3A0" />
        <text x={padL - 6} y={padT + 8} textAnchor="end" fontSize="10" fill="#565148" fontFamily="ui-monospace, monospace">
          {Math.round(maxVal * 100)}%
        </text>
        <text x={padL - 6} y={padT + plotH} textAnchor="end" fontSize="10" fill="#565148" fontFamily="ui-monospace, monospace">
          0%
        </text>

        {/* Legend */}
        <rect x={padL + 8} y={6} width={10} height={10} rx={2} fill="#1F4E5F" />
        <text x={padL + 22} y={14} fontSize="10.5" fill="#1A1917">
          Reference ({reference.sentenceCount} sents)
        </text>
        <rect x={padL + 178} y={6} width={10} height={10} rx={2} fill="#C6632B" />
        <text x={padL + 192} y={14} fontSize="10.5" fill="#1A1917">
          Draft ({draft.sentenceCount} sents)
        </text>

        {BIN_LABELS.map((label, i) => {
          const refP = reference.lengthBins[i] ?? 0;
          const draftP = draft.lengthBins[i] ?? 0;
          const gx = padL + i * groupW + groupW * 0.14;
          const refH = (refP / maxVal) * plotH;
          const draftH = (draftP / maxVal) * plotH;
          return (
            <g key={label}>
              <rect
                x={gx}
                y={padT + plotH - refH}
                width={barW}
                height={Math.max(1, refH)}
                fill="#1F4E5F"
                rx={1.5}
              />
              <rect
                x={gx + barW + 2}
                y={padT + plotH - draftH}
                width={barW}
                height={Math.max(1, draftH)}
                fill="#C6632B"
                rx={1.5}
              />
              <text
                x={gx + barW}
                y={padT + plotH + 16}
                textAnchor="middle"
                fontSize="10"
                fill="#565148"
                fontFamily="ui-monospace, monospace"
              >
                {label}
              </text>
            </g>
          );
        })}
      </svg>

      {showTable && (
        <div className="table-wrap" style={{ marginTop: "0.65rem" }}>
          <table className="data-table mono">
            <thead>
              <tr>
                <th>Length Bin</th>
                <th>Reference %</th>
                <th>Draft %</th>
                <th>Delta</th>
              </tr>
            </thead>
            <tbody>
              {BIN_LABELS.map((label, i) => {
                const r = Math.round((reference.lengthBins[i] ?? 0) * 1000) / 10;
                const d = Math.round((draft.lengthBins[i] ?? 0) * 1000) / 10;
                const diff = Math.round((d - r) * 10) / 10;
                return (
                  <tr key={label}>
                    <td>{label}</td>
                    <td>{r.toFixed(1)}%</td>
                    <td>{d.toFixed(1)}%</td>
                    <td>{diff >= 0 ? `+${diff.toFixed(1)}%` : `${diff.toFixed(1)}%`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function FeatureZChart({
  deviations,
  coverage,
  referenceWords,
  referenceDocs,
}: {
  deviations: readonly FeatureDeviation[];
  coverage: number;
  referenceWords: number;
  referenceDocs: number;
}) {
  const [showTable, setShowTable] = useState(false);
  const available = deviations.filter((d) => d.status === "available" && d.signedZ !== null);
  const unavailable = deviations.filter((d) => d.status === "unavailable");

  const width = 560;
  const rowH = 26;
  const top = 26;
  const left = 186;
  const right = 492;
  const midX = (left + right) / 2;
  const halfW = (right - left) / 2;
  const height = Math.max(90, top + available.length * rowH + 28);

  return (
    <div className="card card-white">
      <div className="card-header">
        <div>
          <h3 className="subsection-title" style={{ marginBottom: 2 }}>
            Signed Feature Drift (Diverging Robust Z-Scores)
          </h3>
          <div className="muted" style={{ fontSize: "0.78rem" }}>
            Coverage <strong className="mono">{Math.round(coverage * 100)}%</strong> · Reference{" "}
            <strong className="mono">{referenceDocs}</strong> doc(s),{" "}
            <strong className="mono">{referenceWords.toLocaleString()}</strong> words · Capped at ±4.0z
          </div>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setShowTable((v) => !v)}
          aria-expanded={showTable}
        >
          {showTable ? "Hide table" : "Text equivalent"}
        </button>
      </div>

      {available.length === 0 ? (
        <p className="muted">Draft is currently below feature word/sentence gates; enter at least 60–100 words for z-score comparisons.</p>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          style={{ width: "100%", height: "auto", display: "block" }}
          role="img"
          aria-label={`Diverging z-score chart for ${available.length} available stylometric features`}
        >
          <title>Signed Feature Z-Score Drift Bars</title>
          {/* Zero reference line and +/-2 guide lines */}
          <line x1={midX} y1={top - 6} x2={midX} y2={height - 20} stroke="#1A1917" strokeWidth="1.2" />
          <line x1={midX - halfW * 0.5} y1={top - 6} x2={midX - halfW * 0.5} y2={height - 20} stroke="#DFD7C8" strokeDasharray="3,3" />
          <line x1={midX + halfW * 0.5} y1={top - 6} x2={midX + halfW * 0.5} y2={height - 20} stroke="#DFD7C8" strokeDasharray="3,3" />

          <text x={left} y={height - 6} fontSize="10" fill="#565148" fontFamily="ui-monospace, monospace">
            −4.0z
          </text>
          <text x={midX} y={height - 6} textAnchor="middle" fontSize="10" fill="#1A1917" fontFamily="ui-monospace, monospace">
            0.0 (ref)
          </text>
          <text x={right} y={height - 6} textAnchor="end" fontSize="10" fill="#565148" fontFamily="ui-monospace, monospace">
            +4.0z
          </text>

          {available.map((d, idx) => {
            const z = d.signedZ ?? 0;
            const y = top + idx * rowH;
            const barLen = (Math.min(Math.abs(z), 4) / 4) * halfW;
            const x = z >= 0 ? midX : midX - barLen;
            const fill =
              Math.abs(z) >= 2.0 ? "#A92B2B" : Math.abs(z) >= 1.1 ? "#C6632B" : "#1F4E5F";
            return (
              <g key={d.key}>
                <text x={left - 8} y={y + 14} textAnchor="end" fontSize="11" fill="#1A1917">
                  {d.label}
                </text>
                <rect x={x} y={y + 4} width={Math.max(2, barLen)} height={14} rx={2} fill={fill} />
                <text
                  x={right + 8}
                  y={y + 14}
                  fontSize="10.5"
                  fontFamily="ui-monospace, monospace"
                  fill="#1A1917"
                >
                  {z >= 0 ? `+${z.toFixed(2)}z` : `${z.toFixed(2)}z`}
                </text>
              </g>
            );
          })}
        </svg>
      )}

      {unavailable.length > 0 && (
        <div className="muted" style={{ fontSize: "0.78rem", marginTop: "0.4rem" }}>
          Gated / unavailable: {unavailable.map((u) => `${u.label} (${u.reason})`).join(" · ")}
        </div>
      )}

      {showTable && (
        <div className="table-wrap" style={{ marginTop: "0.65rem" }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Feature</th>
                <th>Observed</th>
                <th>Reference</th>
                <th>Signed z</th>
              </tr>
            </thead>
            <tbody className="mono">
              {deviations.map((d) => (
                <tr key={d.key}>
                  <td style={{ fontFamily: "var(--font-sans)" }}>{d.label}</td>
                  <td>{d.observed !== null ? `${d.observed} ${d.unit}` : "n/a"}</td>
                  <td>
                    {d.referenceCenter !== null
                      ? `${d.referenceCenter} ${d.unit}`
                      : "n/a"}
                  </td>
                  <td>{d.signedZ !== null ? (d.signedZ >= 0 ? `+${d.signedZ}` : `${d.signedZ}`) : d.reason ?? "n/a"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
