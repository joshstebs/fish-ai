// Feature entitlement map: the single place that names what is free, what
// is Pro today, and what is PLANNED as a future Pro addition.
//
// Rules this file exists to protect:
// - Every feature users get free today stays free. FREE_FEATURES is the
//   record of that promise; nothing may move from it into a Pro list.
// - PLANNED_PRO_ADDITIONS are preparation only (2026-11-29 differentiation
//   package): they name candidate Pro additions so the launch decision has
//   concrete options. They are feature-flagged OFF, nothing in the app
//   gates on them yet, and building them is a separate owner-approved
//   step. They are additions (new capability), not reclassifications of
//   existing free features: the free insights and report modules keep
//   working for everyone; the planned additions are the advanced tier
//   built on top of the same catch-log data.

export interface FeatureDef {
  id: string;
  name: string;
  /** Where the capability lives today, or 'planned' when it does not exist yet. */
  source: string;
}

/** Everything that is free today. This list may only grow. */
export const FREE_FEATURES: FeatureDef[] = [
  { id: 'catch-log', name: 'Catch logging and history', source: 'src/utils/catchLogHelpers.ts + local storage' },
  { id: 'insights-basic', name: 'Personal learning loop insights (best hours, lures, spots, PBs)', source: 'src/utils/insights.ts' },
  { id: 'fish-report', name: "Today's fish report (weather + solunar conditions scoring)", source: 'src/utils/report.ts' },
  { id: 'solunar', name: 'Solunar and moon-phase calculations', source: 'src/utils/solunar.ts' },
  { id: 'spot-map', name: 'Spot map and Ontario lake data', source: 'src/utils/mapData.ts + /api/ontario-data' },
  { id: 'weather', name: 'Live fishing weather', source: 'src/utils/weather.ts' },
  { id: 'assistant', name: 'Fishing assistant (non-vision)', source: 'src/utils/assistant.ts' },
  { id: 'merch-shop', name: 'Merch shop', source: 'public/merch.html' },
];

/** What Pro actually gates today: the AI vision analysis route. */
export const CURRENT_PRO_FEATURES: FeatureDef[] = [
  { id: 'ai-fish-analysis', name: 'AI fish identification, size/weight estimation, confidence and size-limit guidance', source: 'POST /api/ai/analyze-fish (subscription-gated in server/app.ts)' },
];

export interface PlannedProAddition extends FeatureDef {
  /** Data the addition needs; all of it already exists in the client-side catch log. */
  dataNeeds: string;
  effortEstimate: string;
}

/**
 * Candidate Pro additions, prepared 2026-11-29. NOT built, NOT gated,
 * flag is OFF. See LAUNCH-CHECKLIST.md for the decision package.
 */
export const PLANNED_PRO_ADDITIONS: PlannedProAddition[] = [
  {
    id: 'advanced-personalized-insights',
    name: 'Advanced personalized insights (per-species pattern mining, condition matching, next-trip recommendations from your own history)',
    source: 'planned',
    dataNeeds: 'Catch log history already stored client-side (species, lure, spot, conditions, timestamps); extends src/utils/insights.ts',
    effortEstimate: 'Medium: new analysis module plus one insights view; no server or schema work',
  },
  {
    id: 'historical-catch-analysis',
    name: 'Historical catch analysis (season-over-season trends, spot and lure performance over time)',
    source: 'planned',
    dataNeeds: 'Same client-side catch log history, grouped by season; extends src/utils/insights.ts aggregations',
    effortEstimate: 'Small to medium: aggregation functions plus charts in the existing insights surface',
  },
  {
    id: 'season-reports',
    name: 'Season reports (shareable end-of-season summary: totals, PBs, best spots, species breakdown)',
    source: 'planned',
    dataNeeds: 'Same client-side catch log history; builds on src/utils/report.ts and fishReportData.ts',
    effortEstimate: 'Small: a report generator plus a share/export view; no new data collection',
  },
];

/** Master switch for the planned additions. Must stay false until the
 *  owner approves building and gating them. */
export const PRO_ADDITIONS_ENABLED = false;

export function isPlannedProAddition(id: string): boolean {
  return PLANNED_PRO_ADDITIONS.some((f) => f.id === id);
}

export function isFreeFeature(id: string): boolean {
  return FREE_FEATURES.some((f) => f.id === id);
}
