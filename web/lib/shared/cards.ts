// What the slab label shows. Taken from the fixture documents (fixtures/packs.yaml);
// every name is invented.

export interface CardFace {
  assetId: string;
  name: string;
  variant: string | null;
  set: string;
  number: string;
  grade: string;
  gradeWord: string;
  certificate: string;
  grader: string;
  custodian: string;
  shares: number;
  /** Listing price per share, minor units. */
  pricePerShareMinor: number;
  currency: string;
  forSale: boolean;
  art: "cindermaw" | "pebblewhisk";
}

export const CARDS: Record<string, CardFace> = {
  "INQ-CL-2026-0001": {
    assetId: "INQ-CL-2026-0001",
    name: "Cindermaw",
    variant: "Holographic",
    set: "Stormglass Genesis 1st Edition",
    number: "014/150",
    grade: "9.5",
    gradeWord: "Gem Mint",
    certificate: "VLG-48213907",
    grader: "Vaultline Grading",
    custodian: "Halden Vault Co.",
    shares: 400,
    pricePerShareMinor: 12000,
    currency: "USD",
    forSale: true,
    art: "cindermaw",
  },
  "INQ-CL-2026-0002": {
    assetId: "INQ-CL-2026-0002",
    name: "Pebblewhisk",
    variant: null,
    set: "Stormglass Genesis",
    number: "088/150",
    grade: "8.5",
    gradeWord: "Near Mint",
    certificate: "VLG-50177342",
    grader: "Vaultline Grading",
    custodian: "Halden Vault Co.",
    shares: 100,
    pricePerShareMinor: 1200,
    currency: "USD",
    forSale: false,
    art: "pebblewhisk",
  },
};
