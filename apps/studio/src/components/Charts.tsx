import type { AuditReport, VoiceProfile } from "@prosegrain/core";
import { feature, type FindingKind } from "../lib/findings";

const W = 440;
const YOU = "var(--water)";
const DRAFT = "var(--rust)";
const round = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);

function Frame({ h, label, children }: { h: number; label: string; children: React.ReactNode }) {
  return (
    <svg className="figure" viewBox={`0 0 ${W} ${h}`} role="img" aria-label={label}>
      {children}
    </svg>
  );
}

/** Your sentence lengths as a shape, the draft's sentences as dots under it, on one axis of words. */
function LengthChart({ profile, audit }: ChartProps) {
  const ref = profile.cadence.empiricalLengths;
  const mine = audit.sentences.map((s) => s.wordCount);
  const max = Math.max(30, Math.ceil(Math.max(...mine, ref[ref.length - 1] ?? 0) / 10) * 10 + 2);
  const x = (w: number) => 6 + (w / max) * (W - 12);
  const base = 92;
  const band = Math.max(1.6, max / 28);
  const pts = Array.from({ length: 89 }, (_, i) => {
    const w = (i / 88) * max;
    return [w, ref.reduce((sum, r) => sum + Math.exp(-0.5 * ((r - w) / band) ** 2), 0)] as const;
  });
  const peak = Math.max(...pts.map((p) => p[1]), 1e-6);
  const shape = `M${x(0)} ${base} ${pts.map(([w, v]) => `L${x(w).toFixed(1)} ${(base - (v / peak) * 64).toFixed(1)}`).join(" ")} L${x(max)} ${base}Z`;
  const stack = new Map<number, number>();
  const dots = [...mine].sort((a, b) => a - b).map((w) => {
    const slot = Math.round(x(w) / 9);
    const k = stack.get(slot) ?? 0;
    stack.set(slot, k + 1);
    return { cx: slot * 9, cy: base + 13 + Math.min(k, 6) * 9 };
  });
  const foot = base + 13 + Math.min(6, Math.max(0, ...stack.values()) - 1) * 9 + 14;
  const [a, b] = [profile.cadence.median, audit.draftCadence.median];
  const lx = (w: number) => Math.min(W - 70, Math.max(46, x(w)));
  return (
    <Frame h={foot + 18} label={`Half your sentences are under ${round(a)} words; half the draft's are under ${round(b)}.`}>
      <path d={shape} fill={YOU} />
      <text x={lx(a)} y={16} textAnchor="middle" fill={YOU} className="fig-key">you, {round(a)} words</text>
      <text x={lx(b)} y={base - 10 - (Math.abs(a - b) < 10 ? 74 : 0) + (Math.abs(a - b) < 10 ? 0 : 0)} textAnchor="middle" fill={DRAFT} className="fig-key">
        {Math.abs(a - b) < 10 ? "" : `draft, ${round(b)} words`}
      </text>
      {dots.map((d, i) => <circle key={i} {...d} r={3.7} fill={DRAFT} />)}
      <line x1={x(0)} x2={x(max)} y1={foot} y2={foot} stroke="var(--rule-strong)" />
      {Array.from({ length: Math.floor(max / 10) + 1 }, (_, i) => i * 10).map((w) => (
        <text key={w} x={x(w)} y={foot + 15} textAnchor={w === 0 ? "start" : "middle"}>{w}</text>
      ))}
    </Frame>
  );
}

/** One stroke per occurrence in 1,000 words: the rows can be counted. */
function ConnectorChart({ audit }: ChartProps) {
  const d = feature(audit, "connectors.rate")!;
  const row = (y: number, rate: number, name: string, fill: string) => {
    const count = Math.round(rate);
    return (
      <g>
        <text x={0} y={y - 9} fill={fill} className="fig-key">{name}, {round(rate)} in 1,000 words</text>
        <line x1={0} x2={W} y1={y + 24} y2={y + 24} stroke="var(--rule-strong)" />
        {Array.from({ length: Math.min(count, 110) }, (_, i) => (
          <rect key={i} x={((i + 0.5) / Math.max(count, 1)) * W - 2} y={y} width={4} height={24} fill={fill} />
        ))}
      </g>
    );
  };
  return (
    <Frame h={114} label={`Connecting words per 1,000: you ${round(d.referenceCenter!)}, draft ${round(d.observed!)}.`}>
      {row(24, d.referenceCenter!, "you", YOU)}
      {row(86, d.observed!, "draft", DRAFT)}
    </Frame>
  );
}

function PhraseChart({ audit }: ChartProps) {
  const end = Math.max(1, ...audit.sentences.map((s) => s.end));
  const seen = new Map<string, number>();
  audit.clicheFlags.forEach((f) => seen.set(f.phrase, (seen.get(f.phrase) ?? 0) + 1));
  const list = [...seen].sort((a, b) => b[1] - a[1]);
  return (
    <>
      <Frame h={52} label={`${audit.clicheFlags.length} stock phrases marked along the draft.`}>
        <line x1={0} x2={W} y1={32} y2={32} stroke="var(--rule-strong)" />
        {audit.clicheFlags.map((f, i) => {
          const x = (f.start / end) * (W - 4);
          return <rect key={i} x={x} y={8} width={Math.max(3, ((f.end - f.start) / end) * W)} height={24} fill={DRAFT} />;
        })}
        <text x={0} y={48}>first word</text>
        <text x={W} y={48} textAnchor="end">last word</text>
      </Frame>
      {list.length > 0 && (
        <p className="phrase-list">
          {list.slice(0, 9).map(([p, k]) => `“${p}”${k > 1 ? ` ×${k}` : ""}`).join(", ")}
          {list.length > 9 ? `, and ${list.length - 9} more.` : "."}
        </p>
      )}
    </>
  );
}

function PunctuationChart({ audit }: ChartProps) {
  const rows = audit.featureDeviations.filter(
    (f) => f.family === "punctuation" && f.signedZ !== null && ((f.observed ?? 0) > 0 || (f.referenceCenter ?? 0) > 0)
  );
  const max = Math.max(6, ...rows.map((r) => Math.max(r.observed ?? 0, r.referenceCenter ?? 0)));
  // Square-root axis, so that two dashes and fifty commas both stay readable.
  const x = (v: number) => 128 + Math.sqrt(v / max) * (W - 128 - 34);
  return (
    <Frame h={24 + rows.length * 30} label={rows.map((r) => `${r.label}: you ${round(r.referenceCenter!)}, draft ${round(r.observed!)}`).join("; ")}>
      <text x={128} y={12} fill={YOU} className="fig-key">you</text>
      <text x={164} y={12} fill={DRAFT} className="fig-key">draft</text>
      {rows.map((r, i) => {
        const y = 40 + i * 30;
        const [a, b] = [r.referenceCenter!, r.observed!];
        const swap = b < a;
        const close = Math.abs(x(a) - x(b)) < 3;
        return (
          <g key={r.key}>
            <text x={0} y={y + 4} className="fig-row">{r.label.replace("Em-dashes", "Dashes")}</text>
            <line x1={x(a)} x2={x(b)} y1={y} y2={y} stroke="var(--rule-strong)" strokeWidth={2} />
            <circle cx={x(a)} cy={y} r={5.5} fill={YOU} />
            <circle cx={x(b)} cy={y} r={5.5} fill={DRAFT} />
            {!close && <text x={x(a) + (swap ? 10 : -10)} y={y + 4} textAnchor={swap ? "start" : "end"}>{round(a)}</text>}
            <text x={x(b) + (swap ? -10 : 10)} y={y + 4} textAnchor={swap ? "end" : "start"}>{round(b)}</text>
          </g>
        );
      })}
    </Frame>
  );
}

function SmallWordsChart({ audit }: ChartProps) {
  const d = feature(audit, "functionWords.burrowsDelta")!;
  const [lo, hi] = d.referenceRange!;
  const max = Math.max(hi * 1.5, d.observed! * 1.15);
  const x = (v: number) => (v / max) * W;
  const near = Math.min(W - 40, Math.max(40, x(d.observed!)));
  return (
    <Frame h={84} label={`Distance from your mix: ${round(d.observed! * 10) / 10}; your samples sit ${lo.toFixed(2)} to ${hi.toFixed(2)} apart.`}>
      <rect x={x(lo)} y={28} width={x(hi) - x(lo)} height={24} fill={YOU} />
      <text x={x((lo + hi) / 2)} y={68} textAnchor="middle" fill={YOU} className="fig-key">your samples</text>
      <line x1={0} x2={W} y1={52} y2={52} stroke="var(--rule-strong)" />
      <rect x={x(d.observed!) - 2} y={20} width={4} height={32} fill={DRAFT} />
      <text x={near} y={13} textAnchor="middle" fill={DRAFT} className="fig-key">draft</text>
      <text x={0} y={68}>identical</text>
      <text x={W} y={68} textAnchor="end">further</text>
    </Frame>
  );
}

interface ChartProps {
  profile: VoiceProfile;
  audit: AuditReport;
}

const CHARTS: Record<FindingKind, (p: ChartProps) => React.ReactNode> = {
  length: LengthChart,
  connectors: ConnectorChart,
  phrases: PhraseChart,
  punctuation: PunctuationChart,
  "small-words": SmallWordsChart,
};

export function FindingChart({ kind, ...rest }: ChartProps & { kind: FindingKind }) {
  const Chart = CHARTS[kind];
  return <Chart {...rest} />;
}

const FAMILY: Record<FindingKind, string | null> = {
  length: "cadence",
  connectors: "connectors",
  phrases: null,
  punctuation: "punctuation",
  "small-words": "function-words",
};
const BINS = ["1–5", "6–10", "11–15", "16–20", "21–25", "26–32", "33–42", "43+"];

/** The numbers behind one finding, exactly as the engine reports them. */
export function FindingMath({ kind, profile, audit }: ChartProps & { kind: FindingKind }) {
  const family = FAMILY[kind];
  if (!family)
    return (
      <table className="data-table">
        <thead><tr><th>Phrase</th><th>Sentence</th><th>Why it is on the list</th></tr></thead>
        <tbody>
          {audit.clicheFlags.map((f, i) => (
            <tr key={i}><td>{f.phrase}</td><td>{f.sentenceIndex + 1}</td><td>{f.explanation}</td></tr>
          ))}
        </tbody>
      </table>
    );
  const summary = audit.families.find((f) => f.family === family);
  return (
    <>
      <table className="data-table">
        <thead><tr><th>Feature</th><th>Draft</th><th>You</th><th>Your range</th><th>Robust z</th></tr></thead>
        <tbody>
          {audit.featureDeviations.filter((f) => f.family === family).map((f) => (
            <tr key={f.key}>
              <td>{f.label} <span className="muted">({f.unit})</span></td>
              <td>{f.observed ?? "n/a"}</td>
              <td>{f.referenceCenter ?? "n/a"}</td>
              <td>{f.referenceRange ? `${f.referenceRange[0]} to ${f.referenceRange[1]}` : "n/a"}</td>
              <td>{f.signedZ ?? f.reason ?? "n/a"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {kind === "length" && (
        <table className="data-table">
          <thead><tr><th>Words in sentence</th>{BINS.map((b) => <th key={b}>{b}</th>)}</tr></thead>
          <tbody>
            {([["You", profile.cadence.lengthBins], ["Draft", audit.draftCadence.lengthBins]] as const).map(([name, bins]) => (
              <tr key={name}><td>{name}</td>{BINS.map((b, i) => <td key={b}>{Math.round((bins[i] ?? 0) * 100)}%</td>)}</tr>
            ))}
          </tbody>
        </table>
      )}
      {summary && <p>{summary.status === "available" ? summary.summary : summary.reason} z is capped at ±4.</p>}
    </>
  );
}
