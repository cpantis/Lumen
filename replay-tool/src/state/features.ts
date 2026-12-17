/**
 * Feature flags for staged delivery.
 *
 * Every view is shown by default (UI coverage UI-01: the PASS/FAIL per requirement, the
 * safety impact and the bug editor are the core of the test engineer's work, so hiding
 * them made tasks T1, T2, T4–T6 impossible without knowing a URL switch).
 *
 * `?features=basic` keeps only the replay and analysis views (Inventory, Causality &
 * latency, Content quality, FOV consistency), remembered in this browser, for a
 * reduced delivery; `?features=default` (or `?features=all`) goes back to every view.
 */
export interface Features {
  /** "Requirements & tests" view, requirement-violation shading on the timeline, FAIL badge */
  requirements: boolean;
  /** "Safety" view */
  safety: boolean;
  /** "Bugs & notes" view, Bug / note buttons and shortcuts, bug editor */
  issues: boolean;
}

const ALL: Features = { requirements: true, safety: true, issues: true };
const BASIC: Features = { requirements: false, safety: false, issues: false };
const DEFAULT_FEATURES: Features = ALL;
const KEY = "stamptrace.features";

function resolve(): Features {
  try {
    const q = new URLSearchParams(location.search).get("features");
    if (q === "basic") localStorage.setItem(KEY, "basic");
    if (q === "default" || q === "all") localStorage.removeItem(KEY);
    if (localStorage.getItem(KEY) === "basic") return BASIC;
  } catch {
    /* storage blocked: defaults */
  }
  return DEFAULT_FEATURES;
}

export const features: Features = typeof window === "undefined" ? DEFAULT_FEATURES : resolve();

import type { ViewName } from "./store";

const ALL_VIEWS: ViewName[] = ["replay", "inventory", "causality", "quality", "consistency", "requirements", "safety", "issues"];

/** Views shown in the navigation (in order), given the enabled features. */
export function visibleViews(): ViewName[] {
  return ALL_VIEWS.filter((v) => (v === "requirements" ? features.requirements : v === "safety" ? features.safety : v === "issues" ? features.issues : true));
}

/** True when a view can be opened (hidden views fall back to the replay). */
export function viewEnabled(v: ViewName): boolean {
  return v === "styleguide" || visibleViews().includes(v);
}
