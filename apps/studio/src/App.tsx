import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  SYNTHETIC_TWO_DOC_DEMO,
  buildProfile,
  buildRewritePrompt,
  segmentDocument,
  verifyRewriteCandidate,
  type DemoPreset,
  type DocumentInput,
  type RewriteVerificationResult,
  type TaskBrief,
  type VoiceProfile,
} from "@prosegrain/core";
import {
  EXTRACTION_LIMITS,
  extractDocumentFromBytes,
  type RejectedDocument,
} from "@prosegrain/core/extract";
import { LOCAL_PDF_WORKER_SRC } from "./pdfWorker";
import { WaterGridCanvas } from "./components/WaterGridCanvas";
import { AnalysisView } from "./components/AnalysisView";
import {
  LocalRewriteWorkerClient,
  callOpenAiCompatibleProvider,
  detectBrowserInferenceCapabilities,
  runBoundedRewrite,
  selectLocalModelForCapability,
  type BrowserInferenceCapability,
  type ProviderConfig,
  type RewriteProgress,
} from "./lib/rewriteService";

type PageView = "editor" | "analysis";
type WorkspaceMode = "input" | "result";
type AssistTab = "local" | "manual" | "provider";

const EMPTY_BRIEF: TaskBrief = {
  title: "Draft rewrite",
  goalType: "custom",
  task: "Rewrite the draft in the author's voice while preserving every factual detail.",
  audience: "Intended reader",
  intendedEffect: "Clear, natural prose matching the author's habits",
  format: "Prose draft",
  targetWordRange: [50, 2500],
  requiredFacts: [],
  claimsToAvoid: [],
  targetRegister: "Match the draft's purpose within the author's observed habits",
};

function countWordsQuick(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return segmentDocument(trimmed, "draft", 0).words.length;
}

export function App() {
  const [pageView, setPageView] = useState<PageView>("editor");
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("input");
  const [gridDisabled, setGridDisabled] = useState(false);

  // Pristine start: zero demo samples selected on first load
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [documents, setDocuments] = useState<DocumentInput[]>([]);
  const [rejectedFiles, setRejectedFiles] = useState<RejectedDocument[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);
  const [showSamplesDrawer, setShowSamplesDrawer] = useState(false);
  const [showPasteDrawer, setShowPasteDrawer] = useState(false);
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteBody, setPasteBody] = useState("");

  // Optional imported profile override when user imports JSON without raw docs
  const [importedProfile, setImportedProfile] = useState<VoiceProfile | null>(null);

  const [draftText, setDraftText] = useState("");
  const [brief, setBrief] = useState<TaskBrief>(EMPTY_BRIEF);

  // Rewrite result & verification state
  const [rewrittenText, setRewrittenText] = useState("");
  const [verification, setVerification] = useState<RewriteVerificationResult | null>(null);
  const [rewriteEngineLabel, setRewriteEngineLabel] = useState<string>("");
  const [showOriginalCompare, setShowOriginalCompare] = useState(false);
  const [mobilePane, setMobilePane] = useState<"rewrite" | "original">("rewrite");
  const [substanceWarningDismissed, setSubstanceWarningDismissed] = useState(false);

  // Inline rewrite sheet (opt-in local browser model + manual prompt/paste-back + optional BYOK provider)
  const [showRewriteSheet, setShowRewriteSheet] = useState(false);
  const [assistTab, setAssistTab] = useState<AssistTab>("manual");
  const [localModelLoaded, setLocalModelLoaded] = useState(false);
  const [manualPasteDraft, setManualPasteDraft] = useState("");
  const [showPromptPreview, setShowPromptPreview] = useState(false);

  // Optional BYOK provider state (in-memory only — NEVER persisted)
  const [providerConfig, setProviderConfig] = useState<ProviderConfig>({
    endpointUrl: "",
    model: "",
    apiKey: "",
  });
  const [providerConsent, setProviderConsent] = useState(false);
  const [showPayloadPreview, setShowPayloadPreview] = useState(false);

  // Capability, loading, cancellation, and live status announcements
  const [capability, setCapability] = useState<BrowserInferenceCapability | null>(null);
  const [isRunningRewrite, setIsRunningRewrite] = useState(false);
  const [progress, setProgress] = useState<RewriteProgress | null>(null);
  const [rewriteError, setRewriteError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const localWorkerRef = useRef<LocalRewriteWorkerClient | null>(null);
  const runIdRef = useRef(0);
  const lastRunSourceRef = useRef<"local" | "provider" | "test" | null>(null);

  const notify = (msg: string) => {
    setStatusMessage(msg);
    setLiveAnnouncement(msg);
  };

  useEffect(() => {
    if (!statusMessage) return;
    const t = setTimeout(() => setStatusMessage(null), 3600);
    return () => clearTimeout(t);
  }, [statusMessage]);

  useEffect(() => {
    let active = true;
    void detectBrowserInferenceCapabilities().then((cap) => {
      if (!active) return;
      setCapability(cap);
      if (cap.webgpuAvailable) {
        setAssistTab("local");
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      localWorkerRef.current?.terminate();
      localWorkerRef.current = null;
    };
  }, []);

  // Recompute local stylometric profile whenever writing samples change
  const profile: VoiceProfile = useMemo(() => {
    if (documents.length > 0) {
      const valid = documents.filter((d) => d.text.trim().length > 0);
      return buildProfile(valid, {
        label:
          isDemoMode
            ? "Example Voice Profile (Synthetic)"
            : valid.length === 1
              ? valid[0]!.title
              : `${valid.length}-Sample Personal Voice`,
        includeText: true,
      });
    }
    if (importedProfile) return importedProfile;
    return buildProfile([], { label: "Empty Workspace", includeText: true });
  }, [documents, importedProfile, isDemoMode]);

  const draftWordCount = useMemo(() => countWordsQuick(draftText), [draftText]);

  const activeBriefForChecks = useMemo(
    () => (brief.requiredFacts.length > 0 || brief.claimsToAvoid.length > 0 ? brief : undefined),
    [brief]
  );

  const rewritePromptPkg = useMemo(() => {
    if (profile.documentCount === 0 || !draftText.trim()) return null;
    return buildRewritePrompt(draftText, profile, {
      brief: activeBriefForChecks,
      includeQuotedExemplars: true,
    });
  }, [draftText, profile, activeBriefForChecks]);

  const canRewrite = profile.documentCount > 0 && draftText.trim().length > 0 && !isExtracting;

  // Move focus to "Your rewrite" heading when a rewrite result appears
  const focusResultHeading = () => {
    requestAnimationFrame(() => {
      resultHeadingRef.current?.focus();
    });
  };

  async function handleFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    if (documents.length + files.length > EXTRACTION_LIMITS.maxFiles) {
      notify(`You can add up to ${EXTRACTION_LIMITS.maxFiles} writing samples.`);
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
      setShowSamplesDrawer(true);
    }

    if (newlyAdded.length > 0) {
      setImportedProfile(null);
      if (isDemoMode) {
        // Adding user files exits demo mode cleanly without mixing demo files with user files
        setIsDemoMode(false);
        setBrief(EMPTY_BRIEF);
        setDocuments(newlyAdded);
      } else {
        setDocuments((prev) => [...prev, ...newlyAdded]);
      }
      setRewriteError(null);
      notify(`Added ${newlyAdded.length} writing sample${newlyAdded.length === 1 ? "" : "s"} locally.`);
    } else if (newlyRejected.length > 0) {
      notify(`Could not read ${newlyRejected.length} file${newlyRejected.length === 1 ? "" : "s"}. See sample details.`);
    }
  }

  function handleAddPastedSample() {
    if (!pasteBody.trim()) {
      notify("Paste a writing sample before adding.");
      return;
    }
    const title = pasteTitle.trim() || `Sample ${documents.length + 1}`;
    const doc: DocumentInput = {
      id: `paste-${Date.now()}`,
      title,
      format: "paste",
      text: pasteBody.trim(),
    };
    setImportedProfile(null);
    if (isDemoMode) {
      setIsDemoMode(false);
      setBrief(EMPTY_BRIEF);
      setDocuments([doc]);
    } else {
      setDocuments((prev) => [...prev, doc]);
    }
    setPasteTitle("");
    setPasteBody("");
    setShowPasteDrawer(false);
    setRewriteError(null);
    notify(`Added "${title}".`);
  }

  function handleRemoveSample(id: string) {
    setDocuments((prev) => prev.filter((d) => d.id !== id));
    notify("Removed writing sample.");
  }

  function handleLoadDemo(preset: DemoPreset = SYNTHETIC_TWO_DOC_DEMO) {
    abortRunningRewrite();
    setIsDemoMode(true);
    setImportedProfile(null);
    setDocuments(preset.documents);
    setRejectedFiles([]);
    setDraftText(preset.driftedDraft);
    setBrief(preset.brief);
    setRewrittenText("");
    setVerification(null);
    setWorkspaceMode("input");
    setShowRewriteSheet(false);
    setRewriteError(null);
    notify(`Example loaded: ${preset.name}. Replace with your own files anytime.`);
  }

  function handleClearDemoOrReset() {
    abortRunningRewrite();
    setIsDemoMode(false);
    setImportedProfile(null);
    setDocuments([]);
    setRejectedFiles([]);
    setDraftText("");
    setBrief(EMPTY_BRIEF);
    setRewrittenText("");
    setVerification(null);
    setManualPasteDraft("");
    setShowRewriteSheet(false);
    setShowSamplesDrawer(false);
    setShowPasteDrawer(false);
    setWorkspaceMode("input");
    setRewriteError(null);
    notify("Workspace cleared.");
  }

  function abortRunningRewrite(announce = false) {
    const wasRunning = Boolean(abortControllerRef.current);
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (wasRunning && lastRunSourceRef.current === "local") {
      setLocalModelLoaded(false);
    }
    runIdRef.current += 1;
    setIsRunningRewrite(false);
    setProgress(null);
    if (announce && wasRunning) {
      setRewriteError(null);
      notify("Rewrite cancelled. Your original draft is intact.");
    }
  }

  function applyVerifiedResult(
    candidateText: string,
    resultVerification: RewriteVerificationResult,
    engineLabel: string
  ) {
    setRewrittenText(candidateText);
    setVerification(resultVerification);
    setRewriteEngineLabel(engineLabel);
    setSubstanceWarningDismissed(false);
    setShowRewriteSheet(false);
    setRewriteError(null);
    setWorkspaceMode("result");
    setMobilePane("rewrite");
    setLiveAnnouncement(
      resultVerification.blockSilentReplace
        ? "Rewrite ready for review. Some details from your draft may be missing."
        : "Your rewrite is ready."
    );
    focusResultHeading();
  }

  const localModelSpec = useMemo(
    () => selectLocalModelForCapability(capability),
    [capability]
  );

  async function executeAdapterRewrite(source: "local" | "provider" | "test") {
    if (!canRewrite) return;

    if (source === "local" && !localModelSpec) {
      setRewriteError(
        "Browser-local inference is unavailable in this environment. Use Copy & paste or connect an API provider instead."
      );
      return;
    }

    abortRunningRewrite();
    const currentRunId = runIdRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    lastRunSourceRef.current = source;

    setWorkspaceMode("input");
    setIsRunningRewrite(true);
    setRewriteError(null);
    setProgress({ phase: "checking", message: "Preparing voice guidance…" });

    try {
      const engineLabel =
        source === "local"
          ? `${localModelSpec!.label} (${localModelSpec!.device.toUpperCase()})`
          : source === "provider"
            ? providerConfig.model.trim() || "Configured provider"
            : "Test adapter";

      const result = await runBoundedRewrite({
        draftText,
        profile,
        brief: activeBriefForChecks,
        compactPrompt: source === "local",
        maxAttempts: source === "local" && localModelSpec?.device === "wasm" ? 1 : 2,
        engineLabel,
        signal: controller.signal,
        onProgress: (p) => {
          if (runIdRef.current === currentRunId) {
            setProgress(p);
          }
        },
        generate: async (promptPkg, signal, onProgress) => {
          if (source === "test" && typeof window.__PROSEGRAIN_TEST_REWRITER__ === "function") {
            return await window.__PROSEGRAIN_TEST_REWRITER__(promptPkg);
          }
          if (source === "local" && localModelSpec) {
            if (!localWorkerRef.current) {
              localWorkerRef.current = new LocalRewriteWorkerClient();
            }
            const raw = await localWorkerRef.current.run({
              spec: localModelSpec,
              prompt: promptPkg,
              draftWordCount,
              signal,
              onProgress,
            });
            if (runIdRef.current === currentRunId) {
              setLocalModelLoaded(true);
            }
            return raw;
          }
          return await callOpenAiCompatibleProvider(providerConfig, promptPkg, signal);
        },
      });

      if (runIdRef.current !== currentRunId) return;
      applyVerifiedResult(result.candidateText, result.verification, result.engineLabel);
    } catch (err) {
      if (runIdRef.current !== currentRunId) return;
      if (err instanceof DOMException && err.name === "AbortError") {
        setRewriteError(null);
        notify("Rewrite cancelled. Your original draft is intact.");
      } else {
        const message = err instanceof Error ? err.message : "Rewrite failed.";
        setRewriteError(message);
        setLiveAnnouncement(`Rewrite error: ${message}`);
      }
    } finally {
      if (runIdRef.current === currentRunId) {
        abortControllerRef.current = null;
        setIsRunningRewrite(false);
        setProgress(null);
      }
    }
  }

  function handlePrimaryRewriteClick() {
    if (!canRewrite) {
      notify("Add at least one writing sample and paste a draft first.");
      return;
    }

    // If an explicit Playwright/CI test adapter is attached, run it directly
    if (typeof window.__PROSEGRAIN_TEST_REWRITER__ === "function") {
      void executeAdapterRewrite("test");
      return;
    }

    // If user already opted into & loaded the local model in this session, run directly
    if (
      assistTab === "local" &&
      localModelLoaded &&
      localModelSpec &&
      localWorkerRef.current?.isModelReady(localModelSpec)
    ) {
      void executeAdapterRewrite("local");
      return;
    }

    // If user explicitly configured a provider & consented, run it directly
    if (
      assistTab === "provider" &&
      providerConsent &&
      providerConfig.endpointUrl.trim() &&
      providerConfig.model.trim()
    ) {
      void executeAdapterRewrite("provider");
      return;
    }

    // Otherwise open the honest inline rewrite options sheet in the same workspace
    setRewriteError(null);
    setShowRewriteSheet(true);
    setLiveAnnouncement("Choose how to generate your rewrite below.");
  }

  function handleApplyManualRewrite() {
    if (!manualPasteDraft.trim()) {
      notify("Paste the rewritten draft to inspect and verify it.");
      return;
    }
    const checked = verifyRewriteCandidate(draftText, manualPasteDraft, profile, {
      brief: activeBriefForChecks,
    });
    applyVerifiedResult(manualPasteDraft.trim(), checked, "Pasted rewrite");
  }

  async function copyToClipboard(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify(`Copied ${label}.`);
    } catch {
      notify(`Clipboard unavailable—select and copy ${label} directly.`);
    }
  }

  // Build compact sample strip summary (count + at most 2 names)
  const visibleSampleNames = documents.slice(0, 2).map((d) => d.title);
  const extraSampleCount = Math.max(0, documents.length - 2);

  return (
    <>
      <WaterGridCanvas paused={isRunningRewrite} disabled={gridDisabled} />

      <div className="app-root">
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>

        <header className="topbar">
          <button
            type="button"
            className="brand-mark"
            onClick={() => setPageView("editor")}
          >
            Prosegrain
          </button>

          <nav className="topbar-nav" aria-label="Workspace navigation">
            {isDemoMode && (
              <span className="demo-indicator" data-testid="demo-mode-banner">
                Example mode
                <button
                  type="button"
                  className="demo-clear-btn"
                  onClick={handleClearDemoOrReset}
                >
                  Clear
                </button>
              </span>
            )}
            <button
              type="button"
              className="nav-link"
              onClick={() => setGridDisabled((v) => !v)}
              aria-pressed={gridDisabled}
              title="Toggle decorative background water grid"
            >
              {gridDisabled ? "Show grid" : "Hide grid"}
            </button>
            <button
              type="button"
              className="nav-link"
              onClick={() => setPageView(pageView === "analysis" ? "editor" : "analysis")}
              aria-current={pageView === "analysis" ? "page" : undefined}
            >
              {pageView === "analysis" ? "Back to editor" : "Analysis"}
            </button>
          </nav>
        </header>

        {pageView === "analysis" ? (
          <AnalysisView
            documents={documents}
            profile={profile}
            draftText={draftText}
            revisedText={rewrittenText}
            brief={brief}
            isDemoMode={isDemoMode}
            onBackToEditor={() => setPageView("editor")}
            onUpdateDocumentText={(id, text) =>
              setDocuments((prev) => prev.map((d) => (d.id === id ? { ...d, text } : d)))
            }
            onRemoveDocument={handleRemoveSample}
            onRebuildProfile={() => notify("Updated voice profile from edited samples.")}
            onImportProfile={(p) => {
              setImportedProfile(p);
              setIsDemoMode(false);
            }}
            onChangeDraft={setDraftText}
            onChangeRevised={setRewrittenText}
            onChangeBrief={setBrief}
            onLoadDemo={(preset) => handleLoadDemo(preset)}
            onNotify={notify}
          />
        ) : (
          <main
            className={`editor-stage ${
              workspaceMode === "result" && showOriginalCompare ? "wide-compare" : ""
            }`}
          >
            <section className="hero-block" aria-labelledby="hero-h1">
              <h1 id="hero-h1" className="hero-headline">
                Make this draft{" "}
                <br />
                sound like you.
              </h1>
              <p className="hero-sub">
                Add a few things you’ve written. Paste a draft and rewrite it in your own voice.
                <button
                  type="button"
                  className="example-link"
                  onClick={() => handleLoadDemo(SYNTHETIC_TWO_DOC_DEMO)}
                >
                  Try an example
                </button>
              </p>
            </section>

            {/* ========== SINGLE CONTINUOUS WORKSPACE SURFACE ========== */}
            <section className="workspace-surface" aria-label="Writing workspace">
              {workspaceMode === "input" ? (
                <>
                  {/* 1. Compact writing samples strip (drag-drop + keyboard Add files / Paste) */}
                  <div
                    className={`sample-strip ${isDragging ? "dragging" : ""}`}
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
                    <div className="sample-strip-info">
                      <span className="strip-label">Your writing samples</span>
                      <span className="sample-summary" data-testid="sample-summary">
                        {documents.length === 0 ? (
                          importedProfile ? (
                            <>Imported profile · {importedProfile.label}</>
                          ) : (
                            <>Drop or add .txt, .md, .docx, or .pdf</>
                          )
                        ) : (
                          <>
                            <span className="mono">{documents.length}</span>{" "}
                            {documents.length === 1 ? "sample" : "samples"} ·{" "}
                            <span className="sample-names">{visibleSampleNames.join(", ")}</span>
                            {extraSampleCount > 0 && (
                              <>
                                {" "}
                                <button
                                  type="button"
                                  className="btn-inline"
                                  aria-expanded={showSamplesDrawer}
                                  onClick={() => setShowSamplesDrawer((v) => !v)}
                                >
                                  +{extraSampleCount} more
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </span>
                    </div>

                    <div className="sample-strip-actions">
                      <input
                        ref={fileInputRef}
                        id="sample-file-input"
                        type="file"
                        multiple
                        accept=".txt,.md,.markdown,.docx,.pdf"
                        className="sr-only"
                        aria-label="Add writing sample files"
                        onChange={(e) => {
                          void handleFilesSelected(e.target.files);
                          e.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isExtracting}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        {isExtracting ? "Reading…" : "Add files"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-expanded={showPasteDrawer}
                        onClick={() => {
                          setShowPasteDrawer((v) => !v);
                          setShowSamplesDrawer(false);
                        }}
                      >
                        Paste a sample
                      </button>
                      {(documents.length > 0 || rejectedFiles.length > 0) && (
                        <button
                          type="button"
                          className="btn btn-sm btn-subtle"
                          aria-expanded={showSamplesDrawer}
                          onClick={() => {
                            setShowSamplesDrawer((v) => !v);
                            setShowPasteDrawer(false);
                          }}
                        >
                          {showSamplesDrawer ? "Hide" : "Details"}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Optional inline Paste a sample drawer */}
                  {showPasteDrawer && (
                    <div className="inline-drawer" aria-label="Paste a writing sample">
                      <div className="field-group">
                        <label className="field-label" htmlFor="paste-sample-title">
                          Sample title (optional)
                        </label>
                        <input
                          id="paste-sample-title"
                          type="text"
                          className="field-input"
                          placeholder="e.g., Lab report or essay"
                          value={pasteTitle}
                          onChange={(e) => setPasteTitle(e.target.value)}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label" htmlFor="paste-sample-body">
                          Your writing
                        </label>
                        <textarea
                          id="paste-sample-body"
                          className="field-textarea"
                          rows={5}
                          placeholder="Paste a paragraph or essay you wrote…"
                          value={pasteBody}
                          onChange={(e) => setPasteBody(e.target.value)}
                        />
                      </div>
                      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={handleAddPastedSample}
                        >
                          Add sample
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-subtle"
                          onClick={() => setShowPasteDrawer(false)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Optional sample details & extraction diagnostics drawer */}
                  {showSamplesDrawer && (
                    <div className="inline-drawer" aria-label="Writing sample details">
                      <div className="sheet-header" style={{ marginBottom: "0.4rem" }}>
                        <span className="strip-label">
                          Loaded samples ({documents.length}) · {profile.totalWords.toLocaleString()} words
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-subtle"
                          onClick={() => setShowSamplesDrawer(false)}
                        >
                          Done
                        </button>
                      </div>

                      {rejectedFiles.length > 0 && (
                        <div className="banner banner-danger" role="alert" style={{ marginBottom: "0.6rem" }}>
                          <strong>Could not read {rejectedFiles.length} file(s):</strong>{" "}
                          {rejectedFiles.map((r) => `${r.fileName} (${r.error})`).join("; ")}.{" "}
                          <button
                            type="button"
                            className="btn-inline"
                            onClick={() => setRejectedFiles([])}
                          >
                            Dismiss
                          </button>
                        </div>
                      )}

                      {documents.length === 0 ? (
                        <p className="muted" style={{ margin: "0.3rem 0", fontSize: "0.84rem" }}>
                          No writing samples added yet.
                        </p>
                      ) : (
                        <div className="sample-list">
                          {documents.map((doc) => {
                            const sum = profile.documents.find((d) => d.id === doc.id);
                            return (
                              <div key={doc.id} className="sample-item">
                                <div className="sample-item-head">
                                  <div>
                                    <span className="sample-item-title">{doc.title}</span>{" "}
                                    {sum && (
                                      <span className="mono muted" style={{ fontSize: "0.76rem" }}>
                                        ({sum.wordCount} words · {sum.sentenceCount} sentences)
                                      </span>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-subtle"
                                    aria-label={`Remove ${doc.title}`}
                                    onClick={() => handleRemoveSample(doc.id)}
                                  >
                                    Remove
                                  </button>
                                </div>
                                {doc.warnings && doc.warnings.length > 0 && (
                                  <p className="muted" style={{ fontSize: "0.78rem", margin: "0.35rem 0 0" }}>
                                    {doc.warnings.join(" ")}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 2. Draft to rewrite editor */}
                  <div className="draft-section">
                    <div className="section-bar">
                      <label htmlFor="draft-editor" className="strip-label">
                        Draft to rewrite
                      </label>
                      <span className="mono muted" style={{ fontSize: "0.78rem" }}>
                        {isDemoMode ? "Example draft · " : ""}
                        {draftWordCount} {draftWordCount === 1 ? "word" : "words"}
                      </span>
                    </div>
                    <textarea
                      id="draft-editor"
                      className="draft-textarea"
                      placeholder="Paste the text you want to rewrite…"
                      value={draftText}
                      onChange={(e) => setDraftText(e.target.value)}
                    />
                  </div>

                  {/* 3. Primary action footer */}
                  <div className="workspace-footer">
                    <div className="footer-hint">
                      {profile.documentCount === 0
                        ? "Add 1–2 writing samples above to measure your rhythm locally."
                        : !draftText.trim()
                          ? `Voice profile ready (${profile.totalWords.toLocaleString()} words). Paste a draft to rewrite.`
                          : `Voice profile measured locally (${profile.documentCount} sample${
                              profile.documentCount === 1 ? "" : "s"
                            }, median ${Math.round(profile.cadence.median)}w/sentence).`}
                    </div>

                    <div className="footer-actions">
                      {rewrittenText.trim() && (
                        <button
                          type="button"
                          className="btn btn-subtle"
                          onClick={() => {
                            setWorkspaceMode("result");
                            focusResultHeading();
                          }}
                        >
                          View last rewrite
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!canRewrite || isRunningRewrite}
                        onClick={handlePrimaryRewriteClick}
                      >
                        {isRunningRewrite ? "Rewriting…" : "Rewrite in my voice"}
                      </button>
                    </div>
                  </div>

                  {/* 4. In-workspace Loading / Error / Manual & Provider sheet (inputs stay accessible above) */}
                  {isRunningRewrite && progress && (
                    <div className="workspace-sheet" role="status" aria-live="polite">
                      <div className="sheet-header">
                        <h2 className="sheet-title">{progress.message}</h2>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => abortRunningRewrite(true)}
                        >
                          Cancel
                        </button>
                      </div>
                      <div className="progress-track" aria-hidden="true">
                        <div
                          className="progress-fill"
                          style={{ width: `${progress.percent ?? 55}%` }}
                        />
                      </div>
                      <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>
                        Your original draft stays safe while Prosegrain rewrites and checks key facts.
                      </p>
                    </div>
                  )}

                  {rewriteError && !isRunningRewrite && (
                    <div className="workspace-sheet" role="alert">
                      <div className="banner banner-danger">
                        <strong>Could not complete rewrite:</strong> {rewriteError}
                      </div>
                      <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.65rem", flexWrap: "wrap" }}>
                        {lastRunSourceRef.current && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => {
                              if (lastRunSourceRef.current) {
                                void executeAdapterRewrite(lastRunSourceRef.current);
                              }
                            }}
                          >
                            Retry
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setRewriteError(null);
                            setAssistTab("manual");
                            setShowRewriteSheet(true);
                          }}
                        >
                          Use copy &amp; paste instead
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-subtle"
                          onClick={() => setRewriteError(null)}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  {showRewriteSheet && !isRunningRewrite && rewritePromptPkg && (
                    <div className="workspace-sheet" aria-label="Rewrite options">
                      <div className="sheet-header">
                        <h2 className="sheet-title">Rewrite with your voice profile</h2>
                        <button
                          type="button"
                          className="btn btn-sm btn-subtle"
                          onClick={() => setShowRewriteSheet(false)}
                        >
                          Close
                        </button>
                      </div>

                      <div className="mode-tabs" role="group" aria-label="Rewrite method">
                        <button
                          type="button"
                          className="mode-pill"
                          aria-pressed={assistTab === "local"}
                          onClick={() => setAssistTab("local")}
                        >
                          Run in browser (opt-in)
                        </button>
                        <button
                          type="button"
                          className="mode-pill"
                          aria-pressed={assistTab === "manual"}
                          onClick={() => setAssistTab("manual")}
                        >
                          Copy &amp; paste (no key needed)
                        </button>
                        <button
                          type="button"
                          className="mode-pill"
                          aria-pressed={assistTab === "provider"}
                          onClick={() => setAssistTab("provider")}
                        >
                          Connect API provider
                        </button>
                      </div>

                      {assistTab === "local" && (
                        <div data-testid="local-model-panel">
                          {localModelSpec ? (
                            <>
                              <p className="muted" style={{ margin: "0 0 0.65rem", fontSize: "0.84rem" }}>
                                Run an open-weight model inside a dedicated browser worker. Only static model files download once from Hugging Face Hub—your writing samples and draft never appear in any network request.
                              </p>
                              <div className="banner" style={{ marginBottom: "0.65rem" }}>
                                <div>
                                  <strong>{localModelSpec.label}</strong> ·{" "}
                                  <span className="mono">{localModelSpec.license}</span> ·{" "}
                                  <span className="mono">~{localModelSpec.approxDownloadMb} MB</span> one-time cache
                                </div>
                                <div className="muted" style={{ fontSize: "0.8rem", marginTop: "0.25rem" }}>
                                  {localModelSpec.runtimeNote}
                                </div>
                              </div>

                              {capability && !capability.webgpuAvailable && (
                                <div className="banner banner-warn" style={{ marginBottom: "0.65rem" }}>
                                  WebGPU is not available on this device. Running locally on CPU takes ~1–2 minutes and ~1.5 GB RAM; for faster rewrites on this machine, use{" "}
                                  <button
                                    type="button"
                                    className="btn-inline"
                                    onClick={() => setAssistTab("manual")}
                                  >
                                    Copy &amp; paste
                                  </button>{" "}
                                  or{" "}
                                  <button
                                    type="button"
                                    className="btn-inline"
                                    onClick={() => setAssistTab("provider")}
                                  >
                                    Connect API provider
                                  </button>
                                  .
                                </div>
                              )}

                              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  onClick={() => void executeAdapterRewrite("local")}
                                >
                                  {localModelLoaded
                                    ? "Rewrite locally"
                                    : `Download ~${localModelSpec.approxDownloadMb} MB & rewrite locally`}
                                </button>
                                {localModelLoaded && (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-subtle"
                                    onClick={() => {
                                      localWorkerRef.current?.terminate();
                                      setLocalModelLoaded(false);
                                      notify("Unloaded local model from worker memory.");
                                    }}
                                  >
                                    Unload model
                                  </button>
                                )}
                              </div>
                            </>
                          ) : (
                            <div className="banner banner-warn">
                              Browser-local inference is unavailable in this browser (requires Web Workers and WebGPU or WebAssembly). Use Copy &amp; paste or connect an API provider instead.
                            </div>
                          )}
                        </div>
                      )}

                      {assistTab === "manual" && (
                        <div>
                          <p className="muted" style={{ margin: "0 0 0.7rem", fontSize: "0.84rem" }}>
                            Copy the voice-guided prompt into your preferred AI chat, then paste the rewritten draft below so Prosegrain can verify every fact.
                          </p>

                          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() =>
                                void copyToClipboard(rewritePromptPkg.copyablePrompt, "rewrite prompt")
                              }
                            >
                              Copy rewrite prompt
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-subtle"
                              aria-expanded={showPromptPreview}
                              onClick={() => setShowPromptPreview((v) => !v)}
                            >
                              {showPromptPreview ? "Hide prompt" : "Inspect prompt"}
                            </button>
                          </div>

                          {showPromptPreview && (
                            <div className="field-group">
                              <label className="sr-only" htmlFor="copyable-prompt-preview">
                                Voice-guided rewrite prompt
                              </label>
                              <textarea
                                id="copyable-prompt-preview"
                                className="code-area"
                                rows={7}
                                readOnly
                                value={rewritePromptPkg.copyablePrompt}
                              />
                            </div>
                          )}

                          <div className="field-group">
                            <label className="field-label" htmlFor="manual-rewrite-input">
                              Paste rewritten draft
                            </label>
                            <textarea
                              id="manual-rewrite-input"
                              className="field-textarea"
                              rows={5}
                              placeholder="Paste the rewritten draft here to compare and verify facts…"
                              value={manualPasteDraft}
                              onChange={(e) => setManualPasteDraft(e.target.value)}
                            />
                          </div>

                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={!manualPasteDraft.trim()}
                            onClick={handleApplyManualRewrite}
                          >
                            Verify &amp; view rewrite
                          </button>
                        </div>
                      )}

                      {assistTab === "provider" && (
                        <div>
                          <p className="muted" style={{ margin: "0 0 0.7rem", fontSize: "0.84rem" }}>
                            Optional: connect an OpenAI-compatible chat completions endpoint. Your API key stays in memory only (never stored in browser storage, URLs, or logs).
                          </p>
                          <div className="two-col" style={{ marginBottom: "0.6rem" }}>
                            <div className="field-group" style={{ marginBottom: 0 }}>
                              <label className="field-label" htmlFor="provider-endpoint">
                                Endpoint URL
                              </label>
                              <input
                                id="provider-endpoint"
                                type="url"
                                className="field-input"
                                placeholder="https://api.openai.com/v1/chat/completions"
                                value={providerConfig.endpointUrl}
                                onChange={(e) =>
                                  setProviderConfig((prev) => ({
                                    ...prev,
                                    endpointUrl: e.target.value,
                                  }))
                                }
                              />
                            </div>
                            <div className="field-group" style={{ marginBottom: 0 }}>
                              <label className="field-label" htmlFor="provider-model">
                                Model name
                              </label>
                              <input
                                id="provider-model"
                                type="text"
                                className="field-input"
                                placeholder="e.g., gpt-4o-mini"
                                value={providerConfig.model}
                                onChange={(e) =>
                                  setProviderConfig((prev) => ({ ...prev, model: e.target.value }))
                                }
                              />
                            </div>
                          </div>
                          <div className="field-group">
                            <label className="field-label" htmlFor="provider-key">
                              API key (memory only, optional for local endpoints)
                            </label>
                            <input
                              id="provider-key"
                              type="password"
                              autoComplete="off"
                              className="field-input"
                              placeholder="sk-…"
                              value={providerConfig.apiKey}
                              onChange={(e) =>
                                setProviderConfig((prev) => ({ ...prev, apiKey: e.target.value }))
                              }
                            />
                          </div>

                          <div style={{ marginBottom: "0.6rem" }}>
                            <button
                              type="button"
                              className="btn-inline"
                              aria-expanded={showPayloadPreview}
                              onClick={() => setShowPayloadPreview((v) => !v)}
                            >
                              {showPayloadPreview
                                ? "Hide exact text leaving your device"
                                : "Preview exact text leaving your device"}
                            </button>
                            {showPayloadPreview && (
                              <textarea
                                aria-label="Exact payload sent to provider"
                                className="code-area"
                                rows={6}
                                readOnly
                                style={{ marginTop: "0.4rem" }}
                                value={rewritePromptPkg.copyablePrompt}
                              />
                            )}
                          </div>

                          <label
                            style={{
                              display: "flex",
                              alignItems: "flex-start",
                              gap: "0.45rem",
                              fontSize: "0.82rem",
                              marginBottom: "0.75rem",
                              cursor: "pointer",
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={providerConsent}
                              onChange={(e) => setProviderConsent(e.target.checked)}
                            />
                            <span>
                              I understand this sends my draft and measured style guidance to the endpoint above.
                            </span>
                          </label>

                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={
                              !providerConsent ||
                              !providerConfig.endpointUrl.trim() ||
                              !providerConfig.model.trim()
                            }
                            onClick={() => void executeAdapterRewrite("provider")}
                          >
                            Rewrite with provider
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                /* ========== RESULT VIEW (REUSES SAME WORKSPACE) ========== */
                <>
                  <div className="result-header">
                    <h2
                      ref={resultHeadingRef}
                      tabIndex={-1}
                      className="result-title"
                    >
                      Your rewrite
                    </h2>

                    <div className="result-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => void copyToClipboard(rewrittenText, "rewrite")}
                      >
                        Copy rewrite
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-pressed={showOriginalCompare}
                        onClick={() => {
                          setShowOriginalCompare((v) => {
                            const next = !v;
                            setMobilePane(next ? "original" : "rewrite");
                            return next;
                          });
                        }}
                      >
                        {showOriginalCompare ? "Hide original" : "View original"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-subtle"
                        onClick={() => setWorkspaceMode("input")}
                      >
                        Edit inputs
                      </button>
                    </div>
                  </div>

                  {/* Reviewable substance-loss block banner (never silently replaces facts) */}
                  {verification && verification.blockSilentReplace && !substanceWarningDismissed && (
                    <div className="verification-bar is-blocked" role="alert">
                      <div style={{ flex: "1 1 320px" }}>
                        <strong>Hold on — check before using this rewrite.</strong>{" "}
                        {verification.summary}
                      </div>
                      <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                        {lastRunSourceRef.current && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => {
                              if (lastRunSourceRef.current) {
                                void executeAdapterRewrite(lastRunSourceRef.current);
                              }
                            }}
                          >
                            Retry rewrite
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setShowOriginalCompare(true);
                            setMobilePane("original");
                          }}
                        >
                          Compare with original
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-subtle"
                          onClick={() => setSubstanceWarningDismissed(true)}
                        >
                          Keep anyway
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="result-body">
                    {showOriginalCompare && (
                      <div className="mobile-pane-switch" role="group" aria-label="Compare drafts">
                        <button
                          type="button"
                          className="mode-pill"
                          aria-pressed={mobilePane === "rewrite"}
                          onClick={() => setMobilePane("rewrite")}
                        >
                          Your rewrite
                        </button>
                        <button
                          type="button"
                          className="mode-pill"
                          aria-pressed={mobilePane === "original"}
                          onClick={() => setMobilePane("original")}
                        >
                          Original draft
                        </button>
                      </div>
                    )}

                    {showOriginalCompare ? (
                      <div className="result-compare-grid" data-mobile-pane={mobilePane}>
                        <div className="prose-pane prose-pane-rewrite">
                          <div className="prose-pane-label">Your rewrite</div>
                          <p className="prose-output" data-testid="rewrite-output">
                            {rewrittenText}
                          </p>
                        </div>
                        <div className="prose-pane prose-pane-original">
                          <div className="prose-pane-label">Original draft</div>
                          <p className="prose-original" data-testid="original-draft-view">
                            {draftText}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <p className="prose-output" data-testid="rewrite-output">
                        {rewrittenText}
                      </p>
                    )}
                  </div>

                  {verification && (
                    <div
                      className={`verification-bar ${
                        verification.blockSilentReplace
                          ? "is-blocked"
                          : verification.status === "accept"
                            ? "is-ok"
                            : "is-mixed"
                      }`}
                    >
                      <span>
                        {verification.summary}
                        {rewriteEngineLabel ? (
                          <span className="muted"> · {rewriteEngineLabel}</span>
                        ) : null}
                      </span>
                      <button
                        type="button"
                        className="btn-inline"
                        onClick={() => setPageView("analysis")}
                      >
                        Inspect in Analysis
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>
          </main>
        )}

        {statusMessage && (
          <div className="status-toast" role="status" aria-live="polite">
            {statusMessage}
          </div>
        )}
      </div>
    </>
  );
}
