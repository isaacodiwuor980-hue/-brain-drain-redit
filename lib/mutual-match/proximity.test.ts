import { describe, expect, it } from "vitest";
import {
  H3_RES_LOCAL,
  H3_RES_REGIONAL,
  cellsFromLatLng,
  distanceMetersRes8,
  gridDistanceRes8,
  localRingRes6,
  localRingRes8,
} from "./proximity";

/**
 * Pins the H3 proximity contract: Nairobi coordinates → res-6/res-8 cells,
 * adjacent cells distance 1, cross-hemisphere distance degrades to null
 * (never throws), and every helper fails soft on bad input.
 */

const NAIROBI_LAT = -1.286389;
const NAIROBI_LNG = 36.817223;
// Verified res-8 cell for the Nairobi reference point.
const NAIROBI_RES8 = "887a6e42ddfffff";

describe("cellsFromLatLng", () => {
  it("converts valid coordinates to both cells", () => {
    const cells = cellsFromLatLng(NAIROBI_LAT, NAIROBI_LNG);
    expect(cells).not.toBeNull();
    expect(cells!.res8).toBe(NAIROBI_RES8);
    expect(cells!.res8).toHaveLength(15);
    expect(cells!.res6).toHaveLength(15);
    // res-6 cell is coarser: different index, same prefix family.
    expect(cells!.res6).not.toBe(cells!.res8);
  });

  it("uses the exported resolutions", () => {
    expect(H3_RES_LOCAL).toBe(8);
    expect(H3_RES_REGIONAL).toBe(6);
  });

  it("returns null for out-of-range or non-finite input", () => {
    expect(cellsFromLatLng(91, 0)).toBeNull();
    expect(cellsFromLatLng(-91, 0)).toBeNull();
    expect(cellsFromLatLng(0, 181)).toBeNull();
    expect(cellsFromLatLng(0, -181)).toBeNull();
    expect(cellsFromLatLng(Number.NaN, 0)).toBeNull();
    expect(cellsFromLatLng(0, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("gridDistanceRes8", () => {
  it("returns 0 for the same cell", () => {
    expect(gridDistanceRes8(NAIROBI_RES8, NAIROBI_RES8)).toBe(0);
  });

  it("returns 1 for adjacent cells", () => {
    const [ring] = [localRingRes8(NAIROBI_RES8)];
    const adjacent = ring.find((cell) => cell !== NAIROBI_RES8);
    expect(adjacent).toBeDefined();
    expect(gridDistanceRes8(NAIROBI_RES8, adjacent!)).toBe(1);
  });

  it("degrades to null across hemispheres instead of throwing", () => {
    const newYork = cellsFromLatLng(40.7128, -74.006);
    expect(newYork).not.toBeNull();
    expect(gridDistanceRes8(NAIROBI_RES8, newYork!.res8)).toBeNull();
  });

  it("returns null for missing or invalid cells", () => {
    expect(gridDistanceRes8(null, NAIROBI_RES8)).toBeNull();
    expect(gridDistanceRes8(NAIROBI_RES8, null)).toBeNull();
    expect(gridDistanceRes8("not-a-cell", NAIROBI_RES8)).toBeNull();
    expect(gridDistanceRes8("", "")).toBeNull();
  });
});

describe("distanceMetersRes8", () => {
  it("returns a positive neighbourhood-scale distance", () => {
    const newYork = cellsFromLatLng(40.7128, -74.006);
    const distance = distanceMetersRes8(NAIROBI_RES8, newYork!.res8);
    expect(distance).not.toBeNull();
    // Nairobi → New York is ~12,000 km.
    expect(distance!).toBeGreaterThan(11_000_000);
    expect(distance!).toBeLessThan(13_000_000);
  });

  it("returns ~0 for the same cell", () => {
    expect(distanceMetersRes8(NAIROBI_RES8, NAIROBI_RES8)).toBeCloseTo(0, 5);
  });

  it("fails soft on bad input", () => {
    expect(distanceMetersRes8(null, NAIROBI_RES8)).toBeNull();
    expect(distanceMetersRes8("bogus", NAIROBI_RES8)).toBeNull();
  });
});

describe("localRingRes8", () => {
  it("returns the cell plus its 6 neighbours (7 cells)", () => {
    const ring = localRingRes8(NAIROBI_RES8);
    expect(ring).toHaveLength(7);
    expect(ring).toContain(NAIROBI_RES8);
    expect(new Set(ring).size).toBe(7);
  });

  it("returns empty for missing or invalid cells", () => {
    expect(localRingRes8(null)).toEqual([]);
    expect(localRingRes8("nope")).toEqual([]);
  });
});

describe("localRingRes6", () => {
  it("expands a res-6 cell into its 7-cell metro ring", () => {
    const cells = cellsFromLatLng(NAIROBI_LAT, NAIROBI_LNG);
    const ring = localRingRes6(cells!.res6);
    expect(ring).toHaveLength(7);
    expect(ring).toContain(cells!.res6);
    expect(new Set(ring).size).toBe(7);
  });

  it("returns empty for missing or invalid cells", () => {
    expect(localRingRes6(null)).toEqual([]);
    expect(localRingRes6("invalid")).toEqual([]);
  });
});
