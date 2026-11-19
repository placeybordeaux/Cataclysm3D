import type { Vehicle } from '../game/vehicle';
import type { Layout } from './vehicleLayout';
import type { ModelBuild } from './vehicleModel';

// The "model" look for watercraft: canoes, kayaks, rafts, motor boats, sailing ships, cutters, barges, hovercraft.
// Their templates are frames (collision is the cells); buildVehicleModel (vehicleModel.ts)
// asks boatHull() before falling back to the tidy frame look (vehicleFrame.ts).

export interface BoatInfo {
  kind: string;
}

/** Is this (frame) grid one of these, and which? null = not one: it stays a frame. Read from the parts, never the prototype id. */
export function boatHull(_v: Vehicle): BoatInfo | null {
  return null;
}

export function buildBoat(_v: Vehicle, _L0: Layout, _base: number, info: BoatInfo, _far = false): ModelBuild {
  throw new Error(`buildBoat: no model for kind ${info.kind}`);
}
