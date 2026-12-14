// The compute host for a provider (compute/types.ts): which client runs a task, by the provider the person chose in
// Preferences › Compute. The cloud providers run `svg.vectorize` only; the bridge runs whatever its adapters take,
// `aero.*` included.

import { ComputeError } from "./errors.js";
import { bridgeHealth, runOnBridge } from "./bridgeClient.js";
import { checkSpace, vectorizeSpace } from "./hfSpace.js";
import { checkOpenAiChat, vectorizeOpenAiChat, type OpenAiChatTarget } from "./openaiChat.js";
import type { ComputeEnv, ComputeHost, ComputeTask, ProviderConfig, RunOptions, SvgVectorizeInput, TaskOutput } from "./types.js";

/** What a provider's settings lack before it can run, or null. */
export function missingSetting(c: ProviderConfig): string | null {
  switch (c.kind) {
    case "hfEndpoint":
      return !c.baseUrl.trim() ? "the Endpoint's URL" : !c.model.trim() ? "the model name" : null;
    case "hfSpace":
      return !c.space.trim() ? "the Space" : null;
    case "bridge":
      return !c.url.trim() ? "the bridge's address" : !c.token ? "pairing with the bridge" : null;
  }
}

export const PROVIDER_LABELS: Readonly<Record<ProviderConfig["kind"], string>> = { hfEndpoint: "HF Endpoint", hfSpace: "HF Space", bridge: "Local bridge" };

export function createComputeHost(config: ProviderConfig, env: ComputeEnv): ComputeHost {
  const unsupported = (kind: string) => new ComputeError("unsupported", `${PROVIDER_LABELS[config.kind]} runs Unlimited-SVG only, not ${kind}: run it through the local bridge with an adapter for it.`);
  const endpoint = (): OpenAiChatTarget => {
    if (config.kind !== "hfEndpoint") throw new Error("not an endpoint");
    return { baseUrl: config.baseUrl, model: config.model, token: config.token, who: "the HF Endpoint", provider: "hfEndpoint" };
  };
  const ready = () => {
    const missing = missingSetting(config);
    if (missing) throw new ComputeError(config.kind === "bridge" && missing.startsWith("pairing") ? "auth" : "not_configured", `${PROVIDER_LABELS[config.kind]} needs ${missing}: set it in Preferences › Compute.`);
  };
  return {
    describe() {
      switch (config.kind) {
        case "hfEndpoint":
          return `HF Endpoint ${config.baseUrl}`;
        case "hfSpace":
          return `HF Space ${config.space}`;
        case "bridge":
          return `local bridge ${config.url}`;
      }
    },
    async run<T extends ComputeTask>(task: T, options: RunOptions = {}): Promise<TaskOutput<T>> {
      ready();
      if (config.kind === "bridge") return runOnBridge(env, config.url, config.token, task, options);
      if (task.kind !== "svg.vectorize") throw unsupported(task.kind);
      const input = task.input as SvgVectorizeInput;
      const out = config.kind === "hfEndpoint" ? await vectorizeOpenAiChat(env, endpoint(), input, options) : await vectorizeSpace(env, config.space, config.token, input, options);
      return out as TaskOutput<T>;
    },
    async check(options = {}) {
      const missing = missingSetting(config);
      if (missing && !(config.kind === "bridge" && missing.startsWith("pairing"))) throw new ComputeError("not_configured", `${PROVIDER_LABELS[config.kind]} needs ${missing}.`);
      switch (config.kind) {
        case "hfEndpoint":
          return checkOpenAiChat(env, endpoint(), options.signal);
        case "hfSpace":
          return checkSpace(env, config.space, config.token, options.signal);
        case "bridge": {
          const h = await bridgeHealth(env, config.url, config.token, options.signal);
          if (!h.paired) return `nuocad-bridge ${h.version} answers, but NuoCAD is not paired with it: enter the code it printed and press Pair.`;
          const adapters = h.adapters ?? [];
          if (!adapters.length) return `nuocad-bridge ${h.version} answers, but has no adapters: add one to its config file (docs/compute-bridge.md).`;
          return `nuocad-bridge ${h.version} answers. Adapters: ${adapters.map((a) => `${a.name} (${a.kinds.join(", ")}): ${a.status}${a.detail ? `, ${a.detail}` : ""}`).join("; ")}.`;
        }
      }
    },
  };
}
