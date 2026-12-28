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
import { buildFindings, buildVerdict } from "../lib/findings";
import { FindingChart, FindingMath } from "./Charts";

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

export interface AnalysisViewProps {
  documents: DocumentInput[];
  profile: VoiceProfile;
  draftText: string;
  revisedText: string;
  brief: TaskBrief;
  isDemoMode: boolean;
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
  const [selectedSentenceIdx, setSelectedSentenceIdx] = useState<number | null>(null);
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

  const audit = useMemo(
    () => auditDraft(draftText, profile, { feedbackProfile: applyFeedbackInAudit ? feedbackProfile : null }),
    [draftText, profile, feedbackProfile, applyFeedbackInAudit]
  );
  const verdict = useMemo(() => buildVerdict(profile, audit), [profile, audit]);
  const findings = useMemo(() => buildFindings(profile, audit), [profile, audit]);

  const selectedSentence = selectedSentenceIdx === null ? null : (audit.sentences[selectedSentenceIdx] ?? null);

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
    <main className="report" aria-label="Analysis">
      <header className="report-head">
        <p className="report-basis">
          {isDemoMode ? "Example. " : ""}
          {profile.documentCount} {profile.documentCount === 1 ? "sample" : "samples"}, {profile.totalWords.toLocaleString("en")} words of yours
          {audit.wordCount > 0 ? ` against a draft of ${audit.wordCount.toLocaleString("en")}` : ""}
        </p>
        <h1>{verdict}</h1>
      </header>

      {findings.map((f) => (
        <section key={f.kind} className="finding" data-finding={f.kind}>
          <div className="finding-text">
            <h2>{f.title}</h2>
            <p>{f.measures}</p>
            <p className="sure">{f.sure}</p>
          </div>
          <div className="finding-figure">
            {f.missing ? <p className="missing">Unavailable. {f.missing}</p> : <FindingChart kind={f.kind} profile={profile} audit={audit} />}
          </div>
          {(!f.missing || f.kind !== "phrases") && !(f.kind === "phrases" && audit.clicheFlags.length === 0) && (
            <details className="math">
              <summary>Show the math</summary>
              <div className="table-wrap">
                <FindingMath kind={f.kind} profile={profile} audit={audit} />
              </div>
            </details>
          )}
        </section>
      ))}

      {audit.sentences.length > 0 && profile.documentCount > 0 && (
        <section className="marked">
          <h2>Where it drifts</h2>
          <p>The heavier the line under a sentence, the further it sits from your habits. Pick one to see why.</p>
          <div className="marked-draft">
            {audit.sentences.map((s, i) => (
              <React.Fragment key={`${s.index}-${s.start}`}>
                {i > 0 && s.paragraphIndex !== audit.sentences[i - 1]!.paragraphIndex && <span className="para" />}
                <button
                  type="button"
                  className={`sentence sev-${s.severity}`}
                  aria-pressed={s.index === selectedSentenceIdx}
                  onClick={() => setSelectedSentenceIdx(s.index === selectedSentenceIdx ? null : s.index)}
                >
                  {s.text}
                  <span className="sr-only"> ({s.severity === "aligned" ? "close to your habits" : `${s.severity} drift`})</span>
                </button>{" "}
                {s.index === selectedSentenceIdx && (
                  <span className="margin-note" role="note">
                    {s.reasons.join(" ")}
                  </span>
                )}
              </React.Fragment>
            ))}
          </div>
          {selectedSentence && structuralMatches[0] && (
            <p className="closest">
              Closest paragraph of yours: {structuralMatches[0].docTitle}, paragraph {structuralMatches[0].paragraphIndex + 1}. {structuralMatches[0].reasons[0]}
            </p>
          )}
        </section>
      )}

      <section className="workbench" aria-label="More tools">
        {profile.documentCount > 0 && (
          <details>
            <summary>Method and overall numbers</summary>
            <div className="table-wrap">
              <table className="data-table">
                <tbody>
                  <tr><td>Alignment Index</td><td data-testid="alignment-index">{audit.alignmentIndex ?? "n/a"}</td><td>{audit.alignmentStatus}. {audit.alignmentDisclaimer}</td></tr>
                  <tr><td>Raw composite distance</td><td>{audit.rawCompositeDistance ?? "n/a"}</td><td>{audit.supportedFamilies} of {audit.totalFamilies} feature families had enough text. {profile.calibration.basis}</td></tr>
                  <tr><td>Cadence W₁, JS distance</td><td>{audit.cadenceW1 ?? "n/a"}, {audit.cadenceJsDistance ?? "n/a"}</td><td>How much sentence lengths must move, in words, to match yours.</td></tr>
                  <tr><td>Burrows’ Δ, Cosine Δ</td><td>{audit.burrowsDelta ?? "n/a"}, {audit.cosineDelta ?? "n/a"}</td><td>{audit.deltaAdaptationNote}</td></tr>
                  <tr><td>Vocabulary range (MTLD)</td><td>{audit.draftMtld.value ?? "n/a"} against {profile.lexical.value ?? "n/a"}</td><td>{audit.draftMtld.reason ?? "Bidirectional, threshold 0.72."}</td></tr>
                  <tr><td>Burstiness</td><td>{audit.draftCadence.burstiness} against {profile.cadence.burstiness}</td><td>How uneven sentence lengths are.</td></tr>
                </tbody>
              </table>
            </div>
            <p>{profile.confidenceNote}</p>
          </details>
        )}

        <details>
          <summary>Your samples, and what they have in common</summary>
          {profile.forensic.recurrentPatterns.length > 0 && (
            <>
              <h3>In every sample</h3>
              <ul>
                {profile.forensic.recurrentPatterns.slice(0, 6).map((p) => <li key={p.id}><strong>{p.label}.</strong> {p.explanation}</li>)}
              </ul>
            </>
          )}
          {profile.forensic.singleDocumentHabits.length > 0 && (
            <>
              <h3>In only one</h3>
              <ul>
                {profile.forensic.singleDocumentHabits.slice(0, 6).map((p) => <li key={p.id}><strong>{p.label}.</strong> {p.explanation}</li>)}
              </ul>
            </>
          )}
          {profile.documentCount > 0 && <p>{profile.forensic.registerCeilingNote}</p>}
          {profile.forensic.lodoSensitivity.checks.length > 0 && (
            <>
              <h3>Leaving one sample out</h3>
              <p>{profile.forensic.lodoSensitivity.summary}</p>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Left out</th><th>Cadence W₁</th><th>JS distance</th><th>Burrows’ Δ</th><th>Punctuation |z|</th></tr></thead>
                  <tbody>
                    {profile.forensic.lodoSensitivity.checks.map((c) => (
                      <tr key={c.heldOutDocId}><td>{c.heldOutTitle}</td><td>{c.cadenceW1}</td><td>{c.jsDistance}</td><td>{c.burrowsDelta ?? "n/a"}</td><td>{c.punctuationMeanAbsZ ?? "n/a"}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {documents.map((doc, idx) => (
            <div key={doc.id} className="field-group">
              <div className="section-bar">
                <label className="field-label" htmlFor={`analysis-doc-${idx}`}>{doc.title}</label>
                <button type="button" className="btn-inline" aria-label={`Remove ${doc.title}`} onClick={() => onRemoveDocument(doc.id)}>Remove</button>
              </div>
              <textarea
                id={`analysis-doc-${idx}`}
                className="field-textarea"
                rows={5}
                value={doc.text}
                onChange={(e) => onUpdateDocumentText(doc.id, e.target.value)}
              />
            </div>
          ))}
          <div className="row">
            {documents.length > 0 && <button type="button" className="btn btn-sm" onClick={onRebuildProfile}>Recompute profile</button>}
            {DEMO_PRESETS.map((p) => (
              <button key={p.id} type="button" className="btn btn-sm" onClick={() => onLoadDemo(p)}>
                Load the {p.id === "synthetic-systems-2doc" ? "technical" : "Austen"} example
              </button>
            ))}
          </div>
        </details>

        <details data-tool="revision">
          <summary>Check a revision against the facts</summary>
          <p>A revision that drops a required fact is rejected, however much it sounds like you.</p>
          <div className="field-group">
            <label className="field-label" htmlFor="analysis-revised">Revised draft</label>
            <textarea id="analysis-revised" className="field-textarea" rows={7} value={revisedText} onChange={(e) => onChangeRevised(e.target.value)} />
          </div>
          {isDemoMode && (
            <div className="row">
              <button type="button" className="btn btn-sm" onClick={() => onChangeRevised(SYNTHETIC_TWO_DOC_DEMO.faithfulDraft)}>Try a faithful revision</button>
              <button type="button" className="btn btn-sm" onClick={() => onChangeRevised(SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate)}>Try one that drops facts</button>
            </div>
          )}
          {revisedText.trim() !== "" && (
            <div className={`banner ${revisionComparison.recommendation === "reject-substance-loss" ? "banner-danger" : revisionComparison.recommendation === "accept" ? "" : "banner-warn"}`} role="status">
              <strong>{revisionComparison.recommendation === "accept" ? "Accept." : revisionComparison.recommendation === "reject-substance-loss" ? "Reject: facts are missing." : "Look closer."}</strong>{" "}
              {revisionComparison.rationale} Facts kept: {revisionComparison.afterQuality?.preservedFactsCount ?? 0} of {revisionComparison.afterQuality?.totalFactsCount ?? 0}.
            </div>
          )}
          <h3>For you to judge</h3>
          <div className="checks">
                  {refinementPlan.qualityGate.humanChecklist.map((hc) => (
                    <label key={hc.id} className="check">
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
          <div className="row">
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
          <h3>What the piece is for</h3>
          <div className="field-group">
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

              <h3>Facts that must survive</h3>
              <ul>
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
        </details>

        <details>
          <summary>What changed between draft and revision</summary>
          <p>{editDiff.sentenceSimilarityPct}% of sentences are alike, with {editDiff.changedBlocks} changed {editDiff.changedBlocks === 1 ? "passage" : "passages"}.</p>
          <div className="diff">
            {editDiff.blocks.map((b, idx) =>
              b.action === "equal" ? (
                <p key={idx}>{b.beforeSentences.join(" ")}</p>
              ) : (
                <p key={idx}>
                  {b.beforeSentences.length > 0 && <del>{b.beforeSentences.join(" ")}</del>}{" "}
                  {b.afterSentences.length > 0 && <ins>{b.afterSentences.join(" ")}</ins>}
                </p>
              )
            )}
          </div>
          <label className="check">
            <input type="checkbox" checked={confirmStyleOnly} onChange={(e) => setConfirmStyleOnly(e.target.checked)} />
            <span>These edits are about style, not corrections of fact</span>
          </label>
          <p>Remembered so far: {feedbackProfile?.sampleCount ?? 0}. They count from {feedbackProfile?.minSamplesToApply ?? 3}.</p>
          <div className="row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const res = updateFeedbackProfile(feedbackProfile, editDiff, {
                    confirmStyleOnly,
                  });
                  setFeedbackProfile(res.profile);
                  onNotify(res.reason);
                }}
              >
                Remember this edit
              </button>
              {feedbackProfile && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={applyFeedbackInAudit}
                    onChange={(e) => setApplyFeedbackInAudit(e.target.checked)}
                  />
                  Use remembered edits in this report
                </label>
              )}
          </div>
        </details>

        <details data-tool="export">
          <summary>Take your voice elsewhere</summary>
          <input
            ref={profileImportRef}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            aria-label="Import saved profile JSON"
            onChange={handleImportProfileFile}
          />
          <h3>Profile</h3>
          <p>The exported file holds measurements only, never your text.</p>
          <div className="row">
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
          <h3>Voice spec</h3>
          <label className="check">
            <input type="checkbox" checked={includeExamplesInExport} onChange={(e) => setIncludeExamplesInExport(e.target.checked)} />
            <span>Include the excerpts I approved ({approvedExemplarIds.length})</span>
          </label>
          <div className="row">
              <button
                type="button"
                className="btn btn-sm"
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
          <label className="sr-only" htmlFor="analysis-voicespec">Voice spec</label>
          <textarea id="analysis-voicespec" className="code-area" rows={9} readOnly value={voiceSpec.markdown} />
          <h3>Writing blueprint for this task</h3>
          <div className="row">
                  <button
                    type="button"
                    className="btn btn-sm"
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
          <label className="sr-only" htmlFor="analysis-blueprint">Blueprint</label>
          <textarea id="analysis-blueprint" className="code-area" rows={9} readOnly value={blueprint.markdown} />
        </details>
      </section>
    </main>
  );
}
