import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { Rng } from '../src/core/rng';
import type { GameData } from '../src/data/types';
import { spawnVehicle, type Vehicle } from '../src/game/vehicle';
import type { VehicleDataFile } from '../src/game/vehicle_data';
import { Batches } from '../src/render/vehicleGeom';
import { analyze, bodyRectFor } from '../src/render/vehicleLayout';
import { buildVehicleModel } from '../src/render/vehicleModel';
import { buildTanker, tankerLoad } from '../src/render/vehicleTanker';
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

/** The vessel on its own, as the body builder adds it. */
function vessel(v: Vehicle, far = false): THREE.BufferGeometry {
  const b = new Batches();
  const L = analyze(v);
  buildTanker(b, v, L, 0, tankerLoad(v, L)!, far);
  return b.build()!;
}

// what each BN tanker holds (its tank parts' fuel type), and the livery class that follows
const TANKERS: Record<string, [string, string]> = {
  afs_avgas_tanker: ['avgas', 'fuel'], afs_jp8_tanker: ['jp8', 'fuel'], afs_diesel_tanker: ['diesel', 'fuel'], afs_gas_tanker: ['gasoline', 'fuel'],
  afs_water_tanker: ['water', 'water'], afs_milk_tanker: ['milk', 'food'], afs_beer_tanker: ['beer', 'food'], afs_cooking_oil_tanker: ['cooking_oil', 'food'],
  afs_fertilizer_tanker: ['fertilizer_liquid', 'chemical'], afs_bleach_tanker: ['bleach', 'chemical'], afs_ammonia_tanker: ['ammonia', 'chemical'],
  afs_ether_tanker: ['ether', 'chemical'], afs_formaldehyde_tanker: ['chem_formaldehyde', 'chemical'], afs_hydrogen_peroxide_tanker: ['chem_hydrogen_peroxide', 'chemical'],
  afs_sulfuric_acid_tanker: ['chem_sulphuric_acid', 'chemical'], afs_plutonium_slurry_tanker: ['plut_slurry', 'radioactive'], afs_sewage_tanker: ['water_sewage', 'waste'],
};

describe('tankers (vehicleTanker.ts)', () => {
  it('finds the tank block of every BN tanker, and of nothing else, from its fluid tank parts', () => {
    const found = Object.keys(vdata.vehicles).filter((id) => {
      const v = make(id);
      return v.parts.length > 0 && tankerLoad(v, analyze(v));
    });
    expect(found.sort()).toEqual(Object.keys(TANKERS).sort());
    for (const [id, [liquid, cargo]] of Object.entries(TANKERS)) {
      const v = make(id);
      const t = tankerLoad(v, analyze(v))!;
      expect([id, t.liquid, t.cargo]).toEqual([id, liquid, cargo]);
      // BN's block: 8 rows by 4 columns of tanks inside the trailer's frame
      expect([id, t.x0, t.x1, t.y0, t.y1, t.parts.length]).toEqual([id, -3, 4, -2, 1, 32]);
    }
    // a car's fuel tank, an APC's two external tanks and a plain trailer are not tankers
    for (const id of ['car', 'apc', 'truck_trailer', 'flatbed_truck', 'semi_truck', 'coal_hopper']) {
      const v = make(id);
      expect([id, tankerLoad(v, analyze(v))]).toEqual([id, null]);
    }
  });

  it('reads the cargo from the tanks, not the prototype: refill a fuel tanker with water and it is a water tanker', () => {
    const v = make('afs_gas_tanker');
    for (const p of v.parts) if (p.def.flags.includes('FLUIDTANK')) p.fuelType = 'water_clean';
    expect(tankerLoad(v, analyze(v))!.cargo).toBe('water');
    for (const p of v.parts) if (p.def.flags.includes('FLUIDTANK')) p.fuelType = undefined;
    expect(tankerLoad(v, analyze(v))!.cargo).toBe('empty');
    // strip most of the tanks: a deck with a few drums on it is a flat deck again
    const w = make('afs_gas_tanker');
    for (const p of w.parts.filter((q) => q.def.flags.includes('FLUIDTANK')).slice(4)) w.removePart(p);
    expect(tankerLoad(w, analyze(w))).toBeNull();
  });

  it('leaves the body rectangle the trailer collides with exactly as it was', () => {
    for (const id of Object.keys(TANKERS)) {
      const v = make(id);
      const r = bodyRectFor(v)!;
      // the trailer template on BN's 10 x 6 grid, default ('real') width: unchanged by the vessel
      expect([id, +r.x0.toFixed(3), +r.x1.toFixed(3), +r.y0.toFixed(3), +r.y1.toFixed(3)]).toEqual([id, -4.31, 5.31, -2.04, 1.04]);
      expect(analyze(v).sections.map((s) => s.kind)).toEqual(['deck']);
    }
  });

  for (const id of Object.keys(TANKERS))
    it(`draws a vessel on ${id} inside its body rectangle and its tank rows`, () => {
      for (const status of [0, 1]) {
        const v = make(id, status, 7);
        const L = analyze(v), r = bodyRectFor(v)!;
        const t = tankerLoad(v, L)!;
        const b = bounds(vessel(v));
        expect([id, b.min[0] >= r.x0, b.max[0] <= r.x1, b.min[2] >= r.y0, b.max[2] <= r.y1]).toEqual([id, true, true, true, true]);
        expect([id, b.min[0] >= t.x0 - 0.5, b.max[0] <= t.x1 + 0.5, b.min[2] >= t.y0 - 0.5, b.max[2] <= t.y1 + 0.5]).toEqual([id, true, true, true, true]);
        // it stands on the deck and is a real barrel: over 1.4 m of it, most of the block long and wide
        expect(Math.abs(b.min[1] - L.p.deck)).toBeLessThan(0.02);
        expect(b.max[1]).toBeGreaterThan(L.p.deck + 1.4);
        expect(b.max[1]).toBeLessThan(2.95);
        expect(b.max[0] - b.min[0]).toBeGreaterThan((t.x1 - t.x0 + 1) * 0.9);
        expect(b.max[2] - b.min[2]).toBeGreaterThan(2.6);
        // and the whole build carries it, with no NaNs
        const m = buildVehicleModel(v, 0)!;
        expect(bounds(m.parts!).max[1]).toBeCloseTo(b.max[1], 1);
        for (const g of [m.body, m.roof, m.parts, m.glass, m.lamps, m.tails, m.beacons]) if (g) bounds(g);
      }
    });

  it('a destroyed tank column is a holed course with its hatch lid gone; the distance LOD is lighter', () => {
    const v = make('afs_gas_tanker');
    const whole = vessel(v);
    const n = (g: THREE.BufferGeometry) => g.getAttribute('position').count;
    for (const p of v.parts) if (p.def.flags.includes('FLUIDTANK') && p.mx === 0) p.hp = 0;
    v.version++;
    const holed = vessel(v);
    expect(n(holed)).not.toBe(n(whole));
    // the holes are near-black patches: the darkest vertex colour drops
    const darkest = (g: THREE.BufferGeometry) => {
      const c = g.getAttribute('color');
      let m = Infinity;
      for (let i = 0; i < c.count; i++) m = Math.min(m, c.getX(i) + c.getY(i) + c.getZ(i));
      return m;
    };
    expect(darkest(holed)).toBeLessThan(darkest(whole));
    const sound = make('afs_gas_tanker');
    expect(n(vessel(sound, true))).toBeLessThan(n(vessel(sound)) * 0.6);
    // every tank destroyed: still a (scorched) barrel
    for (const p of v.parts) if (p.def.flags.includes('FLUIDTANK')) p.hp = 0;
    v.version++;
    expect(bounds(vessel(v)).max[1]).toBeGreaterThan(2.4);
  });

  it('the liveries differ by cargo', () => {
    const mean = (id: string) => {
      const c = vessel(make(id)).getAttribute('color');
      const s = [0, 0, 0];
      for (let i = 0; i < c.count; i++) { s[0] += c.getX(i); s[1] += c.getY(i); s[2] += c.getZ(i); }
      return s.map((x) => +(x / c.count).toFixed(3)).join(',');
    };
    const seen = new Set(['afs_gas_tanker', 'afs_diesel_tanker', 'afs_water_tanker', 'afs_milk_tanker', 'afs_bleach_tanker', 'afs_plutonium_slurry_tanker', 'afs_sewage_tanker'].map(mean));
    expect(seen.size).toBe(7);
  });
});
