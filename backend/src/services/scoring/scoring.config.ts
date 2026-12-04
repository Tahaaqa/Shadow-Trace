export const scoreModelVersion = "1.0" as const;

export const scoringWeights = {
  breach: 0.35,
  linkability: 0.25,
  sensitivity: 0.2,
  visibility: 0.1,
  recency: 0.1,
} as const;

export const severityWeight: Record<string, number> = {
  low: 0.25,
  medium: 0.5,
  high: 0.75,
  critical: 1.0,
};

export const categorySensitivity: Record<string, number> = {
  breach: 0.9,
  exposure: 0.5,
  infrastructure: 0.2,
  other: 0.2,
};

export const scoringConstants = {
  linkabilityK: 0.15,
  visibilitySaturation: 6,
  recencyHalfLifeDays: 90,
} as const;

export type ScoreBand = "Low" | "Moderate" | "High" | "Critical";

export const getBand = (score: number): ScoreBand => {
  if (score <= 24) return "Low";
  if (score <= 49) return "Moderate";
  if (score <= 74) return "High";
  return "Critical";
};
