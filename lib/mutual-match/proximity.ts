/**
 * Hyper-local proximity helpers built on Uber H3 (h3-js).
 *
 * The API server converts a one-time geolocation opt-in into two cells
 * (resolution 8 ≈ 0.7 km², resolution 6 ≈ 36 km²) and stores only those
 * strings — raw coordinates never reach the database. Ranking uses the
 * res-8 grid distance between two users' cells.
 *
 * All functions fail soft: bad input yields null (unknown), never a throw,
 * because proximity is one weighted component and an unlocatable user must
 * degrade to "no proximity evidence", not to a 500.
 */

import { cellToLatLng, gridDisk, gridDistance, isValidCell, latLngToCell } from "h3-js";

export const H3_RES_LOCAL = 8;
export const H3_RES_REGIONAL = 6;

export interface H3Cells {
  res8: string;
  res6: string;
}

/**
 * Converts raw coordinates to the two stored H3 cells.
 * Returns null for out-of-range or non-finite input.
 */
export function cellsFromLatLng(lat: number, lng: number): H3Cells | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  try {
    return {
      res8: latLngToCell(lat, lng, H3_RES_LOCAL),
      res6: latLngToCell(lat, lng, H3_RES_REGIONAL),
    };
  } catch {
    return null;
  }
}

/**
 * Grid distance in cells between two res-8 cells, or null when either cell
 * is missing/invalid or the cells are too far apart for grid distance
 * (H3 throws beyond ~half the globe — treat that as "far, distance unknown"
 * → null, which the scorer reads as no proximity evidence).
 */
export function gridDistanceRes8(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  if (!isValidCell(a) || !isValidCell(b)) return null;
  if (a === b) return 0;
  try {
    const distance = gridDistance(a, b);
    return Number.isFinite(distance) ? distance : null;
  } catch {
    return null;
  }
}

/**
 * Approximate great-circle metres between the centres of two res-8 cells.
 * Cell centres are ~0.5 km apart at this resolution, so the value is a
 * neighbourhood-scale estimate for display ("~600 m away"), never a
 * turn-by-turn coordinate. Returns null when either cell is unusable.
 */
export function distanceMetersRes8(a: string | null, b: string | null): number | null {
  if (!a || !b || !isValidCell(a) || !isValidCell(b)) return null;
  try {
    const [lat1, lng1] = cellToLatLng(a);
    const [lat2, lng2] = cellToLatLng(b);
    return haversineMetres(lat1, lng1, lat2, lng2);
  } catch {
    return null;
  }
}

/**
 * The caller's immediate res-8 ring (their cell plus 6 neighbours) — the
 * candidate prefilter for hyper-local discovery. Invalid input → empty.
 */
export function localRingRes8(cell: string | null): string[] {
  return localRing(cell);
}

/**
 * The caller's res-6 ring (metro-scale prefilter, ~36 km² cells). Same
 * one-ring expansion as res 8; invalid input → empty.
 */
export function localRingRes6(cell: string | null): string[] {
  return localRing(cell);
}

function localRing(cell: string | null): string[] {
  if (!cell || !isValidCell(cell)) return [];
  try {
    return gridDisk(cell, 1);
  } catch {
    return [];
  }
}

const EARTH_RADIUS_M = 6_371_000;
const toRad = (deg: number) => (deg * Math.PI) / 180;

function haversineMetres(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}
