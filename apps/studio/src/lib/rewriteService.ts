import {
  buildRewritePrompt,
  sanitizeRewriteOutput,
  verifyRewriteCandidate,
  type RewritePromptPackage,
  type RewriteVerificationResult,
  type TaskBrief,
  type VoiceProfile,
} from "@prosegrain/core";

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
  webgpuDtype: string;
  wasmDtype: string;
}

export const PINNED_LOCAL_MODEL: LocalModelSpec = {
  id: "onnx-community/Qwen2.5-0.5B-Instruct",
  label: "Qwen2.5 0.5B Instruct (ONNX)",
  license: "Apache-2.0",
  approxDownloadMb: 461,
  webgpuDtype: "q4f16",
  wasmDtype: "q4f16",
};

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
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: number; gpu?: { requestAdapter: () => Promise<{ features?: Set<string>; info?: { vendor?: string; architecture?: string; description?: string } } | null> } }) : null;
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
        const parts = [adapter.info?.vendor, adapter.info?.architecture, adapter.info?.description].filter(Boolean);
        adapterDescription = parts.length > 0 ? parts.join(" · ") : "WebGPU adapter";
      }
    } catch {
      webgpuAvailable = false;
    }
  }

  let recommendedBackend: BrowserInferenceCapability["recommendedBackend"] = "none";
  let summary = "Browser inference is unavailable in this environment.";

  if (webgpuAvailable && workerAvailable) {
    recommendedBackend = "webgpu";
    summary = `WebGPU detected (${adapterDescription ?? "GPU"}). Opt-in local model runs on GPU in a worker.`;
  } else if (wasmAvailable && workerAvailable) {
    recommendedBackend = "wasm";
    summary =
      "WebGPU is not available on this device; opt-in local model can run on CPU (WebAssembly) in a worker, or you can copy the rewrite prompt.";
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
  const { draftText, profile, brief, compactPrompt, engineLabel, signal, onProgress, generate } = params;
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
  if (!endpoint.startsWith("https://") && !endpoint.startsWith("http://127.0.0.1") && !endpoint.startsWith("http://localhost")) {
    throw new Error("Provider endpoint must use https:// (or local http://localhost / 127.0.0.1).");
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
    throw new Error(`Provider returned HTTP ${response.status}${errText ? `: ${errText.slice(0, 140)}` : ""}`);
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
