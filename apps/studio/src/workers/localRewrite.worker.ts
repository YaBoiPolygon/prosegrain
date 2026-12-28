/// <reference lib="webworker" />
/**
 * Dedicated Web Worker for opt-in browser-local voice rewriting via Transformers.js (v3.8.1).
 *
 * Privacy invariant:
 *  - Only spawned after explicit user opt-in.
 *  - Fetches static model weights/configs from Hugging Face Hub via browser cache.
 *  - User writing samples and drafts NEVER appear in any network URL, header, or body.
 */

export interface LocalWorkerRunRequest {
  type: "run";
  requestId: number;
  modelId: string;
  device: "webgpu" | "wasm";
  dtype: "q4f16" | "int8" | "q4";
  systemMessage: string;
  userMessage: string;
  maxNewTokens: number;
}

export type LocalWorkerOutgoing =
  | {
      type: "progress";
      requestId: number;
      phase: "downloading" | "loading" | "rewriting";
      message: string;
      percent?: number;
    }
  | {
      type: "ready";
      requestId: number;
      modelKey: string;
    }
  | {
      type: "result";
      requestId: number;
      rawText: string;
    }
  | {
      type: "error";
      requestId: number;
      message: string;
    };

type TextGenPipeline = (
  input: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  options: Record<string, unknown>
) => Promise<unknown>;

let cachedKey: string | null = null;
let cachedGenerator: TextGenPipeline | null = null;

function post(msg: LocalWorkerOutgoing) {
  self.postMessage(msg);
}

function formatError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/out of memory|oom|allocation failed|memory/i.test(raw)) {
    return "Your browser ran out of memory for the local model. Close other heavy tabs or use Copy & paste / API provider instead.";
  }
  if (/webgpu|adapter|device lost|shader/i.test(raw)) {
    return `WebGPU inference failed (${raw.slice(0, 110)}). You can retry on CPU or use Copy & paste.`;
  }
  if (/network|fetch|failed to fetch|offline|cors/i.test(raw)) {
    return "Could not download the local model weights. Check your connection or use Copy & paste offline.";
  }
  return raw || "Local model inference failed.";
}

self.addEventListener("message", async (event: MessageEvent<LocalWorkerRunRequest>) => {
  const req = event.data;
  if (!req || req.type !== "run") return;

  const { requestId, modelId, device, dtype, systemMessage, userMessage, maxNewTokens } = req;
  const modelKey = `${modelId}::${device}::${dtype}`;

  try {
    if (!cachedGenerator || cachedKey !== modelKey) {
      post({
        type: "progress",
        requestId,
        phase: "loading",
        message: "Loading local inference runtime…",
        percent: 5,
      });

      const transformers = await import("@huggingface/transformers");
      transformers.env.allowLocalModels = false;
      transformers.env.allowRemoteModels = true;
      transformers.env.useBrowserCache = true;

      const fileTotals = new Map<string, number>();
      const fileLoaded = new Map<string, number>();

      const pipelineOptions: Record<string, unknown> = {
        device,
        dtype,
        progress_callback: (ev: {
          status?: string;
          file?: string;
          loaded?: number;
          total?: number;
          progress?: number;
        }) => {
          if (ev.file && typeof ev.total === "number" && ev.total > 0) {
            fileTotals.set(ev.file, ev.total);
          }
          if (ev.file && typeof ev.loaded === "number") {
            fileLoaded.set(ev.file, ev.loaded);
          }
          let totalBytes = 0;
          let loadedBytes = 0;
          for (const [f, tot] of fileTotals.entries()) {
            totalBytes += tot;
            loadedBytes += Math.min(tot, fileLoaded.get(f) ?? 0);
          }
          const pct =
            totalBytes > 0
              ? Math.min(95, Math.max(6, Math.round((loadedBytes / totalBytes) * 90) + 5))
              : typeof ev.progress === "number"
                ? Math.min(95, Math.max(6, Math.round(ev.progress * 0.9) + 5))
                : undefined;

          if (ev.status === "progress" || ev.status === "download" || ev.status === "initiate") {
            const label = ev.file ? ev.file.split("/").pop() : "model weights";
            post({
              type: "progress",
              requestId,
              phase: "downloading",
              message: `Downloading ${label}${pct ? ` (${pct}%)` : "…"}`,
              percent: pct,
            });
          } else if (ev.status === "ready") {
            post({
              type: "progress",
              requestId,
              phase: "loading",
              message: "Initializing local model…",
              percent: 96,
            });
          }
        },
      };

      const gen = (await (
        transformers.pipeline as unknown as (
          task: string,
          model: string,
          opts: Record<string, unknown>
        ) => Promise<TextGenPipeline>
      )("text-generation", modelId, pipelineOptions)) as TextGenPipeline;

      cachedGenerator = gen;
      cachedKey = modelKey;
      post({ type: "ready", requestId, modelKey });
    }

    post({
      type: "progress",
      requestId,
      phase: "rewriting",
      message:
        device === "webgpu"
          ? "Rewriting locally on WebGPU…"
          : "Rewriting locally on CPU (WebAssembly — may take 1–2 min)…",
      percent: 65,
    });

    const output = await cachedGenerator(
      [
        { role: "system", content: systemMessage },
        { role: "user", content: userMessage },
      ],
      {
        max_new_tokens: maxNewTokens,
        do_sample: false,
        return_full_text: false,
      }
    );

    let rawText = "";
    if (Array.isArray(output) && output[0] && typeof output[0] === "object") {
      const genText = (output[0] as { generated_text?: unknown }).generated_text;
      if (typeof genText === "string") {
        rawText = genText;
      } else if (Array.isArray(genText)) {
        const last = genText[genText.length - 1] as { content?: string } | undefined;
        rawText = typeof last?.content === "string" ? last.content : "";
      }
    }

    if (!rawText.trim()) {
      throw new Error("Local model returned an empty rewrite.");
    }

    post({ type: "result", requestId, rawText });
  } catch (err) {
    post({ type: "error", requestId, message: formatError(err) });
  }
});
