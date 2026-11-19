import type { Vehicle } from '../game/vehicle';
import type { Layout } from './vehicleLayout';
import type { ModelBuild } from './vehicleModel';

// The "model" look for rail vehicles: draisines, trams, passenger cars, hoppers, the miniature loco, the trolley.
// Their templates are frames (collision is the cells); buildVehicleModel (vehicleModel.ts)
// asks railCar() before falling back to the tidy frame look (vehicleFrame.ts).

export interface RailInfo {
  kind: string;
}

/** Is this (frame) grid one of these, and which? null = not one: it stays a frame. Read from the parts, never the prototype id. */
export function railCar(_v: Vehicle): RailInfo | null {
  return null;
}

export function buildRail(_v: Vehicle, _L0: Layout, _base: number, info: RailInfo, _far = false): ModelBuild {
  throw new Error(`buildRail: no model for kind ${info.kind}`);
}
