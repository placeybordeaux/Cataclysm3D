import type { Vehicle } from '../game/vehicle';
import type { Layout } from './vehicleLayout';
import type { ModelBuild } from './vehicleModel';

// The "model" look for aircraft: fixed-wing planes, jets, helicopters (and their wrecks), blimps and airships.
// Their templates are frames (collision is the cells); buildVehicleModel (vehicleModel.ts)
// asks aircraft() before falling back to the tidy frame look (vehicleFrame.ts).

export interface AirInfo {
  kind: string;
}

/** Is this (frame) grid one of these, and which? null = not one: it stays a frame. Read from the parts, never the prototype id. */
export function aircraft(_v: Vehicle): AirInfo | null {
  return null;
}

export function buildAir(_v: Vehicle, _L0: Layout, _base: number, info: AirInfo, _far = false): ModelBuild {
  throw new Error(`buildAir: no model for kind ${info.kind}`);
}
