import {
  buildRewritePrompt,
  sanitizeRewriteOutput,
  verifyRewriteCandidate,
  type RewritePromptPackage,
  type RewriteVerificationResult,
  type TaskBrief,
  type VoiceProfile,
} from "@prosegrain/core";
import type {
  LocalWorkerOutgoing,
  LocalWorkerRunRequest,
} from "../workers/localRewrite.worker";

export interface BrowserInferenceCapability {
  secureContext: boolean;
  webgpuAvailable: boolean;
  hasShaderF16: boolean;
  wasmAvailable: boolean;
  workerAvailable: boolean;
  deviceMemoryGb: number | null;
  adapterDescription: string | null;
  recommendedBackend: "webgpu" | "wasm" | "none";
  summary: string;
}

export interface LocalModelSpec {
  id: string;
  label: string;
  license: string;
  approxDownloadMb: number;
  device: "webgpu" | "wasm";
  dtype: "q4f16" | "int8" | "q4";
  runtimeNote: string;
}

export const LOCAL_MODELS: Record<"webgpu" | "wasm", LocalModelSpec> = {
  webgpu: {
    id: "onnx-community/Qwen2.5-0.5B-Instruct",
    label: "Qwen2.5 0.5B Instruct (ONNX q4f16)",
    license: "Apache-2.0",
    approxDownloadMb: 467,
    device: "webgpu",
    dtype: "q4f16",
    runtimeNote: "Runs on your GPU via WebGPU in a background worker.",
  },
  wasm: {
    id: "HuggingFaceTB/SmolLM2-360M-Instruct",
    label: "SmolLM2 360M Instruct (ONNX int8)",
    license: "Apache-2.0",
    approxDownloadMb: 350,
    device: "wasm",
    dtype: "int8",
    runtimeNote:
      "Runs on CPU via WebAssembly in a background worker (~1–2 min per draft, ~1.5 GB RAM).",
  },
};

export function selectLocalModelForCapability(
  capability: BrowserInferenceCapability | null
): LocalModelSpec | null {
  if (!capability || capability.recommendedBackend === "none") return null;
  return capability.recommendedBackend === "webgpu" ? LOCAL_MODELS.webgpu : LOCAL_MODELS.wasm;
}

export interface RewriteProgress {
  phase: "checking" | "downloading" | "loading" | "rewriting" | "retrying" | "verifying";
  message: string;
  percent?: number;
}

export interface RewriteRunResult {
  candidateText: string;
  verification: RewriteVerificationResult;
  promptPackage: RewritePromptPackage;
  attempts: number;
  engineLabel: string;
  elapsedMs: number;
}

export interface ProviderConfig {
  endpointUrl: string;
  model: string;
  /** Strictly held in React memory only — never persisted to storage, URLs, or logs. */
  apiKey: string;
}

export type RewriteGeneratorFn = (
  prompt: RewritePromptPackage,
  signal: AbortSignal,
  onProgress: (p: RewriteProgress) => void
) => Promise<string>;

declare global {
  interface Window {
    /** Optional Playwright/CI deterministic test adapter (never set in production). */
    __PROSEGRAIN_TEST_REWRITER__?: (
      prompt: RewritePromptPackage
    ) => Promise<string> | string;
  }
}

export async function detectBrowserInferenceCapabilities(): Promise<BrowserInferenceCapability> {
  const secureContext = typeof window !== "undefined" ? Boolean(window.isSecureContext) : false;
  const wasmAvailable = typeof WebAssembly === "object";
  const workerAvailable = typeof Worker !== "undefined";
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & {
          deviceMemory?: number;
          gpu?: {
            requestAdapter: () => Promise<{
              features?: Set<string>;
              info?: { vendor?: string; architecture?: string; description?: string };
            } | null>;
          };
        })
      : null;
  const deviceMemoryGb = typeof nav?.deviceMemory === "number" ? nav.deviceMemory : null;

  let webgpuAvailable = false;
  let hasShaderF16 = false;
  let adapterDescription: string | null = null;

  if (secureContext && nav?.gpu && typeof nav.gpu.requestAdapter === "function") {
    try {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) {
        webgpuAvailable = true;
        hasShaderF16 = Boolean(adapter.features?.has?.("shader-f16"));
        const parts = [
          adapter.info?.vendor,
          adapter.info?.architecture,
          adapter.info?.description,
        ].filter(Boolean);
        adapterDescription = parts.length > 0 ? parts.join(" · ") : "WebGPU adapter";
      }
    } catch {
      webgpuAvailable = false;
    }
  }

  let recommendedBackend: BrowserInferenceCapability["recommendedBackend"] = "none";
  let summary = "Browser-local model inference is unavailable in this environment.";

  if (webgpuAvailable && workerAvailable) {
    recommendedBackend = "webgpu";
    summary = `WebGPU detected (${adapterDescription ?? "GPU"}). Opt-in local model runs on GPU in a dedicated worker.`;
  } else if (wasmAvailable && workerAvailable) {
    recommendedBackend = "wasm";
    summary =
      "WebGPU is not available on this device. You can run the smaller 350 MB model on CPU (slower, ~1–2 min) or use Copy & paste / an API provider.";
  }

  return {
    secureContext,
    webgpuAvailable,
    hasShaderF16,
    wasmAvailable,
    workerAvailable,
    deviceMemoryGb,
    adapterDescription,
    recommendedBackend,
    summary,
  };
}

/**
 * Lazily-spawned Web Worker manager for opt-in browser-local inference.
 * Zero worker or Transformers.js bytes load until `run()` is explicitly invoked.
 */
export class LocalRewriteWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private loadedModelKey: string | null = null;

  public isModelReady(spec: LocalModelSpec): boolean {
    return this.loadedModelKey === `${spec.id}::${spec.device}::${spec.dtype}`;
  }

  public terminate(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.loadedModelKey = null;
  }

  public run(params: {
    spec: LocalModelSpec;
    prompt: RewritePromptPackage;
    draftWordCount: number;
    signal: AbortSignal;
    onProgress: (p: RewriteProgress) => void;
  }): Promise<string> {
    const { spec, prompt, draftWordCount, signal, onProgress } = params;

    if (signal.aborted) {
      return Promise.reject(new DOMException("Rewrite cancelled", "AbortError"));
    }

    if (!this.worker) {
      this.worker = new Worker(
        new URL("../workers/localRewrite.worker.ts", import.meta.url),
        { type: "module" }
      );
    }

    const activeWorker = this.worker;
    const requestId = this.nextRequestId++;
    const maxNewTokens = Math.min(480, Math.max(160, Math.round(draftWordCount * 1.85) + 40));

    return new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        activeWorker.removeEventListener("message", handleMessage);
        activeWorker.removeEventListener("error", handleError);
        signal.removeEventListener("abort", handleAbort);
      };

      const handleAbort = () => {
        cleanup();
        // Immediately terminate worker to stop CPU/GPU work and free RAM
        this.terminate();
        reject(new DOMException("Rewrite cancelled", "AbortError"));
      };

      const handleError = (event: ErrorEvent) => {
        cleanup();
        this.terminate();
        reject(new Error(event.message || "Local rewrite worker crashed."));
      };

      const handleMessage = (event: MessageEvent<LocalWorkerOutgoing>) => {
        const msg = event.data;
        if (!msg || msg.requestId !== requestId) return;

        if (msg.type === "progress") {
          onProgress({
            phase: msg.phase,
            message: msg.message,
            percent: msg.percent,
          });
        } else if (msg.type === "ready") {
          this.loadedModelKey = msg.modelKey;
        } else if (msg.type === "result") {
          cleanup();
          resolve(msg.rawText);
        } else if (msg.type === "error") {
          cleanup();
          reject(new Error(msg.message));
        }
      };

      activeWorker.addEventListener("message", handleMessage);
      activeWorker.addEventListener("error", handleError);
      signal.addEventListener("abort", handleAbort, { once: true });

      const payload: LocalWorkerRunRequest = {
        type: "run",
        requestId,
        modelId: spec.id,
        device: spec.device,
        dtype: spec.dtype,
        systemMessage: prompt.systemMessage,
        userMessage: prompt.userMessage,
        maxNewTokens,
      };
      activeWorker.postMessage(payload);
    });
  }
}

/**
 * Runs a bounded rewrite (max 1 automatic correction retry if key facts/numbers/qualifiers
 * were dropped) with strict cancellation and independent substantive verification.
 */
export async function runBoundedRewrite(params: {
  draftText: string;
  profile: VoiceProfile;
  brief?: TaskBrief;
  compactPrompt?: boolean;
  engineLabel: string;
  signal: AbortSignal;
  onProgress: (p: RewriteProgress) => void;
  generate: RewriteGeneratorFn;
  maxAttempts?: number;
}): Promise<RewriteRunResult> {
  const { draftText, profile, brief, compactPrompt, engineLabel, signal, onProgress, generate } =
    params;
  const maxAttempts = Math.min(2, Math.max(1, params.maxAttempts ?? 2));
  const t0 = performance.now();

  let retryFeedback: string | undefined;
  let lastResult: RewriteRunResult | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal.aborted) {
      throw new DOMException("Rewrite cancelled", "AbortError");
    }

    const promptPackage = buildRewritePrompt(draftText, profile, {
      brief,
      compact: compactPrompt,
      includeQuotedExemplars: true,
      retryFeedback,
    });

    onProgress({
      phase: attempt === 1 ? "rewriting" : "retrying",
      message:
        attempt === 1
          ? `Rewriting in your voice (${engineLabel})…`
          : `Retrying to restore missing details (${attempt}/${maxAttempts})…`,
    });

    const raw = await generate(promptPackage, signal, onProgress);
    if (signal.aborted) {
      throw new DOMException("Rewrite cancelled", "AbortError");
    }

    onProgress({ phase: "verifying", message: "Checking facts, numbers, and voice match…" });
    const candidateText = sanitizeRewriteOutput(raw);
    const verification = verifyRewriteCandidate(draftText, candidateText, profile, { brief });

    lastResult = {
      candidateText,
      verification,
      promptPackage,
      attempts: attempt,
      engineLabel,
      elapsedMs: Math.round(performance.now() - t0),
    };

    if (!verification.blockSilentReplace) {
      return lastResult;
    }

    // Prepare concrete correction feedback for bounded retry
    const missing = [
      ...verification.missingCriticalInvariants.map((i) => i.value),
      ...verification.droppedBriefFacts.flatMap((f) => f.missingTerms),
    ];
    if (missing.length > 0) {
      retryFeedback = `Your previous rewrite dropped these required items from the original draft: ${[
        ...new Set(missing),
      ].join(", ")}. Keep every one of them accurately while rewriting.`;
    } else {
      retryFeedback =
        "Return the complete rewritten draft prose with all original points preserved and no preamble.";
    }
  }

  return lastResult!;
}

/**
 * Optional BYOK OpenAI-compatible chat completions request.
 * Only called after explicit user consent and payload review; API key is never stored or logged.
 */
export async function callOpenAiCompatibleProvider(
  config: ProviderConfig,
  prompt: RewritePromptPackage,
  signal: AbortSignal
): Promise<string> {
  const endpoint = config.endpointUrl.trim();
  if (
    !endpoint.startsWith("https://") &&
    !endpoint.startsWith("http://127.0.0.1") &&
    !endpoint.startsWith("http://localhost")
  ) {
    throw new Error(
      "Provider endpoint must use https:// (or local http://localhost / 127.0.0.1)."
    );
  }
  if (!config.model.trim()) {
    throw new Error("Enter a model name for your provider.");
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model: config.model.trim(),
      temperature: 0.4,
      messages: [
        { role: "system", content: prompt.systemMessage },
        { role: "user", content: prompt.userMessage },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(
      `Provider returned HTTP ${response.status}${errText ? `: ${errText.slice(0, 140)}` : ""}`
    );
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Provider response did not include rewritten text.");
  }
  return content;
}
