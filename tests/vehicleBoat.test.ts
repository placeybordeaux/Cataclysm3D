import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { Rng } from '../src/core/rng';
import type { GameData } from '../src/data/types';
import { spawnVehicle, type Vehicle } from '../src/game/vehicle';
import type { VehicleDataFile } from '../src/game/vehicle_data';
import { buildVehicleModel } from '../src/render/vehicleModel';
import { boatHull, type BoatKind, type HullMaterial } from '../src/render/vehicleBoat';
import { loadNodeData } from '../tools/lib/node_data';

let data: GameData;
let vdata: VehicleDataFile;

beforeAll(() => {
  data = loadNodeData().game;
  vdata = JSON.parse(readFileSync(resolve('public/data/vehicles.json'), 'utf8'));
});

const make = (id: string, status = 0, seed = 1): Vehicle => spawnVehicle(vdata, data, id, { x: 0.5, y: 0.5, z: 0, facing: 0, fuel: 50, status, rng: new Rng(seed) });
const flag = (v: Vehicle, f: string) => v.parts.filter((p) => p.def.flags.includes(f));

/** Bounds of the vertices with y in [y0, y1): every coordinate must be finite. */
function bounds(g: THREE.BufferGeometry, y0 = -Infinity, y1 = Infinity): { min: number[]; max: number[]; n: number } {
  const pos = g.getAttribute('position');
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let n = 0;
  for (let i = 0; i < pos.count; i++) {
    for (let k = 0; k < 3; k++) expect(Number.isFinite(pos.getComponent(i, k))).toBe(true);
    const y = pos.getY(i);
    if (y < y0 || y >= y1) continue;
    n++;
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], pos.getComponent(i, k));
      max[k] = Math.max(max[k], pos.getComponent(i, k));
    }
  }
  return { min, max, n };
}
const tris = (m: NonNullable<ReturnType<typeof buildVehicleModel>>) => [m.parts, m.roof, m.glass].reduce((s, g) => s + (g ? g.getIndex()!.count / 3 : 0), 0);

const BOATS: Record<string, [BoatKind, HullMaterial]> = {
  canoe: ['canoe', 'wood'], kayak: ['kayak', 'plastic'], kayak_racing: ['kayak', 'carbon'], kayak_motorized: ['kayak', 'carbon'],
  raft: ['raft', 'wood'], inflatable_boat: ['inflatable', 'rubber'], wood_rowboat_double: ['rowboat', 'wood'],
  jetski: ['jetski', 'plastic'], sea_scooter: ['scooter', 'plastic'], boat_motor_single: ['motorboat', 'aluminium'],
  boat_motor_police: ['motorboat', 'steel'], boat_motor_smuggler: ['motorboat', 'carbon'], hovercraft_motor_single: ['hovercraft', 'rubber'],
  water_autosweeper: ['skimmer', 'steel'], scuba_boat: ['workboat', 'aluminium'], fishing_boat: ['workboat', 'aluminium'],
  barge_trailer: ['barge', 'steel'], CG_patrol_boat: ['patrol', 'steel'], sailboat: ['sailboat', 'wood'],
  carbon_catamaran: ['catamaran', 'carbon'], pirate_ship: ['galleon', 'wood'], CG_cutter: ['cutter', 'steel'], CG_cutter_25mm: ['cutter', 'steel'],
};
/** How far above the deck line things may leave the cells: masts, sails, yards, the bowsprit, flags. */
const HEAD = 1.9;

describe('boat models (vehicleBoat.ts)', () => {
  it('tells every BN boat from its parts, and leaves everything else alone', () => {
    for (const [id, [kind, material]] of Object.entries(BOATS)) {
      const info = boatHull(make(id));
      expect([id, info?.kind, info?.material]).toEqual([id, kind, material]);
      expect(info!.draft).toBeGreaterThan(0);
    }
    // cars, carts, work machines, aircraft (the floatplane floats, the airboat is a balloon), the amphibious truck, hover tanks
    for (const id of ['car', 'golf_cart', 'plane_small', 'floatplane_small', 'tractor_plow', 'airboat', 'DUKW', 'tank_xm_hover', 'bicycle', 'shopping_cart']) expect([id, boatHull(make(id))]).toEqual([id, null]);
    // every prototype the detector claims is in the list above: nothing else in BN is a boat
    const claimed = Object.keys(vdata.vehicles).filter((id) => make(id).parts.length && boatHull(make(id)));
    expect(claimed.sort()).toEqual(Object.keys(BOATS).sort());
  });

  it('reads the kind from the parts, not the prototype: a home-built hull gets a model too', () => {
    const add = (v: Vehicle, id: string, x: number, y: number) => {
      const def = vdata.parts[id];
      if (!def) throw new Error(`no part ${id}`);
      return v.addPart(def, x, y);
    };
    // three wooden hull sections in a line with a seat and paddles: a canoe
    const v = make('canoe');
    for (const p of [...v.parts]) v.removePart(p);
    for (const x of [0, 1, 2]) { add(v, 'frame_wood_horizontal', x, 0); add(v, 'boat_board', x, 0); }
    add(v, 'seat_wood', 1, 0); add(v, 'hand_paddles', 1, 0);
    expect(boatHull(v)?.kind).toBe('canoe');
    // the same in plastic is a kayak, with an engine and no paddles a jetski
    const k = make('kayak');
    expect(boatHull(k)?.kind).toBe('kayak');
    for (const p of k.parts.filter((q) => q.def.id === 'hand_paddles')) k.removePart(p);
    add(k, 'engine_1cyl', 0, 0);
    expect(boatHull(k)?.kind).toBe('jetski');
    // widen it and it is a rowboat; give that a motor and it is a motor boat
    for (const x of [0, 1, 2]) { add(v, 'frame_wood_horizontal', x, 1); add(v, 'boat_board', x, 1); }
    expect(boatHull(v)?.kind).toBe('rowboat');
    add(v, 'engine_1cyl', 0, 0);
    expect(boatHull(v)?.kind).toBe('motorboat');
    expect(buildVehicleModel(v, 0)!.parts).toBeTruthy();
    // wheels under it: an amphibious cart, not ours
    add(v, 'wheel_mount_light', 2, 1); add(v, 'wheel', 2, 1);
    expect(boatHull(v)).toBeNull();
    // a float bolted to a car does not make the car a boat
    const car = make('car');
    add(car, 'boat_board', 0, 0);
    expect(boatHull(car)).toBeNull();
  });

  it('builds each boat, intact and wrecked, with its solid hull on its cells', () => {
    for (const id of Object.keys(BOATS)) {
      for (const status of [0, 1]) {
        const v = make(id, status, 7);
        const m = buildVehicleModel(v, 0)!;
        expect([id, m.bodyUsesParts, !!m.parts]).toEqual([id, true, true]);
        const [x0, y0, x1, y1] = v.bounds();
        const head = (m.deckY ?? 0) + HEAD;
        for (const g of [m.parts!, m.roof, m.glass, m.lamps, m.tails, m.beacons]) {
          if (!g) continue;
          // everything a body can bump into stays on the cells (an oar blade, a rubbing strake and a gun muzzle a hand's breadth past)
          const low = bounds(g, -Infinity, head);
          if (low.n) expect([id, status, low.min[0] > x0 - 0.62, low.max[0] < x1 + 0.62, low.min[2] > y0 - 0.62, low.max[2] < y1 + 0.62]).toEqual([id, status, true, true, true, true]);
          // nothing under the ground, and the rigging overhead stays near the boat
          const all = bounds(g);
          expect([id, status, all.min[1] > -0.02, all.max[1] < 13]).toEqual([id, status, true, true]);
          expect([id, status, all.min[0] > x0 - 2, all.max[0] < x1 + 2, all.min[2] > y0 - 2, all.max[2] < y1 + 2]).toEqual([id, status, true, true, true, true]);
        }
      }
    }
  }, 30_000); // 46 builds of hulls up to 630 parts: over the 5 s default when the whole suite runs at once

  it('rests on its keel: the hull reaches the ground and covers the length and beam of the grid', () => {
    for (const id of Object.keys(BOATS)) {
      const v = make(id);
      const b = bounds(buildVehicleModel(v, 0)!.parts!, -Infinity, 2);
      const [x0, y0, x1, y1] = v.parts.filter((p) => p.def.location === 'structure' && !p.def.flags.includes('PROTRUSION') || p.def.flags.includes('FLOATS'))
        .reduce((a, p) => [Math.min(a[0], p.mx), Math.min(a[1], p.my), Math.max(a[2], p.mx), Math.max(a[3], p.my)], [Infinity, Infinity, -Infinity, -Infinity]);
      expect([id, b.min[1] < 0.08]).toEqual([id, true]);
      // within 30 cm of each end of the hull cells, and at least 60 % of the beam (a kayak is a slim thing in a 1 m cell)
      expect([id, b.min[0] < x0 - 0.2, b.max[0] > x1 + 0.2]).toEqual([id, true, true]);
      // (the police launch is trimmed 0.6 m a side: its 5 x 4 grid would be a tub)
      const slim = id === 'boat_motor_police' ? 1.2 : 0;
      expect([id, b.max[2] - b.min[2] > (y1 - y0 + 1) * (y1 === y0 ? 0.45 : 0.8) - slim]).toEqual([id, true]);
      if (slim) expect([id, b.max[2] - b.min[2] < y1 - y0 + 1 - slim + 0.3]).toEqual([id, true]);
    }
  });

  it('lifts onto the z-level floor', () => {
    for (const id of ['canoe', 'raft', 'hovercraft_motor_single', 'sailboat', 'carbon_catamaran']) {
      const m = buildVehicleModel(make(id), 2.6)!;
      expect([id, bounds(m.parts!).min[1] > 2.58]).toEqual([id, true]);
    }
  });

  it('keeps decks walkable: a deck height, roofs in the roof batch, a seat for the helm', () => {
    for (const id of ['CG_cutter', 'CG_patrol_boat', 'sailboat', 'pirate_ship', 'carbon_catamaran', 'scuba_boat', 'fishing_boat', 'boat_motor_police']) {
      const v = make(id);
      const m = buildVehicleModel(v, 0)!;
      expect([id, m.deckY! > 0.2 && m.deckY! < 1.7]).toEqual([id, true]);
      // standing headroom under every roof, and the roof is its own batch (the top-down view hides it)
      const roof = bounds(m.roof!);
      // (a coachroof's eaves, over the wall cells, are lower than its crown over the cells you walk in)
      expect([id, roof.min[1] >= m.deckY! + 1.55]).toEqual([id, true]);
      // the eye when seated is above the deck and below the roof
      expect([id, m.eyeH > m.deckY! + 0.7 && m.eyeH < m.deckY! + 1.5]).toEqual([id, true]);
    }
    // an open cutter deck is not roofed over: most of the hull's cells have no roof above them
    const cutter = make('CG_cutter');
    const roof = bounds(buildVehicleModel(cutter, 0)!.roof!, 0, 3.75);
    expect((roof.max[0] - roof.min[0]) * (roof.max[2] - roof.min[2])).toBeLessThan(40);
  });

  it('seats the rider: low in a kayak, astride a jetski, at the wheel of a motor boat', () => {
    const ride = (id: string) => buildVehicleModel(make(id), 0)!;
    const kayak = ride('kayak'), canoe = ride('canoe'), jet = ride('jetski'), motor = ride('boat_motor_single'), cutter = ride('CG_cutter');
    expect(kayak.ride?.kind).toBe('seat');
    expect(kayak.ride!.hip[1]).toBeLessThan(0.4);
    expect(kayak.eyeH).toBeLessThan(1);
    expect(canoe.ride!.hip[1]).toBeLessThan(0.45);
    expect(jet.ride?.kind).toBe('motorcycle');
    for (const g of jet.ride!.grips) expect(g[0]).toBeGreaterThan(jet.ride!.hip[0]);
    expect(motor.ride?.kind).toBe('seat');
    expect(motor.driverX).toBe(make('boat_motor_single').controls()!.mx);
    expect(cutter.eyeH).toBeGreaterThan(kayak.eyeH + 0.8);
    // nobody rides a barge or the robot skimmer
    expect(ride('barge_trailer').ride).toBeUndefined();
    expect(ride('water_autosweeper').ride).toBeUndefined();
  });

  it('rigs what the parts say: masts over sails, a fan on the hovercraft, guns at turrets, beacons at lights', () => {
    const top = (id: string) => bounds(buildVehicleModel(make(id), 0)!.parts!).max[1];
    expect(top('sailboat')).toBeGreaterThan(8);
    expect(top('pirate_ship')).toBeGreaterThan(8);
    expect(top('carbon_catamaran')).toBeGreaterThan(8);
    expect(top('raft')).toBeGreaterThan(2.4);
    expect(top('raft')).toBeLessThan(4.2);
    expect(top('hovercraft_motor_single')).toBeGreaterThan(1.7);
    expect(top('canoe')).toBeLessThan(0.75);
    expect(top('kayak')).toBeLessThan(0.75);
    // the pirate ship's square sails spread wider than its hull; the sloop's stay inside the beam
    const pirate = make('pirate_ship'), sloop = make('sailboat');
    expect(bounds(buildVehicleModel(pirate, 0)!.parts!, 4).max[2]).toBeGreaterThan(pirate.bounds()[3] + 0.5);
    expect(bounds(buildVehicleModel(sloop, 0)!.parts!, 4).max[2]).toBeLessThan(sloop.bounds()[3] + 0.5);
    for (const id of ['CG_cutter', 'CG_patrol_boat', 'boat_motor_police']) expect([id, !!buildVehicleModel(make(id), 0)!.beacons]).toEqual([id, true]);
    expect(buildVehicleModel(make('sailboat'), 0)!.beacons).toBeNull();
    // the cutter's bow gun stands on the foredeck, forward of the wheelhouse
    const cutter = make('CG_cutter');
    const bow = flag(cutter, 'TURRET').reduce((a, p) => (p.mx > a.mx ? p : a));
    const without = () => bounds(buildVehicleModel(cutter, 0)!.parts!, 1.4, 2.6).n;
    const armed = without();
    cutter.removePart(bow);
    expect(without()).toBeLessThan(armed);
  });

  it('shows damage: a dead sail is a stump, broken glass is out, a wreck has neither glass nor beacons', () => {
    const sloop = make('sailboat');
    const tall = bounds(buildVehicleModel(sloop, 0)!.parts!).max[1];
    for (const p of flag(sloop, 'WIND_POWERED')) p.hp = 0;
    sloop.version++;
    expect(bounds(buildVehicleModel(sloop, 0)!.parts!).max[1]).toBeLessThan(tall - 4);

    const cutter = make('CG_cutter');
    const glass = (v: Vehicle) => buildVehicleModel(v, 0)!.glass?.getIndex()!.count ?? 0;
    const intact = glass(cutter);
    expect(intact).toBeGreaterThan(0);
    flag(cutter, 'WINDSHIELD')[0].hp = 0;
    cutter.version++;
    expect(glass(cutter)).toBeLessThan(intact);

    // a holed hull plank is patched dark: more triangles on the side than the sound hull has
    const row = make('wood_rowboat_double');
    const sound = tris(buildVehicleModel(row, 0)!);
    flag(row, 'FLOATS').find((p) => p.my === row.bounds()[1])!.hp = 0;
    row.version++;
    expect(tris(buildVehicleModel(row, 0)!)).toBeGreaterThan(sound);

    for (const id of ['CG_cutter', 'sailboat', 'boat_motor_police', 'hovercraft_motor_single']) {
      const v = make(id);
      for (const p of v.parts) p.hp = 0;
      v.version++;
      const m = buildVehicleModel(v, 0)!;
      expect([id, m.glass, m.beacons]).toEqual([id, null, null]);
      expect([id, bounds(m.parts!).max[1] < 4]).toEqual([id, true]);
    }
  });

  it('the distance LOD is lighter', () => {
    for (const id of Object.keys(BOATS)) {
      const v = make(id);
      const near = buildVehicleModel(v, 0)!, far = buildVehicleModel(v, 0, { far: true })!;
      expect([id, tris(far) < tris(near)]).toEqual([id, true]);
    }
    const v = make('CG_cutter');
    expect(tris(buildVehicleModel(v, 0, { far: true })!)).toBeLessThan(tris(buildVehicleModel(v, 0)!) * 0.75);
  });

  it('a cutter builds quickly and stays a modest mesh', () => {
    const v = make('CG_cutter');
    buildVehicleModel(v, 0);
    const t0 = performance.now();
    const m = buildVehicleModel(v, 0)!;
    const ms = performance.now() - t0;
    console.log(`CG_cutter: ${tris(m)} triangles, ${ms.toFixed(1)} ms`);
    expect(tris(m)).toBeLessThan(30000);
    expect(ms).toBeLessThan(250);
  });
});
