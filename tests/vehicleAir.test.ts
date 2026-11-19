import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { Rng } from '../src/core/rng';
import type { GameData } from '../src/data/types';
import { spawnVehicle, type Vehicle } from '../src/game/vehicle';
import type { VehicleDataFile } from '../src/game/vehicle_data';
import { aircraft, type AirKind } from '../src/render/vehicleAir';
import { buildVehicleModel, type ModelBuild } from '../src/render/vehicleModel';
import { loadNodeData } from '../tools/lib/node_data';

let data: GameData;
let vdata: VehicleDataFile;

beforeAll(() => {
  data = loadNodeData().game;
  vdata = JSON.parse(readFileSync(resolve('public/data/vehicles.json'), 'utf8'));
});

const make = (id: string, status = 0, seed = 1): Vehicle => spawnVehicle(vdata, data, id, { x: 0.5, y: 0.5, z: 0, facing: 0, fuel: 50, status, rng: new Rng(seed) });

/** Every BN aircraft prototype and the kind its parts should read as. */
const KINDS: Record<string, AirKind> = {
  plane_small: 'plane', plane_small_wood: 'plane', biplane_wood: 'plane', motorcycle_plane: 'plane', passenger_plane: 'plane', cargo_plane: 'plane', floatplane_small: 'plane',
  minijet: 'jet', commercial_airliner: 'jet', commercial_airliner_cargo: 'jet',
  plane_f35_lightning: 'fighter', plane_av8_harrier: 'fighter', plane_f15e_eagle: 'fighter',
  plane_f35_lightning_wreckage: 'fighter', plane_av8_harrier_wreckage: 'fighter', plane_f15e_eagle_wreckage: 'fighter',
  '2seater2': 'helicopter', '2seater2_scenario': 'helicopter', '2seater2_Wreck': 'helicopter',
  SmallFlier1: 'helicopter', SmallFlier2: 'helicopter', SmallFlier3: 'helicopter', Smallflier1_Wreck: 'helicopter', SmallFlier2_Wreck: 'helicopter', SmallFlier3_Wreck: 'helicopter',
  Medevac1: 'helicopter', Medevac2: 'helicopter', Medevac1_Wreck: 'helicopter', Medevac2_Wreck: 'helicopter',
  helicopter_apache_1a: 'helicopter', helicopter_apache_1b: 'helicopter', helicopter_apache_1c: 'helicopter',
  helicopter_atomic: 'helicopter', helicopter_atomic_wreck: 'helicopter',
  helicopter_osprey_2a: 'helicopter', helicopter_osprey_2b: 'helicopter', helicopter_osprey_2c: 'helicopter',
  helicopter_blackhawk_3a: 'helicopter', helicopter_blackhawk_3b: 'helicopter', helicopter_blackhawk_3c: 'helicopter', helicopter_gyro: 'helicopter',
  blimp: 'airship', airship: 'airship', airboat: 'airship', aircanoe: 'airship',
};

const geos = (m: ModelBuild) => [m.parts, m.roof, m.glass, m.lamps, m.tails, m.beacons].filter((g): g is THREE.BufferGeometry => !!g);
const tris = (m: ModelBuild) => geos(m).reduce((s, g) => s + g.getIndex()!.count / 3, 0);

/** Bounds of the model's vertices with y in [yLo, yHi); every coordinate must be finite. */
function bounds(m: ModelBuild, yLo = -Infinity, yHi = Infinity): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const g of geos(m)) {
    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const q = [pos.getX(i), pos.getY(i), pos.getZ(i)];
      for (const v of q) expect(Number.isFinite(v)).toBe(true);
      if (q[1] < yLo || q[1] >= yHi) continue;
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], q[k]);
        max[k] = Math.max(max[k], q[k]);
      }
    }
  }
  return { min, max };
}

describe('aircraft models: reading the kind from the parts', () => {
  it('reads every BN aircraft, and its wrecks, as the right kind', () => {
    for (const [id, kind] of Object.entries(KINDS)) expect([id, aircraft(make(id))]).toEqual([id, { kind }]);
  });

  it('declines everything else: cars, carts, boats, tractors, the hover tanks, a race car with a spoiler', () => {
    for (const id of ['car', 'golf_cart', 'shopping_cart', 'canoe', 'formula1_car', 'tractor_plow', 'tank_xm_hover', 'xapc_hover', 'hovercraft_motor_single', 'tank_m1_abrams', 'bicycle']) {
      expect([id, aircraft(make(id))]).toEqual([id, null]);
    }
    // and no prototype outside the list is taken for one
    for (const id of Object.keys(vdata.vehicles)) if (!(id in KINDS)) expect([id, aircraft(make(id))]).toEqual([id, null]);
  });

  it('goes by the parts, not the prototype: a plane without wings is not one, a helicopter without its rotor still is', () => {
    const plane = make('plane_small');
    for (const p of plane.parts.filter((q) => q.def.flags.includes('WING'))) plane.removePart(p);
    expect(aircraft(plane)).toBeNull();
    const heli = make('SmallFlier1');
    for (const p of heli.parts.filter((q) => q.def.flags.includes('ROTOR'))) heli.removePart(p);
    expect(aircraft(heli)).toEqual({ kind: 'helicopter' });
    // a rotor bolted onto a car makes it a (strange) helicopter: that is the player's doing
    const car = make('golf_cart');
    car.addPart(vdata.parts.small_civilian_rotors, 0, 0);
    expect(aircraft(car)).toEqual({ kind: 'helicopter' });
  });
});

describe('aircraft models: geometry', () => {
  it('builds each one, intact and damaged, with its solid body on its cells', () => {
    for (const id of Object.keys(KINDS)) {
      for (const status of [0, 1]) {
        const v = make(id, status, 7);
        const m = buildVehicleModel(v, 0)!;
        expect([id, m.bodyUsesParts, !!m.parts]).toEqual([id, true, true]);
        // v.bounds() are cell centres: the cells' edges are 0.5 m further out. Up to head
        // height nothing reaches more than 0.25 m past them (a gun barrel, a spinner)...
        const [x0, y0, x1, y1] = v.bounds();
        const low = bounds(m, -Infinity, 2.2);
        expect([id, status, low.min[0] > x0 - 0.75, low.max[0] < x1 + 0.75, low.min[2] > y0 - 0.75, low.max[2] < y1 + 0.75]).toEqual([id, status, true, true, true, true]);
        // ...above it rotor blades and fin tips may overhang, but not wander off
        const all = bounds(m);
        expect([id, status, all.min[0] > x0 - 9, all.max[0] < x1 + 9, all.min[2] > y0 - 9, all.max[2] < y1 + 9]).toEqual([id, status, true, true, true, true]);
        expect([id, status, all.min[1] > -0.05, all.max[1] < 13]).toEqual([id, status, true, true]);
      }
    }
  }, 60_000);

  it('gives the pilot a seat: ride anchors over the cells, the eye above the cabin floor', () => {
    for (const id of Object.keys(KINDS)) {
      const v = make(id);
      const m = buildVehicleModel(v, 0)!;
      const flown = v.parts.some((p) => p.def.flags.includes('CONTROLS'));
      expect([id, !!m.ride]).toEqual([id, flown]);
      expect([id, m.eyeH > (m.deckY ?? 0) + 1]).toEqual([id, true]);
      if (!m.ride) continue;
      const [x0, y0, x1, y1] = v.bounds();
      const [hx, hy, hz] = m.ride.hip;
      expect([id, hx > x0 - 0.5 && hx < x1 + 0.5, hz > y0 - 0.5 && hz < y1 + 0.5, hy > 0.3 && hy < 2.6]).toEqual([id, true, true, true]);
      expect([id, m.driverZ]).toEqual([id, hz]);
    }
  });

  it('lifts the model and the rider onto the z-level floor', () => {
    for (const id of ['plane_small', 'Medevac1', 'blimp', 'plane_f35_lightning']) {
      const m = buildVehicleModel(make(id), 2.6)!;
      expect([id, bounds(m).min[1] > 2.55, m.ride!.hip[1] > 2.9]).toEqual([id, true, true]);
    }
  });

  it('draws what the parts say: rotors overhead, wings over the wing cells, an envelope over the balloon', () => {
    // a helicopter's blades sweep well past its cells, over head height
    const heli = make('helicopter_blackhawk_3a');
    const [, hy0, , hy1] = heli.bounds();
    const hb = bounds(buildVehicleModel(heli, 0)!, 2.2);
    expect(hb.max[2] - hb.min[2]).toBeGreaterThan(hy1 - hy0 + 4);
    // without the rotor the blades are gone and it lies on its belly
    for (const p of heli.parts.filter((q) => q.def.flags.includes('ROTOR'))) heli.removePart(p);
    heli.version++;
    const down = buildVehicleModel(heli, 0)!;
    const db = bounds(down, 2.2);
    expect(db.max[2] - db.min[2]).toBeLessThan(hy1 - hy0 + 1.1);
    expect(down.deckY!).toBeLessThan(buildVehicleModel(make('helicopter_blackhawk_3a'), 0)!.deckY!);
    // a plane's wings span its wing cells; a dead tip is torn off
    const plane = make('plane_small');
    const [, py0, , py1] = plane.bounds();
    const pb = bounds(buildVehicleModel(plane, 0)!);
    expect([pb.min[2] < py0 - 0.3, pb.max[2] > py1 + 0.3]).toEqual([true, true]);
    for (const p of plane.parts) if (p.def.flags.includes('WING') && p.my >= py1 - 1) p.hp = 0;
    plane.version++;
    expect(bounds(buildVehicleModel(plane, 0)!).max[2]).toBeLessThan(py1 - 0.9);
    // an airship's envelope stands clear over the gondola
    const blimp = bounds(buildVehicleModel(make('blimp'), 0)!);
    expect(blimp.max[1]).toBeGreaterThan(6);
    // the biplane has two wings, one over the other
    const bi = buildVehicleModel(make('biplane_wood'), 0)!;
    const [, by0] = make('biplane_wood').bounds();
    const tipYs: number[] = [];
    const pos = bi.parts!.getAttribute('position');
    for (let i = 0; i < pos.count; i++) if (pos.getZ(i) < by0 - 0.2) tipYs.push(pos.getY(i));
    expect(Math.max(...tipYs) - Math.min(...tipYs)).toBeGreaterThan(1.2);
  });

  it('shows damage: broken glass is out, a burnt-out wreck has no glass or lights and is no bigger', () => {
    const v = make('plane_small');
    expect(buildVehicleModel(v, 0)!.glass).not.toBeNull();
    for (const p of v.parts) if (p.def.flags.includes('WINDSHIELD') || p.def.flags.includes('WINDOW')) p.hp = 0;
    v.version++;
    expect(buildVehicleModel(v, 0)!.glass).toBeNull();
    for (const id of ['passenger_plane', 'Medevac1', 'plane_f15e_eagle', 'blimp', 'commercial_airliner']) {
      const w = make(id);
      const intact = buildVehicleModel(w, 0)!;
      expect([id, !!intact.glass]).toEqual([id, true]);
      for (const p of w.parts) if (!p.def.flags.includes('WHEEL')) p.hp = 0;
      w.version++;
      const m = buildVehicleModel(w, 0)!;
      expect([id, m.glass, m.beacons]).toEqual([id, null, null]);
      expect([id, bounds(m).max[1] <= bounds(intact).max[1] + 1e-6]).toEqual([id, true]);
    }
  });

  it('the distance LOD is lighter, and the airliner stays within budget', () => {
    for (const id of Object.keys(KINDS)) {
      const v = make(id);
      expect([id, tris(buildVehicleModel(v, 0, { far: true })!) < tris(buildVehicleModel(v, 0)!)]).toEqual([id, true]);
    }
    const big = make('commercial_airliner');
    buildVehicleModel(big, 0);
    const t = performance.now();
    const m = buildVehicleModel(big, 0)!;
    expect(performance.now() - t).toBeLessThan(250);
    expect(tris(m)).toBeLessThan(16_000);
    expect(tris(buildVehicleModel(big, 0, { far: true })!)).toBeLessThan(5_000);
  });
});
