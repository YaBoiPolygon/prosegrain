import React, { useMemo, useRef, useState } from "react";
import {
  DEMO_PRESETS,
  SYNTHETIC_TWO_DOC_DEMO,
  auditDraft,
  buildBlueprint,
  buildRefinementPlan,
  compareRevisions,
  diffEdits,
  exportVoiceSpec,
  matchParagraphs,
  toSourceSafeProfile,
  updateFeedbackProfile,
  validateProfile,
  type DemoPreset,
  type DocumentInput,
  type FactRequirement,
  type FeedbackProfile,
  type GoalType,
  type TaskBrief,
  type VoiceProfile,
} from "@prosegrain/core";
import { CadenceOverlayChart, FeatureZChart } from "./Charts";

type AnalysisSection = "audit" | "forensic" | "workflow" | "export";

function downloadTextFile(filename: string, content: string, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function severityBadgeClass(sev: string): string {
  if (sev === "strong") return "badge badge-danger";
  if (sev === "moderate") return "badge badge-moderate";
  if (sev === "mild") return "badge badge-warn";
  return "badge badge-ok";
}

export interface AnalysisViewProps {
  documents: DocumentInput[];
  profile: VoiceProfile;
  draftText: string;
  revisedText: string;
  brief: TaskBrief;
  isDemoMode: boolean;
  onBackToEditor: () => void;
  onUpdateDocumentText: (id: string, text: string) => void;
  onRemoveDocument: (id: string) => void;
  onRebuildProfile: () => void;
  onImportProfile: (profile: VoiceProfile) => void;
  onChangeDraft: (text: string) => void;
  onChangeRevised: (text: string) => void;
  onChangeBrief: (brief: TaskBrief) => void;
  onLoadDemo: (preset: DemoPreset) => void;
  onNotify: (msg: string) => void;
}

export function AnalysisView({
  documents,
  profile,
  draftText,
  revisedText,
  brief,
  isDemoMode,
  onBackToEditor,
  onUpdateDocumentText,
  onRemoveDocument,
  onRebuildProfile,
  onImportProfile,
  onChangeDraft,
  onChangeRevised,
  onChangeBrief,
  onLoadDemo,
  onNotify,
}: AnalysisViewProps) {
  const [section, setSection] = useState<AnalysisSection>("audit");
  const [selectedSentenceIdx, setSelectedSentenceIdx] = useState(0);
  const [approvedExemplarIds, setApprovedExemplarIds] = useState<string[]>([]);
  const [includeExamplesInExport, setIncludeExamplesInExport] = useState(false);
  const [feedbackProfile, setFeedbackProfile] = useState<FeedbackProfile | null>(null);
  const [applyFeedbackInAudit, setApplyFeedbackInAudit] = useState(true);
  const [confirmStyleOnly, setConfirmStyleOnly] = useState(false);
  const [humanChecks, setHumanChecks] = useState<Record<string, boolean>>({});
  const [newFactLabel, setNewFactLabel] = useState("");
  const [newFactTokens, setNewFactTokens] = useState("");
  const [newFactCat, setNewFactCat] = useState<FactRequirement["category"]>("accomplishment");

  const profileImportRef = useRef<HTMLInputElement | null>(null);

  const { audit, auditLatencyMs } = useMemo(() => {
    const t0 = performance.now();
    const res = auditDraft(draftText, profile, {
      feedbackProfile: applyFeedbackInAudit ? feedbackProfile : null,
    });
    const elapsed = Math.max(0.1, Math.round((performance.now() - t0) * 10) / 10);
    return { audit: res, auditLatencyMs: elapsed };
  }, [draftText, profile, feedbackProfile, applyFeedbackInAudit]);

  const safeSelectedIdx =
    audit.sentences.length > 0 ? Math.min(selectedSentenceIdx, audit.sentences.length - 1) : 0;
  const selectedSentence = audit.sentences[safeSelectedIdx] ?? null;

  const structuralMatches = useMemo(() => {
    if (!draftText.trim() || profile.documentCount === 0) return [];
    let querySlice = draftText;
    if (selectedSentence) {
      const samePara = audit.sentences.filter(
        (s) => s.paragraphIndex === selectedSentence.paragraphIndex
      );
      if (samePara.length > 0) querySlice = samePara.map((s) => s.text).join(" ");
    }
    return matchParagraphs(querySlice, profile, { topK: 3 });
  }, [draftText, selectedSentence, audit.sentences, profile]);

  const blueprint = useMemo(
    () =>
      buildBlueprint(profile, brief, {
        includeApprovedExamples: includeExamplesInExport,
        approvedExemplarIds,
      }),
    [profile, brief, includeExamplesInExport, approvedExemplarIds]
  );

  const refinementPlan = useMemo(
    () => buildRefinementPlan(draftText, profile, brief),
    [draftText, profile, brief]
  );

  const revisionComparison = useMemo(
    () => compareRevisions(draftText, revisedText, profile, brief),
    [draftText, revisedText, profile, brief]
  );

  const editDiff = useMemo(() => diffEdits(draftText, revisedText), [draftText, revisedText]);

  const voiceSpec = useMemo(
    () =>
      exportVoiceSpec(profile, {
        includeApprovedExamples: includeExamplesInExport,
        approvedExemplarIds,
        targetRegister: brief.targetRegister,
      }),
    [profile, includeExamplesInExport, approvedExemplarIds, brief.targetRegister]
  );

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Copied ${label}.`);
    } catch {
      onNotify(`Clipboard unavailable — use Download for ${label}.`);
    }
  }

  async function handleImportProfileFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const checked = validateProfile(parsed);
      if (!checked.ok) {
        onNotify(`Invalid profile JSON: ${checked.error}`);
        return;
      }
      onImportProfile(checked.profile);
      setApprovedExemplarIds([]);
      onNotify(`Imported validated profile "${checked.profile.label}".`);
    } catch {
      onNotify("Could not parse profile JSON file.");
    } finally {
      e.target.value = "";
    }
  }

  function handleAddFact() {
    if (!newFactLabel.trim() || !newFactTokens.trim()) {
      onNotify("Enter both a fact description and comma-separated required tokens.");
      return;
    }
    const tokens = newFactTokens
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const nextFact: FactRequirement = {
      id: `fact-${Date.now()}`,
      label: newFactLabel.trim(),
      mustInclude: tokens,
      category: newFactCat,
    };
    onChangeBrief({
      ...brief,
      requiredFacts: [...brief.requiredFacts, nextFact],
    });
    setNewFactLabel("");
    setNewFactTokens("");
  }

  return (
    <section className="analysis-shell" aria-label="Stylometric analysis and forensic workbench">
      <div className="analysis-bar">
        <div className="analysis-bar-left">
          <button type="button" className="btn btn-subtle" onClick={onBackToEditor}>
            ← Back to editor
          </button>
          <div>
            <h2 className="analysis-title">Stylometric Analysis</h2>
            <p className="muted" style={{ margin: 0, fontSize: "0.82rem" }}>
              {profile.documentCount} sample{profile.documentCount === 1 ? "" : "s"} ·{" "}
              {profile.totalWords.toLocaleString()} words · {profile.confidenceTier}
              {isDemoMode ? " · Example mode" : ""}
            </p>
          </div>
        </div>

        <div className="analysis-bar-actions">
          <input
            ref={profileImportRef}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            aria-label="Import saved profile JSON"
            onChange={handleImportProfileFile}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => profileImportRef.current?.click()}
          >
            Import Profile
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={profile.documentCount === 0}
            onClick={() => {
              const safe = toSourceSafeProfile(profile);
              downloadTextFile(
                "prosegrain-profile.safe.json",
                JSON.stringify(safe, null, 2) + "\n",
                "application/json"
              );
              onNotify("Downloaded source-safe profile JSON (zero raw text, zero paths).");
            }}
          >
            Export Safe Profile
          </button>
        </div>
      </div>

      <nav className="analysis-tabs" role="tablist" aria-label="Analysis views">
        {(
          [
            { id: "audit", label: "Draft Audit & Heatmap" },
            { id: "forensic", label: "Corpus & Forensic Profile" },
            { id: "workflow", label: "Quality Gate & Blueprint" },
            { id: "export", label: "Diff, Feedback & Spec" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`analysis-tab-${tab.id}`}
            aria-selected={section === tab.id}
            className="analysis-tab"
            onClick={() => setSection(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* ============ AUDIT & HEATMAP ============ */}
      {section === "audit" && (
        <div className="analysis-grid">
          <div className="analysis-col-main">
            <div className="panel-card">
              <div className="panel-header">
                <div>
                  <h3 className="subsection-title" style={{ marginBottom: 2 }}>
                    Sentence-by-Sentence Drift Heatmap
                  </h3>
                  <div className="muted mono" style={{ fontSize: "0.78rem" }}>
                    {audit.wordCount} words · {audit.sentenceCount} sentences · {auditLatencyMs} ms local
                  </div>
                </div>
                <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap" }}>
                  <span className="badge badge-ok">Aligned</span>
                  <span className="badge badge-warn">Mild</span>
                  <span className="badge badge-moderate">Moderate</span>
                  <span className="badge badge-danger">Strong</span>
                </div>
              </div>

              <div className="heatmap-box" role="region" aria-label="Interactive sentence drift heatmap">
                {audit.sentences.length === 0 ? (
                  <span className="muted">Paste a draft in the editor to inspect sentence-level drift.</span>
                ) : (
                  audit.sentences.map((s) => (
                    <button
                      key={`${s.index}-${s.start}`}
                      type="button"
                      className={`sent-btn sev-${s.severity}`}
                      aria-pressed={s.index === safeSelectedIdx}
                      aria-label={`Sentence ${s.index + 1}, ${s.severity} drift, ${s.wordCount} words`}
                      onClick={() => setSelectedSentenceIdx(s.index)}
                    >
                      {s.text}
                    </button>
                  ))
                )}
              </div>
            </div>

            <CadenceOverlayChart
              reference={profile.cadence}
              draft={audit.draftCadence}
              referenceLabel={profile.label}
            />

            <FeatureZChart
              deviations={audit.featureDeviations}
              coverage={audit.coverage}
              referenceWords={profile.totalWords}
              referenceDocs={profile.documentCount}
            />
          </div>

          <aside className="analysis-col-side" aria-label="Audit summary and sentence inspector">
            <div className="panel-card">
              <div className="panel-header">
                <h3 className="subsection-title" style={{ marginBottom: 0 }}>
                  Voice Alignment Summary
                </h3>
                <span className="badge badge-neutral">{audit.alignmentStatus}</span>
              </div>

              <div style={{ display: "flex", alignItems: "baseline", gap: "0.75rem", marginBottom: "0.5rem" }}>
                <div className="mono" style={{ fontSize: "2rem", fontWeight: 700, color: "var(--accent)" }}>
                  {audit.alignmentIndex !== null ? audit.alignmentIndex : "—"}
                  <span style={{ fontSize: "0.9rem", color: "var(--ink-muted)" }}>/100</span>
                </div>
                <div className="mono muted" style={{ fontSize: "0.78rem" }}>
                  Raw dist: <strong>{audit.rawCompositeDistance ?? "n/a"}</strong>
                  <br />
                  Coverage: <strong>{audit.supportedFamilies}/{audit.totalFamilies}</strong> families
                </div>
              </div>

              <p className="muted" style={{ fontSize: "0.78rem", marginTop: 0 }}>
                {audit.alignmentDisclaimer}
              </p>

              <div className="table-wrap">
                <table className="data-table mono" style={{ fontSize: "0.78rem" }}>
                  <tbody>
                    <tr>
                      <td style={{ fontFamily: "var(--font-sans)" }}>Cadence W₁ / JS</td>
                      <td>
                        {audit.cadenceW1 !== null ? `${audit.cadenceW1}w` : "n/a"} ·{" "}
                        {audit.cadenceJsDistance ?? "n/a"}
                      </td>
                    </tr>
                    <tr>
                      <td style={{ fontFamily: "var(--font-sans)" }}>Burrows&apos; / Cosine Δ</td>
                      <td>
                        {audit.burrowsDelta ?? "n/a"} · {audit.cosineDelta ?? "n/a"}
                      </td>
                    </tr>
                    <tr>
                      <td style={{ fontFamily: "var(--font-sans)" }}>MTLD (0.72)</td>
                      <td>{audit.draftMtld.value ?? "unavailable"}</td>
                    </tr>
                    <tr>
                      <td style={{ fontFamily: "var(--font-sans)" }}>Editorial Clichés</td>
                      <td>
                        {audit.clicheFlags.length} flag(s) ({audit.clicheRatePer1k}/1k)
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="panel-card">
              <div className="panel-header">
                <h3 className="subsection-title" style={{ marginBottom: 0 }}>
                  Selected Sentence
                </h3>
                {selectedSentence && (
                  <span className={severityBadgeClass(selectedSentence.severity)}>
                    S{selectedSentence.index + 1} · {selectedSentence.severity}
                  </span>
                )}
              </div>
              {!selectedSentence ? (
                <p className="muted">Select a sentence in the heatmap to inspect diagnostics.</p>
              ) : (
                <>
                  <p className="inset-quote">{selectedSentence.text}</p>
                  <div className="mono muted" style={{ fontSize: "0.75rem", marginBottom: "0.5rem" }}>
                    UTF-16 {selectedSentence.start}..{selectedSentence.end} · {selectedSentence.wordCount}w · z ={" "}
                    {selectedSentence.lengthZ ?? "n/a"}
                  </div>
                  <ul className="compact-list">
                    {selectedSentence.reasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>

            <div className="panel-card">
              <h3 className="subsection-title">Closest Structural Reference Paragraphs</h3>
              {structuralMatches.length === 0 ? (
                <p className="muted">Add writing samples and a draft to inspect structural matches.</p>
              ) : (
                structuralMatches.map((m) => (
                  <div key={m.id} className="match-row">
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem" }}>
                      <strong>{m.docTitle}</strong>
                      <span className="mono muted">dist {m.distance} · {m.role}</span>
                    </div>
                    <div className="muted" style={{ fontSize: "0.78rem", marginTop: "0.2rem" }}>
                      {m.reasons[0]} {m.reasons[1]}
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      )}

      {/* ============ FORENSIC PROFILE ============ */}
      {section === "forensic" && (
        <div className="analysis-stack">
          <div className="panel-card">
            <div className="panel-header">
              <div>
                <h3 className="subsection-title" style={{ marginBottom: 2 }}>
                  Extracted Writing Samples ({documents.length})
                </h3>
                <div className="muted" style={{ fontSize: "0.82rem" }}>
                  Edit extracted text locally or load a public synthetic/domain demo preset.
                </div>
              </div>
              <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                {DEMO_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLoadDemo(p)}
                  >
                    Load: {p.id === "synthetic-systems-2doc" ? "Technical Example" : "Austen Example"}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={documents.length === 0}
                  onClick={onRebuildProfile}
                >
                  Recompute profile
                </button>
              </div>
            </div>

            {documents.length === 0 ? (
              <p className="muted">No writing samples loaded yet. Return to the editor to add files or paste prose.</p>
            ) : (
              <div className="two-col">
                {documents.map((doc, idx) => {
                  const summary = profile.documents.find((d) => d.id === doc.id);
                  return (
                    <div key={doc.id} className="sub-card">
                      <div className="panel-header">
                        <div>
                          <strong>{doc.title}</strong>{" "}
                          {summary && (
                            <span className="mono muted" style={{ fontSize: "0.75rem" }}>
                              {summary.wordCount}w · {summary.sentenceCount} sents · {summary.registerBand}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onRemoveDocument(doc.id)}
                        >
                          Remove
                        </button>
                      </div>
                      <label className="sr-only" htmlFor={`analysis-doc-${idx}`}>
                        Extracted text for {doc.title}
                      </label>
                      <textarea
                        id={`analysis-doc-${idx}`}
                        className="field-textarea"
                        rows={5}
                        value={doc.text}
                        onChange={(e) => onUpdateDocumentText(doc.id, e.target.value)}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {profile.documentCount > 0 && (
            <div className="panel-card">
              <div className="panel-header">
                <div>
                  <h3 className="subsection-title" style={{ marginBottom: 2 }}>
                    Forensic Fingerprint — {profile.label}
                  </h3>
                  <div className="muted" style={{ fontSize: "0.82rem" }}>{profile.confidenceNote}</div>
                </div>
                <span className="badge badge-neutral">
                  {profile.forensic.mode} · {profile.forensic.crossGenreStability}
                </span>
              </div>

              <div className="metric-grid">
                <div className="metric-tile">
                  <div className="metric-k">Sentence Median</div>
                  <div className="metric-v">{profile.cadence.median}w</div>
                  <div className="metric-s">IQR {profile.cadence.q25}–{profile.cadence.q75}w</div>
                </div>
                <div className="metric-tile">
                  <div className="metric-k">Burstiness (B)</div>
                  <div className="metric-v">{profile.cadence.burstiness}</div>
                  <div className="metric-s">CV {profile.cadence.cv} · adj Δ {profile.cadence.meanAdjDiff}w</div>
                </div>
                <div className="metric-tile">
                  <div className="metric-k">MTLD (0.72)</div>
                  <div className="metric-v">
                    {profile.lexical.status === "available" ? profile.lexical.value : "n/a"}
                  </div>
                  <div className="metric-s">
                    {profile.lexical.status === "available"
                      ? `fwd ${profile.lexical.forward} / rev ${profile.lexical.backward}`
                      : profile.lexical.reason}
                  </div>
                </div>
                <div className="metric-tile">
                  <div className="metric-k">Punctuation / 1k</div>
                  <div className="metric-v">{profile.punctuationPer1k.commas} ,</div>
                  <div className="metric-s">
                    {profile.punctuationPer1k.emDashes} — · {profile.punctuationPer1k.semicolons} ; ·{" "}
                    {profile.punctuationPer1k.colons} :
                  </div>
                </div>
              </div>

              <p className="muted" style={{ fontSize: "0.84rem", marginTop: "0.6rem" }}>
                <strong>Register observation:</strong> {profile.forensic.registerCeilingNote}
              </p>

              {profile.forensic.lodoSensitivity.checks.length > 0 && (
                <div style={{ marginTop: "0.85rem" }}>
                  <h4 className="subsection-title">Leave-One-Document-Out (LODO) Sensitivity</h4>
                  <p className="muted" style={{ fontSize: "0.82rem", marginTop: 0 }}>
                    {profile.forensic.lodoSensitivity.summary}
                  </p>
                  <div className="table-wrap">
                    <table className="data-table mono">
                      <thead>
                        <tr>
                          <th>Held-Out Work</th>
                          <th>Cadence W₁</th>
                          <th>JS Distance</th>
                          <th>Burrows&apos; Δ</th>
                          <th>Punct |z|</th>
                        </tr>
                      </thead>
                      <tbody>
                        {profile.forensic.lodoSensitivity.checks.map((c) => (
                          <tr key={c.heldOutDocId}>
                            <td style={{ fontFamily: "var(--font-sans)" }}>{c.heldOutTitle}</td>
                            <td>{c.cadenceW1}</td>
                            <td>{c.jsDistance}</td>
                            <td>{c.burrowsDelta ?? "n/a"}</td>
                            <td>{c.punctuationMeanAbsZ ?? "n/a"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="two-col" style={{ marginTop: "0.9rem" }}>
                <div className="sub-card">
                  <h4 className="subsection-title">
                    Recurrent Habits ({profile.forensic.recurrentPatterns.length})
                  </h4>
                  {profile.forensic.recurrentPatterns.length === 0 ? (
                    <p className="muted">Add a second sample to separate cross-document habits.</p>
                  ) : (
                    <ul className="compact-list">
                      {profile.forensic.recurrentPatterns.slice(0, 6).map((p) => (
                        <li key={p.id}>
                          <strong>{p.label}:</strong> {p.explanation}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="sub-card">
                  <h4 className="subsection-title">
                    Single-Document Habits ({profile.forensic.singleDocumentHabits.length})
                  </h4>
                  {profile.forensic.singleDocumentHabits.length === 0 ? (
                    <p className="muted">No divergent single-document habits flagged.</p>
                  ) : (
                    <ul className="compact-list">
                      {profile.forensic.singleDocumentHabits.slice(0, 6).map((p) => (
                        <li key={p.id}>
                          <strong>{p.label}:</strong> {p.explanation}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============ QUALITY GATE & BLUEPRINT ============ */}
      {section === "workflow" && (
        <div className="analysis-stack">
          <div className="two-col">
            <div className="panel-card">
              <div className="panel-header">
                <h3 className="subsection-title" style={{ marginBottom: 0 }}>
                  Substance Contract (Task Brief)
                </h3>
                <select
                  aria-label="Goal type"
                  className="field-select"
                  value={brief.goalType}
                  onChange={(e) =>
                    onChangeBrief({ ...brief, goalType: e.target.value as GoalType })
                  }
                >
                  <option value="motivation-letter">Motivation Letter</option>
                  <option value="essay">Essay</option>
                  <option value="email">Email</option>
                  <option value="report">Technical Report</option>
                  <option value="custom">Custom</option>
                </select>
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="brief-title">Title</label>
                <input
                  id="brief-title"
                  className="field-input"
                  value={brief.title}
                  onChange={(e) => onChangeBrief({ ...brief, title: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="brief-task">Task &amp; Goal</label>
                <input
                  id="brief-task"
                  className="field-input"
                  value={brief.task}
                  onChange={(e) => onChangeBrief({ ...brief, task: e.target.value })}
                />
              </div>

              <h4 className="subsection-title" style={{ marginTop: "0.75rem" }}>
                Required Facts ({brief.requiredFacts.length})
              </h4>
              <ul className="compact-list">
                {brief.requiredFacts.map((f) => (
                  <li key={f.id}>
                    <strong>[{f.category}]</strong> {f.label}{" "}
                    <span className="mono muted">({f.mustInclude.join(", ")})</span>{" "}
                    <button
                      type="button"
                      className="btn-inline"
                      aria-label={`Remove fact ${f.label}`}
                      onClick={() =>
                        onChangeBrief({
                          ...brief,
                          requiredFacts: brief.requiredFacts.filter((x) => x.id !== f.id),
                        })
                      }
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>

              <div className="inline-form">
                <input
                  type="text"
                  className="field-input"
                  placeholder="Fact description"
                  aria-label="New fact description"
                  value={newFactLabel}
                  onChange={(e) => setNewFactLabel(e.target.value)}
                />
                <input
                  type="text"
                  className="field-input"
                  placeholder="Tokens (comma-sep)"
                  aria-label="Required tokens"
                  value={newFactTokens}
                  onChange={(e) => setNewFactTokens(e.target.value)}
                />
                <select
                  aria-label="Fact category"
                  className="field-select"
                  value={newFactCat}
                  onChange={(e) => setNewFactCat(e.target.value as FactRequirement["category"])}
                >
                  <option value="accomplishment">accomplishment</option>
                  <option value="metric">metric</option>
                  <option value="entity">entity</option>
                  <option value="qualifier">qualifier</option>
                  <option value="fit">fit</option>
                </select>
                <button type="button" className="btn btn-sm" onClick={handleAddFact}>
                  Add
                </button>
              </div>
            </div>

            <div className="panel-card">
              <div className="panel-header">
                <h3 className="subsection-title" style={{ marginBottom: 0 }}>
                  Task + Voice-Clone Blueprint
                </h3>
                <div style={{ display: "flex", gap: "0.4rem" }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void copyText(blueprint.markdown, "Blueprint")}
                  >
                    Copy Blueprint
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      downloadTextFile("prosegrain-blueprint.md", blueprint.markdown, "text/markdown");
                      onNotify("Downloaded prosegrain-blueprint.md.");
                    }}
                  >
                    Download .md
                  </button>
                </div>
              </div>
              <label className="sr-only" htmlFor="analysis-blueprint">
                Blueprint Markdown
              </label>
              <textarea
                id="analysis-blueprint"
                className="code-area"
                rows={11}
                readOnly
                value={blueprint.markdown}
              />
            </div>
          </div>

          <div className="panel-card">
            <div className="panel-header">
              <div>
                <h3 className="subsection-title" style={{ marginBottom: 2 }}>
                  Before / After Quality-Gated Revision Check
                </h3>
                <div className="muted" style={{ fontSize: "0.82rem" }}>
                  Independent verification rejects revisions that drop facts even if voice metrics improve.
                </div>
              </div>
              <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onChangeRevised(SYNTHETIC_TWO_DOC_DEMO.faithfulDraft)}
                >
                  Load Faithful Revision
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => onChangeRevised(SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate)}
                >
                  Test Substance-Drop Rejection
                </button>
              </div>
            </div>

            <div className="two-col">
              <div>
                <label className="field-label" htmlFor="analysis-revised">
                  Candidate Revised Draft
                </label>
                <textarea
                  id="analysis-revised"
                  className="field-textarea"
                  rows={7}
                  value={revisedText}
                  onChange={(e) => onChangeRevised(e.target.value)}
                />
              </div>
              <div>
                <div
                  className={
                    revisionComparison.recommendation === "reject-substance-loss"
                      ? "banner banner-danger"
                      : revisionComparison.recommendation === "accept"
                        ? "banner banner-ok"
                        : "banner"
                  }
                  role="status"
                >
                  <strong>Verdict: {revisionComparison.recommendation.toUpperCase()}</strong> —{" "}
                  {revisionComparison.rationale}
                </div>
                <div className="metric-grid" style={{ marginTop: "0.65rem" }}>
                  <div className="metric-tile">
                    <div className="metric-k">Alignment</div>
                    <div className="metric-v">
                      {revisionComparison.beforeAudit.alignmentIndex ?? "—"} →{" "}
                      {revisionComparison.afterAudit.alignmentIndex ?? "—"}
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div className="metric-k">Facts Kept</div>
                    <div className="metric-v">
                      {revisionComparison.afterQuality?.preservedFactsCount ?? 0}/
                      {revisionComparison.afterQuality?.totalFactsCount ?? 0}
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.3rem", marginTop: "0.65rem", fontSize: "0.8rem" }}>
                  {refinementPlan.qualityGate.humanChecklist.map((hc) => (
                    <label key={hc.id} style={{ display: "flex", gap: "0.4rem", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={Boolean(humanChecks[hc.id])}
                        onChange={(e) =>
                          setHumanChecks((prev) => ({ ...prev, [hc.id]: e.target.checked }))
                        }
                      />
                      <span>
                        <strong>{hc.criterion}:</strong> {hc.prompt}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.75rem", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={revisionComparison.recommendation === "reject-substance-loss" || !revisedText.trim()}
                onClick={() => {
                  onChangeDraft(revisedText);
                  onNotify("Accepted revised draft.");
                }}
              >
                Accept Revision
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void copyText(refinementPlan.markdown, "Surgical Revision Instructions")}
              >
                Copy Rewrite Instructions
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============ DIFF, FEEDBACK & VOICE SPEC ============ */}
      {section === "export" && (
        <div className="two-col">
          <div className="panel-card">
            <h3 className="subsection-title">Edit Diff &amp; Source-Safe Feedback</h3>
            <p className="muted" style={{ fontSize: "0.82rem", marginTop: 0 }}>
              Sentence similarity: <strong className="mono">{editDiff.sentenceSimilarityPct}%</strong> ·{" "}
              {editDiff.changedBlocks} changed block(s) · Feedback pairs:{" "}
              <strong className="mono">
                {feedbackProfile?.sampleCount ?? 0}/{feedbackProfile?.minSamplesToApply ?? 3}
              </strong>
            </p>
            <label style={{ display: "flex", gap: "0.45rem", fontSize: "0.82rem", marginBottom: "0.6rem" }}>
              <input
                type="checkbox"
                checked={confirmStyleOnly}
                onChange={(e) => setConfirmStyleOnly(e.target.checked)}
              />
              Confirm edit reflects a stylistic preference (not a factual correction)
            </label>
            <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  const res = updateFeedbackProfile(feedbackProfile, editDiff, {
                    confirmStyleOnly,
                  });
                  setFeedbackProfile(res.profile);
                  onNotify(res.reason);
                }}
              >
                Record Style Delta
              </button>
              {feedbackProfile && (
                <label style={{ display: "inline-flex", gap: "0.35rem", alignItems: "center", fontSize: "0.8rem" }}>
                  <input
                    type="checkbox"
                    checked={applyFeedbackInAudit}
                    onChange={(e) => setApplyFeedbackInAudit(e.target.checked)}
                  />
                  Apply feedback in audit
                </label>
              )}
            </div>
            <div style={{ maxHeight: "280px", overflowY: "auto" }}>
              {editDiff.blocks.map((b, idx) => (
                <div key={idx} className={`diff-row diff-${b.action}`}>
                  <div className="mono" style={{ fontSize: "0.7rem", opacity: 0.75 }}>
                    {b.action.toUpperCase()}
                  </div>
                  {b.action !== "equal" && b.beforeSentences.length > 0 && (
                    <div className="diff-del">− {b.beforeSentences.join(" ")}</div>
                  )}
                  {b.action !== "equal" && b.afterSentences.length > 0 && (
                    <div className="diff-add">+ {b.afterSentences.join(" ")}</div>
                  )}
                  {b.action === "equal" && <div>{b.beforeSentences.join(" ")}</div>}
                </div>
              ))}
            </div>
          </div>

          <div className="panel-card">
            <div className="panel-header">
              <h3 className="subsection-title" style={{ marginBottom: 0 }}>
                Voice Specification Export
              </h3>
              <span className="badge badge-ok">
                {voiceSpec.sourceSafe ? "Source-Safe" : "Opt-In Excerpts"}
              </span>
            </div>
            <label style={{ display: "inline-flex", gap: "0.4rem", alignItems: "center", fontSize: "0.8rem", marginBottom: "0.55rem" }}>
              <input
                type="checkbox"
                checked={includeExamplesInExport}
                onChange={(e) => setIncludeExamplesInExport(e.target.checked)}
              />
              Include explicitly approved raw excerpts ({approvedExemplarIds.length})
            </label>
            <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap", marginBottom: "0.65rem" }}>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void copyText(voiceSpec.markdown, "Voice Spec (.md)")}
              >
                Copy Voice Spec
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  downloadTextFile("prosegrain-voice-spec.md", voiceSpec.markdown, "text/markdown");
                  onNotify("Downloaded prosegrain-voice-spec.md.");
                }}
              >
                Download .md
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  downloadTextFile(
                    "prosegrain-voice-spec.json",
                    JSON.stringify(voiceSpec.json, null, 2) + "\n",
                    "application/json"
                  );
                  onNotify("Downloaded prosegrain-voice-spec.json.");
                }}
              >
                Download .json
              </button>
            </div>
            <label className="sr-only" htmlFor="analysis-voicespec">
              Voice Specification Markdown
            </label>
            <textarea
              id="analysis-voicespec"
              className="code-area"
              rows={13}
              readOnly
              value={voiceSpec.markdown}
            />
          </div>
        </div>
      )}
    </section>
  );
}
