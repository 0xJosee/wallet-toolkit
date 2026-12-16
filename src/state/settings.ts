import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  DEFAULT_SETTINGS,
  isAllowedCustomRpc,
  type Settings,
} from "@/lib/settings";

const LEVELS: Settings["priorityLevel"][] = ["Low", "Medium", "High"];

function applyPatch(cur: Settings, patch: Partial<Settings>): Settings {
  const next = { ...cur };
  if ("customSolRpc" in patch) {
    const v = patch.customSolRpc;
    next.customSolRpc =
      typeof v === "string" && isAllowedCustomRpc(v) ? v : null;
  }
  if ("jupiterApiKey" in patch) {
    const v = patch.jupiterApiKey;
    next.jupiterApiKey = typeof v === "string" && v !== "" ? v : null;
  }
  if (
    patch.dustUsd !== undefined &&
    Number.isFinite(patch.dustUsd) &&
    patch.dustUsd >= 0
  ) {
    next.dustUsd = patch.dustUsd;
  }
  if (
    patch.jupiterRps !== undefined &&
    Number.isFinite(patch.jupiterRps) &&
    patch.jupiterRps > 0
  ) {
    next.jupiterRps = patch.jupiterRps;
  }
  if ("slippageBps" in patch) {
    const v = patch.slippageBps;
    if (v === null) next.slippageBps = null;
    else if (
      typeof v === "number" &&
      Number.isInteger(v) &&
      v >= 0 &&
      v <= 5000
    )
      next.slippageBps = v;
  }
  if (
    patch.maxPriorityMicroLamports !== undefined &&
    Number.isFinite(patch.maxPriorityMicroLamports) &&
    patch.maxPriorityMicroLamports >= 0
  ) {
    next.maxPriorityMicroLamports = patch.maxPriorityMicroLamports;
  }
  if (
    patch.priorityLevel !== undefined &&
    LEVELS.includes(patch.priorityLevel)
  ) {
    next.priorityLevel = patch.priorityLevel;
  }
  return next;
}

interface SettingsState {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      settings: { ...DEFAULT_SETTINGS },
      update: (patch) =>
        set((s) => ({ settings: applyPatch(s.settings, patch) })),
    }),
    {
      name: "wt-settings-v1",
      partialize: (s) => ({ settings: s.settings }),
      merge: (persisted, current) => {
        const stored = (persisted as { settings?: unknown } | undefined)
          ?.settings;
        const patch =
          stored && typeof stored === "object" && !Array.isArray(stored)
            ? (stored as Partial<Settings>)
            : {};
        return {
          ...current,
          settings: applyPatch({ ...DEFAULT_SETTINGS }, patch),
        };
      },
    },
  ),
);
