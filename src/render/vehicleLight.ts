import type { Vehicle } from '../game/vehicle';
import type { Layout } from './vehicleLayout';
import type { ModelBuild } from './vehicleModel';

// The "model" look for light rigs: quad bikes, golf carts, hand carts, wheelchairs, beds, wagons, sleds, gun carriages.
// Their templates are frames (collision is the cells); buildVehicleModel (vehicleModel.ts)
// asks lightRig() before falling back to the tidy frame look (vehicleFrame.ts).

export interface LightInfo {
  kind: string;
}

/** Is this (frame) grid one of these, and which? null = not one: it stays a frame. Read from the parts, never the prototype id. */
export function lightRig(_v: Vehicle): LightInfo | null {
  return null;
}

export function buildLight(_v: Vehicle, _L0: Layout, _base: number, info: LightInfo, _far = false): ModelBuild {
  throw new Error(`buildLight: no model for kind ${info.kind}`);
}
