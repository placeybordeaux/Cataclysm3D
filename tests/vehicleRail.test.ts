import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { Rng } from '../src/core/rng';
import type { GameData } from '../src/data/types';
import { createItem } from '../src/game/item';
import { has, spawnVehicle, Vehicle } from '../src/game/vehicle';
import type { VehicleDataFile } from '../src/game/vehicle_data';
import { analyze } from '../src/render/vehicleLayout';
import { buildVehicleModel } from '../src/render/vehicleModel';
import { buildRail, railCar } from '../src/render/vehicleRail';
import { loadNodeData } from '../tools/lib/node_data';

let data: GameData;
let vdata: VehicleDataFile;

beforeAll(() => {
  data = loadNodeData().game;
  vdata = JSON.parse(readFileSync(resolve('public/data/vehicles.json'), 'utf8'));
});

const make = (id: string, status = 0, seed = 1): Vehicle => spawnVehicle(vdata, data, id, { x: 0.5, y: 0.5, z: 0, facing: 0, fuel: 50, status, rng: new Rng(seed) });

function bounds(g: THREE.BufferGeometry): { min: number[]; max: number[] } {
  const pos = g.getAttribute('position');
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.count; i++)
    for (let k = 0; k < 3; k++) {
      const v = pos.getComponent(i, k);
      expect(Number.isFinite(v)).toBe(true);
      min[k] = Math.min(min[k], v);
      max[k] = Math.max(max[k], v);
    }
  return { min, max };
}

const verts = (g: THREE.BufferGeometry | null) => g?.getAttribute('position').count ?? 0;

const KINDS: Record<string, string> = {
  train_car_passenger: 'coach', electric_tram: 'tram', coal_hopper: 'hopper',
  motorized_draisine_2seats: 'draisine', motorized_draisine_6seats: 'draisine', motorized_draisine_trirail: 'draisine',
  miniature_train_loco: 'loco', trolley: 'trolley',
};

describe('rail vehicles (vehicleRail.ts)', () => {
  it('finds every BN rail prototype from its wheels and names its kind from its parts', () => {
    for (const [id, kind] of Object.entries(KINDS)) expect([id, railCar(make(id))]).toEqual([id, { kind }]);
    // the only other thing in BN on rail wheels alone is the rail motorcycle, which maps onto the
    // bike template and is drawn by the bike builder: buildVehicleModel never asks railCar about it
    const others = Object.keys(vdata.vehicles).filter((id) => !(id in KINDS) && make(id).parts.length && railCar(make(id)));
    expect(others).toEqual(['motorcycle_rail']);
    expect(analyze(make('motorcycle_rail')).style).toBe('motorcycle');
    for (const id of ['car', 'golf_cart', 'canoe', 'tractor_plow', 'shopping_cart', 'bicycle']) expect([id, railCar(make(id))]).toEqual([id, null]);
  });

  it('goes by the parts, not the prototype id: a welded-up rail cart is a trolley, a car on one rail wheel is still a car', () => {
    const cart = new Vehicle(vdata, 'car');
    cart.addPart(vdata.parts.frame_vertical, 0, 0);
    cart.addPart(vdata.parts.rail_wheel_small_pair, 0, 0);
    cart.addPart(vdata.parts.cargo_space, 0, 0);
    expect(railCar(cart)).toEqual({ kind: 'trolley' });
    const m = buildRail(cart, analyze(cart), 0, railCar(cart)!);
    expect(verts(m.parts)).toBeGreaterThan(100);
    // an open deck on four rail wheels with a seat and nothing else is a draisine
    const deck = new Vehicle(vdata, 'car');
    for (let x = 0; x < 3; x++) for (let y = 0; y < 2; y++) deck.addPart(vdata.parts.frame_vertical, x, y);
    for (const [x, y] of [[0, 0], [0, 1], [2, 0], [2, 1]]) deck.addPart(vdata.parts.rail_wheel, x, y);
    deck.addPart(vdata.parts.seat, 1, 0);
    expect(railCar(deck)).toEqual({ kind: 'draisine' });
    expect(verts(buildRail(deck, analyze(deck), 0, railCar(deck)!).parts)).toBeGreaterThan(100);
    const car = make('car');
    const w = car.wheels[0];
    car.removePart(w);
    car.addPart(vdata.parts.rail_wheel, w.mx, w.my);
    expect(railCar(car)).toBeNull();
  });

  it('the rails run along mount x: the wheels of an axle share a column, even on the grids that are wider than long', () => {
    for (const id of Object.keys(KINDS)) {
      const v = make(id);
      const rows = new Set(v.wheels.map((w) => w.my)), cols = new Set(v.wheels.map((w) => w.mx));
      // every wheel has a partner across the gauge in its own column (or is a pair part on a one-rail grid)
      for (const w of v.wheels) expect([id, rows.size === 1 || v.wheels.some((q) => q !== w && q.mx === w.mx)]).toEqual([id, true]);
      expect(cols.size).toBeGreaterThan(0);
    }
    const [x0, y0, x1, y1] = make('motorized_draisine_2seats').bounds();
    expect(x1 - x0).toBeLessThan(y1 - y0);
  });

  for (const id of Object.keys(KINDS))
    it(`builds ${id} on its cells, intact and wrecked, with no NaNs`, () => {
      for (const status of [0, 1]) {
        const v = make(id, status, 7);
        const m = buildVehicleModel(v, 0)!;
        expect(m.bodyUsesParts).toBe(true);
        expect(m.body).toBeNull();
        const [x0, y0, x1, y1] = v.bounds();
        for (const g of [m.parts!, m.roof, m.glass, m.lamps, m.tails]) {
          if (!g) continue;
          // the body covers its cells and stays on them: a belt rail or a lamp lens may stand a few cm proud
          const b = bounds(g);
          expect([id, b.min[0] > x0 - 0.5 - 0.05, b.max[0] < x1 + 0.5 + 0.05, b.min[2] > y0 - 0.5 - 0.05, b.max[2] < y1 + 0.5 + 0.05]).toEqual([id, true, true, true, true]);
          expect([id, b.min[1] > -0.05, b.max[1] < 3.6]).toEqual([id, true, true]);
        }
        // and it reaches them: no shrunken model in the middle of a big collision box
        const b = bounds(m.parts!);
        expect([id, b.min[0] < x0 - 0.3, b.max[0] > x1 + 0.3, b.min[2] < y0 - 0.2, b.max[2] > y1 + 0.2]).toEqual([id, true, true, true, true]);
        // a driver's seat means a ride and an eye over it
        const seated = !!v.driverSeat() && v.partsAt(v.driverSeat()!.mx, v.driverSeat()!.my).some((p) => p.def.flags.includes('SEAT'));
        expect([id, !!m.ride]).toEqual([id, seated]);
        if (m.ride) {
          expect(m.ride.kind).toBe('seat');
          expect(m.eyeH).toBeGreaterThan(m.ride.hip[1] + 0.4);
          expect(m.ride.grips[0][0]).toBeGreaterThan(m.ride.hip[0]);
        }
        expect(m.deckY).toBeGreaterThan(0.3);
      }
    });

  it('a carriage has a roof in the roof batch, glass in its windows, and loses both with the parts', () => {
    for (const id of ['train_car_passenger', 'electric_tram', 'coal_hopper']) {
      const v = make(id);
      const m = buildVehicleModel(v, 0)!;
      expect([id, !!m.roof, !!m.glass]).toEqual([id, true, true]);
      // the roof stands over the walls, the floor you walk on well under it
      expect(bounds(m.roof!).min[1]).toBeGreaterThan(m.deckY! + 1.8);
      // smash the glass: fewer panes
      for (const p of v.parts) if (p.def.flags.includes('WINDSHIELD')) p.hp = 0;
      v.version++;
      expect([id, verts(buildVehicleModel(v, 0)!.glass) < verts(m.glass)]).toEqual([id, true]);
    }
    // destroy the roof parts of one row of the carriage: that metre of the arch is open sky
    const v = make('train_car_passenger');
    const over = (g: THREE.BufferGeometry, x: number) => {
      const pos = g.getAttribute('position');
      let n = 0;
      for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - x) < 0.45) n++;
      return n;
    };
    for (const p of v.parts) if (p.mx === 2 && p.def.flags.includes('ROOF')) p.hp = 0;
    v.version++;
    const holed = buildVehicleModel(v, 0)!.roof!;
    expect([over(holed, 2), over(holed, 3) > 0]).toEqual([0, true]);
    // all of them: no roof at all, on the rows of wall cells too
    for (const id of ['train_car_passenger', 'electric_tram', 'coal_hopper']) {
      const w = make(id);
      for (const p of w.parts) if (p.def.flags.includes('ROOF')) p.hp = 0;
      w.version++;
      expect([id, buildVehicleModel(w, 0)!.roof]).toEqual([id, null]);
    }
    // the open stock has neither
    for (const id of ['motorized_draisine_2seats', 'trolley', 'miniature_train_loco']) {
      const m = buildVehicleModel(make(id), 0)!;
      expect([id, m.roof, m.glass]).toEqual([id, null, null]);
    }
  });

  it('a burnt-out wreck keeps its shape with the glass out', () => {
    for (const id of Object.keys(KINDS)) {
      const v = make(id);
      for (const p of v.parts) p.hp = 0;
      v.version++;
      const m = buildVehicleModel(v, 0)!;
      expect([id, m.glass, m.lamps]).toEqual([id, null, null]);
      expect(verts(m.parts)).toBeGreaterThan(100);
      bounds(m.parts!);
    }
  });

  it('the distance LOD is lighter', () => {
    for (const id of Object.keys(KINDS)) {
      const v = make(id);
      const near = buildVehicleModel(v, 0)!, far = buildVehicleModel(v, 0, { far: true })!;
      expect([id, verts(far.parts) < verts(near.parts) * 0.8]).toEqual([id, true]);
      bounds(far.parts!);
    }
  });

  it('stands on the z-level floor it is given', () => {
    for (const id of Object.keys(KINDS)) {
      const b = bounds(buildVehicleModel(make(id), 2.6)!.parts!);
      expect([id, b.min[1] > 2.55]).toEqual([id, true]);
    }
  });

  it('a draisine shows what it is from above: a backed bench at every seat, an engine, rails round the deck, wheels outside it', () => {
    for (const id of ['motorized_draisine_2seats', 'motorized_draisine_6seats', 'motorized_draisine_trirail']) {
      const v = make(id);
      for (const far of [false, true]) {
        const m = buildVehicleModel(v, 0, { far })!;
        const pos = m.parts!.getAttribute('position');
        const top = (x: number, z: number, rx: number, rz: number) => {
          let y = -Infinity;
          for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - x) < rx && Math.abs(pos.getZ(i) - z) < rz) y = Math.max(y, pos.getY(i));
          return y;
        };
        // the bench back stands a metre over the deck behind every seat, in the distance model too
        for (const p of v.parts.filter((q) => has(q, 'SEAT'))) expect([id, far, top(p.mx - 0.32, p.my, 0.1, 0.45) > m.deckY! + 0.95]).toEqual([id, far, true]);
        for (const e of v.engines) expect([id, far, top(e.mx, e.my, 0.4, 0.4) > m.deckY! + 0.6]).toEqual([id, far, true]);
        // a rail across each end
        const [x0, , x1] = v.bounds();
        for (const x of [x0 - 0.35, x1 + 0.35]) expect([id, far, top(x, 0, 0.1, 99) > m.deckY! + 0.85]).toEqual([id, far, true]);
      }
    }
    // the 2-seater's wheels stand outside the deck edge: nothing of the deck over the wheel's outer half
    const v = make('motorized_draisine_2seats');
    const m = buildVehicleModel(v, 0)!;
    const pos = m.parts!.getAttribute('position');
    const w = v.wheels[0];
    const out = Math.sign(w.my - (v.bounds()[1] + v.bounds()[3]) / 2);
    let over = 0;
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i)) < 0.3 && (pos.getZ(i) - w.my) * out > 0 && pos.getY(i) > m.deckY! - 0.08) over++;
    expect(over).toBe(0);
  });

  it('the hopper shows what it carries: empty with nothing in it, the heap higher the more there is', () => {
    const build = (rocks: number) => {
      const v = make('coal_hopper');
      const bins = v.parts.filter((p) => has(p, 'CARGO') && !has(p, 'SEAT') && !has(p, 'OBSTACLE') && !has(p, 'AISLE') && !v.partsAt(p.mx, p.my).some((q) => has(q, 'ROOF')));
      expect(bins.length).toBeGreaterThanOrEqual(4);
      for (const p of bins) {
        p.items.length = 0;
        for (let i = 0; i < rocks; i++) p.items.push(createItem(data, 'rock'));
      }
      const g = buildVehicleModel(v, 0)!.parts!;
      const pos = g.getAttribute('position');
      // over the middle of the tub, clear of the cab wall and the walkway rails beside it
      const xs = bins.map((p) => p.mx), ys = bins.map((p) => p.my);
      let top = -Infinity;
      for (let i = 0; i < pos.count; i++)
        if (pos.getX(i) > Math.min(...xs) && pos.getX(i) < Math.max(...xs) && pos.getZ(i) > Math.min(...ys) && pos.getZ(i) < Math.max(...ys)) top = Math.max(top, pos.getY(i));
      return { n: pos.count, top };
    };
    const empty = build(0), some = build(40), full = build(100000);
    expect(some.n).toBeGreaterThan(empty.n);
    // only the door plate lies in an empty tub; the heap climbs with the load, a full one over the floor by more than a metre
    expect(empty.top).toBeLessThan(0.5);
    expect(some.top).toBeGreaterThan(empty.top + 0.1);
    expect(full.top).toBeGreaterThan(some.top + 0.5);
  });

  it('the rail motorcycle rides on flanged steel wheels, not tyres', () => {
    const v = make('motorcycle_rail');
    expect(v.wheels.every((w) => has(w, 'RAIL'))).toBe(true);
    const steel = buildVehicleModel(v, 0)!;
    bounds(steel.parts!);
    // the same bike with the RAIL flag off its wheels draws tyres: a different mesh
    for (const w of v.wheels) (w as { def: typeof w.def }).def = { ...w.def, flags: w.def.flags.filter((f) => f !== 'RAIL') };
    v.version++;
    expect(verts(buildVehicleModel(v, 0)!.parts)).not.toBe(verts(steel.parts));
    // an ordinary motorcycle is untouched by any of this
    expect(make('motorcycle').wheels.some((w) => has(w, 'RAIL'))).toBe(false);
  });

  it('refuses a kind it does not know', () => {
    const v = make('trolley');
    expect(() => buildRail(v, analyze(v), 0, { kind: 'monorail' } as never)).toThrow(/no model/);
  });
});
