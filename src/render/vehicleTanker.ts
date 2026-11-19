import { has, type Vehicle, type VehiclePart } from '../game/vehicle';
import type { GeomBuilder, V3 } from './geometry';
import type { Layout } from './vehicleLayout';
import { type Batches, chamferBox, faceNormal, hash, partFrames, tube } from './vehicleGeom';
import { darkenC } from './vehicleModel';
import { cyl } from './vehicleRail';
import type { TileFrame } from './textureSource';

// The tank of a tanker: BN's tanker trailers (and anything a player builds the same way) are a
// deck with a block of fluid tank parts standing on it, which the body builder drew as a bare
// flat deck. This adds the vessel over those cells: an elliptical barrel with dished ends on
// saddles, a catwalk and manhole hatches along the top, a ladder up the rear head, a discharge
// manifold with valves along one side, and hazard placards.
//
// Read from the parts, never the prototype id: the vessel covers the block of bulk FLUIDTANK
// parts (a part standing in its cell, not the frame's fuel-tank slot) wherever the body is
// open above them (deck / bed / flat rows), and its paint follows what those tanks hold
// (`fuelType`, classed by BN's fuel table: anything with an energy content is a motor fuel)
// and what the part is (a refrigerated tank is a food-grade vessel).
//
// It is drawn into the body builder's parts batch (so it sags and wears with the vehicle) and
// stays inside the body rectangle the trailer collides with: no wider than the body or the
// cells it covers, no longer than their rows. A column whose tanks are destroyed is a rusted
// course with a hole torn in it; a wreck is scorched with its hatch lids gone.
//
// Local frame as vehicleModel.ts: x and z through the layout (xOf / zOf), y in metres above
// the ground (+ `base`).

export type TankCargo = 'fuel' | 'water' | 'food' | 'chemical' | 'radioactive' | 'waste' | 'empty';

export interface TankerInfo {
  /** The block of tank cells, mount space, inclusive. */
  x0: number; x1: number; y0: number; y1: number;
  /** The bulk tank parts in it. */
  parts: VehiclePart[];
  /** What most of them hold (a fuel / liquid item id), or null when they have never held anything. */
  liquid: string | null;
  cargo: TankCargo;
}

/** A vessel standing in its cell, 60 L or more: not the frame's fuel-tank slot (a car's own tank). */
const isBulkTank = (p: VehiclePart) => has(p, 'FLUIDTANK') && p.def.location !== 'fuel_source' && (p.def.capacity ?? 0) >= 60000;

/** Rows the body leaves open above the deck: a tank inside a box or a cabin isn't seen. */
const OPEN_ROWS = new Set(['deck', 'bed', 'flat']);

function classify(v: Vehicle, liquid: string | null, parts: VehiclePart[]): TankCargo {
  if (!liquid) return parts.some((p) => has(p, 'FRIDGE')) ? 'food' : 'empty';
  if (/plut|uranium|nuclear|radioactive/.test(liquid)) return 'radioactive';
  if (/sewage|sludge|waste/.test(liquid)) return 'waste';
  if (/^water/.test(liquid)) return 'water';
  if ((v.vdata.fuels[liquid]?.kjPerCharge ?? 0) > 0) return 'fuel';
  if (parts.some((p) => has(p, 'FRIDGE')) || /milk|beer|wine|juice|cooking_oil|broth|cider|mead|syrup|vinegar/.test(liquid)) return 'food';
  return 'chemical';
}

/**
 * The tank block of a tanker, or null: six or more bulk tank cells that fill most of their
 * bounding rectangle, at least three rows long, on rows the body leaves open.
 */
export function tankerLoad(v: Vehicle, L: Layout): TankerInfo | null {
  if (L.family !== 'body' || !L.sections.length) return null;
  const rowOpen = (x: number) => OPEN_ROWS.has(L.sections.find((s) => s.rows.includes(x))?.kind ?? '');
  const tanks = v.parts.filter((p) => isBulkTank(p) && rowOpen(p.mx));
  const cells = new Set(tanks.map((p) => `${p.mx},${p.my}`));
  if (cells.size < 6) return null;
  const xs = tanks.map((p) => p.mx), ys = tanks.map((p) => p.my);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (x1 - x0 + 1 < 3 || cells.size < (x1 - x0 + 1) * (y1 - y0 + 1) * 0.75) return null;
  const votes = new Map<string, number>();
  for (const p of tanks) if (p.fuelType) votes.set(p.fuelType, (votes.get(p.fuelType) ?? 0) + 1);
  const liquid = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { x0, x1, y0, y1, parts: tanks, liquid, cargo: classify(v, liquid, tanks) };
}

interface Paint {
  /** Barrel, the band along its flanks, the placard. */
  shell: number;
  band: number;
  placard: number;
  /** Polished (food-grade, aluminium fuel barrels) rather than painted plate. */
  bright: boolean;
}

const PAINT: Record<TankCargo, Paint> = {
  fuel: { shell: 0xb6babf, band: 0xb02a22, placard: 0xc8281e, bright: true },
  water: { shell: 0xc9d2d8, band: 0x2a62a8, placard: 0x2a62a8, bright: false },
  food: { shell: 0xcfd1d3, band: 0x6f9cc4, placard: 0xe8e8e2, bright: true },
  chemical: { shell: 0xd2d0c6, band: 0xcf7a1c, placard: 0xe0c020, bright: false },
  radioactive: { shell: 0xd2b02a, band: 0x1c1c1e, placard: 0xb03a9a, bright: false },
  waste: { shell: 0x6a6444, band: 0x3c3a2a, placard: 0x8a7a2a, bright: false },
  empty: { shell: 0x8a8c90, band: 0x5a5c60, placard: 0x5a5c60, bright: false },
};

/** Band colours of the common motor fuels, so a yard of fuel tankers isn't all one livery. */
const FUEL_BAND: Record<string, number> = { gasoline: 0xb02a22, diesel: 0xc8a41e, biodiesel: 0x4f8a3a, jp8: 0x2f5f9a, avgas: 0x2f8a8a };

function scorch(k: number): number {
  const d = darkenC(k, 0.5), soot = 0x2a2622, t = 0.45;
  const ch = (s: number) => Math.round(((d >> s) & 255) * (1 - t) + ((soot >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** Quad wound to face away from `ref` (the vessel's axis): the barrel is convex. */
function quadOut(g: GeomBuilder, ref: V3, a: V3, b: V3, d: V3, e: V3, f: TileFrame, uv: readonly number[]): void {
  const n = faceNormal(a, b, d);
  const m: V3 = [(a[0] + d[0]) / 2 - ref[0], (a[1] + d[1]) / 2 - ref[1], (a[2] + d[2]) / 2 - ref[2]];
  if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] >= 0) g.quad(a, b, d, e, n, uv, f);
  else g.quad(e, d, b, a, [-n[0], -n[1], -n[2]], [uv[2], uv[3], uv[0], uv[1]], f);
}

/** Draw the vessel and its fittings into `parts` (the body builder's batch). */
export function buildTanker(parts: Batches, v: Vehicle, L: Layout, base: number, info: TankerInfo, far: boolean): void {
  if (info.x1 < info.x0 || info.y1 < info.y0) throw new Error(`buildTanker: empty tank block on ${v.protoId}`);
  const F = partFrames();
  const p = L.p;
  const Y = (h: number) => base + h;
  const wrecked = L.wear > 0.6 || info.parts.filter((q) => q.hp <= 0).length * 2 >= info.parts.length;
  const col = (k: number) => (wrecked ? scorch(k) : k);
  const g = (tint: number) => parts.get(tint);

  // --- where it stands: the tank rows, inside the body's length and width ---
  const xa = Math.max(L.xTail + 0.16, L.xOf(info.x0 - 0.5) + 0.04), xb = Math.min(L.xNose - 0.16, L.xOf(info.x1 + 0.5) - 0.04);
  if (xb - xa < 1) throw new Error(`buildTanker: ${v.protoId}'s tank rows leave no room for a vessel`);
  // the body is drawn narrower than its columns, so the vessel is centred on the cells' drawn
  // middle and takes the narrower of the two half widths
  const zm = (L.zOf(info.y0) + L.zOf(info.y1)) / 2;
  const rz = Math.min((info.y1 - info.y0 + 1) / 2, L.hw - Math.abs(zm - L.yc)) - 0.07;
  if (rz < 0.3) throw new Error(`buildTanker: ${v.protoId}'s tank block is off the body`);
  const kindAt = (x: number) => L.sections.find((s) => s.rows.includes(x))?.kind;
  const deckOf = (k: string | undefined) => (k === 'bed' ? p.sill + 0.3 : k === 'flat' ? p.sill + 0.5 : p.deck);
  let yd = 0;
  for (let x = info.x0; x <= info.x1; x++) yd = Math.max(yd, deckOf(kindAt(x)));
  // nearly round (a road tanker's barrel is a slightly flattened circle about 2.3 m across; at
  // 0.62 of its width it read as a squashed lozenge), its top no higher than a box trailer's roof
  const ry = Math.min(rz * 0.9, (3.9 - yd - 0.1) / 2);
  if (ry < 0.2) throw new Error(`buildTanker: no headroom for a vessel on ${v.protoId}`);
  const yc = yd + 0.1 + ry, yTop = yc + ry;

  const paint = PAINT[info.cargo];
  const shellC = col(paint.shell), bandC = col((info.cargo === 'fuel' && info.liquid ? FUEL_BAND[info.liquid] : undefined) ?? paint.band);
  const shellF = paint.bright ? F.chrome : F.armor;

  // --- the barrel: rings of an ellipse, a course per tank column, dished heads ---
  const N = far ? 10 : 20;
  const ring = (x: number, k: number): V3[] => {
    const out: V3[] = [];
    for (let i = 0; i < N; i++) {
      const a = ((i + 0.5) / N) * Math.PI * 2;
      out.push([x, Y(yc + Math.sin(a) * ry * k), zm + Math.cos(a) * rz * k]);
    }
    return out;
  };
  const head = Math.min(0.5, ry * 0.55, (xb - xa) * 0.14);
  /** Is the tank column at mount x destroyed (most of its parts at 0 hp)? */
  const deadAt = (mx: number): boolean => {
    const ps = info.parts.filter((q) => q.mx === mx);
    return ps.length > 0 && ps.filter((q) => q.hp <= 0).length * 2 >= ps.length;
  };
  const axis = (x: number): V3 => [x, Y(yc), zm];
  const course = (A: V3[], B: V3[], x0: number, x1: number, dead: boolean, banded: boolean) => {
    const ref = axis((x0 + x1) / 2);
    const base0 = dead ? col(darkenC(0x6a4a38, 0.9)) : shellC;
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      // the upright facet on each flank (the one that straddles the horizontal) carries the band
      const flank = i === N - 1 || i === N / 2 - 1;
      const tint = banded && flank && !dead ? bandC : base0;
      quadOut(g(tint), ref, A[i], B[i], B[j], A[j], dead ? F.metal : shellF, [x0, i / N * 4, x1, (i + 1) / N * 4]);
    }
  };
  // heads: rings stepping in from the barrel to a small flat boss, on a quarter ellipse
  const us = far ? [0.35, 1] : [0.3, 0.6, 0.85, 1];
  const dep = (u: number) => 1 - Math.cos((u * Math.PI) / 2);
  for (const [xe, d] of [[xa, 1], [xb, -1]] as const) {
    const xAt = (u: number) => xe + (d * head * (dep(u) - dep(us[0]))) / (1 - dep(us[0]));
    let prev = ring(xe, Math.sin((us[0] * Math.PI) / 2));
    const boss: V3 = [xe, Y(yc), zm];
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      const fn = faceNormal(boss, prev[i], prev[j]);
      if (fn[0] * -d >= 0) g(shellC).tri(boss, prev[i], prev[j], [-d, 0, 0], [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], shellF, [1, 1, 1]);
      else g(shellC).tri(boss, prev[j], prev[i], [-d, 0, 0], [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], shellF, [1, 1, 1]);
    }
    for (let k = 1; k < us.length; k++) {
      const next = ring(xAt(us[k]), Math.sin((us[k] * Math.PI) / 2));
      course(prev, next, Math.min(xAt(us[k - 1]), xAt(us[k])), Math.max(xAt(us[k - 1]), xAt(us[k])), false, false);
      prev = next;
    }
  }
  const bx0 = xa + head, bx1 = xb - head;
  const cuts: { x0: number; x1: number; mx: number }[] = [];
  for (let mx = info.x0; mx <= info.x1; mx++) {
    const c0 = Math.max(bx0, mx === info.x0 ? bx0 : L.xOf(mx - 0.5)), c1 = Math.min(bx1, mx === info.x1 ? bx1 : L.xOf(mx + 0.5));
    if (c1 - c0 > 0.01) cuts.push({ x0: c0, x1: c1, mx });
  }
  for (const s of cuts) course(ring(s.x0, 1), ring(s.x1, 1), s.x0, s.x1, deadAt(s.mx), true);

  // a hole torn in each destroyed course, on the upper facet of both flanks
  for (const s of cuts) {
    if (!deadAt(s.mx) || far) continue;
    const xm = (s.x0 + s.x1) / 2;
    const R = ring(xm, 1);
    for (const [i, j] of [[1, 2], [N / 2 - 3, N / 2 - 2]]) {
      const c: V3 = [xm, (R[i][1] + R[j][1]) / 2, (R[i][2] + R[j][2]) / 2];
      let n = faceNormal(R[i], [xm + 1, R[i][1], R[i][2]], R[j]);
      if (n[1] * (c[1] - Y(yc)) + n[2] * (c[2] - zm) < 0) n = [-n[0], -n[1], -n[2]];
      // across the facet, at right angles to the barrel's axis
      const t: V3 = [0, n[2], -n[1]];
      const M = 7;
      const lift = (q: V3): V3 => [q[0] + n[0] * 0.01, q[1] + n[1] * 0.01, q[2] + n[2] * 0.01];
      const rim = (k: number): V3 => {
        const th = (k / M) * Math.PI * 2, r = (0.13 + 0.1 * hash(s.mx, k % M, 23 + i)) * Math.min(1, (s.x1 - s.x0) / 0.9);
        return lift([c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r * t[1], c[2] + Math.sin(th) * r * t[2]]);
      };
      const cc = lift(c);
      for (let k = 0; k < M; k++) {
        const p1 = rim(k), p2 = rim(k + 1);
        const fn = faceNormal(cc, p1, p2);
        const front = fn[0] * n[0] + fn[1] * n[1] + fn[2] * n[2] >= 0;
        g(0x0c0b0a).tri(cc, front ? p1 : p2, front ? p2 : p1, n, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], F.dark, [0.4, 0.4, 0.4]);
      }
    }
  }

  // --- saddles down to the deck, on a subframe ---
  const dark = col(0x2c2d30);
  const yAt = (dz: number) => yc - ry * Math.sqrt(Math.max(0, 1 - (dz / rz) ** 2));
  const nSad = Math.max(2, Math.min(4, Math.round((bx1 - bx0) / 2.6) + 1));
  for (let i = 0; i < nSad; i++) {
    const x = bx0 + 0.25 + ((bx1 - bx0 - 0.5) * i) / (nSad - 1);
    // a cradle either side of the belly: up to where the barrel is 70 % out
    for (const s of [-1, 1]) {
      const zi = zm + s * rz * 0.25, zo = zm + s * rz * 0.78;
      chamferBox(g(dark), x - 0.07, Y(yd), Math.min(zi, zo), x + 0.07, Y(yAt(rz * 0.25) + 0.02), Math.max(zi, zo), 0.01, F.dark, F.dark);
      if (!far) chamferBox(g(dark), x - 0.07, Y(yd), zm + s * rz * 0.78 - 0.04, x + 0.07, Y(yAt(rz * 0.78) + 0.03), zm + s * rz * 0.78 + 0.04, 0.01, F.dark, F.dark);
    }
  }
  for (const s of [-1, 1]) chamferBox(g(dark), bx0, Y(yd), zm + s * rz * 0.5 - 0.06, bx1, Y(yd + 0.08), zm + s * rz * 0.5 + 0.06, 0.01, F.dark, F.dark);

  // --- top: a catwalk beside the manholes, one hatch per few metres ---
  const nHatch = Math.max(1, Math.min(4, Math.round((bx1 - bx0) / 2.8)));
  for (let i = 0; i < nHatch; i++) {
    const x = bx0 + ((bx1 - bx0) * (i + 0.5)) / nHatch;
    cyl(g(col(0x55575b)), [x, Y(yTop - 0.05), zm], [x, Y(yTop + 0.06), zm], 0.27, F.metal, F.dark, far ? 8 : 12);
    // the lid: gone from a wreck or over a destroyed tank, leaving the open neck
    const under = cuts.find((q) => x >= q.x0 && x <= q.x1);
    if (wrecked || (under && deadAt(under.mx))) continue;
    cyl(g(col(0x7a7c80)), [x, Y(yTop + 0.06), zm], [x, Y(yTop + 0.095), zm], 0.24, F.metal, F.metal, far ? 8 : 12);
    if (!far) chamferBox(g(dark), x - 0.27, Y(yTop + 0.05), zm - 0.04, x - 0.2, Y(yTop + 0.1), zm + 0.04, 0.01, F.dark, F.dark);
  }
  // the walkway sits on the barrel's shoulder: its outer edge rests on the shell
  const walkOff = Math.min(0.62, rz * 0.45), walkZ = zm + walkOff;
  const walkY = yc + ry * Math.sqrt(Math.max(0, 1 - ((walkOff + 0.2) / rz) ** 2));
  chamferBox(g(col(0x4a4c50)), bx0 + 0.1, Y(walkY - 0.02), walkZ - 0.2, bx1 - 0.1, Y(yTop + 0.02), walkZ + 0.2, 0.01, F.ribbed, F.ribbed);

  if (!far) {
    // --- a ladder up the rear head, on the catwalk's side ---
    const lz = walkZ, lx0 = xa + 0.02, lx1 = xa + head + 0.12;
    for (const dz of [-0.17, 0.17]) tube(g(dark), [lx0, Y(yd), lz + dz], [lx1, Y(yTop + 0.02), lz + dz], 0.02, F.dark, 4);
    const rungs = Math.max(3, Math.round((yTop - yd) / 0.3));
    for (let i = 1; i < rungs; i++) {
      const t = i / rungs;
      tube(g(dark), [lx0 + (lx1 - lx0) * t, Y(yd + (yTop + 0.02 - yd) * t), lz - 0.17], [lx0 + (lx1 - lx0) * t, Y(yd + (yTop + 0.02 - yd) * t), lz + 0.17], 0.015, F.dark, 4);
    }
    // --- discharge: a manifold along the belly's other side, valves out toward the kerb ---
    const mz = zm - rz * 0.62, my = yd + 0.2;
    const mx0 = bx0 + (bx1 - bx0) * 0.3, mx1 = bx0 + (bx1 - bx0) * 0.75;
    tube(g(col(0x6a6c70)), [mx0, Y(my), mz], [mx1, Y(my), mz], 0.06, F.metal, 6);
    const nValve = Math.max(2, Math.min(4, Math.round((mx1 - mx0) / 1.2)));
    for (let i = 0; i < nValve; i++) {
      const x = mx0 + ((mx1 - mx0) * (i + 0.5)) / nValve;
      // a drop from the belly, a valve body, an outlet with its cap and a hand wheel
      tube(g(col(0x6a6c70)), [x, Y(yAt(rz * 0.62) + 0.03), mz], [x, Y(my), mz], 0.05, F.metal, 6);
      cyl(g(col(0x6a6c70)), [x, Y(my), mz], [x, Y(my), mz - rz * 0.2], 0.055, F.metal, F.dark, 8);
      cyl(g(col(0xa82a22)), [x, Y(my), mz - rz * 0.2], [x, Y(my), mz - rz * 0.2 - 0.04], 0.075, F.metal, F.metal, 8);
      cyl(g(col(0xa82a22)), [x, Y(my + 0.1), mz - 0.02], [x, Y(my + 0.13), mz - 0.02], 0.08, F.metal, F.metal, 8);
    }
    // --- placards: a diamond on each flank and on the rear head ---
    if (!wrecked && info.cargo !== 'empty') {
      const dia = (c: V3, u: V3, w: V3, n: V3, r: number) => {
        const pt = (a: number, b: number): V3 => [c[0] + u[0] * a * r + w[0] * b * r, c[1] + u[1] * a * r + w[1] * b * r, c[2] + u[2] * a * r + w[2] * b * r];
        const q = [pt(-1, 0), pt(0, -1), pt(1, 0), pt(0, 1)];
        const fn = faceNormal(q[0], q[1], q[2]);
        const uv = [0, 0, 1, 1];
        if (fn[0] * n[0] + fn[1] * n[1] + fn[2] * n[2] >= 0) g(paint.placard).quad(q[0], q[1], q[2], q[3], n, uv, F.light);
        else g(paint.placard).quad(q[3], q[2], q[1], q[0], n, uv, F.light);
      };
      const px = bx0 + (bx1 - bx0) * 0.22;
      for (const s of [-1, 1]) dia([px, Y(yc), zm + s * (rz * Math.cos(Math.PI / N) + 0.01)], [1, 0, 0], [0, 1, 0], [0, 0, s], 0.2);
      // on the boss of the rear head, which is flat and faces straight back
      dia([xa - 0.012, Y(yc), zm], [0, 0, 1], [0, 1, 0], [-1, 0, 0], Math.min(0.2, ry * Math.sin((us[0] * Math.PI) / 2) * 0.6));
    }
  }
}
