import { describe, expect, it } from 'vitest';
import { Vehicle } from '../src/game/vehicle';
import type { VehicleDataFile } from '../src/game/vehicle_data';

// Vehicle.renderPose: the pose drawn between 30 Hz sim ticks (src/render/vehicleMesh.ts update).
const vdata = { vehicles: { box: { name: 'box' } } } as unknown as VehicleDataFile;
const at = (x: number, y: number, facing: number) => Object.assign(new Vehicle(vdata, 'box'), { x, y, facing });
const out = { x: 0, y: 0, facing: 0 };

describe('vehicle render pose', () => {
  it('draws the live pose before the first tick', () => {
    expect(at(5, 6, 90).renderPose(0.3, out)).toEqual({ x: 5, y: 6, facing: 90 });
  });

  it('blends from the tick start to the live pose', () => {
    const v = at(10, 10, 270);
    v.markTick();
    v.y -= 0.5;
    expect(v.renderPose(0, out)).toEqual({ x: 10, y: 10, facing: 270 });
    expect(v.renderPose(0.5, out).y).toBeCloseTo(9.75);
    expect(v.renderPose(1, out).y).toBeCloseTo(9.5);
  });

  it('turns the short way across north', () => {
    const v = at(0, 0, 358);
    v.markTick();
    v.facing = 4;
    expect(v.renderPose(0.5, out).facing).toBeCloseTo(1);
    expect(v.renderPose(0.25, out).facing).toBeCloseTo(359.5);
  });

  it('does not sweep across a teleport', () => {
    const v = at(0, 0, 0);
    v.markTick();
    v.x = 100;
    expect(v.renderPose(0.1, out).x).toBe(100);
  });
});
