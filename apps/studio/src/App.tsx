import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  DEMO_PRESETS,
  PROSEGRAIN_VERSION,
  SYNTHETIC_TWO_DOC_DEMO,
  auditDraft,
  buildBlueprint,
  buildProfile,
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
import {
  EXTRACTION_LIMITS,
  extractDocumentFromBytes,
  type RejectedDocument,
} from "@prosegrain/core/extract";
import { LOCAL_PDF_WORKER_SRC } from "./pdfWorker";
import { CadenceOverlayChart, FeatureZChart } from "./components/Charts";

type TabId = "intake" | "audit" | "workflow" | "export";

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

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("intake");
  const [toast, setToast] = useState<string | null>(null);

  // Corpus intake state (in-memory only; never auto-saved or sent off-device)
  const [documents, setDocuments] = useState<DocumentInput[]>(SYNTHETIC_TWO_DOC_DEMO.documents);
  const [rejectedFiles, setRejectedFiles] = useState<RejectedDocument[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteBody, setPasteBody] = useState("");
  const [showPasteBox, setShowPasteBox] = useState(false);

  // Active profile & approved exemplar IDs
  const [profile, setProfile] = useState<VoiceProfile>(() =>
    buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, {
      label: "Two-Doc Technical Voice (Synthetic Demo)",
      includeText: true,
    })
  );
  const [approvedExemplarIds, setApprovedExemplarIds] = useState<string[]>([]);
  const [includeExamplesInExport, setIncludeExamplesInExport] = useState(false);

  // Audit & Heatmap state (debounced draft input for responsive latency)
  const [draftInput, setDraftInput] = useState<string>(SYNTHETIC_TWO_DOC_DEMO.driftedDraft);
  const [debouncedDraft, setDebouncedDraft] = useState<string>(SYNTHETIC_TWO_DOC_DEMO.driftedDraft);
  const [selectedSentenceIdx, setSelectedSentenceIdx] = useState<number>(0);

  // Blueprint & Rewrite Loop state
  const [brief, setBrief] = useState<TaskBrief>(SYNTHETIC_TWO_DOC_DEMO.brief);
  const [revisedDraft, setRevisedDraft] = useState<string>(SYNTHETIC_TWO_DOC_DEMO.faithfulDraft);
  const [humanChecks, setHumanChecks] = useState<Record<string, boolean>>({});
  const [newFactLabel, setNewFactLabel] = useState("");
  const [newFactTokens, setNewFactTokens] = useState("");
  const [newFactCat, setNewFactCat] = useState<FactRequirement["category"]>("accomplishment");

  // Diff & Feedback learning state
  const [feedbackProfile, setFeedbackProfile] = useState<FeedbackProfile | null>(null);
  const [applyFeedbackInAudit, setApplyFeedbackInAudit] = useState(true);
  const [confirmStyleOnly, setConfirmStyleOnly] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const profileImportRef = useRef<HTMLInputElement | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  // Debounce draft edits slightly while keeping latency measurable
  useEffect(() => {
    const t = setTimeout(() => setDebouncedDraft(draftInput), 140);
    return () => clearTimeout(t);
  }, [draftInput]);

  // Computed Audit report + measured runtime latency
  const { audit, auditLatencyMs } = useMemo(() => {
    const t0 = performance.now();
    const res = auditDraft(debouncedDraft, profile, {
      feedbackProfile: applyFeedbackInAudit ? feedbackProfile : null,
    });
    const elapsed = Math.max(0.1, Math.round((performance.now() - t0) * 10) / 10);
    return { audit: res, auditLatencyMs: elapsed };
  }, [debouncedDraft, profile, feedbackProfile, applyFeedbackInAudit]);

  // Keep selected sentence within bounds
  const safeSelectedIdx =
    audit.sentences.length > 0
      ? Math.min(selectedSentenceIdx, audit.sentences.length - 1)
      : 0;
  const selectedSentence = audit.sentences[safeSelectedIdx] ?? null;

  // Paragraph structural matches for the selected sentence's paragraph (or whole draft)
  const structuralMatches = useMemo(() => {
    if (!debouncedDraft.trim()) return [];
    let querySlice = debouncedDraft;
    if (selectedSentence) {
      const sameParaSents = audit.sentences.filter(
        (s) => s.paragraphIndex === selectedSentence.paragraphIndex
      );
      if (sameParaSents.length > 0) {
        querySlice = sameParaSents.map((s) => s.text).join(" ");
      }
    }
    return matchParagraphs(querySlice, profile, { topK: 3 });
  }, [debouncedDraft, selectedSentence, audit.sentences, profile]);

  const blueprint = useMemo(
    () =>
      buildBlueprint(profile, brief, {
        includeApprovedExamples: includeExamplesInExport,
        approvedExemplarIds,
      }),
    [profile, brief, includeExamplesInExport, approvedExemplarIds]
  );

  const refinementPlan = useMemo(
    () => buildRefinementPlan(debouncedDraft, profile, brief),
    [debouncedDraft, profile, brief]
  );

  const revisionComparison = useMemo(
    () => compareRevisions(debouncedDraft, revisedDraft, profile, brief),
    [debouncedDraft, revisedDraft, profile, brief]
  );

  const editDiff = useMemo(
    () => diffEdits(debouncedDraft, revisedDraft),
    [debouncedDraft, revisedDraft]
  );

  const voiceSpec = useMemo(
    () =>
      exportVoiceSpec(profile, {
        includeApprovedExamples: includeExamplesInExport,
        approvedExemplarIds,
        targetRegister: brief.targetRegister,
      }),
    [profile, includeExamplesInExport, approvedExemplarIds, brief.targetRegister]
  );

  // Local 4-format file extraction (.txt, .md, .docx, .pdf)
  async function handleFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    if (documents.length + files.length > EXTRACTION_LIMITS.maxFiles) {
      notify(`File cap is ${EXTRACTION_LIMITS.maxFiles} documents per session.`);
      return;
    }

    setIsExtracting(true);
    const newlyAdded: DocumentInput[] = [];
    const newlyRejected: RejectedDocument[] = [];

    try {
      for (const file of files) {
        const buffer = await file.arrayBuffer();
        const outcome = await extractDocumentFromBytes(file.name, new Uint8Array(buffer), {
          pdfWorkerSrc: LOCAL_PDF_WORKER_SRC,
        });
        if (outcome.ok) {
          newlyAdded.push({
            id: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            title: outcome.fileName,
            format: outcome.format,
            text: outcome.text,
            warnings: outcome.warnings,
          });
        } else {
          newlyRejected.push(outcome);
        }
      }
    } finally {
      setIsExtracting(false);
    }

    if (newlyRejected.length > 0) {
      setRejectedFiles((prev) => [...newlyRejected, ...prev]);
    }
    if (newlyAdded.length > 0) {
      const nextDocs = [...documents, ...newlyAdded];
      setDocuments(nextDocs);
      const nextProfile = buildProfile(nextDocs, {
        label: `${nextDocs.length}-Document Personal Profile`,
        includeText: true,
      });
      setProfile(nextProfile);
      setApprovedExemplarIds([]);
      notify(
        `Extracted ${newlyAdded.length} file(s) locally and rebuilt profile (${nextProfile.totalWords} words).`
      );
    } else if (newlyRejected.length > 0) {
      notify(`${newlyRejected.length} file(s) could not be extracted — see diagnostics below.`);
    }
  }

  function handleBuildProfile(goToAudit = false) {
    const valid = documents.filter((d) => d.text.trim().length > 0);
    if (valid.length === 0) {
      notify("Upload or paste at least one document first.");
      return;
    }
    const built = buildProfile(valid, {
      label:
        valid.length === 1
          ? valid[0]!.title
          : `${valid.length}-Document Voice Profile`,
      includeText: true,
    });
    setProfile(built);
    setApprovedExemplarIds([]);
    notify(
      `Built ${built.confidenceTier} profile from ${built.documentCount} document(s) (${built.totalSentences} sentences).`
    );
    if (goToAudit) setActiveTab("audit");
  }

  function handleAddPastedDocument() {
    if (!pasteBody.trim()) {
      notify("Paste some writing before adding a document.");
      return;
    }
    const nextDoc: DocumentInput = {
      id: `paste-${Date.now()}`,
      title: pasteTitle.trim() || `Pasted Sample ${documents.length + 1}`,
      format: "paste",
      text: pasteBody.trim(),
    };
    const nextDocs = [...documents, nextDoc];
    setDocuments(nextDocs);
    setPasteTitle("");
    setPasteBody("");
    setShowPasteBox(false);
    setProfile(
      buildProfile(nextDocs, {
        label: `${nextDocs.length}-Document Personal Profile`,
        includeText: true,
      })
    );
    notify(`Added "${nextDoc.title}" and updated voice profile.`);
  }

  function loadDemoPreset(preset: DemoPreset) {
    setDocuments(preset.documents);
    setRejectedFiles([]);
    const built = buildProfile(preset.documents, {
      label: preset.name,
      includeText: true,
    });
    setProfile(built);
    setApprovedExemplarIds([]);
    setBrief(preset.brief);
    setDraftInput(preset.driftedDraft);
    setDebouncedDraft(preset.driftedDraft);
    setRevisedDraft(preset.faithfulDraft);
    setSelectedSentenceIdx(0);
    setHumanChecks({});
    notify(`Loaded demo: ${preset.name}`);
  }

  function handleStartFresh() {
    setDocuments([]);
    setRejectedFiles([]);
    setProfile(buildProfile([], { label: "Empty Workspace", includeText: true }));
    setApprovedExemplarIds([]);
    setDraftInput("");
    setDebouncedDraft("");
    setRevisedDraft("");
    setFeedbackProfile(null);
    setShowPasteBox(true);
    setActiveTab("intake");
    notify("Cleared workspace in memory. Drop your own files or paste text to begin.");
  }

  async function handleImportProfileJson(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const checked = validateProfile(parsed);
      if (!checked.ok) {
        notify(`Invalid profile JSON: ${checked.error}`);
        return;
      }
      setProfile(checked.profile);
      setApprovedExemplarIds([]);
      notify(`Imported validated profile "${checked.profile.label}" (${checked.profile.documentCount} docs).`);
    } catch {
      notify("Could not parse profile JSON file.");
    } finally {
      e.target.value = "";
    }
  }

  async function copyToClipboard(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify(`Copied ${label} to clipboard.`);
    } catch {
      notify(`Clipboard unavailable — use Download for ${label}.`);
    }
  }

  function toggleExemplarApproval(id: string) {
    setApprovedExemplarIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  function handleRecordFeedback() {
    const res = updateFeedbackProfile(feedbackProfile, editDiff, {
      confirmStyleOnly,
    });
    setFeedbackProfile(res.profile);
    notify(res.reason);
  }

  function handleAddFact() {
    if (!newFactLabel.trim() || !newFactTokens.trim()) {
      notify("Enter both a fact description and comma-separated verifiable tokens.");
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
    setBrief((prev) => ({
      ...prev,
      requiredFacts: [...prev.requiredFacts, nextFact],
    }));
    setNewFactLabel("");
    setNewFactTokens("");
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <h1 className="brand-title">Prosegrain</h1>
          <span className="brand-sub">Local Stylometry &amp; Voice Alignment Workbench · v{PROSEGRAIN_VERSION}</span>
          <span className="privacy-pill" title="All parsing and scoring runs strictly in browser memory with zero remote requests">
            100% Local · $0 API · 0 Uploads
          </span>
        </div>

        <div className="topbar-actions">
          <span className="badge badge-neutral" aria-label="Active profile summary">
            {profile.documentCount} doc(s) · {profile.totalSentences} sents · {profile.confidenceTier}
          </span>
          <input
            ref={profileImportRef}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            aria-label="Import saved profile JSON"
            onChange={handleImportProfileJson}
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
              notify("Downloaded source-safe profile JSON (zero raw text, zero paths).");
            }}
          >
            Export Safe Profile
          </button>
          <button type="button" className="btn btn-sm" onClick={handleStartFresh}>
            Clear / Start Own
          </button>
        </div>
      </header>

      <nav className="nav-tabs" role="tablist" aria-label="Workbench stages">
        {[
          { id: "intake", label: "1. Corpus & Forensic Profile" },
          { id: "audit", label: "2. Draft Audit & Heatmap" },
          { id: "workflow", label: "3. Blueprint & Rewrite Loop" },
          { id: "export", label: "4. Diff, Feedback & Spec Export" },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={activeTab === t.id}
            className="nav-tab"
            onClick={() => setActiveTab(t.id as TabId)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <main className="main-container">
        {/* ================= TAB 1: INTAKE & FORENSIC PROFILE ================= */}
        {activeTab === "intake" && (
          <section aria-labelledby="tab-intake">
            <div className="intake-hero">
              <div
                className={`dropzone ${isDragging ? "dragging" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  void handleFilesSelected(e.dataTransfer.files);
                }}
              >
                <h2 className="dropzone-heading">Drop your writing</h2>
                <p className="muted" style={{ margin: "0 auto", maxWidth: "46ch" }}>
                  Upload two or more essays, papers, or notes—extracted strictly in your browser with
                  zero server upload. Even two documents build an actionable forensic profile.
                </p>
                <div className="format-chips" aria-label="Supported file formats">
                  <span className="chip">.txt</span>
                  <span className="chip">.md</span>
                  <span className="chip">.docx</span>
                  <span className="chip">.pdf (text)</span>
                  <span className="chip">Paste</span>
                </div>

                <input
                  ref={fileInputRef}
                  id="corpus-file-input"
                  type="file"
                  multiple
                  accept=".txt,.md,.markdown,.docx,.pdf"
                  className="sr-only"
                  onChange={(e) => {
                    void handleFilesSelected(e.target.files);
                    e.target.value = "";
                  }}
                />

                <div className="dropzone-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={isExtracting}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {isExtracting ? "Extracting locally…" : "Choose files (.txt, .md, .docx, .pdf)"}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setShowPasteBox((v) => !v)}
                  >
                    {showPasteBox ? "Hide paste box" : "Paste text instead"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={documents.length === 0}
                    onClick={() => handleBuildProfile(true)}
                  >
                    Build my voice profile
                  </button>
                </div>
              </div>

              <div className="card" style={{ marginBottom: 0 }}>
                <h3 className="subsection-title">Instant Public Demo Presets</h3>
                <p className="muted" style={{ marginTop: 0 }}>
                  Explore immediately with clean public-domain or freshly authored synthetic corpora,
                  or clear and upload your own writing.
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.55rem" }}>
                  {DEMO_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="btn"
                      style={{ justifyContent: "space-between", textAlign: "left" }}
                      onClick={() => loadDemoPreset(preset)}
                    >
                      <span>{preset.name}</span>
                      <span className="mono" style={{ fontSize: "0.75rem", color: "var(--accent)" }}>
                        Load
                      </span>
                    </button>
                  ))}
                </div>
                <p className="muted" style={{ fontSize: "0.76rem", marginBottom: 0, marginTop: "0.75rem" }}>
                  Caps: up to {EXTRACTION_LIMITS.maxFiles} files, {EXTRACTION_LIMITS.maxFileBytes / (1024 * 1024)} MB/file,{" "}
                  {EXTRACTION_LIMITS.maxPdfPages} PDF pages. Scanned/encrypted PDFs show paste guidance.
                </p>
              </div>
            </div>

            {showPasteBox && (
              <div className="card card-white">
                <h3 className="section-title" style={{ marginBottom: "0.6rem" }}>
                  Paste a Reference Document
                </h3>
                <div className="field-row">
                  <label className="field-label" htmlFor="paste-title">
                    Document title
                  </label>
                  <input
                    id="paste-title"
                    type="text"
                    placeholder="e.g., Extended Essay — Draft 2"
                    value={pasteTitle}
                    onChange={(e) => setPasteTitle(e.target.value)}
                  />
                </div>
                <div className="field-row">
                  <label className="field-label" htmlFor="paste-body">
                    Prose text
                  </label>
                  <textarea
                    id="paste-body"
                    className="prose-editor"
                    placeholder="Paste your own essay, report, or article here..."
                    value={pasteBody}
                    onChange={(e) => setPasteBody(e.target.value)}
                  />
                </div>
                <button type="button" className="btn btn-primary" onClick={handleAddPastedDocument}>
                  Add pasted document to corpus
                </button>
              </div>
            )}

            {rejectedFiles.length > 0 && (
              <div className="notice notice-danger" role="alert">
                <strong>Rejected file(s) ({rejectedFiles.length}):</strong>
                <ul style={{ margin: "0.35rem 0 0 1.2rem", padding: 0 }}>
                  {rejectedFiles.map((r, i) => (
                    <li key={`${r.fileName}-${i}`}>
                      <strong>{r.fileName}</strong>: {r.error} <em>{r.guidance}</em>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Editable Extracted Text Preview per Document */}
            <div className="card">
              <div className="card-header">
                <div>
                  <h3 className="section-title">
                    Extracted Corpus Review ({documents.length} document{documents.length === 1 ? "" : "s"})
                  </h3>
                  <div className="muted">
                    Review or edit extracted text before rebuilding your fingerprint. Document boundaries are strictly preserved.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={documents.length === 0}
                  onClick={() => handleBuildProfile(false)}
                >
                  Recompute profile from edited text
                </button>
              </div>

              {documents.length === 0 ? (
                <p className="muted">No documents loaded yet. Drop `.txt`, `.md`, `.docx`, or `.pdf` files above, paste prose, or load a demo preset.</p>
              ) : (
                <div className="two-col">
                  {documents.map((doc, idx) => {
                    const summary = profile.documents.find((d) => d.id === doc.id);
                    return (
                      <div key={doc.id} className="card card-white" style={{ marginBottom: 0 }}>
                        <div className="card-header" style={{ marginBottom: "0.45rem" }}>
                          <div>
                            <strong>{doc.title}</strong>{" "}
                            <span className="chip">{doc.format ?? "paste"}</span>{" "}
                            {summary && (
                              <span className="badge badge-neutral">
                                {summary.wordCount}w · {summary.sentenceCount} sents · {summary.registerBand}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="btn btn-sm"
                            aria-label={`Remove ${doc.title}`}
                            onClick={() => {
                              const next = documents.filter((d) => d.id !== doc.id);
                              setDocuments(next);
                              setProfile(buildProfile(next, { includeText: true }));
                            }}
                          >
                            Remove
                          </button>
                        </div>
                        {summary && summary.warnings.length > 0 && (
                          <div className="notice notice-warn" style={{ padding: "0.4rem 0.6rem", fontSize: "0.8rem" }}>
                            {summary.warnings.join(" ")}
                          </div>
                        )}
                        <label className="sr-only" htmlFor={`doc-preview-${idx}`}>
                          Editable text for {doc.title}
                        </label>
                        <textarea
                          id={`doc-preview-${idx}`}
                          className="prose-editor"
                          style={{ minHeight: "120px", fontSize: "0.88rem" }}
                          value={doc.text}
                          onChange={(e) => {
                            const updated = documents.map((d) =>
                              d.id === doc.id ? { ...d, text: e.target.value } : d
                            );
                            setDocuments(updated);
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Two-Document Forensic Profile Breakdown */}
            {profile.documentCount > 0 && (
              <div className="card">
                <div className="card-header">
                  <div>
                    <h3 className="section-title">Forensic Voice Fingerprint — {profile.label}</h3>
                    <div className="muted">{profile.confidenceNote}</div>
                  </div>
                  <span
                    className={
                      profile.forensic.crossGenreStability === "consistent-within-sample"
                        ? "badge badge-ok"
                        : "badge badge-warn"
                    }
                  >
                    {profile.forensic.mode} · {profile.forensic.crossGenreStability}
                  </span>
                </div>

                <div className="metric-strip">
                  <div className="metric-box">
                    <div className="metric-label">Sentence Median</div>
                    <div className="metric-value">{profile.cadence.median}w</div>
                    <div className="metric-sub">IQR {profile.cadence.q25}–{profile.cadence.q75}w</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Burstiness (B)</div>
                    <div className="metric-value">{profile.cadence.burstiness}</div>
                    <div className="metric-sub">CV {profile.cadence.cv} · adj Δ {profile.cadence.meanAdjDiff}w</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">MTLD (0.72)</div>
                    <div className="metric-value">
                      {profile.lexical.status === "available" ? profile.lexical.value : "n/a"}
                    </div>
                    <div className="metric-sub">
                      {profile.lexical.status === "available"
                        ? `fwd ${profile.lexical.forward} / rev ${profile.lexical.backward}`
                        : profile.lexical.reason}
                    </div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Punctuation / 1k</div>
                    <div className="metric-value">{profile.punctuationPer1k.commas} ,</div>
                    <div className="metric-sub">
                      {profile.punctuationPer1k.emDashes} — · {profile.punctuationPer1k.semicolons} ; ·{" "}
                      {profile.punctuationPer1k.colons} :
                    </div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Clause Rhythm*</div>
                    <div className="metric-value">{profile.forensic.clauseRhythm.meanClausesPerSentence}/sent</div>
                    <div className="metric-sub">
                      {Math.round(profile.forensic.clauseRhythm.punctBoundaryShare * 100)}% punct · heuristic
                    </div>
                  </div>
                </div>

                <div className="notice">
                  <strong>Observed Register Band (not a hard rule):</strong> {profile.forensic.registerCeilingNote}
                </div>

                {/* Leave-One-Document-Out (LODO) Sensitivity */}
                <div className="card card-white">
                  <h4 className="subsection-title">Leave-One-Document-Out (LODO) Sensitivity</h4>
                  <p className="muted" style={{ marginTop: 0 }}>
                    {profile.forensic.lodoSensitivity.summary}
                  </p>
                  {profile.forensic.lodoSensitivity.checks.length > 0 && (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Held-Out Work</th>
                            <th>Cadence W₁ (words)</th>
                            <th>JS Distance</th>
                            <th>Burrows&apos; Δ</th>
                            <th>Punct |z|</th>
                          </tr>
                        </thead>
                        <tbody className="mono">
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
                  )}
                </div>

                <div className="three-col">
                  <div className="card card-white" style={{ marginBottom: 0 }}>
                    <h4 className="subsection-title">Recurrent Habits ({profile.forensic.recurrentPatterns.length})</h4>
                    {profile.forensic.recurrentPatterns.length === 0 ? (
                      <p className="muted">Add a second document to separate recurrent patterns from single-work habits.</p>
                    ) : (
                      <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
                        {profile.forensic.recurrentPatterns.slice(0, 6).map((p) => (
                          <li key={p.id} style={{ marginBottom: "0.35rem" }}>
                            <strong>{p.label}:</strong> {p.explanation}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="card card-white" style={{ marginBottom: 0 }}>
                    <h4 className="subsection-title">Single-Document Habits ({profile.forensic.singleDocumentHabits.length})</h4>
                    {profile.forensic.singleDocumentHabits.length === 0 ? (
                      <p className="muted">No divergent single-document habits flagged.</p>
                    ) : (
                      <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
                        {profile.forensic.singleDocumentHabits.slice(0, 6).map((p) => (
                          <li key={p.id} style={{ marginBottom: "0.35rem" }}>
                            <strong>{p.label}:</strong> {p.explanation}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="card card-white" style={{ marginBottom: 0 }}>
                    <h4 className="subsection-title">Unsupported / Gated ({profile.forensic.unsupportedFeatures.length})</h4>
                    {profile.forensic.unsupportedFeatures.length === 0 ? (
                      <p className="muted">All five core feature families meet their minimum support gates.</p>
                    ) : (
                      <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
                        {profile.forensic.unsupportedFeatures.map((u, i) => (
                          <li key={i} style={{ marginBottom: "0.35rem" }}>
                            <strong>{u.feature}:</strong> {u.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                {/* Curated Structural Exemplar Bank */}
                {profile.exemplars.length > 0 && (
                  <div className="card card-white" style={{ marginTop: "0.9rem", marginBottom: 0 }}>
                    <div className="card-header">
                      <div>
                        <h4 className="subsection-title" style={{ marginBottom: 2 }}>
                          Curated Structural Exemplar Bank ({profile.exemplars.length})
                        </h4>
                        <div className="muted" style={{ fontSize: "0.8rem" }}>
                          Default exports use abstract patterns only. Opt in per snippet to quote raw prose as reference data.
                        </div>
                      </div>
                    </div>
                    <div className="two-col">
                      {profile.exemplars.map((ex) => {
                        const checked = approvedExemplarIds.includes(ex.id);
                        return (
                          <div
                            key={ex.id}
                            style={{
                              border: "1px solid var(--border)",
                              borderRadius: "var(--radius)",
                              padding: "0.7rem",
                              background: "var(--bg-card)",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", marginBottom: "0.35rem" }}>
                              <span className="badge badge-neutral">
                                {ex.role.toUpperCase()} · {ex.docTitle}
                              </span>
                              <label style={{ fontSize: "0.78rem", display: "inline-flex", alignItems: "center", gap: "0.3rem", cursor: "pointer" }}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={!ex.text}
                                  onChange={() => toggleExemplarApproval(ex.id)}
                                />
                                Opt-in quote
                              </label>
                            </div>
                            <div style={{ fontSize: "0.83rem", marginBottom: "0.3rem" }}>
                              <strong>Pattern:</strong> {ex.abstractPattern}
                            </div>
                            <div className="muted" style={{ fontSize: "0.78rem" }}>
                              {ex.whyChosen}
                            </div>
                            {ex.text && (
                              <details style={{ marginTop: "0.4rem", fontSize: "0.82rem" }}>
                                <summary style={{ cursor: "pointer", color: "var(--accent)" }}>
                                  Preview local excerpt ({ex.wordCount}w)
                                </summary>
                                <p className="prose-text" style={{ fontSize: "0.88rem", margin: "0.35rem 0 0 0" }}>
                                  {ex.text}
                                </p>
                              </details>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* ================= TAB 2: DRAFT AUDIT & HEATMAP ================= */}
        {activeTab === "audit" && (
          <section aria-labelledby="tab-audit">
            <div className="workbench-grid">
              {/* Left Column: Draft Editor, Inline Sentence Heatmap, SVG Charts */}
              <div>
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="section-title">Draft Under Audit</h2>
                      <div className="muted mono" style={{ fontSize: "0.78rem" }}>
                        {audit.wordCount} words · {audit.sentenceCount} sentences · recomputed locally in {auditLatencyMs} ms
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setDraftInput(SYNTHETIC_TWO_DOC_DEMO.driftedDraft)}
                      >
                        Drifted Draft
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setDraftInput(SYNTHETIC_TWO_DOC_DEMO.faithfulDraft)}
                      >
                        Faithful Draft
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setDraftInput(SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate)}
                      >
                        Substance-Drop Control
                      </button>
                    </div>
                  </div>
                  <label className="sr-only" htmlFor="draft-audit-editor">
                    Draft prose to audit
                  </label>
                  <textarea
                    id="draft-audit-editor"
                    className="prose-editor"
                    placeholder="Paste any draft (human or AI-assisted) to inspect sentence-by-sentence voice alignment..."
                    value={draftInput}
                    onChange={(e) => setDraftInput(e.target.value)}
                  />
                </div>

                {/* Inline Sentence-by-Sentence Heatmap */}
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h3 className="section-title">Sentence-by-Sentence Drift Heatmap</h3>
                      <div className="muted">
                        Click or Tab to any sentence to inspect its exact UTF-16 span, statistical reasons, and structural matches.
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
                      <span className="muted">Enter prose above to generate the sentence heatmap.</span>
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

              {/* Right Column: Sticky Selection Inspector */}
              <aside className="sticky-inspector" aria-label="Audit and sentence selection inspector">
                <div className="card card-white">
                  <div className="card-header" style={{ marginBottom: "0.5rem" }}>
                    <h3 className="subsection-title" style={{ marginBottom: 0 }}>
                      Voice Alignment Summary
                    </h3>
                    <span
                      className={
                        audit.alignmentStatus === "calibrated"
                          ? "badge badge-ok"
                          : audit.alignmentStatus === "provisional"
                            ? "badge badge-warn"
                            : "badge badge-neutral"
                      }
                    >
                      {audit.alignmentStatus}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "baseline", gap: "0.75rem", marginBottom: "0.5rem" }}>
                    <div className="mono" style={{ fontSize: "2.1rem", fontWeight: 700, color: "var(--accent)" }}>
                      {audit.alignmentIndex !== null ? `${audit.alignmentIndex}` : "—"}
                      <span style={{ fontSize: "0.95rem", color: "var(--ink-muted)" }}>/100</span>
                    </div>
                    <div className="mono muted" style={{ fontSize: "0.78rem" }}>
                      Raw dist: <strong>{audit.rawCompositeDistance ?? "n/a"}</strong>
                      <br />
                      Coverage: <strong>{audit.supportedFamilies}/{audit.totalFamilies}</strong> families
                    </div>
                  </div>

                  <p className="muted" style={{ fontSize: "0.76rem", marginTop: 0, marginBottom: "0.75rem" }}>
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
                          <td style={{ fontFamily: "var(--font-sans)" }}>Editorial Clichés*</td>
                          <td>
                            {audit.clicheFlags.length} flag(s) ({audit.clicheRatePer1k}/1k)
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p className="muted" style={{ fontSize: "0.73rem", marginBottom: 0, marginTop: "0.45rem" }}>
                    *Editorial clichés are concrete editorial flags, excluded from composite distance and never used as authorship claims.
                  </p>
                </div>

                {/* Selected Sentence Evidence */}
                <div className="card card-white">
                  <div className="card-header" style={{ marginBottom: "0.45rem" }}>
                    <h3 className="subsection-title" style={{ marginBottom: 0 }}>
                      Selected Sentence Inspector
                    </h3>
                    {selectedSentence && (
                      <span className={severityBadgeClass(selectedSentence.severity)}>
                        S{selectedSentence.index + 1} · {selectedSentence.severity}
                      </span>
                    )}
                  </div>

                  {!selectedSentence ? (
                    <p className="muted">Select a sentence in the heatmap to inspect its statistical diagnostics.</p>
                  ) : (
                    <>
                      <p className="prose-text" style={{ fontSize: "0.93rem", margin: "0 0 0.55rem 0", padding: "0.5rem", background: "var(--bg-card)", borderRadius: "4px", border: "1px solid var(--border)" }}>
                        {selectedSentence.text}
                      </p>
                      <div className="mono muted" style={{ fontSize: "0.76rem", marginBottom: "0.5rem" }}>
                        UTF-16 span {selectedSentence.start}..{selectedSentence.end} · {selectedSentence.wordCount}w ·
                        length z = {selectedSentence.lengthZ ?? "n/a"} · direction: {selectedSentence.direction}
                      </div>
                      <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
                        {selectedSentence.reasons.map((r, i) => (
                          <li key={i} style={{ marginBottom: "0.3rem" }}>
                            {r}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>

                {/* Closest Structural Reference Paragraphs */}
                <div className="card card-white" style={{ marginBottom: 0 }}>
                  <h3 className="subsection-title">Closest Structural Reference Paragraphs</h3>
                  <p className="muted" style={{ fontSize: "0.76rem", marginTop: 0 }}>
                    Ranked by cadence, punctuation, and function-word geometry (not topic overlap).
                  </p>
                  {structuralMatches.length === 0 ? (
                    <p className="muted">No reference paragraphs available to match.</p>
                  ) : (
                    structuralMatches.map((m) => (
                      <div
                        key={m.id}
                        style={{
                          border: "1px solid var(--border)",
                          borderRadius: "4px",
                          padding: "0.55rem",
                          marginBottom: "0.5rem",
                          background: "var(--bg-card)",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.78rem", marginBottom: "0.25rem" }}>
                          <strong>{m.docTitle}</strong>
                          <span className="mono">dist {m.distance} · {m.role}</span>
                        </div>
                        <div className="muted" style={{ fontSize: "0.77rem" }}>
                          • {m.reasons[0]}
                          <br />• {m.reasons[1]}
                        </div>
                        {m.text ? (
                          <details style={{ marginTop: "0.3rem", fontSize: "0.8rem" }}>
                            <summary style={{ cursor: "pointer", color: "var(--accent)" }}>View reference paragraph</summary>
                            <p className="prose-text" style={{ fontSize: "0.85rem", margin: "0.3rem 0 0 0" }}>
                              {m.text}
                            </p>
                          </details>
                        ) : (
                          <div className="muted" style={{ fontSize: "0.74rem", marginTop: "0.25rem" }}>
                            {m.snippetUnavailableReason}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </aside>
            </div>
          </section>
        )}

        {/* ================= TAB 3: BLUEPRINT & REWRITE LOOP ================= */}
        {activeTab === "workflow" && (
          <section aria-labelledby="tab-workflow">
            <div className="two-col">
              {/* Step 1: Structured Task Brief */}
              <div className="card">
                <div className="card-header">
                  <h2 className="section-title">1. Task Brief &amp; Required Substance</h2>
                  <select
                    aria-label="Goal type"
                    style={{ width: "auto" }}
                    value={brief.goalType}
                    onChange={(e) => setBrief({ ...brief, goalType: e.target.value as GoalType })}
                  >
                    <option value="motivation-letter">Motivation Letter</option>
                    <option value="essay">Essay</option>
                    <option value="email">Email</option>
                    <option value="report">Technical Report</option>
                    <option value="custom">Custom</option>
                  </select>
                </div>

                <div className="field-row">
                  <label className="field-label" htmlFor="brief-title">Title</label>
                  <input
                    id="brief-title"
                    type="text"
                    value={brief.title}
                    onChange={(e) => setBrief({ ...brief, title: e.target.value })}
                  />
                </div>
                <div className="field-row">
                  <label className="field-label" htmlFor="brief-task">Task &amp; Goal</label>
                  <input
                    id="brief-task"
                    type="text"
                    value={brief.task}
                    onChange={(e) => setBrief({ ...brief, task: e.target.value })}
                  />
                </div>
                <div className="two-col">
                  <div className="field-row">
                    <label className="field-label" htmlFor="brief-audience">Audience</label>
                    <input
                      id="brief-audience"
                      type="text"
                      value={brief.audience}
                      onChange={(e) => setBrief({ ...brief, audience: e.target.value })}
                    />
                  </div>
                  <div className="field-row">
                    <label className="field-label" htmlFor="brief-register">Target Register</label>
                    <input
                      id="brief-register"
                      type="text"
                      value={brief.targetRegister}
                      onChange={(e) => setBrief({ ...brief, targetRegister: e.target.value })}
                    />
                  </div>
                </div>
                <div className="two-col">
                  <div className="field-row">
                    <label className="field-label" htmlFor="brief-minw">Min Words</label>
                    <input
                      id="brief-minw"
                      type="number"
                      value={brief.targetWordRange[0]}
                      onChange={(e) =>
                        setBrief({
                          ...brief,
                          targetWordRange: [Number(e.target.value) || 100, brief.targetWordRange[1]],
                        })
                      }
                    />
                  </div>
                  <div className="field-row">
                    <label className="field-label" htmlFor="brief-maxw">Max Words</label>
                    <input
                      id="brief-maxw"
                      type="number"
                      value={brief.targetWordRange[1]}
                      onChange={(e) =>
                        setBrief({
                          ...brief,
                          targetWordRange: [brief.targetWordRange[0], Number(e.target.value) || 500],
                        })
                      }
                    />
                  </div>
                </div>

                <h3 className="subsection-title" style={{ marginTop: "0.5rem" }}>
                  Verifiable Facts &amp; Evidence ({brief.requiredFacts.length})
                </h3>
                <ul style={{ margin: "0 0 0.65rem 0", paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
                  {brief.requiredFacts.map((f) => (
                    <li key={f.id} style={{ marginBottom: "0.3rem" }}>
                      <strong>[{f.category}]</strong> {f.label}{" "}
                      <span className="mono muted">({f.mustInclude.join(", ")})</span>{" "}
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ padding: "0.08rem 0.35rem", marginLeft: "0.25rem" }}
                        onClick={() =>
                          setBrief({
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

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto auto", gap: "0.4rem" }}>
                  <input
                    type="text"
                    placeholder="Fact description"
                    aria-label="New fact description"
                    value={newFactLabel}
                    onChange={(e) => setNewFactLabel(e.target.value)}
                  />
                  <input
                    type="text"
                    placeholder="Required tokens (comma-sep)"
                    aria-label="Required verifiable tokens"
                    value={newFactTokens}
                    onChange={(e) => setNewFactTokens(e.target.value)}
                  />
                  <select
                    aria-label="Fact category"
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

              {/* Step 2: Copyable Task + Voice-Clone Blueprint */}
              <div className="card">
                <div className="card-header">
                  <h2 className="section-title">2. Task + Voice-Clone Blueprint</h2>
                  <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void copyToClipboard(blueprint.markdown, "Task + Voice-Clone Blueprint")}
                    >
                      Copy Blueprint
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        downloadTextFile("prosegrain-blueprint.md", blueprint.markdown, "text/markdown");
                        notify("Downloaded prosegrain-blueprint.md.");
                      }}
                    >
                      Download .md
                    </button>
                  </div>
                </div>

                <label style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", fontSize: "0.82rem", marginBottom: "0.55rem", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={includeExamplesInExport}
                    onChange={(e) => setIncludeExamplesInExport(e.target.checked)}
                  />
                  Include {approvedExemplarIds.length} explicitly opted-in raw structural excerpt(s) (default: abstract patterns only)
                </label>

                {blueprint.openFactQuestions.length > 0 && (
                  <div className="notice notice-warn">
                    <strong>Open Fact Questions (never invented from style samples):</strong>
                    <ul style={{ margin: "0.3rem 0 0 1.1rem", padding: 0 }}>
                      {blueprint.openFactQuestions.map((q, i) => (
                        <li key={i}>{q}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <label className="sr-only" htmlFor="blueprint-preview">
                  Generated Task + Voice-Clone Blueprint Markdown
                </label>
                <textarea
                  id="blueprint-preview"
                  className="code-preview"
                  readOnly
                  value={blueprint.markdown}
                />
              </div>
            </div>

            {/* Step 3: Paste-Back Draft, Separate Quality Gate & Surgical Instructions */}
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="section-title">3. Paste-Back Draft · Independent Quality Gate &amp; Surgical Instructions</h2>
                  <div className="muted">
                    Paste the draft produced from your Blueprint. Substance checks and stylometric instructions stay strictly separate.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void copyToClipboard(refinementPlan.markdown, "Surgical Revision Instructions")}
                >
                  Copy Rewrite Instructions
                </button>
              </div>

              <div className="two-col">
                <div>
                  <label className="field-label" htmlFor="loop-draft">
                    Current Draft (synced with Audit tab)
                  </label>
                  <textarea
                    id="loop-draft"
                    className="prose-editor"
                    value={draftInput}
                    onChange={(e) => setDraftInput(e.target.value)}
                  />
                </div>

                <div className="card card-white" style={{ marginBottom: 0 }}>
                  <div className="card-header" style={{ marginBottom: "0.4rem" }}>
                    <h3 className="subsection-title" style={{ marginBottom: 0 }}>
                      Independent Quality Gate
                    </h3>
                    <span
                      className={
                        refinementPlan.qualityGate.automatedStatus === "pass"
                          ? "badge badge-ok"
                          : "badge badge-danger"
                      }
                    >
                      Automated: {refinementPlan.qualityGate.automatedStatus.toUpperCase()}
                    </span>
                  </div>
                  <p className="muted" style={{ fontSize: "0.8rem", marginTop: 0 }}>
                    {refinementPlan.qualityGate.verdictExplanation}
                  </p>
                  <ul style={{ margin: "0 0 0.65rem 0", paddingLeft: "1.1rem", fontSize: "0.83rem" }}>
                    {refinementPlan.qualityGate.factChecks.map((fc) => (
                      <li key={fc.factId}>
                        <span className={fc.preserved ? "badge badge-ok" : "badge badge-danger"}>
                          {fc.preserved ? "KEPT" : "MISSING"}
                        </span>{" "}
                        {fc.label}
                        {!fc.preserved && (
                          <span className="mono" style={{ color: "var(--danger)" }}>
                            {" "}
                            (missing: {fc.missingTerms.join(", ")})
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  <h4 className="subsection-title">Human Substance Checklist (Manual Judgment)</h4>
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.82rem" }}>
                    {refinementPlan.qualityGate.humanChecklist.map((hc) => (
                      <label key={hc.id} style={{ display: "flex", gap: "0.45rem", cursor: "pointer" }}>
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

              <div style={{ marginTop: "0.85rem" }}>
                <h3 className="subsection-title">
                  Prioritized Surgical Rewrite Instructions ({refinementPlan.instructions.length})
                </h3>
                {refinementPlan.instructions.length === 0 ? (
                  <p className="muted">No material sentence deviations detected.</p>
                ) : (
                  <div className="two-col">
                    {refinementPlan.instructions.map((inst) => (
                      <div key={inst.id} className="card card-white" style={{ marginBottom: 0 }}>
                        <div className="card-header" style={{ marginBottom: "0.35rem" }}>
                          <span className={severityBadgeClass(inst.severity)}>
                            #{inst.priority} · Sentence {inst.sentenceIndex + 1} · {inst.severity}
                          </span>
                          <span className="mono muted" style={{ fontSize: "0.73rem" }}>
                            span {inst.start}..{inst.end}
                          </span>
                        </div>
                        <p className="prose-text" style={{ fontSize: "0.88rem", margin: "0 0 0.4rem 0" }}>
                          &ldquo;{inst.originalText}&rdquo;
                        </p>
                        <div style={{ fontSize: "0.82rem" }}>
                          <strong>Why:</strong> {inst.reason}
                          <br />
                          <strong>Edit target:</strong> {inst.targetStyleChange}
                          <br />
                          <strong>Keep intact:</strong> {inst.contentInvariants.join("; ")}
                          {inst.keepVerbatim.length > 0 && (
                            <>
                              {" "}
                              <span className="mono badge badge-ok">
                                verbatim: {inst.keepVerbatim.join(", ")}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Step 4: Revised Draft & Before/After Quality-Gated Review */}
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="section-title">4. Revised Draft &amp; Before / After Verification</h2>
                  <div className="muted">
                    Compares like-for-like feature coverage AND enforces zero substance regression.
                  </div>
                </div>
                <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setRevisedDraft(SYNTHETIC_TWO_DOC_DEMO.faithfulDraft)}
                  >
                    Load Faithful Revision
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => setRevisedDraft(SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate)}
                  >
                    Test Substance-Drop Rejection
                  </button>
                </div>
              </div>

              <div className="field-row">
                <label className="field-label" htmlFor="revised-draft-editor">
                  Candidate Revised Draft
                </label>
                <textarea
                  id="revised-draft-editor"
                  className="prose-editor"
                  value={revisedDraft}
                  onChange={(e) => setRevisedDraft(e.target.value)}
                />
              </div>

              <div
                className={
                  revisionComparison.recommendation === "reject-substance-loss"
                    ? "notice notice-danger"
                    : revisionComparison.recommendation === "accept"
                      ? "notice notice-ok"
                      : "notice notice-warn"
                }
                role="status"
              >
                <strong>Verdict: {revisionComparison.recommendation.toUpperCase()}</strong> —{" "}
                {revisionComparison.rationale}
              </div>

              <div className="metric-strip">
                <div className="metric-box">
                  <div className="metric-label">Alignment (Before → After)</div>
                  <div className="metric-value">
                    {revisionComparison.beforeAudit.alignmentIndex ?? "—"} →{" "}
                    {revisionComparison.afterAudit.alignmentIndex ?? "—"}
                  </div>
                  <div className="metric-sub">
                    Δ {revisionComparison.alignmentDelta !== null ? `${revisionComparison.alignmentDelta >= 0 ? "+" : ""}${revisionComparison.alignmentDelta}` : "n/a"}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Comparable Raw Distance</div>
                  <div className="metric-value">
                    {revisionComparison.comparableDistanceBefore ?? "—"} →{" "}
                    {revisionComparison.comparableDistanceAfter ?? "—"}
                  </div>
                  <div className="metric-sub">
                    Across {revisionComparison.commonFamilies.length} shared families
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Facts Preserved</div>
                  <div className="metric-value">
                    {revisionComparison.afterQuality?.preservedFactsCount ?? 0}/
                    {revisionComparison.afterQuality?.totalFactsCount ?? 0}
                  </div>
                  <div className="metric-sub">
                    Dropped: {revisionComparison.droppedFacts.length}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Editorial Clichés</div>
                  <div className="metric-value">
                    {revisionComparison.beforeAudit.clicheFlags.length} →{" "}
                    {revisionComparison.afterAudit.clicheFlags.length}
                  </div>
                  <div className="metric-sub">Sentence similarity {revisionComparison.diff.sentenceSimilarityPct}%</div>
                </div>
              </div>

              <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={revisionComparison.recommendation === "reject-substance-loss"}
                  onClick={() => {
                    setDraftInput(revisedDraft);
                    setDebouncedDraft(revisedDraft);
                    notify("Accepted revised draft as active draft.");
                  }}
                >
                  Accept Revision
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setRevisedDraft(draftInput);
                    notify("Reverted candidate to prior draft.");
                  }}
                >
                  Revert to Prior Draft
                </button>
              </div>
            </div>
          </section>
        )}

        {/* ================= TAB 4: DIFF, FEEDBACK & SPEC EXPORT ================= */}
        {activeTab === "export" && (
          <section aria-labelledby="tab-export">
            <div className="two-col">
              {/* Sentence Diff & Aggregate Preference Learning */}
              <div className="card">
                <h2 className="section-title" style={{ marginBottom: "0.4rem" }}>
                  Edit Diff &amp; Source-Safe Preference Learning
                </h2>
                <p className="muted" style={{ marginTop: 0 }}>
                  Compares Active Draft vs. Revised Draft. Confirmed stylistic edits add only clamped numeric deltas
                  to a separate feedback profile (zero raw text, zero paths). Baseline corpus is never overwritten.
                </p>

                <div className="metric-strip">
                  <div className="metric-box">
                    <div className="metric-label">Sentence Similarity</div>
                    <div className="metric-value">{editDiff.sentenceSimilarityPct}%</div>
                    <div className="metric-sub">{editDiff.changedBlocks} change block(s)</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Mean Sent Len Δ</div>
                    <div className="metric-value">
                      {editDiff.styleShifts.meanSentenceLenDelta >= 0 ? "+" : ""}
                      {editDiff.styleShifts.meanSentenceLenDelta}w
                    </div>
                    <div className="metric-sub">Cliché Δ {editDiff.styleShifts.clicheCountDelta}</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Feedback Samples</div>
                    <div className="metric-value">
                      {feedbackProfile?.sampleCount ?? 0}/{feedbackProfile?.minSamplesToApply ?? 3}
                    </div>
                    <div className="metric-sub">
                      Shrinkage n/(n+{feedbackProfile?.shrinkageK ?? 5})
                    </div>
                  </div>
                </div>

                <div className="card card-white">
                  <label style={{ display: "flex", gap: "0.5rem", alignItems: "center", fontSize: "0.85rem", marginBottom: "0.6rem", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={confirmStyleOnly}
                      onChange={(e) => setConfirmStyleOnly(e.target.checked)}
                    />
                    Confirm this edit pair reflects a stylistic preference (not a factual correction)
                  </label>
                  <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-primary btn-sm" onClick={handleRecordFeedback}>
                      Record Aggregate Style Delta
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={!feedbackProfile}
                      onClick={() => {
                        if (!feedbackProfile) return;
                        downloadTextFile(
                          "prosegrain-feedback.safe.json",
                          JSON.stringify(feedbackProfile, null, 2) + "\n",
                          "application/json"
                        );
                        notify("Downloaded source-safe feedback JSON.");
                      }}
                    >
                      Export Feedback JSON
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={!feedbackProfile}
                      onClick={() => {
                        setFeedbackProfile(null);
                        notify("Reset feedback profile.");
                      }}
                    >
                      Reset Feedback
                    </button>
                  </div>
                  {feedbackProfile && (
                    <label style={{ display: "flex", gap: "0.45rem", alignItems: "center", fontSize: "0.8rem", marginTop: "0.55rem" }}>
                      <input
                        type="checkbox"
                        checked={applyFeedbackInAudit}
                        onChange={(e) => setApplyFeedbackInAudit(e.target.checked)}
                      />
                      Apply shrunk feedback adjustments during Audit (activates at ≥{feedbackProfile.minSamplesToApply} pairs)
                    </label>
                  )}
                </div>

                <h3 className="subsection-title">Sentence Alignment Blocks</h3>
                <div style={{ maxHeight: "340px", overflowY: "auto" }}>
                  {editDiff.blocks.map((b, idx) => (
                    <div key={idx} className={`diff-block diff-${b.action}`}>
                      <div className="mono" style={{ fontSize: "0.72rem", fontWeight: 700, marginBottom: "0.2rem" }}>
                        {b.action.toUpperCase()}
                      </div>
                      {b.beforeSentences.length > 0 && b.action !== "equal" && (
                        <div style={{ color: "var(--danger)" }}>− {b.beforeSentences.join(" ")}</div>
                      )}
                      {b.afterSentences.length > 0 && b.action !== "equal" && (
                        <div style={{ color: "var(--ok)" }}>+ {b.afterSentences.join(" ")}</div>
                      )}
                      {b.action === "equal" && <div>{b.beforeSentences.join(" ")}</div>}
                    </div>
                  ))}
                </div>
              </div>

              {/* Voice Spec Export */}
              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="section-title">Voice Specification Export</h2>
                    <div className="muted">
                      Source-safe by default: excludes raw text, filenames, rare topic n-grams, and any evasion instructions.
                    </div>
                  </div>
                  <span className={voiceSpec.sourceSafe ? "badge badge-ok" : "badge badge-warn"}>
                    {voiceSpec.sourceSafe ? "Source-Safe" : "Includes Opt-In Excerpts"}
                  </span>
                </div>

                <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap", marginBottom: "0.7rem" }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void copyToClipboard(voiceSpec.markdown, "Voice Spec Markdown")}
                  >
                    Copy Voice Spec (.md)
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      downloadTextFile("prosegrain-voice-spec.md", voiceSpec.markdown, "text/markdown");
                      notify("Downloaded prosegrain-voice-spec.md.");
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
                      notify("Downloaded prosegrain-voice-spec.json.");
                    }}
                  >
                    Download .json
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      downloadTextFile(
                        "prosegrain-profile.safe.json",
                        JSON.stringify(toSourceSafeProfile(profile), null, 2) + "\n",
                        "application/json"
                      );
                      notify("Downloaded source-safe profile JSON (no raw text).");
                    }}
                  >
                    Download Safe Profile
                  </button>
                </div>

                <label className="sr-only" htmlFor="voice-spec-preview">
                  Voice Specification Markdown
                </label>
                <textarea
                  id="voice-spec-preview"
                  className="code-preview"
                  style={{ minHeight: "420px" }}
                  readOnly
                  value={voiceSpec.markdown}
                />
              </div>
            </div>
          </section>
        )}
      </main>

      {toast && (
        <div className="status-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
