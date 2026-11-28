// The property listing, from the real-estate fixture (fixtures/packs.yaml). Synthetic sample data.

export interface PlotFace {
  assetId: string;
  name: string;
  survey: string;
  place: string;
  owner: string;
  units: number;
  /** Listing price per unit, minor units (paise). NAV per unit of the clean pack. */
  pricePerUnitMinor: number;
  currency: string;
}

export const PLOT: PlotFace = {
  assetId: "INQ-IN-2026-0001",
  name: "Plot in Mumbai",
  survey: "MND/112/4B",
  place: "Mumbai",
  owner: "Shakti Holdings Pvt Ltd",
  units: 1000,
  pricePerUnitMinor: 1250000,
  currency: "INR",
};
