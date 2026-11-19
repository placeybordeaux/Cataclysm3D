import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { Rng } from '../src/core/rng';
import type { GameData } from '../src/data/types';
import { spawnVehicle, Vehicle } from '../src/game/vehicle';
import type { VehicleDataFile } from '../src/game/vehicle_data';
import { buildVehicleModel, type ModelBuild } from '../src/render/vehicleModel';
import { buildLight, lightRig, type LightKind } from '../src/render/vehicleLight';
import { analyze } from '../src/render/vehicleLayout';
import { loadNodeData } from '../tools/lib/node_data';

let data: GameData;
let vdata: VehicleDataFile;

beforeAll(() => {
  data = loadNodeData().game;
  vdata = JSON.parse(readFileSync(resolve('public/data/vehicles.json'), 'utf8'));
});

const make = (id: string, status = 0, seed = 1): Vehicle => spawnVehicle(vdata, data, id, { x: 0.5, y: 0.5, z: 0, facing: 0, fuel: 50, status, rng: new Rng(seed) });

/** Every BN prototype this module draws, and as what. */
const MINE: Record<string, LightKind> = {
  formula1_car: 'racer', quad_bike: 'quad', quad_bike_chassis: 'quad', golf_cart: 'golfcart', golf_cart_4seat: 'golfcart', unicycle: 'unicycle', skateboard: 'skateboard', wheelchair: 'wheelchair',
  // BN's laundry cart is part for part a shopping cart: read from the parts, it is one
  shopping_cart: 'shopping', laundry_cart: 'shopping', grocery_cart: 'grocery', luggage_cart: 'luggage', folding_wagon: 'foldwagon', wheelbarrow: 'wheelbarrow',
  food_cart: 'vendor', ice_cream_cart: 'vendor', water_cart: 'water', welding_cart: 'welder', swivel_chair: 'chair', hospital_bed: 'bed',
  portable_generator: 'generator', oa_work_light: 'lighttower',
  uncovered_wagon: 'wagon', covered_wagon: 'wagon', dogsled: 'sled',
  cannon_3in: 'carriage', gatling_carriage: 'carriage', ballista_mount: 'carriage',
};
/** Stay on the frame look (test rigs, bare grids) or belong to other models. */
const NOT_MINE = [
  'engine_test', 'hispeed_split_test', 'cross_split_test', 'circle_split_test', 'solar_panel_test', 'turret_test', 'reactor_test', 'reactor_plutonium_generator_test',
  'plutonium_generator_test', 'recharge_test', 'custom', 'car_chassis', 'car_sports', 'plane_f35_lightning', 'motorcycle_plane',
  'car', 'tractor_plow', 'canoe', 'plane_small', 'motorcycle', 'bicycle', 'engine_crane', 'handjack', 'trolley', 'miniature_train_loco', 'sea_scooter', 'helicopter_gyro', 'tank_m1_abrams',
];
const RIDDEN = ['formula1_car', 'quad_bike', 'quad_bike_chassis', 'golf_cart', 'golf_cart_4seat', 'unicycle', 'skateboard', 'wheelchair', 'uncovered_wagon', 'covered_wagon', 'dogsled'];

const geos = (m: ModelBuild): THREE.BufferGeometry[] => [m.parts, m.roof, m.glass, m.lamps, m.tails, m.beacons].filter((g): g is THREE.BufferGeometry => !!g);
const verts = (m: ModelBuild): number => geos(m).reduce((n, g) => n + g.getAttribute('position').count, 0) + (m.turrets ?? []).reduce((n, t) => n + t.mgs.reduce((k, g) => k + (g.geo?.getAttribute('position').count ?? 0), 0), 0);

function bounds(gs: THREE.BufferGeometry[]): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const g of gs) {
    for (const name of ['position', 'normal', 'uv']) {
      const a = g.getAttribute(name).array as Float32Array;
      for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error(`non-finite ${name}[${i}]`);
    }
    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count; i++) for (let k = 0; k < 3; k++) {
      const v = pos.getComponent(i, k);
      min[k] = Math.min(min[k], v);
      max[k] = Math.max(max[k], v);
    }
  }
  return { min, max };
}

describe('light rigs (vehicleLight.ts)', () => {
  it('reads every cart, quad, wagon, sled and gun carriage from its parts', () => {
    for (const [id, kind] of Object.entries(MINE)) expect([id, lightRig(make(id))]).toEqual([id, { kind }]);
  });

  it('leaves test rigs, bare frames and other models alone', () => {
    for (const id of NOT_MINE) expect([id, lightRig(make(id))]).toEqual([id, null]);
    // of everything BN ships, exactly the list above
    const got = Object.keys(vdata.vehicles).filter((id) => vdata.vehicles[id].parts.length && lightRig(make(id))).sort();
    expect(got).toEqual(Object.keys(MINE).sort());
  });

  it('reads the parts, not the prototype id: player builds get the model, odd ones stay frames', () => {
    const P = vdata.parts;
    const build = (parts: [string, number, number][]): Vehicle => {
      const v = new Vehicle(vdata, 'custom');
      for (const [id, x, y] of parts) {
        if (!P[id]) throw new Error(`no part ${id}`);
        v.addPart(P[id], x, y);
      }
      return v;
    };
    expect(lightRig(build([['xlframe_vertical_2', 0, 0], ['wheel_caster', 0, 0], ['basketlg_cart', 0, 0]]))).toEqual({ kind: 'shopping' });
    expect(lightRig(build([['frame_handle', 0, 0], ['wheel_mount_light', 0, 0], ['wheel_barrow', 0, 0], ['box_wheelbarrow', 0, 0]]))).toEqual({ kind: 'wheelbarrow' });
    expect(lightRig(build([['xlframe_vertical_2', 0, 0], ['wheel_caster', 0, 0], ['seat', 0, 0]]))).toEqual({ kind: 'chair' });
    // a cart with an engine bolted on, a basket on car wheels, a seat with a fridge: not what they were
    expect(lightRig(build([['xlframe_vertical_2', 0, 0], ['wheel_caster', 0, 0], ['basketlg_cart', 0, 0], ['engine_vtwin', 0, 0]]))).toBeNull();
    expect(lightRig(build([['xlframe_vertical_2', 0, 0], ['wheel', 0, 0], ['basketlg_cart', 0, 0]]))).toBeNull();
    expect(lightRig(build([['xlframe_vertical_2', 0, 0], ['wheel_caster', 0, 0], ['seat', 0, 0], ['minifridge', 0, 0]]))).toBeNull();
    expect(lightRig(build([['frame_vertical_2', 0, 0]]))).toBeNull();
    // a gun on a steel frame is a turret on a frame, not a field carriage
    expect(lightRig(build([['frame_vertical', 0, 0], ['turret_mount', 0, 0], ['mounted_m240', 0, 0], ['wheel_mount_medium', 0, 0], ['wheel', 0, 0]]))).toBeNull();
  });

  it('builds each one intact and wrecked, near and far: no NaNs, on its cells, under a storey', () => {
    for (const id of Object.keys(MINE)) {
      for (const status of [0, 1]) for (const far of [false, true]) {
        const v = make(id, status, 7);
        const m = buildVehicleModel(v, 0, { far })!;
        expect([id, m.bodyUsesParts, !!m.parts]).toEqual([id, true, true]);
        const [x0, y0, x1, y1] = v.bounds();
        // collision is the cells (bounds() are their centres): push handles and wheel rims may
        // reach a few cm past, nothing more. A carriage's gun rides its own pivot, not `parts`.
        const b = bounds(geos(m));
        const over = [x0 - 0.5 - b.min[0], b.max[0] - x1 - 0.5, y0 - 0.5 - b.min[2], b.max[2] - y1 - 0.5].map((d) => Math.round(d * 1000) / 1000);
        expect([id, status, far, over.every((d) => d <= 0.08), over]).toEqual([id, status, far, true, over]);
        expect([id, b.min[1] > -0.02, b.max[1] < 2.95]).toEqual([id, true, true]);
      }
    }
  });

  it('is real-sized: waist-high carts, a 2 m quad, a golf cart under its roof', () => {
    const h = (id: string) => bounds(geos(buildVehicleModel(make(id), 0)!)).max[1];
    const span = (id: string, k: 0 | 2) => { const b = bounds(geos(buildVehicleModel(make(id), 0)!)); return b.max[k] - b.min[k]; };
    expect(h('shopping_cart')).toBeGreaterThan(0.9);
    expect(h('shopping_cart')).toBeLessThan(1.1);
    expect(span('shopping_cart', 2)).toBeLessThan(0.7);
    expect(h('wheelbarrow')).toBeLessThan(0.75);
    expect(h('wheelchair')).toBeLessThan(1.0);
    expect(h('skateboard')).toBeLessThan(0.2);
    // BN gives the quad 3 x 3 cells and the golf cart 3 x 2: drawn at their real size inside them
    expect(span('quad_bike', 0)).toBeLessThan(2.2);
    expect(span('quad_bike', 2)).toBeLessThan(1.4);
    expect(span('golf_cart', 2)).toBeLessThan(1.45);
    expect(h('golf_cart')).toBeGreaterThan(1.8);
    expect(h('covered_wagon')).toBeGreaterThan(h('uncovered_wagon') + 0.5);
    // the racing car: low, 2 m wide over its tyres, shorter than BN's eight cells
    expect(h('formula1_car')).toBeLessThan(1.15);
    expect(span('formula1_car', 2)).toBeGreaterThan(1.9);
    expect(span('formula1_car', 2)).toBeLessThan(2.15);
    expect(span('formula1_car', 0)).toBeLessThan(6.6);
  });

  it('drops small detail at distance', () => {
    for (const id of Object.keys(MINE)) {
      const near = verts(buildVehicleModel(make(id), 0)!), far = verts(buildVehicleModel(make(id), 0, { far: true })!);
      expect([id, far < near, far > 0]).toEqual([id, true, true]);
    }
  });

  it('seats a rider on what BN lets you drive, and nobody on what you push', () => {
    for (const id of Object.keys(MINE)) {
      const m = buildVehicleModel(make(id), 0)!;
      expect([id, !!m.ride, m.driverZ !== null]).toEqual([id, RIDDEN.includes(id), RIDDEN.includes(id)]);
      if (!m.ride) continue;
      // hands and feet within reach of the hips, the eye above them
      for (const p of [...m.ride.grips, ...m.ride.feet]) expect([id, Math.hypot(p[0] - m.ride.hip[0], p[1] - m.ride.hip[1], p[2] - m.ride.hip[2]) < 1.05]).toEqual([id, true]);
      expect([id, m.eyeH > m.ride.hip[1] + 0.5, m.eyeH < m.ride.hip[1] + 0.9]).toEqual([id, true, true]);
    }
    expect(buildVehicleModel(make('quad_bike'), 0)!.ride!.kind).toBe('motorcycle');
    // the skateboarder stands side-on; the golfer sits beside the cart's centre line, on the driver's side
    expect(buildVehicleModel(make('skateboard'), 0)!.ride!.turn).toBeCloseTo(Math.PI / 2);
    const golf = make('golf_cart');
    const gm = buildVehicleModel(golf, 0)!;
    expect(Math.abs(gm.driverZ! - golf.driverSeat()!.my)).toBeLessThan(0.5);
    // lifted onto the z-level's floor with the model
    const up = buildVehicleModel(make('wheelchair'), 2.6)!;
    expect(up.ride!.hip[1]).toBeGreaterThan(3);
    expect(bounds(geos(up)).min[1]).toBeGreaterThan(2.55);
  });

  it('gives a carriage gun its own pivot so it is aimed like any turret; a dead gun is gone', () => {
    for (const id of ['cannon_3in', 'gatling_carriage', 'ballista_mount']) {
      const v = make(id);
      const gun = v.parts.find((p) => p.def.flags.includes('TURRET'))!;
      const m = buildVehicleModel(v, 1.3)!;
      expect(m.turrets).toHaveLength(1);
      const mg = m.turrets![0].mgs[0];
      expect([id, mg.part === gun, mg.len > 0.7, mg.onTurret]).toEqual([id, true, true, false]);
      // over the gun's cell, breast-high above the floor it stands on; the geometry around the pivot
      expect([id, Math.abs(mg.pivot[0] - gun.mx) < 0.2, Math.abs(mg.pivot[2] - gun.my) < 0.01, mg.pivot[1] > 1.3 + 0.9, mg.pivot[1] < 1.3 + 1.2]).toEqual([id, true, true, true, true]);
      const b = bounds([mg.geo!]);
      expect([id, b.min[1] > -0.2, b.max[1] < 0.5, b.max[0] > mg.len - 0.05, b.max[0] < mg.len + 0.05]).toEqual([id, true, true, true, true]);
      gun.hp = 0;
      v.version++;
      expect([id, buildVehicleModel(v, 0)!.turrets]).toEqual([id, undefined]);
    }
  });

  it('shows damage: bent baskets, lost casters, flat tyres, broken wheels, torn canvas, a scorched wreck', () => {
    const count = (v: Vehicle) => verts(buildVehicleModel(v, 0)!);
    const kill = (id: string, pick: (flags: string[], pid: string) => boolean) => {
      const v = make(id);
      const before = count(v);
      for (const p of v.parts) if (pick(p.def.flags, p.def.id)) p.hp = 0;
      v.version++;
      return { before, after: count(v), v };
    };
    // a destroyed basket loses half its wires and its child seat; a destroyed caster part two casters
    for (const [id, pick] of [
      ['shopping_cart', (_f: string[], pid: string) => /^basket/.test(pid)], ['shopping_cart', (f: string[]) => f.includes('WHEEL')],
      ['covered_wagon', (f: string[]) => f.includes('ROOF')], ['covered_wagon', (f: string[]) => f.includes('WHEEL')],
      ['oa_work_light', (f: string[]) => f.includes('CIRCLE_LIGHT')], ['swivel_chair', (f: string[]) => f.includes('SEAT')],
    ] as const) {
      const r = kill(id, pick);
      expect([id, r.after < r.before]).toEqual([id, true]);
    }
    // the racing car loses the wing whose spoiler parts are destroyed, front or rear
    const f1 = make('formula1_car');
    const wingless = (pick: (mx: number) => boolean) => {
      const w = make('formula1_car');
      for (const p of w.parts) if (/^spoiler/.test(p.def.id) && pick(p.mx)) p.hp = 0;
      w.version++;
      return bounds(geos(buildVehicleModel(w, 0)!));
    };
    const whole = bounds(geos(buildVehicleModel(f1, 0)!));
    expect(wingless((mx) => mx > 0).min[2]).toBeGreaterThan(whole.min[2] - 0.001);
    expect(wingless((mx) => mx < -2).max[1]).toBeLessThan(whole.max[1] + 0.001);
    expect(count(kill('formula1_car', (_f, pid) => /^spoiler/.test(pid)).v)).toBeLessThan(count(f1));
    // the canvas is the roof batch: all of it destroyed leaves bare hoops
    const wagon = kill('covered_wagon', (f) => f.includes('ROOF')).v;
    expect(buildVehicleModel(wagon, 0)!.roof).toBeNull();
    expect(buildVehicleModel(make('covered_wagon'), 0)!.roof).not.toBeNull();
    // a dead floodlight has no lit lenses; a live one has four
    expect(buildVehicleModel(make('oa_work_light'), 0)!.lamps).not.toBeNull();
    expect(buildVehicleModel(kill('oa_work_light', (f) => f.includes('CIRCLE_LIGHT')).v, 0)!.lamps).toBeNull();
    // burnt out: every colour darker than the intact one's
    const lum = (m: ModelBuild) => {
      const c = m.parts!.getAttribute('color').array as Float32Array;
      let s = 0;
      for (let i = 0; i < c.length; i++) s += c[i];
      return s / c.length;
    };
    for (const id of ['shopping_cart', 'golf_cart', 'quad_bike', 'uncovered_wagon', 'hospital_bed']) {
      const v = make(id);
      const intact = lum(buildVehicleModel(v, 0)!);
      for (const p of v.parts) if (!p.def.flags.includes('WHEEL')) p.hp = 0;
      v.version++;
      expect([id, lum(buildVehicleModel(v, 0)!) < intact * 0.75]).toEqual([id, true]);
    }
  });

  it('fails loudly when asked for a rig the parts do not make', () => {
    const car = make('car');
    expect(() => buildLight(car, analyze(car), 0, { kind: 'shopping' })).toThrow(/cart basket/);
    expect(() => buildLight(car, analyze(car), 0, { kind: 'nonsense' as LightKind })).toThrow(/no model for kind/);
  });
});
