import type * as THREE from 'three';
import { has, type Vehicle, type VehiclePart } from '../game/vehicle';
import { GeomBuilder, type V3 } from './geometry';
import type { Layout } from './vehicleLayout';
import { Batches, chamferBox, hash, partFrames } from './vehicleGeom';
import { lampBox, seat, steeringWheel, type ModelBuild } from './vehicleModel';
import { rimGrips, type RideAnchors } from './vehicleRider';
import type { TileFrame } from './textureSource';

// The "model" look for watercraft: BN's canoe, kayaks, raft, inflatable, rowboat, jetski, sea
// scooter, motor boats, hovercraft, water skimmer, scuba / fishing boats, barge, the coast
// guard patrol boat and cutters, the sailboat, the catamaran and the pirate ship. Their
// templates are frames (collision is the cells), and the frame look drew them as a grid of
// tiles: a cutter was a 21 x 9 chequerboard of plates with boxes on it.
//
// What gets drawn is read from the parts, never the prototype id:
//  - FLOATS parts make it a boat (wings, rotors, balloons and road wheels make it something
//    else: boatHull returns null and the grid stays whatever the other builders say);
//  - the hull parts' material paints it: boat_board / raft_board wood, metal steel, aluminium,
//    plastic, carbon fibre, inflatable rubber;
//  - the grid is the hull: one station per column boundary, the half-breadth there the cells
//    the two columns share, so a bow that narrows a cell a column becomes a raked, pointed
//    bow and a square stern a transom. The lofted hull (keel, chine, sheer) covers the cells
//    and never leaves them;
//  - a one-cell-wide grid is a canoe (wood, open), a kayak (decked, a cockpit at the seat) or
//    a jetski (an engine and no paddles); raft boards are lashed logs; inflatable sections a
//    ring of tubes; FLOATS parts that are also the running gear a hovercraft skirt with a
//    ducted fan at the engine; two bands of floats with a gap between a catamaran;
//  - boards are the upperworks: half boards on the outside cells are bulwarks, cells under a
//    hard roof (and the boards / glass / doors round them) a cabin with its roof in the `roof`
//    batch, a cloth roof an awning on poles, a lone windscreen a console with a screen;
//  - a cabin is a house standing ON the hull, not the hull's sides carried up: where BN's
//    cabin walls are the hull's outermost cells, those cells are side deck with guard wires
//    and the wall is on their inner edge (a ship's stern castle: through their middle, a
//    balustraded gallery outside it), so the house is exactly the cells you can walk in.
//    A sailing cat's house is a leaning skin (raked windscreen, tumblehome sides, a dark
//    window band, eaves turned down past the walls) over slim hulls with stern steps, the
//    bridge deck ending in a nose short of the stems.
//    Cabin tops are cambered, two houses in a row step, a galleon's castle steps up to a
//    poop with rails; a cutter carries a bridge, a funnel and a signal mast on its house top
//    (dressing above head height: BN gives it one small wheelhouse);
//  - working gear tells one hull from the next: rods and a landing net where there is a fridge
//    for the catch, air tanks, a ladder and the diver-down flag where there is a cabin heater,
//    a collection ramp for a SCOOP, bitts and cleats on a barge;
//  - an engine in the stern column of a small boat is an outboard on the transom, WIND_POWERED
//    parts a mast with sails (a Bermuda rig; square sails on three masts for a wooden ship
//    with guns), MUSCLE_ARMS parts oars or a paddle, TURRET parts deck guns (a carriage
//    cannon on a wooden mount), flags, beacons and floodlights what they are.
// Paint: wood stays wood (dark with an ochre wale and gun ports for an armed sailing ship),
// steel with emergency beacons is coast guard white with the orange slash (police blue
// without guns), other armed steel grey, aluminium white over blue, plastic and rubber
// bright, carbon black. A wreck (half its parts destroyed) is drawn burnt with the glass
// out and the mast down; a destroyed hull part is a dark staved-in patch, a dead sail a
// stump with the spar across the deck.
//
// Height: the keel sits on the z-level floor (`base`), so a beached or spawned-on-land boat
// rests on its bottom. BoatInfo.draft is how far the hull should sink below the water
// surface when afloat (applied by the caller: see docs/VEHICLES.md).
//
// Local frame as vehicleMesh.ts: X = mount x (forward), Z = mount y (right), Y = metres above
// the ground (+ `base`, the z-level's floor).

export type BoatKind =
  | 'canoe' | 'kayak' | 'jetski' | 'scooter' | 'raft' | 'inflatable' | 'hovercraft' | 'rowboat' | 'motorboat'
  | 'skimmer' | 'workboat' | 'patrol' | 'barge' | 'sailboat' | 'catamaran' | 'galleon' | 'cutter';
export type HullMaterial = 'wood' | 'steel' | 'aluminium' | 'plastic' | 'carbon' | 'rubber';

export interface BoatInfo {
  kind: BoatKind;
  material: HullMaterial;
  /** Metres of hull below the water surface when afloat (the keel is drawn at the floor level). */
  draft: number;
}

/** Parts that make a floating grid somebody else's: seaplanes, airships, hover tanks. */
const NOT_A_BOAT = ['WING', 'ROTOR', 'BALLOON'];
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

const DRAFT: Record<BoatKind, number> = {
  canoe: 0.1, kayak: 0.1, jetski: 0.14, scooter: 0.2, raft: 0.12, inflatable: 0.1, hovercraft: 0.05, rowboat: 0.16, motorboat: 0.2,
  skimmer: 0.2, workboat: 0.3, patrol: 0.35, barge: 0.45, sailboat: 0.45, catamaran: 0.4, galleon: 0.6, cutter: 0.55,
};

const key = (x: number, y: number) => `${x},${y}`;
const isMotor = (p: VehiclePart) => has(p, 'ENGINE') && !has(p, 'MUSCLE_ARMS') && !has(p, 'MUSCLE_LEGS') && !has(p, 'WIND_POWERED');
/** The hull is this cell's: a frame (not a ram / bowsprit hung off the bow) or a float. */
const isHullPart = (p: VehiclePart) => has(p, 'FLOATS') || (p.def.location === 'structure' && !has(p, 'PROTRUSION'));

function materialOf(floats: VehiclePart[]): HullMaterial {
  const n: Record<HullMaterial, number> = { wood: 0, steel: 0, aluminium: 0, plastic: 0, carbon: 0, rubber: 0 };
  for (const p of floats) {
    const id = p.def.id;
    // (a hovercraft's skirt sections: note 'hovercraft' also spells 'raft')
    if (/inflat|airbag|hovercraft/.test(id)) n.rubber++;
    else if (/carbon/.test(id)) n.carbon++;
    else if (/alumin/.test(id)) n.aluminium++;
    else if (/plastic|scooter/.test(id)) n.plastic++;
    else if (/board|wood|raft|log/.test(id)) n.wood++;
    else n.steel++;
  }
  return (Object.keys(n) as HullMaterial[]).reduce((a, b) => (n[b] > n[a] ? b : a));
}

/** Rows of floats with float-less rows between them: the two hulls of a catamaran. */
function floatBands(v: Vehicle, floats: VehiclePart[]): [number, number][] {
  const rows = new Map<number, number>();
  for (const p of floats) rows.set(p.my, (rows.get(p.my) ?? 0) + 1);
  const ys = [...rows.keys()].sort((a, b) => a - b);
  const bands: [number, number][] = [];
  for (const y of ys) {
    const last = bands[bands.length - 1];
    if (last && y === last[1] + 1) last[1] = y;
    else bands.push([y, y]);
  }
  // the rows between must be bridged by structure, or it is two boats' worth of scattered floats
  for (let i = 0; i + 1 < bands.length; i++) for (let y = bands[i][1] + 1; y < bands[i + 1][0]; y++) if (!v.parts.some((p) => p.my === y && isHullPart(p))) return [];
  return bands;
}

/** Is this (frame) grid a boat, and which? null = not one: it stays a frame. Read from the parts, never the prototype id. */
export function boatHull(v: Vehicle): BoatInfo | null {
  if (!v.parts.length) return null;
  if (v.parts.some((p) => NOT_A_BOAT.some((f) => has(p, f)))) return null;
  const floats = v.parts.filter((p) => has(p, 'FLOATS'));
  if (!floats.length) return null;
  // road wheels under a hull are an amphibious truck (a hovercraft's skirt is both float and wheel)
  if (v.parts.some((p) => has(p, 'WHEEL') && !has(p, 'FLOATS'))) return null;
  const hull = new Set<string>(), floated = new Set<string>(), rows = new Set<number>();
  for (const p of v.parts) if (isHullPart(p)) { hull.add(key(p.mx, p.my)); rows.add(p.my); }
  for (const p of floats) floated.add(key(p.mx, p.my));
  // a float or two bolted to a big frame does not make it a boat
  if (floated.size * 2 < hull.size) return null;
  const n = hull.size;
  const any = (f: (p: VehiclePart) => boolean) => v.parts.some(f);
  const material = materialOf(floats);
  const motor = any(isMotor), paddles = any((p) => has(p, 'MUSCLE_ARMS')), sail = any((p) => has(p, 'WIND_POWERED'));
  const guns = any((p) => has(p, 'TURRET')), seats = any((p) => has(p, 'SEAT'));
  let kind: BoatKind;
  if (floats.filter((p) => has(p, 'WHEEL')).length * 2 > floats.length) kind = 'hovercraft';
  else if (n === 1 && floats.some((p) => has(p, 'SEAT') || has(p, 'ENGINE'))) kind = 'scooter';
  else if (material === 'rubber') kind = 'inflatable';
  else if (floats.filter((p) => /^raft/.test(p.def.id)).length * 2 > floats.length) kind = 'raft';
  else if (rows.size === 1 && n >= 2) kind = motor && !paddles ? 'jetski' : material === 'wood' ? 'canoe' : 'kayak';
  else if (floatBands(v, floats).length === 2) kind = 'catamaran';
  else if (sail && n >= 30) kind = material === 'wood' && guns ? 'galleon' : 'sailboat';
  else if (n >= 100) kind = 'cutter';
  else if (!motor && !paddles && !sail && !any((p) => has(p, 'CONTROLS'))) kind = 'barge';
  else if (motor && !seats) kind = 'skimmer';
  else if (motor && n >= 24) kind = guns ? 'patrol' : 'workboat';
  else if (motor) kind = 'motorboat';
  else kind = 'rowboat';
  return { kind, material, draft: DRAFT[kind] };
}

// --- solids ------------------------------------------------------------------------------

type P2 = [number, number];
type Frames = ReturnType<typeof partFrames>;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const mix3 = (a: V3, b: V3, t: number): V3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

function shade(c: number, k: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, Math.round(((c >> s) & 255) * k)));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/**
 * A planar-ish polygon wound so its normal points along `hint`. Hull shells are not convex
 * about any one centre (a bathtub has an inside), so every face says which way it looks
 * instead of being wound away from a centre as vehicleTank.ts does. A quad's u runs a -> b.
 */
function addFace(g: GeomBuilder, p: V3[], hint: V3, f: TileFrame): void {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const l = Math.hypot(nx, ny, nz);
  // collapsed (a stem where both sides meet): nothing to draw
  if (l < 1e-7) return;
  let n: V3 = [nx / l, ny / l, nz / l];
  if (n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] < 0) {
    p = [...p].reverse();
    n = [-n[0], -n[1], -n[2]];
  }
  const d = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  if (p.length === 4) {
    g.quad(p[0], p[1], p[2], p[3], n, [0, 0, Math.max(d(p[0], p[1]), d(p[3], p[2])), Math.max(d(p[0], p[3]), d(p[1], p[2]))], f);
    return;
  }
  for (let i = 1; i + 1 < p.length; i++) g.tri(p[0], p[i], p[i + 1], n, [0, 0, d(p[0], p[i]), 0, d(p[0], p[i + 1]), d(p[i], p[i + 1])], f, [1, 1, 1]);
}

/** A (tapered) cylinder from a to b: masts, spars, logs, barrels, tubes. `inside` adds the inward faces of a duct. */
function frustum(g: GeomBuilder, a: V3, b: V3, ra: number, rb: number, sides: number, f: TileFrame, caps: boolean, inside = false): void {
  const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (len < 1e-6) return;
  const w: V3 = [d[0] / len, d[1] / len, d[2] / len];
  const up: V3 = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let u: V3 = [up[1] * w[2] - up[2] * w[1], up[2] * w[0] - up[0] * w[2], up[0] * w[1] - up[1] * w[0]];
  const ul = Math.hypot(u[0], u[1], u[2]);
  u = [u[0] / ul, u[1] / ul, u[2] / ul];
  const q: V3 = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  const dir = (i: number): V3 => {
    const t = (i / sides) * Math.PI * 2, cs = Math.cos(t), sn = Math.sin(t);
    return [u[0] * cs + q[0] * sn, u[1] * cs + q[1] * sn, u[2] * cs + q[2] * sn];
  };
  const at = (c: V3, r: number, e: V3): V3 => [c[0] + e[0] * r, c[1] + e[1] * r, c[2] + e[2] * r];
  for (let i = 0; i < sides; i++) {
    const e0 = dir(i), e1 = dir(i + 1), m = dir(i + 0.5);
    addFace(g, [at(a, ra, e0), at(a, ra, e1), at(b, rb, e1), at(b, rb, e0)], m, f);
    if (inside) addFace(g, [at(a, ra * 0.94, e0), at(a, ra * 0.94, e1), at(b, rb * 0.94, e1), at(b, rb * 0.94, e0)], [-m[0], -m[1], -m[2]], f);
    if (caps) {
      if (ra > 1e-4) addFace(g, [a, at(a, ra, e0), at(a, ra, e1)], [-w[0], -w[1], -w[2]], f);
      if (rb > 1e-4) addFace(g, [b, at(b, rb, e0), at(b, rb, e1)], w, f);
    }
  }
}

type WallKind = 'full' | 'glass' | 'door' | 'half';

interface Cell {
  x: number;
  y: number;
  ps: VehiclePart[];
  /** Part of the hull (a ram / bowsprit cell hung off the bow is a mount but not hull). */
  hull: boolean;
  wall: WallKind | null;
  wp: VehiclePart | null;
  roof: VehiclePart | null;
  /** Under a roof, or a wall round a roofed cell: the cabin's footprint. */
  cabin: boolean;
  float: VehiclePart | null;
}

/** Everything the per-kind builders share: batches, the cells, paint, lifted primitives. */
class Ctx {
  readonly F: Frames = partFrames();
  readonly parts = new Batches();
  readonly roof = new Batches();
  readonly beacons = new Batches();
  readonly glass = new GeomBuilder();
  readonly lamps = new GeomBuilder();
  readonly tails = new GeomBuilder();
  readonly cells = new Map<string, Cell>();
  /** Hull cells' extents (cell edges). */
  readonly xr: number; readonly xf: number; readonly zl: number; readonly zr: number;
  readonly wrecked: boolean;
  /**
   * The cabin's walls are the outermost cells of the hull: they are drawn through the middle
   * of those cells (the cells are wall, nobody stands in them), so the house stands inset
   * on the hull with a side deck round it instead of being the hull's sides carried up.
   */
  readonly inset: boolean;
  readonly L: Layout;
  constructor(readonly v: Vehicle, L0: Layout, readonly base: number, readonly far: boolean, readonly info: BoatInfo) {
    // nothing is squeezed: every part sits on its own tile, as in the frame look
    this.L = { ...L0, zOf: (my: number) => my, xOf: (mx: number) => mx };
    for (const k of v.mounts()) {
      const x = Math.floor(k / 1024) - 512, y = (k % 1024) - 512;
      const ps = v.partsAt(x, y);
      const find = (f: (p: VehiclePart) => boolean) => ps.find(f) ?? null;
      const door = find((p) => has(p, 'OPENABLE') && has(p, 'OBSTACLE'));
      const pane = find((p) => has(p, 'WINDSHIELD') || (has(p, 'WINDOW') && !has(p, 'OPENABLE')));
      const full = find((p) => has(p, 'FULL_BOARD')), half = find((p) => has(p, 'HALF_BOARD'));
      const wp = door ?? pane ?? full ?? half;
      this.cells.set(key(x, y), {
        x, y, ps, hull: ps.some(isHullPart), wall: door ? 'door' : pane ? 'glass' : full ? 'full' : half ? 'half' : null, wp,
        roof: find((p) => has(p, 'ROOF')), cabin: false, float: find((p) => has(p, 'FLOATS')),
      });
    }
    const hull = [...this.cells.values()].filter((q) => q.hull);
    if (!hull.length) throw new Error(`buildBoat: ${v.protoId} has no hull cells`);
    // (a cloth roof is an awning on posts, not a cabin: the boards beside it stay bulwarks)
    const hard = (q: Cell) => !!q.roof && !/cloth/.test(q.roof.def.id);
    for (const q of hull) q.cabin = hard(q) || (!!q.wall && this.around(q).some((o) => o.hull && hard(o)));
    this.inset = hull.some((q) => q.cabin && !!q.wall && DIRS.some(([dx, dy]) => !this.cells.get(key(q.x + dx, q.y + dy))?.hull));
    this.xr = Math.min(...hull.map((q) => q.x)) - 0.5; this.xf = Math.max(...hull.map((q) => q.x)) + 0.5;
    this.zl = Math.min(...hull.map((q) => q.y)) - 0.5; this.zr = Math.max(...hull.map((q) => q.y)) + 0.5;
    // A wreck: half of the parts destroyed (status-1 spawns lose a part here and there; a
    // fire leaves most of it at 0 hp), as vehicleWork.ts has it.
    this.wrecked = v.parts.filter((p) => p.hp <= 0).length * 2 >= v.parts.length;
  }
  at(x: number, y: number): Cell | undefined {
    return this.cells.get(key(x, y));
  }
  isHull(x: number, y: number): boolean {
    return !!this.at(x, y)?.hull;
  }
  around(q: Cell): Cell[] {
    const out: Cell[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const o = dx || dy ? this.at(q.x + dx, q.y + dy) : undefined;
      if (o) out.push(o);
    }
    return out;
  }
  /** Paint as drawn: a wreck is scorched, darker and pulled toward soot so it doesn't just read as shade. */
  tint(c: number): number {
    if (!this.wrecked) return c;
    const d = shade(c, 0.5), soot = 0x2a2622, t = 0.45;
    const ch = (s: number) => Math.round(((d >> s) & 255) * (1 - t) + ((soot >> s) & 255) * t);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
  }
  /** A part's paint: darkened when the part is destroyed. */
  dent(p: VehiclePart | null | undefined, c: number): number {
    return this.tint(p && p.hp <= 0 ? shade(c, 0.5) : c);
  }
  Y = (h: number) => this.base + h;
  g(t: number | GeomBuilder): GeomBuilder {
    return typeof t === 'number' ? this.parts.get(t) : t;
  }
  face(t: number | GeomBuilder, pts: V3[], hint: V3, f: TileFrame = this.F.metal): void {
    addFace(this.g(t), pts.map(([x, y, z]) => [x, y + this.base, z] as V3), hint, f);
  }
  /** A two-sided sheet (sails, flags, fan blades). */
  sheet(t: number | GeomBuilder, pts: V3[], f: TileFrame = this.F.light): void {
    const a = pts[0], b = pts[1], c = pts[pts.length - 1];
    const n: V3 = [(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])];
    this.face(t, pts, n, f);
    this.face(t, pts, [-n[0], -n[1], -n[2]], f);
  }
  box(t: number | GeomBuilder, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r = 0.03, side: TileFrame = this.F.metal, top: TileFrame = side): void {
    if (x1 - x0 < 1e-4 || z1 - z0 < 1e-4 || y1 - y0 < 1e-4) return;
    chamferBox(this.g(t), x0, this.Y(y0), z0, x1, this.Y(y1), z1, Math.min(r, (x1 - x0) / 2.2, (z1 - z0) / 2.2), side, top);
  }
  rod(t: number | GeomBuilder, a: V3, b: V3, ra: number, sides = 6, f: TileFrame = this.F.metal, rb = ra, caps = true, inside = false): void {
    frustum(this.g(t), [a[0], this.Y(a[1]), a[2]], [b[0], this.Y(b[1]), b[2]], ra, rb, this.far ? Math.min(sides, 6) : sides, f, caps, inside);
  }
  /**
   * An upright wall from A to B (plan x, z), bottom / top heights given at each end (a
   * bulwark follows the sheer), `th` thick toward the inside (away from `out`).
   */
  slab(t: number | GeomBuilder, A: P2, B: P2, y0: P2, y1: P2, th: number, out: V3, f: TileFrame = this.F.metal): void {
    const dx = B[0] - A[0], dz = B[1] - A[1], l = Math.hypot(dx, dz);
    if (l < 0.03 || (y1[0] - y0[0] < 0.01 && y1[1] - y0[1] < 0.01)) return;
    let nx = dz / l, nz = -dx / l;
    if (nx * out[0] + nz * out[2] < 0) { nx = -nx; nz = -nz; }
    const Ai: P2 = [A[0] - nx * th, A[1] - nz * th], Bi: P2 = [B[0] - nx * th, B[1] - nz * th];
    const p = (q: P2, y: number): V3 => [q[0], y, q[1]];
    // (u up the wall: a planked swatch then runs its planks along it, as on the hull)
    this.face(t, [p(A, y0[0]), p(A, y1[0]), p(B, y1[1]), p(B, y0[1])], [nx, 0, nz], f);
    this.face(t, [p(Ai, y0[0]), p(Ai, y1[0]), p(Bi, y1[1]), p(Bi, y0[1])], [-nx, 0, -nz], f);
    this.face(t, [p(A, y1[0]), p(B, y1[1]), p(Bi, y1[1]), p(Ai, y1[0])], [0, 1, 0], f);
    this.face(t, [p(A, y0[0]), p(Ai, y0[0]), p(Ai, y1[0]), p(A, y1[0])], [-dx, 0, -dz], f);
    this.face(t, [p(B, y0[1]), p(Bi, y0[1]), p(Bi, y1[1]), p(B, y1[1])], [dx, 0, dz], f);
  }
  /** A glass pane from A to B: thin, seen from both sides. */
  pane(A: P2, B: P2, y0: number, y1: number, out: V3): void {
    if (this.wrecked) return;
    this.slab(this.glass, A, B, [y0, y0], [y1, y1], 0.015, out, this.F.light);
  }
  find(f: (p: VehiclePart) => boolean): VehiclePart | undefined {
    return this.v.parts.find(f);
  }
  out(b: Batches | GeomBuilder): THREE.BufferGeometry | null {
    return b instanceof Batches ? b.build() : b.vertexCount ? b.build() : null;
  }
}

// --- the platform: the grid's outline as stations ----------------------------------------

/**
 * The deck's plan outline: one station per column boundary, left / right edges there. Linear
 * between stations, so a cell's corners clamped to it (roofs, walls) lie exactly on it.
 */
class Plat {
  /** Station x (n + 1 of them) and the outline's left / right z there. */
  readonly xs: number[] = [];
  readonly zl: number[] = [];
  readonly zr: number[] = [];
  /** Per column: the first / last hull row. */
  readonly lo: number[] = [];
  readonly hi: number[] = [];
  readonly c0: number;
  readonly n: number;
  deck = 0;
  /** Hull top (gunwale) height at x. */
  sheer: (x: number) => number = () => 0;
  /** Bulwark height above the sheer at x (lower toward a raised bow, so the helm sees over it). */
  bw: ((x: number) => number) | null = null;
  constructor(c: Ctx, o: { bow: number; stern: number; sternInset?: number; bowLen?: number; trim?: number }) {
    this.c0 = Math.round(c.xr + 0.5);
    this.n = Math.round(c.xf - c.xr);
    for (let i = 0; i < this.n; i++) {
      const ys = [...c.cells.values()].filter((q) => q.hull && q.x === this.c0 + i).map((q) => q.y);
      // BN mounts are 4-connected, so a hull has no empty column; if one turns up the outline
      // below would silently bridge two separate hulls
      if (!ys.length) throw new Error(`buildBoat: ${c.v.protoId} has no hull cells in column ${this.c0 + i}`);
      this.lo.push(Math.min(...ys));
      this.hi.push(Math.max(...ys));
    }
    const n = this.n, last = n - 1;
    const beam = Math.max(...this.lo.map((l, i) => this.hi[i] - l + 1));
    const tipC = (this.lo[last] + this.hi[last]) / 2, tipHb = (this.hi[last] - this.lo[last] + 1) / 2;
    for (let k = 0; k <= n; k++) {
      this.xs.push(c.xr + k + (k === 0 ? o.sternInset ?? 0 : 0));
      let l: number, r: number;
      if (k === 0) {
        const m = (this.lo[0] + this.hi[0]) / 2, hb = ((this.hi[0] - this.lo[0] + 1) / 2) * o.stern;
        l = m - hb; r = m + hb;
      } else if (k === n) {
        l = tipC - Math.max(0.03, tipHb * o.bow); r = tipC + Math.max(0.03, tipHb * o.bow);
      } else {
        // the cells both columns have: a line between two such stations never leaves either column
        l = Math.max(this.lo[k - 1], this.lo[k]) - 0.5; r = Math.min(this.hi[k - 1], this.hi[k]) + 0.5;
        if (l > r) l = r = (l + r) / 2;
      }
      // a square-ended grid still gets a bow: the breadth eases in over `bowLen` columns
      const T = o.bowLen ?? clamp(beam * 0.8, 1, 4), d = n - k;
      if (o.bow < 0.5 && k > 0 && d < T) {
        const lim = Math.max(0.03, (beam / 2) * Math.pow(d / T, 0.6));
        l = Math.max(l, Math.min(tipC - lim, r)); r = Math.min(r, Math.max(tipC + lim, l));
      }
      // `trim`: a slimmer hull than the grid (still inside it), never thinner than a sliver
      const tr = Math.min(o.trim ?? 0, Math.max(0, (r - l) / 2 - 0.03));
      this.zl.push(l + tr); this.zr.push(r - tr);
    }
  }
  get xr(): number { return this.xs[0]; }
  get xf(): number { return this.xs[this.n]; }
  private seg(x: number): [number, number] {
    let k = clamp(Math.floor(x - this.xs[1]) + 1, 0, this.n - 1);
    if (x < this.xs[1]) k = 0;
    const t = clamp((x - this.xs[k]) / (this.xs[k + 1] - this.xs[k]), 0, 1);
    return [k, t];
  }
  zL(x: number): number { const [k, t] = this.seg(x); return lerp(this.zl[k], this.zl[k + 1], t); }
  zR(x: number): number { const [k, t] = this.seg(x); return lerp(this.zr[k], this.zr[k + 1], t); }
  /** (x, z) pulled inside the outline, `m` from its edge. */
  clip(x: number, z: number, m = 0): P2 {
    const X = clamp(x, this.xr + m, this.xf - m);
    const l = this.zL(X) + m, r = this.zR(X) - m;
    return [X, l > r ? (l + r) / 2 : clamp(z, l, r)];
  }
  /** The column a hull segment between two x belongs to. */
  col(x: number): number { return clamp(Math.floor(x - (this.xs[1] - 1)), 0, this.n - 1); }
}

/** A band round the outline between two rings (inset, height): skirts, slab edges, coamings. */
function band(c: Ctx, t: number | GeomBuilder, P: Plat, m0: number, y0: number, m1: number, y1: number, outward: boolean, f: TileFrame = c.F.metal): void {
  const s = outward ? 1 : -1;
  const ring = (k: number, m: number, y: number): [V3, V3] => {
    const x = clamp(P.xs[k], P.xr + m, P.xf - m);
    let l = P.zl[k] + m, r = P.zr[k] - m;
    if (l > r) l = r = (l + r) / 2;
    return [[x, y, l], [x, y, r]];
  };
  for (let k = 0; k < P.n; k++) {
    const a0 = ring(k, m0, y0), b0 = ring(k + 1, m0, y0), a1 = ring(k, m1, y1), b1 = ring(k + 1, m1, y1);
    c.face(t, [a0[0], b0[0], b1[0], a1[0]], [0, 0.01, -s], f);
    c.face(t, [a0[1], b0[1], b1[1], a1[1]], [0, 0.01, s], f);
  }
  const st0 = ring(0, m0, y0), st1 = ring(0, m1, y1), bw0 = ring(P.n, m0, y0), bw1 = ring(P.n, m1, y1);
  c.face(t, [st0[0], st0[1], st1[1], st1[0]], [-s, 0.01, 0], f);
  c.face(t, [bw0[0], bw0[1], bw1[1], bw1[0]], [s, 0.01, 0], f);
}

/** The outline as a flat plate at height y, inset m. */
function plate(c: Ctx, t: number | GeomBuilder, P: Plat, m: number, y: number, up: boolean, f: TileFrame = c.F.metal): void {
  for (let k = 0; k < P.n; k++) {
    const x0 = clamp(P.xs[k], P.xr + m, P.xf - m), x1 = clamp(P.xs[k + 1], P.xr + m, P.xf - m);
    const l0 = P.zl[k] + m, r0 = P.zr[k] - m, l1 = P.zl[k + 1] + m, r1 = P.zr[k + 1] - m;
    if (l0 > r0 && l1 > r1) continue;
    c.face(t, [[x0, y, Math.min(l0, r0)], [x1, y, Math.min(l1, r1)], [x1, y, Math.max(l1, r1)], [x0, y, Math.max(l0, r0)]], [0, up ? 1 : -1, 0], f);
  }
}

// --- the lofted hull ---------------------------------------------------------------------

interface Sta { x: number; zl: number; zr: number; keel: number; chine: number; cf: number; sheer: number }

interface LoftOpts {
  /** Topside paint of the hull between stations i and i + 1, left (-1) / right (1). */
  side: (i: number, sgn: -1 | 1) => number;
  bottom: number; inner: number; cap: number; floor: number;
  /** The sole / deck inside the shell; null = decked over at the sheer (a kayak). */
  floorY: number | null;
  /** Shell thickness (the gunwale's width). */
  t: number;
  /** Decked hulls: how far the centre line of the deck stands above its edges. */
  camber?: number;
  sideF: TileFrame; innerF: TileFrame; floorF: TileFrame;
}

/**
 * A hull through its stations: bottom (keel to chine), topsides (chine to sheer), a gunwale
 * cap, and inside either the inner shell down to a sole or a deck at the sheer. Square ends
 * get a transom. Planks run fore and aft: the topside quads start up the frame (u = height).
 */
function loft(c: Ctx, st: Sta[], o: LoftOpts): void {
  const mid = (s: Sta) => (s.zl + s.zr) / 2, hb = (s: Sta) => Math.max(0, (s.zr - s.zl) / 2);
  const K = (s: Sta): V3 => [s.x, s.keel, mid(s)];
  const C = (s: Sta, g: number): V3 => [s.x, s.chine, mid(s) + g * hb(s) * s.cf];
  const S = (s: Sta, g: number): V3 => [s.x, s.sheer, mid(s) + g * hb(s)];
  const hbAt = (s: Sta, y: number) => (y >= s.chine ? lerp(hb(s) * s.cf, hb(s), clamp((y - s.chine) / Math.max(1e-3, s.sheer - s.chine), 0, 1)) : lerp(0, hb(s) * s.cf, clamp((y - s.keel) / Math.max(1e-3, s.chine - s.keel), 0, 1)));
  const fy = (s: Sta) => Math.min(s.sheer - 0.02, Math.max(o.floorY ?? 0, s.keel + 0.04));
  const ih = (s: Sta) => Math.max(0, hb(s) - o.t);
  const I = (s: Sta, g: number, dx = 0): V3 => [s.x + dx, s.sheer, mid(s) + g * ih(s)];
  const Fl = (s: Sta, g: number, dx = 0): V3 => [s.x + dx, fy(s), mid(s) + g * Math.max(0, Math.min(ih(s), hbAt(s, fy(s)) - o.t))];
  for (let i = 0; i + 1 < st.length; i++) {
    const a = st[i], b = st[i + 1], taper = hb(a) - hb(b);
    for (const g of [-1, 1] as const) {
      c.face(o.bottom, [K(a), K(b), C(b, g), C(a, g)], [0, -1, g * 0.2], c.F.metal);
      c.face(o.side(i, g), [C(a, g), S(a, g), S(b, g), C(b, g)], [taper, 0.1, g], o.sideF);
      if (o.floorY === null) continue;
      c.face(o.cap, [S(a, g), S(b, g), I(b, g), I(a, g)], [0, 1, 0], c.F.metal);
      c.face(o.inner, [I(a, g), Fl(a, g), Fl(b, g), I(b, g)], [-taper, 0.1, -g], o.innerF);
    }
    if (o.floorY !== null) c.face(o.floor, [Fl(a, -1), Fl(b, -1), Fl(b, 1), Fl(a, 1)], [0, 1, 0], o.floorF);
    else if (o.camber) {
      const R = (s: Sta): V3 => [s.x, s.sheer + o.camber! * Math.min(1, hb(s) / 0.15), mid(s)];
      c.face(o.floor, [S(a, -1), S(b, -1), R(b), R(a)], [0, 1, -0.3], o.floorF);
      c.face(o.floor, [R(a), R(b), S(b, 1), S(a, 1)], [0, 1, 0.3], o.floorF);
    } else c.face(o.floor, [S(a, -1), S(b, -1), S(b, 1), S(a, 1)], [0, 1, 0], o.floorF);
  }
  for (const [s, dir] of [[st[0], -1], [st[st.length - 1], 1]] as const) {
    if (hb(s) < 0.02) continue;
    c.face(o.side(dir < 0 ? 0 : st.length - 2, 1), [S(s, -1), C(s, -1), K(s), C(s, 1), S(s, 1)], [dir, 0, 0], o.sideF);
    if (o.floorY === null) continue;
    const dx = -dir * o.t;
    c.face(o.inner, [I(s, -1, dx), I(s, 1, dx), Fl(s, 1, dx), Fl(s, -1, dx)], [-dir, 0, 0], o.innerF);
    c.face(o.cap, [S(s, -1), S(s, 1), I(s, 1, dx), I(s, -1, dx)], [0, 1, 0], c.F.metal);
  }
}

// --- paint -------------------------------------------------------------------------------

interface Look {
  hull: number; bottom: number; inner: number; cap: number; deck: number;
  cabin: number; roof: number; trim: number; canvas: number;
  /** A slash across the bow (coast guard orange, police blue), if any. */
  slash: number | null;
  hullF: TileFrame; deckF: TileFrame; wallF: TileFrame;
}

/** Bright gelcoat for plastic hulls: picked per vehicle so a rack of kayaks isn't one colour. */
const BRIGHT = [0xe8651c, 0xe2b714, 0xc8281e, 0x1f8ad0, 0x58b02c];
const BLACK = 0x232325, STEEL = 0x55575a, CANVAS = 0xe0d8c2, ROPE = 0x6a5a40;

function lookOf(c: Ctx): Look {
  const F = c.F, { kind, material } = c.info;
  const guns = c.v.parts.some((p) => has(p, 'TURRET'));
  // emergency beacons (BN light_blue / light_red blink on alternate turns) mark an official boat
  const official = c.v.parts.some((p) => has(p, 'CIRCLE_LIGHT') && (has(p, 'EVENTURN') || has(p, 'ODDTURN')));
  let k: Look;
  if (material === 'wood') {
    k = { hull: 0x9a6a3c, bottom: 0x5a3c26, inner: 0xa67848, cap: 0x6e4a2a, deck: 0xb08a58, cabin: 0xa2743e, roof: 0x7e5632, trim: 0x4a3020, canvas: CANVAS, slash: null, hullF: F.ribbed, deckF: F.ribbed, wallF: F.ribbed };
    // an armed sailing ship: tarred black-brown sides (the ochre wale and gun ports go on in monoHull)
    if (kind === 'galleon') Object.assign(k, { hull: 0x5a3e28, bottom: 0x3a2a1e, cabin: 0x8a5c30, roof: 0x9a7a4c });
    // a yacht: varnished hull, the coachroof painted cream under a canvas-covered top
    if (kind === 'sailboat') Object.assign(k, { cabin: 0xe6dec6, roof: 0xc4bca4, wallF: F.light });
  } else if (material === 'steel') {
    if (official) k = { hull: 0xf0f0ea, bottom: 0x8a2e24, inner: 0xd8d8d2, cap: 0xb8bcc0, deck: 0x8c9196, cabin: 0xf0f0ea, roof: 0xd0d2d0, trim: 0x30343a, canvas: 0x2f5f95, slash: guns ? 0xe0531c : 0x1f5fb0, hullF: F.light, deckF: F.floor, wallF: F.light };
    else if (guns) k = { hull: 0x7c858c, bottom: 0x5a2e28, inner: 0x868e94, cap: 0x5c6369, deck: 0x6a7076, cabin: 0x8a9298, roof: 0x70777d, trim: 0x30343a, canvas: 0x5a6a50, slash: null, hullF: F.armor, deckF: F.floor, wallF: F.armor };
    else if (kind === 'skimmer') k = { hull: 0xe8e8e0, bottom: 0x30343a, inner: 0xc8c8c0, cap: 0xe0731c, deck: 0x8a8e92, cabin: 0xe8e8e0, roof: 0xe0731c, trim: 0x2a2c30, canvas: CANVAS, slash: 0xe0731c, hullF: F.light, deckF: F.floor, wallF: F.light };
    else k = { hull: 0x3a3f46, bottom: 0x7a3426, inner: 0x7c5a48, cap: 0x4a4f56, deck: 0x8a5e46, cabin: 0xd8d8d0, roof: 0xc0c0b8, trim: 0x2a2c30, canvas: CANVAS, slash: null, hullF: F.armor, deckF: F.floor, wallF: F.metal };
  } else if (material === 'aluminium') {
    k = { hull: 0xeeeeea, bottom: 0x2a4f7e, inner: 0xc8ccd0, cap: 0x9aa0a6, deck: 0xb4b8bc, cabin: 0xeeeeea, roof: 0xd8dad8, trim: 0x2f5f95, canvas: 0x2f5f95, slash: null, hullF: F.light, deckF: F.floor, wallF: F.light };
  } else if (material === 'carbon') {
    k = { hull: 0x2e3034, bottom: 0x1c1d20, inner: 0x3c3e42, cap: 0x8a1e1a, deck: 0x7a7c80, cabin: 0x3a3c40, roof: 0x2a2c30, trim: 0x8a1e1a, canvas: CANVAS, slash: null, hullF: F.metal, deckF: F.floor, wallF: F.metal };
    // a big carbon cruiser: bare weave below, a pale coachroof and house so it isn't one black block
    // a big cruising cat: the hulls and house painted pale over the weave (black, its two hulls were one shadow), dark glazing
    if (kind === 'catamaran') Object.assign(k, { hull: 0xd4d8dc, inner: 0xc0c4c8, cabin: 0xe6e8e6, roof: 0xf0f0ec, deck: 0x9a9ea4, wallF: F.light, hullF: F.light });
  } else {
    // plastic / rubber: one bright colour per vehicle
    const bright = material === 'rubber' ? 0xe8651c : BRIGHT[Math.floor(hash(c.v.uid, 3, 11) * BRIGHT.length) % BRIGHT.length];
    k = { hull: bright, bottom: 0xe8e8e2, inner: shade(bright, 0.8), cap: 0x2a2c30, deck: bright, cabin: bright, roof: bright, trim: 0x2a2c30, canvas: CANVAS, slash: null, hullF: F.light, deckF: F.light, wallF: F.light };
  }
  for (const f of ['hull', 'bottom', 'inner', 'cap', 'deck', 'cabin', 'roof', 'trim', 'canvas'] as const) k[f] = c.tint(k[f]);
  if (k.slash !== null) k.slash = c.tint(k.slash);
  return k;
}

// --- what stands on the deck -------------------------------------------------------------

interface Pose {
  eyeH: number;
  dx: number;
  dz: number;
  hasDriver: boolean;
  /** The eye's x in the seat's cell, from its centre (default just ahead of it). */
  eyeDx?: number;
  ride?: RideAnchors;
}

interface Style {
  /** The deck / sole you stand on, the hull's top at midships, how far half boards stand above it. */
  deck: number; sheer: number; bulwark: number;
  /** Cabin roof above the deck. */
  roof: number;
  bowRise: number;
  /** The stem's foot as a share of the bow's height (0 = plumb to the keel, 1 = a spoon). */
  keelBow: number;
  /** Shell thickness / gunwale width. */
  t: number;
  /** Bow / stern breadth as a share of the end column (0 = a point). */
  bow: number; stern: number;
  /** Thwarts instead of chairs, the motor on the transom: an open boat. */
  open: boolean;
  /** The sheer's rise toward the stern (a galleon's), the share of the length the bow's rise is spread over. */
  sternRise?: number; riseLen?: number;
  /** Chine breadth at the stem as a share of the sheer's: below the usual 0.86 the bow flares. */
  flare?: number;
  /** How far a cabin top's centre line stands above its eaves. */
  crown?: number;
  /** Guard wires on stanchions along deck edges that have no bulwark. */
  lifelines?: boolean;
}

const STYLES: Record<'rowboat' | 'motorboat' | 'skimmer' | 'workboat' | 'patrol' | 'barge' | 'sailboat' | 'catamaran' | 'galleon' | 'cutter' | 'hovercraft', Style> = {
  rowboat: { deck: 0.2, sheer: 0.6, bulwark: 0.12, roof: 1.75, bowRise: 0.14, keelBow: 0.5, t: 0.05, bow: 0, stern: 0.86, open: true },
  motorboat: { deck: 0.28, sheer: 0.8, bulwark: 0.15, roof: 1.8, bowRise: 0.14, keelBow: 0.45, t: 0.06, bow: 0, stern: 0.94, open: true },
  skimmer: { deck: 0.4, sheer: 0.5, bulwark: 0.3, roof: 0.7, bowRise: 0, keelBow: 0.4, t: 0.06, bow: 0.8, stern: 0.94, open: false, crown: 0.08 },
  workboat: { deck: 0.45, sheer: 0.72, bulwark: 0.42, roof: 2.0, bowRise: 0.3, keelBow: 0.45, t: 0.07, bow: 0, stern: 0.94, open: false },
  patrol: { deck: 0.7, sheer: 0.85, bulwark: 0.5, roof: 2.0, bowRise: 0.55, keelBow: 0.4, t: 0.08, bow: 0, stern: 0.95, open: false, riseLen: 0.5, flare: 0.55, crown: 0.05, lifelines: true },
  barge: { deck: 0.3, sheer: 1.0, bulwark: 0.2, roof: 2.0, bowRise: 0, keelBow: 0.6, t: 0.22, bow: 0.88, stern: 0.88, open: false },
  sailboat: { deck: 0.6, sheer: 1.05, bulwark: 0.28, roof: 1.7, bowRise: 0.45, keelBow: 0.4, t: 0.09, bow: 0, stern: 0.9, open: false, crown: 0.5 },
  catamaran: { deck: 1.15, sheer: 1.15, bulwark: 0.55, roof: 1.8, bowRise: 0, keelBow: 0.5, t: 0.08, bow: 0.72, stern: 1, open: false, crown: 0.4, lifelines: true },
  galleon: { deck: 1.3, sheer: 1.45, bulwark: 0.75, roof: 2.0, bowRise: 0.9, keelBow: 0.45, t: 0.12, bow: 0, stern: 0.88, open: false, sternRise: 0.35, crown: 0.08 },
  cutter: { deck: 1.5, sheer: 1.6, bulwark: 0.7, roof: 2.1, bowRise: 0.95, keelBow: 0.35, t: 0.1, bow: 0, stern: 0.96, open: false, riseLen: 0.5, flare: 0.5, crown: 0.05, lifelines: true },
  hovercraft: { deck: 0.6, sheer: 0.72, bulwark: 0.15, roof: 1.6, bowRise: 0, keelBow: 0, t: 0.1, bow: 0.5, stern: 0.9, open: false },
};

/** The helm: real controls if the boat has them, else whatever BN steers with (a sail's sheets, the paddles). */
function helm(c: Ctx): VehiclePart | null {
  return c.find((p) => has(p, 'CONTROLS') && !has(p, 'MUSCLE_ARMS') && !has(p, 'WIND_POWERED')) ?? c.v.controls();
}

/** A deck gun at its cell: a carriage cannon on a wooden mount, an autocannon, or a pintle machine gun. */
function deckGun(c: Ctx, P: Plat, gun: VehiclePart, y: number): void {
  const x = gun.mx, z = gun.my, ok = gun.hp > 0 && !c.wrecked;
  const dark = c.tint(0x2a2a2c), mid = (P.zL(x) + P.zR(x)) / 2;
  const cannon = gun.def.weight >= 100_000 && c.at(x, z)?.ps.some((p) => /wood/.test(p.def.id) && has(p, 'TURRET_MOUNT'));
  if (cannon) {
    // a muzzle-loader on a truck carriage, run out to the nearer side
    const s = z < mid - 0.01 ? -1 : z > mid + 0.01 ? 1 : 0;
    const d: V3 = s ? [0, 0, s] : [1, 0, 0];
    const wood = c.tint(0x6a4426);
    const at = (along: number, up: number, across = 0): V3 => [x + d[0] * along + d[2] * across, y + up, z + d[2] * along + d[0] * across];
    const a = at(-0.4, 0.1, -0.24), b = at(0.3, 0.34, 0.24);
    c.box(wood, Math.min(a[0], b[0]), a[1], Math.min(a[2], b[2]), Math.max(a[0], b[0]), b[1], Math.max(a[2], b[2]), 0.03, c.F.ribbed);
    for (const al of [-0.28, 0.2]) for (const ac of [-0.28, 0.28]) c.rod(wood, at(al, 0.12, ac - 0.04), at(al, 0.12, ac + 0.04), 0.12, 8, c.F.ribbed);
    if (ok) {
      // reaches the bulwark and a hand's breadth through its port
      const reach = s ? Math.max(0.6, (s < 0 ? z - P.zL(x) : P.zR(x) - z) + 0.06) : 1.2;
      c.rod(dark, at(-0.5, 0.48), at(reach, 0.5), 0.13, 8, c.F.metal, 0.09);
      c.rod(dark, at(-0.58, 0.48), at(-0.5, 0.48), 0.06, 6, c.F.metal, 0.13);
    }
    return;
  }
  const big = gun.def.weight >= 100_000;
  const olive = c.tint(0x4a5040);
  if (big) {
    c.rod(STEEL, [x, y, z], [x, y + 0.45, z], 0.34, 10, c.F.metal, 0.28);
    c.box(olive, x - 0.4, y + 0.45, z - 0.34, x + 0.35, y + 0.95, z + 0.34, 0.08, c.F.armor);
    if (ok) {
      c.rod(dark, [x + 0.3, y + 0.72, z], [x + 1.9, y + 0.76, z], 0.05, 8);
      c.rod(dark, [x + 1.75, y + 0.757, z], [x + 1.95, y + 0.762, z], 0.07, 8);
    }
    return;
  }
  c.rod(STEEL, [x, y, z], [x, y + 0.2, z], 0.16, 8, c.F.metal, 0.08);
  c.rod(STEEL, [x, y + 0.2, z], [x, y + 1.0, z], 0.045, 6);
  if (!ok) return;
  c.box(dark, x - 0.3, y + 1.0, z - 0.06, x + 0.25, y + 1.14, z + 0.06, 0.02, c.F.dark);
  c.rod(dark, [x + 0.25, y + 1.08, z], [x + 0.95, y + 1.1, z], 0.022, 6);
  c.box(olive, x - 0.1, y + 0.92, z + 0.06, x + 0.12, y + 1.1, z + 0.2, 0.02);
  // a splinter shield either side of the barrel
  for (const s of [-1, 1]) c.box(olive, x + 0.2, y + 0.85, z + s * 0.08 + (s < 0 ? -0.27 : 0), x + 0.23, y + 1.32, z + s * 0.08 + (s < 0 ? 0 : 0.27), 0.01, c.F.armor);
}

/** A flag on a staff: BN's American and pirate flags (anything else flies plain canvas). */
function flag(c: Ctx, p: VehiclePart, y: number): void {
  const x = p.mx - 0.3, z = p.my;
  const top = y + 2.1;
  c.rod(c.tint(0xb8bcc0), [x, y, z], [x, top, z], 0.02, 5);
  if (p.hp <= 0 || c.wrecked) return;
  const w = 0.75, h = 0.45;
  const q = (u0: number, v0: number, u1: number, v1: number, dz: number): V3[] => [[x - 0.02 - w * u0, top - h * (1 - v0), z + dz], [x - 0.02 - w * u1, top - h * (1 - v0), z + dz], [x - 0.02 - w * u1, top - h * (1 - v1), z + dz], [x - 0.02 - w * u0, top - h * (1 - v1), z + dz]];
  if (/pirate/.test(p.def.id)) {
    c.sheet(0x18181a, q(0, 0, 1, 1, 0));
    for (const s of [-0.006, 0.006]) {
      c.sheet(0xe8e8e0, q(0.38, 0.5, 0.62, 0.85, s), c.F.light);
      c.sheet(0xe8e8e0, q(0.25, 0.2, 0.75, 0.3, s), c.F.light);
    }
  } else if (/american/.test(p.def.id)) {
    for (let i = 0; i < 5; i++) c.sheet(i % 2 ? 0xe8e8e0 : 0xb4222e, q(0, i / 5, 1, (i + 1) / 5, 0), c.F.light);
    for (const s of [-0.006, 0.006]) c.sheet(0x2a3a7a, q(0, 0.4, 0.42, 1, s), c.F.light);
  } else c.sheet(CANVAS, q(0, 0, 1, 1, 0));
}

/** An outboard motor hung on the transom at (x, z): cowl, leg, propeller, tiller. */
function outboard(c: Ctx, x: number, z: number, top: number, ok: boolean): void {
  const cowl = c.tint(ok ? 0x2c2e32 : 0x1c1c1c);
  c.box(cowl, x - 0.2, top - 0.02, z - 0.13, x + 0.08, top + 0.34, z + 0.13, 0.06, c.F.metal);
  c.box(c.tint(0xb0b4b8), x - 0.19, top + 0.2, z - 0.135, x + 0.07, top + 0.24, z + 0.135, 0.06, c.F.light);
  c.box(c.tint(STEEL), x - 0.14, 0.12, z - 0.04, x - 0.04, top, z + 0.04, 0.02);
  c.box(c.tint(STEEL), x - 0.2, 0.2, z - 0.015, x + 0.02, 0.26, z + 0.015, 0.005);
  c.rod(c.tint(STEEL), [x - 0.2, 0.15, z], [x - 0.04, 0.15, z], 0.035, 6);
  if (ok && !c.far) for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    c.sheet(c.tint(0x8a8c90), [[x - 0.19, 0.15, z], [x - 0.2, 0.15 + Math.sin(a) * 0.1, z + Math.cos(a) * 0.1], [x - 0.17, 0.15 + Math.sin(a + 0.8) * 0.1, z + Math.cos(a + 0.8) * 0.1]], c.F.metal);
  }
  c.rod(BLACK, [x + 0.06, top + 0.2, z], [x + 0.42, top + 0.26, z + 0.05], 0.018, 5);
}

/** An oar / paddle from the grip to the blade's tip. */
function oar(c: Ctx, a: V3, b: V3, double = false): void {
  const wood = c.tint(0xb89860);
  c.rod(wood, a, b, 0.018, 5, c.F.light);
  const blade = (p: V3, q: V3) => {
    const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]), u: V3 = [(q[0] - p[0]) / d, (q[1] - p[1]) / d, (q[2] - p[2]) / d];
    // the blade lies flat-ish: its width runs across the shaft in the horizontal plane
    const w: V3 = [-u[2], 0, u[0]], wl = Math.hypot(w[0], w[2]) || 1;
    const s = (t: number, k: number): V3 => [p[0] + u[0] * d * t + (w[0] / wl) * k, p[1] + u[1] * d * t + 0.005, p[2] + u[2] * d * t + (w[2] / wl) * k];
    c.sheet(wood, [s(0, -0.03), s(0.7, -0.075), s(1, -0.05), s(1, 0.05), s(0.7, 0.075), s(0, 0.03)], c.F.light);
  };
  blade(mix3(a, b, 0.78), b);
  if (double) blade(mix3(b, a, 0.78), a);
}

/** Masts, sails and standing rigging for a WIND_POWERED part. May overhang the cells above head height. */
function rig(c: Ctx, P: Plat, sail: VehiclePart, look: Look, square: boolean): void {
  // BN steers a sailing boat from the sail's own cell: the mast is stepped at the back of it, behind
  // the helmsman, so it isn't a post in the middle of the view forward
  const deck = P.deck, x = clamp(sail.mx - 0.42, P.xr + 0.3, P.xf - 0.3), z = sail.my;
  const wood = c.tint(c.info.material === 'wood' ? 0x7a5632 : 0xc0c4c8), canvas = look.canvas;
  const len = P.xf - P.xr, small = sail.def.weight < 10_000 || len < 6;
  const H = small ? clamp(len * 1.2, 2.4, 3.4) : clamp(len * 0.62, 5, 10);
  const r = small ? 0.035 : 0.09;
  if (sail.hp <= 0 || c.wrecked) {
    // dismasted: a stump, the spar across the deck aft of it, the canvas in a heap
    c.rod(wood, [x, deck, z], [x, deck + 0.9, z], r, 8, c.F.ribbed);
    const aft = Math.max(P.xr + 0.4, x - H);
    c.rod(wood, [x - 0.2, deck + 0.75, z + 0.1], [aft, deck + (small ? 0.12 : 0.3), clamp(z + 0.5, P.zL(aft) + 0.2, P.zR(aft) - 0.2)], r * 0.9, 8, c.F.ribbed, r * 0.6);
    if (!c.far) c.sheet(shade(canvas, 0.7), [[x - 0.3, deck + 0.06, z - 0.5], [x - Math.min(1.6, H * 0.4), deck + 0.05, z - 0.3], [x - Math.min(1.9, H * 0.45), deck + 0.2, z + 0.4], [x - 0.5, deck + 0.07, z + 0.55]]);
    return;
  }
  const line = (a: V3, b: V3) => { if (!c.far) c.rod(ROPE, a, b, 0.012, 4, c.F.dark, 0.012, false); };
  const zl = (xx: number) => P.zL(xx), zr = (xx: number) => P.zR(xx);
  /** A square sail on a yard across the boat at xm: bellied forward, hung from yTop to yFoot. */
  const squareSail = (xm: number, zm: number, yTop: number, yFoot: number, hw: number, mastR: number) => {
    c.rod(wood, [xm + mastR + 0.03, yTop, zm - hw - 0.15], [xm + mastR + 0.03, yTop, zm + hw + 0.15], 0.05, 6, c.F.ribbed, 0.05);
    const xs = xm + mastR + 0.09, belly = Math.min(0.5, hw * 0.25);
    const fw = hw * 0.94;
    c.sheet(canvas, [[xs, yFoot, zm - fw], [xs + belly, yFoot + 0.1, zm], [xs + belly * 0.6, yTop - 0.06, zm], [xs, yTop - 0.06, zm - hw]]);
    c.sheet(canvas, [[xs + belly, yFoot + 0.1, zm], [xs, yFoot, zm + fw], [xs, yTop - 0.06, zm + hw], [xs + belly * 0.6, yTop - 0.06, zm]]);
    // sheets from the clews down to the deck abaft the mast
    const xa = Math.max(P.xr + 0.15, xm - 0.8);
    for (const s of [-1, 1]) line([xs, yFoot, zm + s * fw], [xa, deck + Math.min(1.0, P.sheer(xa) - deck + 0.3), clamp(zm + s * fw, zl(xa) + 0.1, zr(xa) - 0.1)]);
  };
  if (small) {
    // a raft's rag: one square sail, no wider than the hull under it (its foot is at head height)
    c.rod(wood, [x, deck, z], [x, deck + H, z], r, 6, c.F.ribbed, r * 0.7);
    const hw = Math.max(0.35, Math.min(0.8, zr(x) - z + 0.05, z - zl(x) + 0.05));
    squareSail(x, z, deck + H - 0.15, deck + Math.min(1.3, H * 0.45), hw, r);
    line([x, deck + H, z], [P.xf - 0.1, deck + 0.1, (zl(P.xf - 0.1) + zr(P.xf - 0.1)) / 2]);
    return;
  }
  const top = deck + H;
  const mast = (xm: number, zm: number, h: number, rr: number) => c.rod(wood, [xm, deck, zm], [xm, deck + h, zm], rr, 8, c.F.ribbed, rr * 0.55);
  const bowX = P.xf - 0.15, bowY = P.sheer(P.xf) + 0.1, bowZ = (zl(bowX) + zr(bowX)) / 2;
  const sternX = P.xr + 0.15, sternZ = (zl(sternX) + zr(sternX)) / 2;
  if (square) {
    // ship rig: fore and main masts with a course and a topsail each, a lateen mizzen over the
    // stern castle, a bowsprit and jib. BN gives the ship one sail part: the other two masts
    // are dressing, stepped where a ship of this length carries them.
    const hwMax = (c.zr - c.zl) / 2 + 0.6;
    const ship = (xm: number, h: number, rr: number) => {
      mast(xm, z, h, rr);
      const y1 = deck + h * 0.52, hw1 = Math.min(hwMax, h * 0.45);
      squareSail(xm, z, y1, deck + 2.5, hw1, rr);
      squareSail(xm, z, deck + h * 0.9, y1 + 0.25, hw1 * 0.72, rr * 0.8);
      // shrouds down to the rails
      for (const s of [-1, 1]) for (const dxs of [-0.5, -1.0]) line([xm, deck + h * 0.6, z], [xm + dxs, P.sheer(xm + dxs) + 0.4, s < 0 ? zl(xm + dxs) + 0.08 : zr(xm + dxs) - 0.08]);
    };
    ship(x, H, r * 1.2);
    // crow's nest
    c.rod(wood, [x, deck + H * 0.56, z], [x, deck + H * 0.56 + 0.35, z], 0.38, 8, c.F.ribbed, 0.42, false, true);
    c.rod(wood, [x, deck + H * 0.56 - 0.03, z], [x, deck + H * 0.56, z], 0.38, 8, c.F.ribbed);
    const fore = Math.min(P.xf - 2.6, x + len * 0.27), miz = Math.max(P.xr + 1.6, x - len * 0.36);
    if (fore > x + 2) ship(fore, H * 0.85, r);
    if (miz < x - 2.5) {
      const h = H * 0.68;
      mast(miz, z, h, r * 0.9);
      // lateen: a long yard slanting up aft, the sail under it
      const a: V3 = [miz + 1.4, deck + h * 0.45, z + 0.04], b: V3 = [Math.max(P.xr - 0.4, miz - 2.2), deck + h * 0.98, z + 0.04];
      c.rod(wood, a, b, 0.045, 6, c.F.ribbed);
      c.sheet(canvas, [a, b, [Math.max(P.xr + 0.1, miz - 2.0), Math.max(deck + 3.0, deck + h * 0.4), z + 0.04]]);
    }
    // bowsprit out over the ram's cell, a jib down to it from the foremast
    const sprit: V3 = [Math.min(c.v.bounds()[2] + 0.45, P.xf + 0.95), bowY + 0.75, bowZ];
    c.rod(wood, [P.xf - 1.4, bowY - 0.25, bowZ], sprit, 0.09, 8, c.F.ribbed, 0.05);
    const fm = fore > x + 2 ? fore : x, fh = fore > x + 2 ? H * 0.85 : H;
    c.sheet(canvas, [sprit, [fm, deck + fh * 0.8, z], [fm + 0.5, Math.max(bowY + 1.3, deck + 2.2), z]]);
    line([fm, deck + fh, z], sprit);
    line([x, top, z], [sternX, P.sheer(sternX) + 0.6, sternZ]);
    // the black flag at the main truck if the ship flies one
    if (c.v.parts.some((p) => /pirate/.test(p.def.id)) && !c.far) c.sheet(0x18181a, [[x - 0.05, top - 0.5, z], [x - 0.95, top - 0.45, z], [x - 0.95, top - 0.02, z], [x - 0.05, top - 0.02, z]]);
    return;
  }
  // Bermuda sloop: mainsail on a boom over the cabin, a jib to the stemhead
  mast(x, z, H, r);
  const boomY = deck + Math.max(2.35, STYLES.sailboat.roof + 0.4);
  const boomEnd: V3 = [Math.max(P.xr + 0.6, x - Math.min(len * 0.42, H * 0.6)), boomY + 0.1, z + 0.25];
  c.rod(wood, [x - r, boomY, z], boomEnd, 0.06, 6, c.F.ribbed, 0.045);
  c.sheet(canvas, [[x - r - 0.02, boomY + 0.06, z + 0.01], [x - r - 0.02, top - 0.25, z + 0.01], [boomEnd[0] + 0.1, boomEnd[1] + 0.06, boomEnd[2]]]);
  // battens, so the sail reads as a sail from astern
  if (!c.far) for (const t of [0.3, 0.55, 0.78]) c.rod(shade(canvas, 0.75), [x - r - 0.02, lerp(boomY, top, t), z + 0.012], mix3([boomEnd[0] + 0.1, boomEnd[1] + 0.06, boomEnd[2]], [x - r - 0.02, top - 0.25, z + 0.01], t), 0.012, 4, c.F.light, 0.012, false);
  const head: V3 = [x + r, deck + H * 0.86, z], tack: V3 = [bowX - 0.1, bowY + 0.25, bowZ];
  c.sheet(canvas, [tack, head, [x + 0.5, Math.max(deck + 2.1, bowY + 1.2), z - 0.3]]);
  line([x, top, z], [bowX, bowY, bowZ]);
  line([x, top, z], [sternX, P.sheer(sternX) + 0.5, sternZ]);
  for (const s of [-1, 1]) {
    const side: V3 = [x - 0.3, P.sheer(x) + 0.45, s < 0 ? zl(x - 0.3) + 0.08 : zr(x - 0.3) - 0.08];
    line([x, deck + H * 0.6, z], side);
    // spreaders
    if (!c.far) c.rod(wood, [x, deck + H * 0.6, z], [x, deck + H * 0.6, z + s * Math.min(1.1, Math.abs(side[2] - z) * 0.5)], 0.025, 4);
  }
}

/**
 * Everything above the hull, read cell by cell: bulwarks and cabins from the boards, roofs,
 * seats and beds, crates, engines, guns, masts, lamps. Returns where the helmsman sits.
 */
function fitOut(c: Ctx, P: Plat, S: Style, look: Look): Pose {
  const F = c.F, v = c.v, deck = P.deck, roofY = deck + S.roof;
  const TH = Math.min(0.07, S.t);
  const cells = [...c.cells.values()].filter((q) => q.hull);
  const cabinPaint = (p: VehiclePart | null) => c.dent(p, look.cabin);
  const isCloth = (q: Cell) => !!q.roof && /cloth/.test(q.roof.def.id);
  const roofed = (q: Cell | undefined): boolean => !!q && q.hull && !c.wrecked && (q.roof ? q.roof.hp > 0 : q.cabin && c.around(q).some((o) => !!o.roof && o.roof.hp > 0 && !isCloth(o)));
  const bw = (x: number) => (P.bw ? P.bw(x) : S.bulwark);
  const gilt = c.tint(0xb8923c), wire = c.tint(0xb8bcc0);
  const galleon = c.info.kind === 'galleon';

  // --- the house's plan, in quarter cells -------------------------------------------------
  // Every quarter of a cabin cell is indoors (roofed, at sole level) or out. On an inset house
  // the wall cells that touch the hull's edge (the rim) are all outdoors: side deck, the wall
  // on their inner edge, so the house is exactly the cells you can walk in. A ship's stern
  // castle keeps more of the beam: its rim cells are cut through the middle. Any other wall
  // cell between indoors and out is cut through its middle too (a bulkhead facing the deck).
  // Walls are then drawn wherever indoors meets outdoors.
  const K = (x: number, y: number) => { const o = c.at(x, y); return !!o && o.hull && o.cabin; };
  const rim = (q: Cell | undefined) => !!q && c.inset && !galleon && q.cabin && !!q.wall && (c.around(q).length < 8 || c.around(q).some((o) => !o.hull));
  const inside = (q: Cell, sx: number, sy: number) => q.cabin && !rim(q) && (!c.inset || !q.wall || (K(q.x + sx, q.y) && K(q.x, q.y + sy) && K(q.x + sx, q.y + sy)));
  /** Quarter (sx, sy) of a cell as half-cell indices: it spans [i / 2, (i + 1) / 2] in x, j likewise in z. */
  const qi = (q: Cell, sx: number, sy: number): [number, number] => [2 * q.x + (sx > 0 ? 0 : -1), 2 * q.y + (sy > 0 ? 0 : -1)];
  const cellOfQ = (i: number, j: number) => c.at(Math.floor((i + 1) / 2), Math.floor((j + 1) / 2));
  const QUARTERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;

  /** One roof: a run of touching roof parts of a kind (cabin top or awning). */
  interface Sec { cloth: boolean; lift: number; crown: number; x0: number; x1: number; z0: number; z1: number }
  interface Quad { i: number; j: number; s: Sec; base: number }
  const secOf = new Map<Cell, Sec>(), secs: Sec[] = [];
  for (const q of cells) {
    if (!q.roof || !roofed(q) || secOf.has(q)) continue;
    const sec: Sec = { cloth: isCloth(q), lift: 0, crown: 0, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
    secs.push(sec);
    secOf.set(q, sec);
    const stack = [q];
    while (stack.length) {
      const a = stack.pop()!;
      for (const [dx, dy] of DIRS) {
        const o = c.at(a.x + dx, a.y + dy);
        if (!o || !o.hull || !o.roof || !roofed(o) || secOf.has(o) || isCloth(o) !== sec.cloth) continue;
        secOf.set(o, sec);
        stack.push(o);
      }
    }
  }
  const quads = new Map<string, Quad>();
  for (const q of cells) {
    if (!roofed(q)) continue;
    for (const [sx, sy] of QUARTERS) {
      if (q.cabin && !inside(q, sx, sy)) continue;
      const sec = secOf.get(q) ?? [[sx, 0], [0, sy], [sx, sy], [-sx, 0], [0, -sy], [-sx, sy], [sx, -sy], [-sx, -sy]].map(([dx, dy]) => c.at(q.x + dx, q.y + dy)).map((o) => (o ? secOf.get(o) : undefined)).find((o) => o && !o.cloth);
      if (!sec) continue;
      const [i, j] = qi(q, sx, sy);
      quads.set(`${i},${j}`, { i, j, s: sec, base: 0 });
      sec.x0 = Math.min(sec.x0, i / 2); sec.x1 = Math.max(sec.x1, (i + 1) / 2);
      sec.z0 = Math.min(sec.z0, j / 2); sec.z1 = Math.max(sec.z1, (j + 1) / 2);
    }
  }
  const houses = secs.filter((o) => !o.cloth && o.x1 > o.x0).sort((a, b) => a.x0 - b.x0);
  for (const sec of houses) sec.crown = Math.min(S.crown ?? 0.05, (sec.z1 - sec.z0) * 0.09);
  // two houses in a row (a catamaran's cabin and saloon): the forward one stands a step higher
  if (c.info.kind === 'catamaran' && houses.length > 1) houses[houses.length - 1].lift = 0.3;
  for (const qd of quads.values()) {
    // a galleon's stern castle steps up again at its after end: quarterdeck, then poop
    const poop = galleon && !qd.s.cloth && qd.s.x1 - qd.s.x0 >= 4 && (qd.i + 0.5) / 2 < qd.s.x0 + 2.6;
    qd.base = roofY + qd.s.lift + (poop ? 0.5 : 0);
  }
  /** A roof quarter's top at z: cambered across the boat. */
  const cat = c.info.kind === 'catamaran';
  const topQ = (qd: Quad, z: number, x?: number) => {
    const hw = (qd.s.z1 - qd.s.z0) / 2, t = clamp((z - (qd.s.z0 + qd.s.z1) / 2) / Math.max(hw, 0.01), -1, 1);
    // a cat's coachroof also falls away to its forward edge, into the windscreen
    const fall = cat && x !== undefined && qd.s === houses[houses.length - 1] ? 0.15 * Math.pow(clamp(1 - (qd.s.x1 - x) / 1.5, 0, 1), 2) : 0;
    return qd.base + qd.s.crown * (1 - t * t) - fall;
  };
  /** The roof's top over a plan point (the highest of the quarters meeting there), null under open sky. */
  const roofAt = (x: number, z: number): number | null => {
    let best: number | null = null;
    for (const i of new Set([Math.floor(x * 2 - 1e-3), Math.floor(x * 2 + 1e-3)])) for (const j of new Set([Math.floor(z * 2 - 1e-3), Math.floor(z * 2 + 1e-3)])) {
      const qd = quads.get(`${i},${j}`);
      if (qd) best = Math.max(best ?? -Infinity, topQ(qd, z, x));
    }
    return best;
  };

  /** Turned posts under a rail (a ship's quarterdeck and gallery). */
  const balustrade = (get: (tint: number) => GeomBuilder, A: P2, B: P2, ya: number, yb: number, out: V3, h = 0.5) => {
    const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
    if (len < 0.05) return;
    const n = Math.max(1, Math.round(len / 0.25));
    if (!c.far) for (let k = 0; k < n; k++) {
      const m = mix2(A, B, (k + 0.5) / n), y = lerp(ya, yb, (k + 0.5) / n);
      c.rod(get(look.hull), [m[0] - out[0] * 0.04, y, m[1] - out[2] * 0.04], [m[0] - out[0] * 0.04, y + h, m[1] - out[2] * 0.04], 0.028, 4, F.ribbed, 0.028, false);
    }
    c.slab(get(gilt), A, B, [ya + h, yb + h], [ya + h + 0.06, yb + h + 0.06], 0.08, out, F.metal);
  };
  const stanchions = new Set<string>();
  /** Guard wires on stanchions from A to B. */
  const lifeline = (A: P2, B: P2, ya: number, yb: number, h = 0.62) => {
    if (c.far || Math.hypot(B[0] - A[0], B[1] - A[1]) < 0.05) return;
    for (const [E, y] of [[A, ya], [B, yb]] as const) {
      const k = `${E[0].toFixed(2)},${E[1].toFixed(2)}`;
      if (stanchions.has(k)) continue;
      stanchions.add(k);
      c.rod(wire, [E[0], y, E[1]], [E[0], y + h, E[1]], 0.016, 4);
    }
    for (const f of [0.55, 1]) c.rod(wire, [A[0], ya + h * f, A[1]], [B[0], yb + h * f, B[1]], 0.009, 4, F.metal, 0.009, false);
  };

  // roofs (their own batch: the top-down view lifts them off)
  const eaves: { p: V3; at: V3; di: number; dj: number }[] = [];
  const roofF = look.wallF === F.ribbed ? F.ribbed : cat ? F.light : F.metal;
  for (const qd of quads.values()) {
    const sec = qd.s, g = c.roof.get(sec.cloth ? look.canvas : look.roof), f = sec.cloth ? F.fabric : roofF;
    const x0 = qd.i / 2, x1 = x0 + 0.5, z0 = qd.j / 2, z1 = z0 + 0.5, th = sec.cloth ? 0.03 : 0.09;
    const pt = (x: number, z: number, d = 0, of: Quad = qd): V3 => { const [px, pz] = P.clip(x, z); return [px, topQ(of, z, x) + d, pz]; };
    c.face(g, [pt(x0, z0), pt(x1, z0), pt(x1, z1), pt(x0, z1)], [0, 1, 0], f);
    if (!c.far) c.face(g, [pt(x0, z0, -th), pt(x1, z0, -th), pt(x1, z1, -th), pt(x0, z1, -th)], [0, -1, 0], f);
    for (const [di, dj] of DIRS) {
      const o = quads.get(`${qd.i + di},${qd.j + dj}`);
      const a: P2 = di ? [di > 0 ? x1 : x0, z0] : [x0, dj > 0 ? z1 : z0], b: P2 = di ? [a[0], z1] : [x1, a[1]];
      // an eave (an awning's valance hangs a little), or the riser where the next roof is lower
      const ov = cat && !sec.cloth && !o ? (di > 0 ? 0.42 : di < 0 ? 0.3 : 0.16) : 0;
      if (ov) {
        // the coachroof turns down past the wall into an eave (a brow over the windscreen), not a lid's square edge
        const pa = pt(a[0], a[1]), pb = pt(b[0], b[1]);
        const e = (q: V3, d = 0): V3 => [q[0] + di * ov, q[1] - ov * 0.42 + d, q[2] + dj * ov];
        c.face(g, [pa, pb, e(pb), e(pa)], [di * 0.4, 1, dj * 0.4], f);
        c.face(g, [pt(a[0], a[1], -th), pt(b[0], b[1], -th), e(pb, -0.04), e(pa, -0.04)], [0, -1, 0], f);
        c.face(g, [e(pa, -0.04), e(pb, -0.04), e(pb), e(pa)], [di, 0, dj], f);
        for (const q of [pa, pb]) eaves.push({ p: q, at: e(q), di, dj });
      } else if (!o) c.face(g, [pt(a[0], a[1], sec.cloth ? -0.14 : -th), pt(b[0], b[1], sec.cloth ? -0.14 : -th), pt(b[0], b[1]), pt(a[0], a[1])], [di, 0, dj], f);
      else if (o.base < qd.base - 0.05) c.face(g, [pt(a[0], a[1], 0, o), pt(b[0], b[1], 0, o), pt(b[0], b[1]), pt(a[0], a[1])], [di, 0, dj], f);
      // a wooden ship's cabin top is a deck of its own: a rail round it and across each break
      if (galleon && !sec.cloth && (!o || o.base < qd.base - 0.3)) {
        const A = P.clip(a[0], a[1], 0.03), B = P.clip(b[0], b[1], 0.03);
        balustrade((t) => c.roof.get(t), A, B, topQ(qd, a[1]), topQ(qd, b[1]), [di, 0, dj]);
      }
    }
  }
  // where two eaves meet at a corner of the roof: the hip between them
  for (let a = 0; a < eaves.length; a++) for (let b = a + 1; b < eaves.length; b++) {
    const A = eaves[a], B = eaves[b];
    if (A.di === B.di && A.dj === B.dj) continue;
    if (Math.hypot(A.p[0] - B.p[0], A.p[2] - B.p[2]) > 0.01 || Math.abs(A.p[1] - B.p[1]) > 0.05) continue;
    const g = c.roof.get(look.roof);
    c.face(g, [A.p, A.at, B.at], [0, 1, 0], roofF);
    c.face(g, [A.p, A.at, B.at], [0, -1, 0], roofF);
  }
  const posts = new Set<string>();
  const post = (x: number, z: number, y0: number, y1: number, tint: number) => {
    const [px, pz] = P.clip(x, z, 0.05), k = `${px.toFixed(2)},${pz.toFixed(2)}`;
    if (posts.has(k) || c.far) return;
    posts.add(k);
    c.box(tint, px - 0.04, y0, pz - 0.04, px + 0.04, y1, pz + 0.04, 0.01, F.dark);
  };
  // an awning's poles: at each free corner (one or three of the four cells round it are under it)
  for (const q of cells) {
    if (!isCloth(q) || !roofed(q)) continue;
    for (const [cx, cy] of QUARTERS) {
      const n = [[0, 0], [cx, 0], [0, cy], [cx, cy]].filter(([dx, dy]) => { const o = c.at(q.x + dx, q.y + dy); return !!o && isCloth(o) && roofed(o); }).length;
      if (n === 1 || n === 3) post(q.x + cx * 0.5, q.y + cy * 0.5, deck, roofAt(q.x + cx * 0.5, q.y + cy * 0.5) ?? roofY, c.tint(0xb8bcc0));
    }
  }

  // --- walls ------------------------------------------------------------------------------
  /** A cell edge as a plan segment, pulled onto the outline where it faces open water. */
  const edge = (q: Cell, dx: number, dy: number, m = 0.02): [P2, P2, V3] | null => {
    let A: P2, B: P2;
    if (dy) { A = P.clip(q.x - 0.5, q.y + dy * 0.5, m); B = P.clip(q.x + 0.5, q.y + dy * 0.5, m); }
    else { A = P.clip(q.x + dx * 0.5, q.y - 0.5, m); B = P.clip(q.x + dx * 0.5, q.y + 0.5, m); }
    return Math.hypot(B[0] - A[0], B[1] - A[1]) < 0.05 ? null : [A, B, [dx, 0, dy]];
  };
  /** Windows painted on a boarded cabin wall from outside: without them a cabin is a crate. `lead`: one per cell, on its first half. */
  const lights = (A: P2, B: P2, out: V3, lead: boolean) => {
    const whole = Math.hypot(B[0] - A[0], B[1] - A[1]) > 0.75;
    const rect = (a: number, b: number, y0: number, y1: number, tint: number, f: TileFrame, off: number) => {
      const p0 = mix2(A, B, a), p1 = mix2(A, B, b), ox = out[0] * off, oz = out[2] * off;
      c.face(tint, [[p0[0] + ox, y0, p0[1] + oz], [p1[0] + ox, y0, p1[1] + oz], [p1[0] + ox, y1, p1[1] + oz], [p0[0] + ox, y1, p0[1] + oz]], out, f);
    };
    const dark = c.tint(0x18242e);
    // one window `w` wide in the middle of a cell
    const one = (w: number, y0: number, y1: number, frame: number, fr = 0.05) => {
      if (!lead && !whole) return;
      const k = whole ? 1 : 2, a = whole ? 0.5 - w / 2 : 0.5 - w, b = whole ? 0.5 + w / 2 : 0.5 + w;
      rect(a - fr * k, b + fr * k, y0 - fr, y1 + fr, frame, F.metal, 0.008);
      rect(a, b, y0, y1, dark, F.dark, 0.014);
    };
    if (galleon && out[0] < -0.5) {
      // the great cabin's stern lights: leaded panes in a gilt frame right across the transom
      rect(0, 1, deck + 0.84, deck + 1.62, gilt, F.metal, 0.008);
      rect(0.07, 0.93, deck + 0.92, deck + 1.54, dark, F.dark, 0.014);
    } else if (galleon) {
      one(0.34, deck + 1.0, deck + 1.45, gilt, 0.06);
      rect(0, 1, deck + 0.62, deck + 0.7, gilt, F.metal, 0.008);
      rect(0, 1, deck + 1.72, deck + 1.8, gilt, F.metal, 0.008);
    }
    else if (c.info.material === 'carbon') rect(0, 1, deck + 1.0, deck + 1.5, c.tint(0x14181c), F.dark, 0.008);
    else if (c.info.material === 'wood') one(0.6, deck + 1.0, deck + 1.32, c.tint(0x7a5632), 0.04);
    else one(0.42, deck + 1.0, deck + 1.45, look.trim, 0.04);
  };
  /**
   * A sailing cat's house is not a box: its sides lean in to the roof (the forward face most,
   * a raked windscreen), dark below a dark window band, pale only above it. The wall line on
   * the cells is where the skin meets the roof; below that it stands out over the side deck,
   * so nothing leans into the room you walk in.
   */
  const skinEnds: { p: P2; out: V3; L: number; top: number }[] = [];
  const skin = (kind: WallKind, p: VehiclePart, A: P2, B: P2, tp: P2, out: V3, dead: boolean) => {
    const L = out[0] > 0.5 ? 0.62 : Math.abs(out[2]) > 0.5 ? 0.4 : 0;
    // (the band's head follows the roof's camber across an end wall)
    const hd: P2 = [tp[0] - 0.14, tp[1] - 0.14], sill = deck + 0.92, white = cabinPaint(null);
    const pt = (e: 0 | 1, y: number, d = 0): V3 => { const E = e ? B : A, o = L * clamp((tp[e] - y) / (tp[e] - deck), 0, 1) - d; return [E[0] + out[0] * o, y, E[1] + out[2] * o]; };
    const up: V3 = [out[0], 0.3, out[2]], dn: V3 = [-out[0], -0.3, -out[2]];
    const slab = (tint: number, y0: P2, y1: P2, f: TileFrame) => {
      c.face(tint, [pt(0, y0[0]), pt(1, y0[1]), pt(1, y1[1]), pt(0, y1[0])], up, f);
      c.face(tint, [pt(0, y0[0], TH), pt(1, y0[1], TH), pt(1, y1[1], TH), pt(0, y1[0], TH)], dn, f);
    };
    const lvl = (h: number): P2 => [h, h];
    skinEnds.push({ p: A, out, L, top: tp[0] }, { p: B, out, L, top: tp[1] });
    slab(white, hd, tp, look.wallF);
    const tinted = c.tint(0x12161a);
    if (kind === 'door') {
      // a glazed sliding door: part of the window band when shut
      if (!p.open && !dead) {
        slab(shade(white, 0.86), lvl(deck), lvl(sill), look.wallF);
        slab(tinted, lvl(sill), hd, F.dark);
      }
      if (!c.far) for (const e of [0, 1] as const) c.rod(look.trim, pt(e, deck), pt(e, hd[e]), 0.03, 4, F.dark, 0.03, false);
      return;
    }
    slab(c.dent(p, 0xe6e8e6), lvl(deck), lvl(dead ? deck + 0.3 : sill), look.wallF);
    if (dead) return;
    if (kind === 'full') slab(tinted, lvl(sill), hd, F.dark);
    else if (!c.wrecked) {
      const q = [pt(0, sill), pt(1, sill), pt(1, hd[1]), pt(0, hd[0])];
      c.face(c.glass, q, up, F.light);
      c.face(c.glass, q, dn, F.light);
      if (!c.far) c.rod(look.trim, pt(0, sill), pt(0, hd[0]), 0.03, 4, F.dark, 0.03, false);
    }
  };
  /**
   * One length of cabin wall from A to B, its outer face on that line: boards, a half board
   * (glazed above it when it is the cabin's outside), glass over a sill, or a door.
   * `tp`: the roof's top at each end, null when there is no roof left over it.
   */
  const panel = (kind: WallKind, p: VehiclePart, A: P2, B: P2, tp: P2 | null, out: V3, ext: boolean, lead: boolean) => {
    const dead = p.hp <= 0, fl: P2 = [deck, deck], up = (h: number): P2 => [h, h];
    const paint = cabinPaint(kind === 'full' || kind === 'half' ? p : null), sill = deck + 0.92;
    if (!tp) {
      // nothing over it (a wreck): boards stand broken off, the glass is out
      const h = Math.min(1.5, S.roof);
      if (kind === 'full') c.slab(paint, A, B, fl, dead ? [deck + h * 0.45, deck + h * 0.25] : [deck + h, deck + h * 0.85], TH, out, look.wallF);
      else if (kind !== 'door') c.slab(paint, A, B, fl, up(dead ? deck + 0.3 : sill), TH, out, look.wallF);
      return;
    }
    if (cat && ext) { skin(kind, p, A, B, tp, out, dead); return; }
    const hd = Math.min(tp[0], tp[1]) - 0.14;
    const header = () => c.slab(cabinPaint(null), A, B, up(hd), tp, TH, out, look.wallF);
    const jambs = (y0: number) => { for (const E of [A, B]) post(E[0] - out[0] * TH * 0.5, E[1] - out[2] * TH * 0.5, y0, hd, look.trim); };
    if (kind === 'full') {
      c.slab(paint, A, B, fl, dead ? [lerp(deck, tp[0], 0.55), lerp(deck, tp[1], 0.3)] : tp, TH, out, look.wallF);
      // (a robot's knee-high pod has no room for windows)
      if (ext && !dead && hd > deck + 1.5) lights(A, B, out, lead);
    } else if (kind === 'half') {
      c.slab(paint, A, B, fl, up(dead ? deck + 0.3 : sill), TH, out, look.wallF);
      if (ext && !dead) { c.pane(A, B, sill, hd, out); header(); jambs(sill); }
    } else if (kind === 'glass') {
      c.slab(paint, A, B, fl, up(sill), TH, out, look.wallF);
      if (!dead) c.pane(A, B, sill, hd, out);
      header();
      jambs(sill);
    } else {
      // a door: the leaf when shut, the opening when open or broken off
      header();
      if (!p.open && !dead) {
        const a = mix2(A, B, 0.06), b = mix2(A, B, 0.94);
        c.slab(shade(cabinPaint(null), 0.72), a, b, fl, up(hd), TH * 0.7, out, look.wallF);
        if (!c.far) {
          const h = mix2(a, b, 0.8);
          c.box(c.tint(0xb0a060), h[0] + out[0] * 0.03 - 0.025, deck + 0.95, h[1] + out[2] * 0.03 - 0.025, h[0] + out[0] * 0.03 + 0.025, deck + 1.0, h[1] + out[2] * 0.03 + 0.025, 0.01, F.chrome);
        }
      }
      jambs(deck);
    }
  };
  /**
   * A cabin wall cell's own lengths of wall, from its middle toward each side: where indoors
   * meets outdoors across that line, or (a partition, both sides indoors) toward the wall
   * cells beside it. A rim cell's wall is on its inner edges instead.
   */
  const houseWall = (q: Cell) => {
    const tops = (A: P2, B: P2): P2 | null => { const ta = roofAt(A[0], A[1]), tb = roofAt(B[0], B[1]); return ta !== null && tb !== null ? [ta, tb] : null; };
    const off = TH / 2;
    if (rim(q)) {
      for (const [dx, dy] of DIRS) {
        const o = c.at(q.x + dx, q.y + dy);
        if (!o?.hull || !o.cabin) continue;
        for (const g of [-1, 1]) {
          if (!(dx ? inside(o, -dx, g) : inside(o, g, -dy))) continue;
          const A: P2 = dx ? [q.x + dx * 0.5, q.y] : [q.x, q.y + dy * 0.5], B: P2 = dx ? [A[0], q.y + g * 0.5] : [q.x + g * 0.5, A[1]];
          panel(q.wall!, q.wp!, A, B, tops(A, B), [-dx, 0, -dy], true, g < 0);
        }
      }
      return;
    }
    const nb = DIRS.map(([dx, dy]) => { const o = c.at(q.x + dx, q.y + dy); return !!o?.hull && !!o.wall && o.cabin; });
    // a partition alone, or the end of a run: carry on to the far edge so the run closes its cell
    const count = nb.filter(Boolean).length;
    const run = (i: number) => nb[i] || (count === 0 && i >= 2) || (count === 1 && nb[i ^ 1]);
    for (let i = 0; i < 4; i++) {
      const [dx, dy] = DIRS[i];
      const ins = [-1, 1].map((g) => (dx ? inside(q, dx, g) : inside(q, g, dy)));
      // out of doors on both sides: not part of the house at all
      if (!ins[0] && !ins[1]) continue;
      if (ins[0] && ins[1] && !run(i)) continue;
      const A: P2 = [q.x, q.y], B: P2 = P.clip(q.x + dx * 0.5, q.y + dy * 0.5, 0.02);
      if (Math.hypot(B[0] - A[0], B[1] - A[1]) < 0.05) continue;
      const ext = ins[0] !== ins[1], g = ext && !ins[0] ? -1 : 1;
      const out: V3 = dx ? [0, 0, g] : [g, 0, 0];
      const A2: P2 = [A[0] + out[0] * off, A[1] + out[2] * off], B2: P2 = [B[0] + out[0] * off, B[1] + out[2] * off];
      panel(q.wall!, q.wp!, A2, B2, tops(A, B), out, ext, i === 0 || i === 2);
    }
  };
  /** A bulwark board (a gate, a screen, a lone board) on the hull's edge: it stands on the gunwale. */
  const wall = (q: Cell, dx: number, dy: number) => {
    const e = edge(q, dx, dy);
    if (!e || !q.wall) return;
    const [A, B, out] = e, p = q.wp!, dead = p.hp <= 0;
    const foot: P2 = [P.sheer(A[0]) - 0.01, P.sheer(B[0]) - 0.01];
    const rail: P2 = [P.sheer(A[0]) + bw(A[0]), P.sheer(B[0]) + bw(B[0])];
    const up = (h: number): P2 => [h, h];
    if (q.wall === 'half') {
      // a destroyed bulwark is a gap with a splintered stub
      if (dead) c.slab(c.dent(p, look.hull), A, B, foot, [lerp(foot[0], rail[0], 0.3), lerp(foot[1], rail[1], 0.45)], TH, out, look.wallF);
      else {
        c.slab(look.hull, A, B, foot, rail, TH, out, look.wallF);
        if (!c.far) c.slab(look.cap, A, B, rail, [rail[0] + 0.04, rail[1] + 0.04], TH + 0.03, out, F.metal);
      }
    } else if (q.wall === 'full') {
      const full = Math.max(rail[0], rail[1]) + 0.75;
      c.slab(cabinPaint(p), A, B, foot, dead ? [lerp(foot[0], full, 0.55), lerp(foot[1], full, 0.3)] : up(full), TH, out, look.wallF);
    } else if (q.wall === 'glass') {
      const sill = Math.max(foot[0], foot[1], deck + 0.95);
      c.slab(cabinPaint(null), A, B, foot, up(sill), TH, out, look.wallF);
      if (!dead) c.pane(A, B, sill, sill + 0.55, out);
      for (const E of [A, B]) post(E[0], E[1], sill, sill + 0.55, look.trim);
    } else {
      // a gate in the bulwark: the leaf when shut, the opening when open or broken off
      if (!p.open && !dead) c.slab(shade(look.hull, 0.72), mix2(A, B, 0.06), mix2(A, B, 0.94), foot, rail, TH * 0.7, out, look.wallF);
      for (const E of [A, B]) post(E[0], E[1], Math.max(foot[0], foot[1]), Math.max(rail[0], rail[1]), look.trim);
    }
  };
  /** A board cell with no outside edge and no cabin: a gun tub / a console with a windscreen through its middle, toward its wall neighbours. */
  const through = (q: Cell) => {
    const p = q.wp!, dead = p.hp <= 0;
    const nb = DIRS.map(([dx, dy]) => c.at(q.x + dx, q.y + dy)).map((o) => !!o?.hull && !!o.wall);
    // alone, or the end of a run: carry on to the far edge so the run closes its cell
    const count = nb.filter(Boolean).length;
    const run = (i: number) => nb[i] || (count === 0 && i >= 2) || (count === 1 && nb[i ^ 1]);
    const h = deck + (q.wall === 'half' ? 0.9 : q.wall === 'glass' ? 0.8 : 1.6);
    for (let i = 0; i < 4; i++) {
      if (!run(i)) continue;
      const [dx, dy] = DIRS[i];
      const A: P2 = [q.x, q.y], B: P2 = P.clip(q.x + dx * 0.5, q.y + dy * 0.5, 0.02);
      const out: V3 = dx ? [0, 0, 1] : [1, 0, 0];
      // centre the slab on the cell's middle line
      const off = TH / 2, A2: P2 = [A[0] + out[0] * off, A[1] + out[2] * off], B2: P2 = [B[0] + out[0] * off, B[1] + out[2] * off];
      if (q.wall === 'door') {
        if (!p.open && !dead) c.slab(shade(cabinPaint(null), 0.72), A2, B2, [deck, deck], [h - 0.14, h - 0.14], TH * 0.7, out, look.wallF);
      } else if (q.wall === 'glass') {
        // a console with a screen on it (motor boats)
        c.slab(cabinPaint(null), A2, B2, [deck, deck], [h, h], 0.2, out, look.wallF);
        if (!dead) c.pane(A2, B2, h, h + 0.5, out);
      } else c.slab(cabinPaint(p), A2, B2, [deck, deck], dead ? [lerp(deck, h, 0.4), lerp(deck, h, 0.25)] : [h, h], TH, out, look.wallF);
    }
    if (q.wall === 'glass' && !dead && !c.far) {
      // the screen's frame
      const zs = [q.y - (nb[3] ? 0.5 : 0.47), q.y + (nb[2] ? 0.5 : 0.47)].map((z) => P.clip(q.x, z, 0.03)[1]);
      c.rod(look.trim, [q.x + TH / 2, h + 0.5, zs[0]], [q.x + TH / 2, h + 0.5, zs[1]], 0.018, 4, F.dark);
    }
  };
  const outside = (q: Cell | undefined) => !!q && q.hull && DIRS.some(([dx, dy]) => !c.isHull(q.x + dx, q.y + dy));
  /** A half board that touches open water only across a corner, beside bulwark cells: the bulwark's elbow, which they already draw. */
  const elbow = (q: Cell) => q.wall === 'half' && [[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([dx, dy]) => !c.isHull(q.x + dx, q.y + dy))
    && DIRS.some(([dx, dy]) => { const o = c.at(q.x + dx, q.y + dy); return !!o?.wall && outside(o); });
  for (const q of cells) {
    if (!q.wall) continue;
    let drawn = false;
    if (q.cabin) {
      // a house with deck all round it (a cutter's): its walls are the outer edges of its wall cells
      if (!c.inset) for (const [dx, dy] of DIRS) {
        if (K(q.x + dx, q.y + dy)) continue;
        const e = edge(q, dx, dy);
        if (!e) continue;
        const ta = roofAt(e[0][0], e[0][1]), tb = roofAt(e[1][0], e[1][1]);
        panel(q.wall, q.wp!, e[0], e[1], ta !== null && tb !== null ? [ta, tb] : null, e[2], true, true);
        drawn = true;
      }
      if (!drawn) houseWall(q);
      continue;
    }
    for (const [dx, dy] of DIRS) {
      if (c.isHull(q.x + dx, q.y + dy)) continue;
      wall(q, dx, dy);
      drawn = true;
    }
    if (!drawn && !elbow(q)) through(q);
  }

  // the corner posts of a leaning house: the wedge between two skins that lean different ways
  for (let a = 0; a < skinEnds.length; a++) for (let b = a + 1; b < skinEnds.length; b++) {
    const A = skinEnds[a], B = skinEnds[b];
    if (Math.hypot(A.p[0] - B.p[0], A.p[1] - B.p[1]) > 0.01 || Math.abs(A.out[0] * B.out[0] + A.out[2] * B.out[2]) > 0.5) continue;
    const at = (k: typeof A, y: number): V3 => { const o = k.L * clamp((k.top - y) / (k.top - deck), 0, 1); return [k.p[0] + k.out[0] * o, y, k.p[1] + k.out[2] * o]; };
    const hint: V3 = [A.out[0] + B.out[0], 0.3, A.out[2] + B.out[2]], sill = deck + 0.92, top = Math.max(A.top, B.top);
    // (seen from the saloon too: both faces)
    for (const h of [hint, [-hint[0], -hint[1], -hint[2]] as V3]) {
      c.face(cabinPaint(null), [at(A, deck), at(B, deck), at(B, sill), at(A, sill)], h, look.wallF);
      c.face(cabinPaint(null), [at(A, sill), at(B, sill), [A.p[0], top, A.p[1]]], h, look.wallF);
    }
  }

  // --- side decks round an inset house, guard rails -----------------------------------------
  if (c.inset) {
    const side = new Map<string, [number, number]>();
    for (const q of cells) {
      if (!q.cabin || !q.wall || q.wall === 'door' || (!c.around(q).some((o) => !o.hull) && c.around(q).length === 8)) continue;
      for (const [sx, sy] of QUARTERS) if (!inside(q, sx, sy)) { const [i, j] = qi(q, sx, sy); side.set(`${i},${j}`, [i, j]); }
    }
    for (const [i, j] of side.values()) {
      const x0 = i / 2, x1 = x0 + 0.5, z0 = j / 2, z1 = z0 + 0.5;
      const top = (x: number, z: number): V3 => { const [px, pz] = P.clip(x, z, 0.02); return [px, P.sheer(px) + 0.004, pz]; };
      const raised = P.sheer((x0 + x1) / 2) - deck > 0.04;
      if (raised) c.face(look.deck, [top(x0, z0), top(x1, z0), top(x1, z1), top(x0, z1)], [0, 1, 0], look.deckF);
      for (const [di, dj] of DIRS) {
        const k = `${i + di},${j + dj}`, o = cellOfQ(i + di, j + dj);
        const a: P2 = di ? [di > 0 ? x1 : x0, z0] : [x0, dj > 0 ? z1 : z0], b: P2 = di ? [a[0], z1] : [x1, a[1]];
        if (!o?.hull) {
          // the hull's edge: a ship's gallery has a balustrade, a yacht guard wires
          const A = P.clip(a[0], a[1], 0.05), B = P.clip(b[0], b[1], 0.05);
          if (galleon) balustrade((t) => c.g(t), A, B, P.sheer(A[0]), P.sheer(B[0]), [di, 0, dj]);
          // (a cat's ends are its hulls' own: stern steps and bows, no deck edge to rail)
          else if (!(cat && (di !== 0 || Math.floor((i + 1) / 2) === P.c0 || Math.floor((i + 1) / 2) === P.c0 + P.n - 1))) lifeline(A, B, P.sheer(A[0]), P.sheer(B[0]));
        } else if (raised && !side.has(k) && !(o.cabin && inside(o, (i + di) % 2 === 0 ? 1 : -1, (j + dj) % 2 === 0 ? 1 : -1))) {
          // the step down to the sole where the side deck ends (a door's cell, the open deck)
          const ta = top(a[0], a[1]), tb = top(b[0], b[1]);
          c.face(look.inner, [[ta[0], deck, ta[2]], [tb[0], deck, tb[2]], tb, ta], [di, 0, dj], look.hullF);
        }
      }
    }
  }
  if (S.lifelines) for (const q of cells) {
    if (q.wall) continue;
    for (const [dx, dy] of DIRS) {
      if (c.isHull(q.x + dx, q.y + dy)) continue;
      const e = edge(q, dx, dy, 0.05);
      if (e) lifeline(e[0], e[1], P.sheer(e[0][0]), P.sheer(e[1][0]));
    }
  }

  // --- what a ship carries on its house top (all above head height, in the roof batch) -------
  const main = houses.length ? houses.reduce((a, b) => ((b.x1 - b.x0) * (b.z1 - b.z0) > (a.x1 - a.x0) * (a.z1 - a.z0) ? b : a)) : null;
  if (main && (c.info.kind === 'cutter' || c.info.kind === 'patrol')) {
    const R = (t: number) => c.roof.get(t);
    const y = roofY + main.lift + main.crown, zc = (main.z0 + main.z1) / 2, len = main.x1 - main.x0, wid = main.z1 - main.z0;
    const dark = c.tint(0x18242e), white = c.tint(0xe8e8e2), black = c.tint(BLACK);
    let mastX = main.x0 + len * 0.3, mastY = y, mastH = 1.6;
    if (c.info.kind === 'cutter' && len >= 3 && wid >= 3) {
      // the bridge: a glazed deckhouse on the forward half of the house top, windows all round
      const bx0 = main.x0 + len * 0.44, bx1 = main.x1 - 0.2, bz0 = main.z0 + 0.55, bz1 = main.z1 - 0.55, h = 1.3;
      c.box(R(look.cabin), bx0, y, bz0, bx1, y + h, bz1, 0.04, F.light);
      c.box(R(look.roof), bx0 - 0.1, y + h, bz0 - 0.14, bx1 + 0.3, y + h + 0.07, bz1 + 0.14, 0.02, F.metal);
      const n = Math.max(2, Math.round((bz1 - bz0) / 0.75));
      for (let k = 0; k < n; k++) {
        const a = lerp(bz0 + 0.06, bz1 - 0.06, k / n) + 0.04, b = lerp(bz0 + 0.06, bz1 - 0.06, (k + 1) / n) - 0.04;
        for (const [x, d] of [[bx1 + 0.008, 1], [bx0 - 0.008, -1]] as const) c.face(R(dark), [[x, y + 0.55, a], [x, y + 0.55, b], [x, y + 1.08, b], [x, y + 1.08, a]], [d, 0, 0], F.dark);
      }
      const m = Math.max(1, Math.round((bx1 - bx0) / 0.75));
      for (let k = 0; k < m; k++) {
        const a = lerp(bx0 + 0.06, bx1 - 0.06, k / m) + 0.04, b = lerp(bx0 + 0.06, bx1 - 0.06, (k + 1) / m) - 0.04;
        for (const [z, d] of [[bz1 + 0.008, 1], [bz0 - 0.008, -1]] as const) c.face(R(dark), [[a, y + 0.55, z], [b, y + 0.55, z], [b, y + 1.08, z], [a, y + 1.08, z]], [0, 0, d], F.dark);
      }
      // the funnel abaft it: raked, the service's band round it, a black top
      const fx = main.x0 + len * 0.2, fr = Math.min(0.55, wid * 0.14);
      const at = (t: number): V3 => [fx - 0.3 * t, y + 1.9 * t, zc];
      c.rod(R(look.cabin), at(0), at(0.55), fr, 10, F.light, fr * 0.92, false);
      c.rod(R(look.slash ?? look.trim), at(0.55), at(0.78), fr * 0.92, 10, F.light, fr * 0.88, false);
      c.rod(R(black), at(0.78), at(1), fr * 0.88, 10, F.dark, fr * 0.85);
      // guard rails round the house top
      if (!c.far) for (const [a, b] of [[[main.x0, main.z0], [main.x1, main.z0]], [[main.x0, main.z1], [main.x1, main.z1]], [[main.x0, main.z0], [main.x0, main.z1]]] as [P2, P2][]) {
        for (const f of [0.3, 0.55]) c.rod(R(wire), [a[0], roofY + f, a[1]], [b[0], roofY + f, b[1]], 0.012, 4, F.metal, 0.012, false);
        for (const E of [a, b]) c.rod(R(wire), [E[0], roofY, E[1]], [E[0], roofY + 0.55, E[1]], 0.018, 4);
      }
      mastX = bx0 + 0.45; mastY = y + h + 0.07; mastH = 2.8;
    } else if (!c.far) {
      // a patrol boat's brow over the wheelhouse windows
      c.box(R(look.roof), main.x1 - 0.05, y - 0.02, main.z0 + 0.1, main.x1 + 0.22, y + 0.05, main.z1 - 0.1, 0.01, F.metal);
    }
    // the signal mast: a yard, a radar bar on its bracket, a dome
    const g = R(look.trim);
    c.rod(g, [mastX, mastY, zc], [mastX - 0.15, mastY + mastH, zc], 0.07, 6, F.dark, 0.035);
    if (!c.far) {
      c.rod(g, [mastX - 0.1, mastY + mastH * 0.72, zc - 0.8], [mastX - 0.1, mastY + mastH * 0.72, zc + 0.8], 0.025, 4, F.dark);
      for (const s of [-1, 1]) c.rod(g, [mastX - 0.6, mastY, zc + s * 0.4], [mastX - 0.08, mastY + mastH * 0.6, zc], 0.025, 4, F.dark);
      c.rod(g, [mastX, mastY + mastH * 0.42, zc], [mastX + 0.22, mastY + mastH * 0.42, zc], 0.03, 4, F.dark);
    }
    c.box(R(white), mastX + 0.14, mastY + mastH * 0.42 + 0.03, zc - 0.6, mastX + 0.3, mastY + mastH * 0.42 + 0.14, zc + 0.6, 0.03, F.light);
    c.rod(R(white), [mastX - 0.15, mastY + mastH, zc], [mastX - 0.15, mastY + mastH + 0.22, zc], 0.13, 8, F.light, 0.07);
  }
  if (main && galleon && !c.far) {
    // the stern lantern on its iron crook over the taffrail
    const st = houses[0], z = (st.z0 + st.z1) / 2, y = (roofAt(st.x0 + 0.1, z) ?? roofY) + 0.56;
    const R = (t: number) => c.roof.get(t);
    c.rod(R(c.tint(BLACK)), [st.x0 + 0.12, y, z], [st.x0 + 0.12, y + 0.5, z], 0.025, 5, F.dark);
    c.box(R(gilt), st.x0 + 0.02, y + 0.5, z - 0.1, st.x0 + 0.22, y + 0.56, z + 0.1, 0.03, F.metal);
    c.box(R(gilt), st.x0 + 0.02, y + 0.8, z - 0.1, st.x0 + 0.22, y + 0.88, z + 0.1, 0.05, F.metal);
    c.lamps.box(st.x0 + 0.05, c.Y(y + 0.56), z - 0.07, st.x0 + 0.19, c.Y(y + 0.8), z + 0.07, 63, F.light, F.light, c.Y(y + 0.56));
  }
  if (main && !c.far && (c.info.kind === 'sailboat' || c.info.kind === 'catamaran')) for (const sec of houses) {
    // a yacht's coachroof: a sliding hatch, grab rails along it
    const y = roofY + sec.lift + sec.crown, zc = (sec.z0 + sec.z1) / 2, R = (t: number) => c.roof.get(t);
    c.box(R(look.trim), sec.x1 - 1.3, y - 0.02, zc - 0.4, sec.x1 - 0.5, y + 0.07, zc + 0.4, 0.02, roofF);
    for (const g of [-1, 1]) {
      const z = zc + g * (sec.z1 - sec.z0) * 0.3, yy = roofY + sec.lift + sec.crown * 0.64;
      c.rod(R(look.cap), [sec.x0 + 0.6, yy + 0.07, z], [sec.x1 - 0.6, yy + 0.07, z], 0.018, 4, F.metal);
      for (const x of [sec.x0 + 0.6, (sec.x0 + sec.x1) / 2, sec.x1 - 0.6]) c.rod(R(look.cap), [x, yy, z], [x, yy + 0.07, z], 0.015, 4, F.metal, 0.015, false);
    }
  }

  const topOf = (q: Cell) => (roofed(q) ? roofAt(q.x, q.y) ?? deck : deck);

  const drv = helm(c);
  const sternCol = P.c0;
  let ride: RideAnchors | undefined;
  const thwarts = new Set<number>();
  for (const q of cells) {
    const { x, y, ps } = q;
    const find = (f: string) => ps.find((p) => has(p, f));
    // (the far LOD drops what is indoors; a seat or a crate in an open boat is half of what it looks like)
    if (!c.far || !(q.cabin && roofed(q))) {
      const s = find('SEAT') ?? find('BED');
      if (s) {
        const wooden = /wood|folding/.test(s.def.id);
        if (S.open && wooden && !has(s, 'BED')) {
          // a thwart: one plank across the boat for every seat in this column
          if (!thwarts.has(x)) {
            thwarts.add(x);
            const l = P.zL(x) + S.t, r = P.zR(x) - S.t;
            c.box(c.dent(s, 0xa8804c), x - 0.3, deck + 0.3, l, x - 0.02, deck + 0.34, r, 0.01, F.ribbed);
          }
        } else seat(c.g(c.dent(s, wooden ? 0x8a6238 : 0x34363c)), s, c.L, c.base, deck, deck + 0.42, F, has(s, 'BED'));
      }
      const table = find('FLAT_SURF');
      if (table) {
        c.box(c.dent(table, 0x8a6238), x - 0.42, deck + 0.7, y - 0.42, x + 0.42, deck + 0.75, y + 0.42, 0.03, F.ribbed);
        c.rod(c.dent(table, 0x5a4028), [x, deck, y], [x, deck + 0.7, y], 0.05, 6);
      }
      const crate = ps.find((p) => has(p, 'CARGO') && p.def.location === 'center' && !has(p, 'SEAT') && !has(p, 'OBSTACLE') && !has(p, 'FLAT_SURF') && !/floor|cargo_space/.test(p.def.id));
      if (crate && !s) {
        const wooden = /wood/.test(crate.def.id);
        c.box(c.dent(crate, wooden ? 0x8a6238 : 0x6a6e74), x - 0.36, deck, y - 0.36, x + 0.36, deck + 0.46, y + 0.36, 0.03, wooden ? F.ribbed : F.metal);
        c.box(c.dent(crate, wooden ? 0x6a4a28 : 0x4a4e54), x - 0.38, deck + 0.46, y - 0.38, x + 0.38, deck + 0.5, y + 0.38, 0.03, F.metal);
      }
      const drum = ps.find((p) => has(p, 'FLUIDTANK') && /drum|barrel/.test(p.def.id));
      if (drum && !s) c.rod(c.dent(drum, 0x3a5a8a), [x, deck, y + 0.05], [x, deck + 0.85, y + 0.05], 0.28, 10, F.ribbed);
      const cold = ps.find((p) => /fridge|freezer|cooler/.test(p.def.id));
      if (cold && !s) {
        // the catch goes on ice: a white chest with a blue lid
        c.box(c.dent(cold, 0xe8e8e2), x - 0.3, deck, y - 0.38, x + 0.3, deck + 0.44, y + 0.38, 0.04, F.light);
        c.box(c.dent(cold, 0x2f6fb0), x - 0.32, deck + 0.44, y - 0.4, x + 0.32, deck + 0.5, y + 0.4, 0.03, F.light);
      }
    }
    const eng = ps.find(isMotor);
    if (eng) {
      const ok = eng.hp > 0;
      if (S.open && x === sternCol) outboard(c, P.xr - 0.02, clamp(y, P.zl[0] + 0.2, P.zr[0] - 0.2), P.sheer(P.xr), ok);
      else if (!c.far && !find('SEAT')) {
        // an engine box on the deck, louvred, with an exhaust stub
        c.box(c.dent(eng, 0x5a5e64), x - 0.4, deck, y - 0.36, x + 0.4, deck + 0.5, y + 0.36, 0.05, F.fins, F.metal);
        if (!S.open && eng.def.fuel_type !== 'battery') c.rod(c.dent(eng, BLACK), [x - 0.25, deck + 0.5, y], [x - 0.25, deck + 1.25, y], 0.07, 8);
      }
    }
    const gun = find('TURRET');
    if (gun) deckGun(c, P, gun, topOf(q));
    const fl = ps.find((p) => /flag/.test(p.def.id));
    if (fl && !c.far) flag(c, fl, topOf(q));
    for (const l of ps.filter((p) => has(p, 'CIRCLE_LIGHT') || has(p, 'HALF_CIRCLE_LIGHT'))) {
      const y0 = topOf(q), blink = has(l, 'EVENTURN') || has(l, 'ODDTURN');
      if (l.hp <= 0 || c.wrecked) continue;
      if (blink) {
        c.box(BLACK, x - 0.1, y0, y - 0.1, x + 0.1, y0 + 0.05, y + 0.1, 0.03, F.dark);
        chamferBox(c.beacons.get(/red/.test(l.def.id) ? 0xff3020 : 0x3060ff), x - 0.08, c.Y(y0 + 0.05), y - 0.08, x + 0.08, c.Y(y0 + 0.2), y + 0.08, 0.04, F.light, F.light);
      } else {
        // a searchlight on a short post
        c.rod(STEEL, [x, y0, y], [x, y0 + 0.35, y], 0.03, 5);
        c.rod(BLACK, [x - 0.12, y0 + 0.45, y], [x + 0.1, y0 + 0.45, y], 0.13, 8, F.dark);
        lampBox(c.lamps, x + 0.11, c.Y(y0 + 0.45), y, 0.09, 0.09, 1);
      }
    }
    for (const l of ps.filter((p) => (has(p, 'CONE_LIGHT') || has(p, 'WIDE_CONE_LIGHT')) && p.hp > 0)) {
      const lx = Math.min(l.mx + 0.5, P.xf - 0.3), [, lz] = P.clip(lx, l.my, 0.12);
      lampBox(c.lamps, lx, c.Y(topOf(q) + (roofed(q) ? 0.08 : P.sheer(lx) - deck + 0.1)), lz, 0.1, 0.06, 1);
    }
    const cam = find('CAMERA');
    if (cam && !c.far) {
      c.rod(BLACK, [x, topOf(q), y], [x, topOf(q) + 0.45, y], 0.025, 5);
      c.box(BLACK, x - 0.08, topOf(q) + 0.45, y - 0.08, x + 0.08, topOf(q) + 0.58, y + 0.08, 0.03, F.dark);
    }
    const pad = ps.find((p) => has(p, 'MUSCLE_ARMS'));
    if (pad && pad.hp > 0) {
      if (S.open) {
        // oars shipped: laid on the thwarts along the inside of each gunwale, blades aft (out in
        // their rowlocks they would reach a metre past the cells), the rowlocks standing empty
        for (const s of [-1, 1]) {
          const xa = Math.min(x + 0.9, P.xf - 0.9), xb = Math.max(P.xr + 0.25, x - 1.2);
          const zin = (xx: number) => (s < 0 ? P.zL(xx) : P.zR(xx)) - s * (S.t + 0.1);
          const z = s < 0 ? Math.max(zin(xa), zin(xb)) : Math.min(zin(xa), zin(xb));
          const side = s < 0 ? P.zL(x + 0.2) : P.zR(x + 0.2), sh = P.sheer(x + 0.2);
          if (!c.far) c.rod(STEEL, [x + 0.2, sh, side - s * 0.03], [x + 0.2, sh + 0.07, side - s * 0.03], 0.02, 4);
          oar(c, [xa, deck + 0.37, z], [xb, deck + 0.37, z]);
        }
      } else oar(c, [x + 0.4, deck + 0.05, y + 0.3], [x - 0.45, deck + 0.05, y + 0.38]);
    }
  }
  // two beacons side by side are a light bar
  const blinkers = v.parts.filter((p) => has(p, 'CIRCLE_LIGHT') && (has(p, 'EVENTURN') || has(p, 'ODDTURN')) && p.hp > 0);
  if (blinkers.length >= 2 && !c.wrecked && new Set(blinkers.map((p) => p.mx)).size === 1) {
    const q0 = c.at(blinkers[0].mx, blinkers[0].my), y0 = q0 ? topOf(q0) : deck, zs = blinkers.map((p) => p.my);
    c.box(c.tint(BLACK), blinkers[0].mx - 0.09, y0, Math.min(...zs) - 0.2, blinkers[0].mx + 0.09, y0 + 0.06, Math.max(...zs) + 0.2, 0.02, F.dark);
  }
  workGear(c, P, S, look);
  // sails last: one rig per WIND_POWERED part
  for (const s of v.parts.filter((p) => has(p, 'WIND_POWERED'))) rig(c, P, s, look, c.info.kind === 'galleon');

  // the helm: a wheel on a console if the boat has real controls
  const d = v.driverSeat();
  const hasSeat = !!d && !!c.at(d.mx, d.my)?.ps.some((p) => has(p, 'SEAT'));
  if (drv && d) {
    const sx = d.mx, sz = d.my, hipX = sx - 0.1;
    const feet: [V3, V3] = [[hipX + 0.5, c.Y(deck + 0.08), sz + 0.12], [hipX + 0.5, c.Y(deck + 0.08), sz - 0.12]];
    const wheel = drv.mx === sx && drv.my === sz && !has(drv, 'MUSCLE_ARMS') && !has(drv, 'WIND_POWERED');
    if (wheel) {
      const screenAhead = c.at(sx + 1, sz)?.wall === 'glass';
      const dq = c.at(sx, sz);
      if (!c.far || !(dq && dq.cabin && roofed(dq))) {
        if (!screenAhead) c.box(c.tint(BLACK), sx + 0.4, deck, sz - 0.2, sx + 0.5, deck + 0.7, sz + 0.2, 0.04, F.dark);
        steeringWheel(c.g(c.tint(0x1e1e22)), sx + 0.46, c.Y(deck + 0.82), sz, 0.17, F.dark);
      }
      if (hasSeat) ride = { kind: 'seat', hip: [hipX, c.Y(deck + 0.49), sz], lean: -0.05, grips: rimGrips(sx + 0.46, c.Y(deck + 0.82), sz, 0.17, 0.45), feet };
    } else if (hasSeat) {
      // hands on the oar grips / the sheets
      const lift = S.open ? 0.4 : 0.49;
      ride = { kind: 'seat', hip: [hipX, c.Y(deck + lift), sz], lean: 0.05, grips: [[sx + 0.42, c.Y(deck + lift + 0.25), sz + 0.2], [sx + 0.42, c.Y(deck + lift + 0.25), sz - 0.2]], feet };
    }
  }
  // seated against the backrest: the wheel is an arm's length ahead and below the sight line
  return { eyeH: deck + (S.open ? 1.1 : S.bowRise > 0.6 ? 1.4 : 1.2), dx: d?.mx ?? 0, dz: d?.my ?? 0, eyeDx: -0.12, hasDriver: !!d && hasSeat, ride };
}

const mix2 = (a: P2, b: P2, t: number): P2 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];

/**
 * What a working boat carries, read from its parts: rods in holders and a landing net where
 * there is a fridge for the catch, a rack of air tanks, a boarding ladder and the diver-down
 * flag where there is a cabin heater to come back to, a collection ramp for a SCOOP, bitts
 * and cleats on a dumb barge.
 */
function workGear(c: Ctx, P: Plat, S: Style, look: Look): void {
  if (c.wrecked) return;
  const F = c.F, deck = P.deck, any = (re: RegExp) => c.v.parts.some((p) => re.test(p.def.id) && p.hp > 0);
  const zc = (P.zl[0] + P.zr[0]) / 2, steel = c.tint(0xb8bcc0), black = c.tint(BLACK);
  const xs = P.xr + 0.35, sh = P.sheer(xs);
  if (any(/fridge|freezer|cooler/) && !S.open) {
    // rods standing in holders on the stern quarters (their tips are overhead), a landing net against the bulwark
    for (const g of [-1, 1]) for (const k of [0, 1]) {
      const x = xs + k * 0.45, z = (g < 0 ? P.zL(x) : P.zR(x)) - g * 0.12;
      c.rod(steel, [x, sh - 0.25, z], [x, sh + 0.12, z], 0.03, 5);
      c.rod(black, [x, sh + 0.1, z], [x - 0.1 - k * 0.1, sh + 2.3, z - g * 0.05], 0.02, 4, F.dark, 0.008);
      if (!c.far) c.box(black, x + 0.01, sh + 0.2, z - 0.035, x + 0.08, sh + 0.28, z + 0.035, 0.02, F.dark);
    }
    if (!c.far) {
      const x = xs + 1.3, z = P.zR(x) - 0.16;
      c.rod(steel, [x - 0.5, deck + 0.05, z], [x + 0.5, sh + 0.1, z], 0.012, 4);
      c.rod(c.tint(0x2f6fb0), [x + 0.5, sh + 0.1, z - 0.04], [x + 0.56, sh + 0.14, z - 0.04], 0.2, 8, F.fins, 0.2, true, true);
    }
  }
  if (any(/heater/) && !S.open) {
    // dive tanks in a rack along the bulwark, a ladder over the transom, the diver-down flag
    const x0 = xs + 0.9;
    for (let k = 0; k < 4; k++) {
      const x = x0 + k * 0.24, z = P.zL(x) + 0.2;
      c.rod(c.tint(0xe2b714), [x, deck, z], [x, deck + 0.62, z], 0.09, 8, F.light);
      c.rod(black, [x, deck + 0.62, z], [x, deck + 0.72, z], 0.035, 5, F.dark, 0.05);
    }
    c.box(steel, x0 - 0.14, deck + 0.34, P.zL(x0) + 0.3, x0 + 0.86, deck + 0.38, P.zL(x0) + 0.33, 0.005);
    if (!c.far) {
      for (const dz of [-0.2, 0.2]) c.rod(steel, [P.xr - 0.025, 0.12, zc + 0.5 + dz], [P.xr - 0.025, sh + 0.3, zc + 0.5 + dz], 0.016, 4);
      for (let y = 0.2; y < sh; y += 0.22) c.rod(steel, [P.xr - 0.025, y, zc + 0.3], [P.xr - 0.025, y, zc + 0.7], 0.014, 4, F.metal, 0.014, false);
    }
    const fx = P.xr + 0.15, fz = P.zl[0] + 0.15, top = sh + 2.5;
    c.rod(steel, [fx, sh, fz], [fx, top, fz], 0.016, 4);
    c.sheet(c.tint(0xc8281e), [[fx + 0.02, top - 0.4, fz], [fx + 0.6, top - 0.4, fz], [fx + 0.6, top, fz], [fx + 0.02, top, fz]]);
    for (const o of [-0.006, 0.006]) c.sheet(c.tint(0xe8e8e2), [[fx + 0.02, top - 0.08, fz + o], [fx + 0.02, top, fz + o], [fx + 0.14, top, fz + o], [fx + 0.6, top - 0.32, fz + o], [fx + 0.6, top - 0.4, fz + o], [fx + 0.48, top - 0.4, fz + o]]);
  }
  const scoop = c.find((p) => has(p, 'SCOOP'));
  if (scoop && scoop.hp > 0) {
    // the collection ramp: a mesh conveyor from the waterline at the bow up to the hopper, between two cheeks
    const orange = c.tint(0xe0731c), xb = P.xf - 0.03, xa = P.xf - Math.min(1.0, (P.xf - P.xr) * 0.28);
    const hw = Math.min((P.zR(xb) - P.zL(xb)) / 2 - 0.05, (P.zR(xa) - P.zL(xa)) / 2 - 0.2), m = (P.zL(xb) + P.zR(xb)) / 2;
    const y0 = P.sheer(xb) * 0.35, y1 = P.sheer(xa) + 0.5;
    c.sheet(c.tint(0x2a2c30), [[xb, y0, m - hw], [xb, y0, m + hw], [xa, y1, m + hw], [xa, y1, m - hw]], F.fins);
    for (const g of [-1, 1]) {
      const z = m + g * hw;
      c.sheet(orange, [[xb, y0 - 0.04, z], [xb, y0 + 0.16, z], [xa, y1 + 0.16, z], [xa, P.sheer(xa), z]], F.light);
      c.rod(orange, [xb, y0 + 0.16, z], [xa, y1 + 0.16, z], 0.03, 5, F.light);
    }
    c.rod(steel, [xb, y0, m - hw], [xb, y0, m + hw], 0.045, 6);
    c.rod(steel, [xa, y1, m - hw], [xa, y1, m + hw], 0.045, 6);
    if (!c.far) for (let k = 1; k < 5; k++) c.rod(orange, [lerp(xb, xa, k / 5), lerp(y0, y1, k / 5) + 0.02, m - hw], [lerp(xb, xa, k / 5), lerp(y0, y1, k / 5) + 0.02, m + hw], 0.014, 4, F.light, 0.014, false);
  }
  if (c.info.kind === 'barge') {
    const yellow = c.tint(0xc8a020);
    // a towing bitt on the bow, mooring bitts at the corners, cleats along the side decks
    const xb = P.xf - S.t * 0.6, mb = (P.zL(xb) + P.zR(xb)) / 2, yb = P.sheer(xb);
    for (const dz of [-0.22, 0.22]) c.rod(yellow, [xb, yb, mb + dz], [xb, yb + 0.38, mb + dz], 0.055, 6);
    c.rod(yellow, [xb, yb + 0.27, mb - 0.36], [xb, yb + 0.27, mb + 0.36], 0.035, 5);
    for (const x of [P.xr + 0.7, P.xf - 0.9]) for (const g of [-1, 1]) {
      const z = (g < 0 ? P.zL(x) : P.zR(x)) - g * S.t * 0.5;
      for (const dx of [-0.12, 0.12]) c.rod(yellow, [x + dx, P.sheer(x), z], [x + dx, P.sheer(x) + 0.22, z], 0.045, 6);
    }
    if (!c.far) for (let k = 2; k < P.n - 1; k += 2) for (const g of [-1, 1]) {
      const x = P.xs[k], z = (g < 0 ? P.zL(x) : P.zR(x)) - g * S.t * 0.5, y = P.sheer(x);
      c.box(black, x - 0.16, y + 0.05, z - 0.025, x + 0.16, y + 0.09, z + 0.025, 0.01, F.dark);
      for (const dx of [-0.05, 0.05]) c.box(black, x + dx - 0.02, y, z - 0.02, x + dx + 0.02, y + 0.06, z + 0.02, 0.005, F.dark);
      // frames up the inside of the hold
      const zi = (g < 0 ? P.zL(x) : P.zR(x)) - g * (S.t + 0.03);
      c.box(shade(look.inner, 0.8), x - 0.04, deck, Math.min(zi, zi - g * 0.05), x + 0.04, y - 0.02, Math.max(zi, zi - g * 0.05), 0.005, F.metal);
    }
    // hazard paint on the bow's rubbing edge
    if (!c.far) for (let k = 0; k < 6; k++) {
      const a = lerp(P.zL(P.xf), P.zR(P.xf), k / 6), b = lerp(P.zL(P.xf), P.zR(P.xf), (k + 1) / 6);
      c.face(k % 2 ? black : yellow, [[P.xf + 0.006, yb - 0.22, a], [P.xf + 0.006, yb - 0.22, b], [P.xf + 0.006, yb - 0.02, b], [P.xf + 0.006, yb - 0.02, a]], [1, 0, 0], F.light);
    }
  }
}

// --- single hulls: rowboats to cutters ---------------------------------------------------

/** Stations for a hull under the platform: sheer rising to the bow, the keel raked up to the stem. */
function hullStations(P: Plat, S: Style, o: { bothEnds?: boolean; chine?: number; cf?: number } = {}): Sta[] {
  const n = P.n, len = P.xf - P.xr;
  const Tb = clamp(len * (S.riseLen ?? 0.4), 1, S.riseLen ? 12 : 5), Tk = clamp(len * 0.3, 1, 4), Ts = clamp(len * 0.35, 1, 6);
  const rise = (x: number) => Math.pow(Math.max(0, 1 - (P.xf - x) / Tb), 2);
  const sheer = (x: number) => S.sheer + S.bowRise * rise(x) + (S.sternRise ?? 0) * Math.pow(Math.max(0, 1 - (x - P.xr) / Ts), 2);
  // the bulwark stands lower on a bow that sweeps up, so the helm still sees the water over it
  P.bw = (x) => S.bulwark * (1 - 0.5 * rise(x));
  const tip = (S.sheer + S.bowRise) * S.keelBow;
  const keel = (x: number) => {
    const d = o.bothEnds ? Math.min(P.xf - x, x - P.xr) : P.xf - x;
    return d < Tk ? tip * Math.pow(1 - d / Tk, 2.2) : 0;
  };
  P.sheer = sheer;
  const xs = [...P.xs];
  // a station in the middle of the last two columns: the plan stays straight there, the stem gets its curve
  for (let k = Math.max(1, n - 2); k < n; k++) xs.push((P.xs[k] + P.xs[k + 1]) / 2);
  if (o.bothEnds) xs.push((P.xs[0] + P.xs[1]) / 2);
  xs.sort((a, b) => a - b);
  return xs.map((x) => {
    const k = keel(x), s = sheer(x);
    return { x, zl: P.zL(x), zr: P.zR(x), keel: k, chine: k + (s - k) * (o.chine ?? 0.2), cf: lerp(o.cf ?? 0.86, S.flare ?? o.cf ?? 0.86, Math.sqrt(rise(x))), sheer: s };
  });
}

/** A point on the hull's side at x: `f` of the way from the chine to the sheer, stood `off` proud of the plating. */
function sidePoint(P: Plat, st: Sta[], x: number, f: number, g: number, off: number): V3 {
  let i = 0;
  while (i + 2 < st.length && st[i + 1].x <= x) i++;
  const a = st[i], b = st[i + 1], t = clamp((x - a.x) / (b.x - a.x), 0, 1);
  const at = (s: Sta): V3 => {
    const m = (s.zl + s.zr) / 2, hb = (s.zr - s.zl) / 2;
    return [s.x, lerp(s.chine, s.sheer, f), m + g * lerp(hb * s.cf, hb, f)];
  };
  const p = mix3(at(a), at(b), t);
  return [x, p[1], p[2] + g * off];
}

function monoHull(c: Ctx, P: Plat, S: Style, look: Look, st: Sta[]): void {
  const F = c.F;
  P.deck = S.deck;
  const edgeFloat = (i: number, g: number): VehiclePart | null => {
    const k = P.col((st[i].x + st[i + 1].x) / 2);
    return c.at(P.c0 + k, g < 0 ? P.lo[k] : P.hi[k])?.float ?? null;
  };
  loft(c, st, {
    side: (i, g) => c.dent(edgeFloat(i, g), look.hull),
    bottom: look.bottom, inner: look.inner, cap: look.cap, floor: look.deck, floorY: S.deck, t: S.t,
    sideF: look.hullF, innerF: look.hullF, floorF: look.deckF,
  });
  const strip = (x0: number, x1: number, f0: number, f1: number, tint: number, off = 0.012, lean = 0, f: TileFrame = F.light) => {
    for (const g of [-1, 1]) c.face(tint, [sidePoint(P, st, x0, f0, g, off), sidePoint(P, st, x1, f0, g, off), sidePoint(P, st, x1 + lean, f1, g, off), sidePoint(P, st, x0 + lean, f1, g, off)], [0, 0.1, g], f);
  };
  for (let k = 0; k < P.n; k++) {
    const x0 = P.xs[k], x1 = P.xs[k + 1];
    // rubbing strake under the gunwale
    if (!c.far) strip(x0, x1, 0.86, 0.97, look.cap, 0.015, 0, F.metal);
    if (c.info.kind === 'galleon') {
      // the ochre wale, and a gun port in every column that isn't bow or stern
      strip(x0, x1, 0.52, 0.66, c.tint(0xb8923c), 0.012, 0, F.metal);
      if (k > 1 && k < P.n - 3) strip(x0 + 0.34, x0 + 0.66, 0.24, 0.48, c.tint(0x1a1512), 0.014, 0, F.dark);
    }
    for (const g of [-1, 1]) {
      // a staved-in plank where the hull part on this side is destroyed
      const fl = c.at(P.c0 + k, g < 0 ? P.lo[k] : P.hi[k])?.float;
      if (!fl || fl.hp > 0 || c.far) continue;
      const pt = (dx: number, f: number) => sidePoint(P, st, x0 + dx, f, g, 0.016);
      c.face(0x151210, [pt(0.25, 0.3), pt(0.5, 0.18), pt(0.78, 0.38), pt(0.7, 0.72), pt(0.42, 0.8), pt(0.3, 0.6)], [0, 0.1, g], F.dark);
    }
  }
  if (look.slash !== null && P.n >= 4) {
    // the service slash: a broad band and a narrow one, leaning forward, a third of the way back from the bow
    const xa = P.xf - Math.max(1.8, (P.xf - P.xr) * 0.36), w = Math.min(1.6, (P.xf - P.xr) * 0.085);
    strip(xa, xa + w, 0.04, 0.84, look.slash, 0.013, w * 0.7);
    strip(xa + w * 1.2, xa + w * 1.45, 0.04, 0.84, c.tint(0x1f4f95), 0.013, w * 0.7);
    // and the stripe along the sheer aft of it
    strip(P.xr + 0.1, xa, 0.7, 0.8, look.slash, 0.013);
  }
}

function single(c: Ctx, kind: keyof typeof STYLES): Pose {
  const S = STYLES[kind], look = lookOf(c);
  // an outboard needs the transom's width of its cell to hang in
  const motorAft = S.open && c.v.parts.some((p) => isMotor(p) && p.mx === Math.round(c.xr + 0.5));
  // BN's launches are stubby (the police boat's hull is 5 x 4 cells). Where both outer rows are
  // bare hull, with nothing fitted and nowhere to sit, the boat is drawn slimmer than its grid:
  // the collision stays the cells, the model is inside them.
  const rows = [...c.cells.values()].filter((q) => q.hull);
  const y0 = Math.min(...rows.map((q) => q.y)), y1 = Math.max(...rows.map((q) => q.y));
  const bare = (y: number) => rows.filter((q) => q.y === y).every((q) => q.ps.every(isHullPart));
  const trim = kind === 'motorboat' && y1 - y0 >= 3 && bare(y0) && bare(y1) ? 0.6 : 0;
  const P = new Plat(c, { bow: S.bow, stern: S.stern, sternInset: motorAft ? 0.24 : 0, trim });
  const barge = kind === 'barge';
  const st = hullStations(P, S, { bothEnds: barge, cf: barge ? 0.95 : 0.86, chine: barge ? 0.12 : 0.2 });
  monoHull(c, P, S, look, st);
  if (S.bowRise >= 0.4 && !c.far) {
    // a foredeck in the eyes of the boat, under the stemhead: the bow reads as a bow from above
    // (it covers the board cells in the bow, nothing anybody stands in)
    const L = clamp(P.xf - Math.max(...[...c.cells.values()].filter((q) => q.hull && !q.wall).map((q) => q.x + 0.5)), 0.8, 2.5), xa = P.xf - L;
    const pt = (x: number, g: number): V3 => { const hb = Math.max(0, (P.zR(x) - P.zL(x)) / 2 - S.t * 0.6); return [x, P.sheer(x) - 0.03, (P.zL(x) + P.zR(x)) / 2 + g * hb]; };
    for (let n = 0; n < 4; n++) {
      const x0 = lerp(xa, P.xf, n / 4), x1 = lerp(xa, P.xf, (n + 1) / 4);
      c.face(look.deck, [pt(x0, -1), pt(x1, -1), pt(x1, 1), pt(x0, 1)], [0, 1, 0], look.deckF);
    }
    const a = pt(xa, -1), b = pt(xa, 1);
    c.face(look.inner, [[a[0], S.deck, a[2]], [b[0], S.deck, b[2]], b, a], [-1, 0, 0], look.hullF);
  }
  return fitOut(c, P, S, look);
}

// --- catamaran ---------------------------------------------------------------------------

function catamaran(c: Ctx): Pose {
  const S = STYLES.catamaran, look = lookOf(c);
  const P = new Plat(c, { bow: S.bow, stern: S.stern, bowLen: 1.6 });
  P.deck = S.deck;
  P.sheer = () => S.sheer;
  const bands = floatBands(c.v, c.v.parts.filter((p) => has(p, 'FLOATS')));
  if (bands.length !== 2) throw new Error(`buildBoat: catamaran ${c.v.protoId} has ${bands.length} hulls`);
  const D = S.deck, under = D - 0.2, zc = (c.zl + c.zr) / 2;
  // a long cat has room for steps down its sterns and for bows that stand clear ahead of the bridge deck
  const long = P.n >= 8, xa = long ? P.xr + 1 : P.xr, xb = long ? P.xf - 1 : P.xf;
  const inner: number[] = [];
  for (const [ya, yb] of bands) {
    // each hull: a slim loft along the outer edge of its band of floats (slimmer than the band:
    // the tunnel between them is what makes it a cat), a long fine entry, the sheer lifting
    // to the stem, two boarding steps cut into the stern
    const mid = (ya + yb) / 2, hbMax = Math.min((yb - ya + 1) / 2 - 0.04, 0.74), out = mid < zc ? -1 : 1;
    inner.push(out < 0 ? c.zl + 2 * hbMax : c.zr - 2 * hbMax);
    const xs: number[] = [];
    for (let x = P.xr; x < P.xf - 1e-6; x += 0.5) xs.push(x);
    xs.push(P.xf);
    // (the risers lean a touch so each still faces up and aft)
    if (long) xs.push(P.xr + 0.44, P.xr + 0.94);
    xs.sort((a, b) => a - b);
    const sheer = (x: number) => (!long ? D : x < P.xr + 0.47 ? D * 0.4 : x < P.xr + 0.97 ? D * 0.7 : D + 0.25 * Math.pow(clamp((x - (xb - 0.5)) / (P.xf - xb + 0.5), 0, 1), 2));
    const st: Sta[] = xs.map((x) => {
      const d = P.xf - x, a = x - P.xr, sh = sheer(x);
      const hb = Math.max(0.03, hbMax * Math.min(1, Math.pow(d / 4, 0.8)) * Math.min(1, 0.8 + a * 0.2));
      // the outer side follows the deck edge so nothing overhangs open water
      const lim = out < 0 ? P.zL(x) : P.zR(x), m = lim - out * hb;
      const keel = d < 3 ? sh * 0.5 * Math.pow(1 - d / 3, 2.2) : a < 1.5 ? 0.22 * (1 - a / 1.5) : 0;
      return { x, zl: m - hb, zr: m + hb, keel, chine: keel + (sh - keel) * 0.3, cf: 0.7, sheer: sh };
    });
    const flOf = (i: number) => c.at(Math.round((st[i].x + st[i + 1].x) / 2), out < 0 ? ya : yb)?.float ?? null;
    loft(c, st, { side: (i) => c.dent(flOf(i), look.hull), bottom: look.bottom, inner: look.inner, cap: look.cap, floor: look.deck, floorY: null, t: S.t, sideF: look.hullF, innerF: look.hullF, floorF: look.deckF });
  }
  // the bridge deck: a slab over both hulls, its underside the tunnel's roof. Aft it is only
  // the platform between the stern steps; forward it stops short of the stems in a nose
  // under the windscreen, so the plan is not a rectangle and the bows stand clear.
  const [il, ir] = inner.sort((a, b) => a - b);
  const quad = (t: number, p: V3[], hint: V3, f: TileFrame) => c.face(t, p, hint, f);
  for (let k = 0; k < P.n; k++) {
    const x0 = Math.max(P.xs[k], xa), x1 = Math.min(P.xs[k + 1], xb);
    if (x0 < x1 - 1e-6) quad(look.deck, [[x0, D, P.zL(x0)], [x1, D, P.zL(x1)], [x1, D, P.zR(x1)], [x0, D, P.zR(x0)]], [0, 1, 0], look.deckF);
  }
  if (long) {
    quad(look.deck, [[P.xr, D, il], [xa, D, il], [xa, D, ir], [P.xr, D, ir]], [0, 1, 0], look.deckF);
    for (const [z, g] of [[il, -1], [ir, 1]] as const) quad(look.hull, [[P.xr, under, z], [xa, under, z], [xa, D, z], [P.xr, D, z]], [0, 0, g], look.hullF);
    // the nose
    const xn = P.xf - 0.36, h0 = Math.min((c.zr - c.zl) / 2 - 0.3, (ir - il) / 2 + 1.1), h1 = h0 - 0.55;
    const n = (x: number, h: number, y: number): V3 => [x, y, zc + h];
    quad(look.deck, [n(xb, -h0, D), n(xn, -h1, D), n(xn, h1, D), n(xb, h0, D)], [0, 1, 0], look.deckF);
    quad(look.bottom, [n(xb, -h0, under), n(xn, -h1, under), n(xn, h1, under), n(xb, h0, under)], [0, -1, 0], c.F.metal);
    quad(look.hull, [n(xn, -h1, under), n(xn, h1, under), n(xn, h1, D), n(xn, -h1, D)], [1, 0, 0], look.hullF);
    for (const g of [-1, 1]) quad(look.hull, [n(xb, g * h0, under), n(xn, g * h1, under), n(xn, g * h1, D), n(xb, g * h0, D)], [0.3, 0, g], look.hullF);
    // the forward crossbeam between the stems, a pole out to it
    const beam = look.cap === look.trim ? c.tint(0x8a8c90) : look.cap, xc = P.xf - 0.2;
    c.rod(beam, [xc, D + 0.08, P.zL(xc) + 0.12], [xc, D + 0.08, P.zR(xc) - 0.12], 0.055, 6);
    c.rod(beam, [xn - 0.05, D - 0.06, zc], [xc, D + 0.08, zc], 0.04, 5);
  }
  quad(look.hull, [[P.xr, under, il], [P.xr, under, ir], [P.xr, D, ir], [P.xr, D, il]], [-1, 0, 0], look.hullF);
  quad(look.bottom, [[P.xr, under, il], [xb, under, il], [xb, under, ir], [P.xr, under, ir]], [0, -1, 0], c.F.metal);
  if (!c.far) for (const g of [-1, 1]) {
    // a red cove line along each topside
    const z = (g < 0 ? c.zl : c.zr) + g * 0.015;
    quad(look.trim, [[xa + 0.2, D - 0.3, z], [P.xf - 3, D - 0.3, z], [P.xf - 3, D - 0.22, z], [xa + 0.2, D - 0.22, z]], [0, 0, g], c.F.light);
  }
  return fitOut(c, P, S, look);
}

// --- hovercraft --------------------------------------------------------------------------

function hovercraft(c: Ctx): Pose {
  const S = STYLES.hovercraft, F = c.F;
  const P = new Plat(c, { bow: S.bow, stern: S.stern, bowLen: 1.2 });
  P.deck = S.deck;
  P.sheer = () => S.sheer;
  const skirts = c.v.parts.filter((p) => has(p, 'FLOATS'));
  // a holed skirt can't hold its cushion: it sags to half height
  const up = skirts.filter((p) => p.hp > 0).length * 2 >= skirts.length && !c.wrecked;
  const sk = up ? 0.42 : 0.2, rubber = c.tint(0x1e1e20);
  const body = c.tint(0xc8381e), white = c.tint(0xe8e8e2);
  band(c, rubber, P, 0.12, 0, 0, sk * 0.5, true, F.sidewall);
  band(c, rubber, P, 0, sk * 0.5, 0.1, sk, true, F.sidewall);
  // the hull on the skirt: a shallow tub with a side deck round the cockpit
  const lift = sk - 0.42;
  const yd = S.deck + lift, ys = S.sheer + lift;
  band(c, body, P, 0.1, sk, 0.06, ys, true, F.light);
  band(c, white, P, 0.06, ys, 0.3, ys, true, F.light);
  band(c, shade(white, 0.85), P, 0.3, ys, 0.3, yd, false, F.light);
  plate(c, c.tint(0x6a6e74), P, 0.3, yd, true, F.floor);
  P.deck = yd;
  P.sheer = () => ys;
  const eng = c.find(isMotor);
  if (eng) {
    // the thrust fan: a duct on a pylon at the engine's cell, blades inside, rudders behind
    const x = eng.mx, z = clamp(eng.my, P.zL(eng.mx) + 0.75, P.zR(eng.mx) - 0.75);
    const r = Math.min(0.62, (P.zR(x) - P.zL(x)) / 2 - 0.12), yc = ys + 0.12 + r, ok = eng.hp > 0 && !c.wrecked;
    c.box(body, x - 0.3, ys, z - 0.2, x + 0.34, yc - r * 0.5, z + 0.2, 0.05, F.light);
    c.rod(white, [x - 0.3, yc, z], [x + 0.12, yc, z], r, 14, F.light, r, false, true);
    for (const xx of [x - 0.3, x + 0.12]) for (let i = 0; i < 14; i++) {
      const a0 = (i / 14) * Math.PI * 2, a1 = ((i + 1) / 14) * Math.PI * 2;
      const p = (a: number, k: number): V3 => [xx, yc + Math.sin(a) * r * k, z + Math.cos(a) * r * k];
      c.face(white, [p(a0, 1), p(a1, 1), p(a1, 0.94), p(a0, 0.94)], [xx < x ? -1 : 1, 0, 0], F.light);
    }
    c.rod(BLACK, [x - 0.2, yc, z], [x + 0.3, yc, z], 0.1, 8, F.dark);
    if (!c.far) {
      const n = ok ? 5 : 2;
      for (let i = 0; i < n; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.3;
        c.sheet(c.tint(0x3a3c40), [[x - 0.1, yc, z], [x - 0.14, yc + Math.sin(a) * r * 0.9, z + Math.cos(a) * r * 0.9], [x - 0.02, yc + Math.sin(a + 0.35) * r * 0.9, z + Math.cos(a + 0.35) * r * 0.9]], F.metal);
      }
      for (const s of [-0.3, 0.3]) c.sheet(body, [[x - 0.34, yc - r * 0.8, z + s * r * 2], [x - 0.47, yc - r * 0.8, z + s * r * 2], [x - 0.47, yc + r * 0.8, z + s * r * 2], [x - 0.34, yc + r * 0.8, z + s * r * 2]], F.light);
      // guard bars across the intake
      for (const a of [0.4, 1.97]) c.rod(BLACK, [x + 0.12, yc + Math.sin(a) * r * 0.95, z + Math.cos(a) * r * 0.95], [x + 0.12, yc - Math.sin(a) * r * 0.95, z - Math.cos(a) * r * 0.95], 0.012, 4, F.dark, 0.012, false);
    }
  }
  const look = lookOf(c);
  Object.assign(look, { hull: body, cabin: body, cap: white, trim: c.tint(BLACK) });
  return fitOut(c, P, { ...S, deck: yd, sheer: ys }, look);
}

// --- raft, inflatable --------------------------------------------------------------------

function raft(c: Ctx): Pose {
  const S: Style = { ...STYLES.rowboat, deck: 0.3, sheer: 0.3, bulwark: 0.3, open: false };
  const P = new Plat(c, { bow: 1, stern: 1 });
  P.deck = S.deck;
  P.sheer = () => S.sheer;
  const look = lookOf(c);
  // logs fore and aft, four to a row of cells, lashed under two cross beams per column
  const rows = new Map<number, Cell[]>();
  for (const q of c.cells.values()) if (q.hull) rows.set(q.y, [...(rows.get(q.y) ?? []), q]);
  for (const [y, list] of rows) {
    list.sort((a, b) => a.x - b.x);
    for (let i = 0; i < 4; i++) {
      const z = y - 0.375 + i * 0.25;
      // one log per run of sound cells: a destroyed raft board is a gap in the logs
      let run: Cell[] = [];
      const flush = () => {
        if (!run.length) return;
        const j = (k: number) => hash(run[0].x * 7 + i, y * 13 + k, 5) * 0.12;
        const tone = shade(look.hull, 0.82 + hash(i, y, run[0].x) * 0.3);
        c.rod(tone, [run[0].x - 0.5 + j(1), 0.125, z], [run[run.length - 1].x + 0.5 - j(2), 0.125, z], 0.12, 8, c.F.ribbed, 0.11);
        run = [];
      };
      for (const q of list) {
        if ((q.float && q.float.hp <= 0) || (run.length && q.x !== run[run.length - 1].x + 1)) flush();
        if (!q.float || q.float.hp > 0) run.push(q);
      }
      flush();
    }
  }
  for (let k = 0; k < P.n; k++) for (const dx of [-0.28, 0.28]) {
    const x = P.c0 + k + dx;
    c.box(look.cap, x - 0.05, 0.22, P.lo[k] - 0.46, x + 0.05, 0.3, P.hi[k] + 0.46, 0.02, c.F.ribbed);
  }
  return fitOut(c, P, S, look);
}

function inflatable(c: Ctx): Pose {
  const F = c.F, look = lookOf(c);
  const bags = c.v.parts.filter((p) => has(p, 'FLOATS'));
  // half the air cells holed: the tubes lie flat
  const r = bags.filter((p) => p.hp > 0).length * 2 >= bags.length && !c.wrecked ? 0.19 : 0.08;
  const S: Style = { ...STYLES.rowboat, deck: 0.1, sheer: r * 2 + 0.02, bulwark: 0.05, t: r * 2, open: true };
  const P = new Plat(c, { bow: 0.55, stern: 1, sternInset: 0.14 });
  P.deck = S.deck;
  P.sheer = () => S.sheer;
  const y = r + 0.02, m = r + 0.01;
  // the tube's centre line: up the left side, round the bow, down the right
  const path: V3[] = [];
  for (let k = 0; k <= P.n; k++) path.push([clamp(P.xs[k], P.xr, P.xf - m), y + (k === P.n ? 0.08 : 0), Math.min(P.zl[k] + m, (P.zl[k] + P.zr[k]) / 2)]);
  for (let k = P.n; k >= 0; k--) path.push([clamp(P.xs[k], P.xr, P.xf - m), y + (k === P.n ? 0.08 : 0), Math.max(P.zr[k] - m, (P.zl[k] + P.zr[k]) / 2)]);
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i], b = path[i + 1];
    if (Math.hypot(b[0] - a[0], b[2] - a[2]) < 0.02) continue;
    // run each length a little long so the mitres at the bends close
    c.rod(look.hull, mix3(a, b, -0.06), mix3(a, b, 1.06), r, 10, F.light, r, i === 0 || i === path.length - 2);
    if (!c.far) c.rod(look.cap, mix3(a, b, 0.45), mix3(a, b, 0.55), r * 1.03, 10, F.dark, r * 1.03, false);
  }
  // floor, and a transom board for a motor
  plate(c, c.tint(0x55585e), P, m, 0.1, true, F.floor);
  plate(c, c.tint(0x3a3c40), P, m, 0.04, false, F.metal);
  c.box(c.tint(0x4a4c50), P.xr - 0.02, 0.06, P.zl[0] + m, P.xr + 0.04, r * 2, P.zr[0] - m, 0.01, F.metal);
  return fitOut(c, P, S, look);
}

// --- one cell wide: canoe, kayak, jetski, sea scooter --------------------------------------

/** A slender double-ender through `n` stations between the grid's ends. */
function slender(c: Ctx, n: number, shape: (t: number, e: number) => { hb: number; sheer: number; keel: number }, cf: number, chine: number, pad = 0.03): Sta[] {
  const z = (c.zl + c.zr) / 2, st: Sta[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, s = shape(t, Math.abs(2 * t - 1));
    st.push({ x: lerp(c.xr + pad, c.xf - pad, t), zl: z - s.hb, zr: z + s.hb, keel: s.keel, chine: s.keel + (s.sheer - s.keel) * chine, cf, sheer: s.sheer });
  }
  return st;
}

function canoe(c: Ctx): Pose {
  const look = lookOf(c), F = c.F, z = (c.zl + c.zr) / 2;
  // open, both ends alike and swept up: the canoe's sheer
  const st = slender(c, c.far ? 8 : 14, (t, e) => {
    const sheer = 0.36 + 0.2 * Math.pow(e, 2.6);
    return { hb: Math.max(0.012, 0.43 * Math.pow(Math.sin(Math.PI * t), 0.75)), sheer, keel: (sheer - 0.14) * Math.pow(e, 5) };
  }, 0.78, 0.35);
  const fl = (i: number) => c.at(Math.round((st[i].x + st[i + 1].x) / 2), Math.round(z))?.float ?? null;
  loft(c, st, { side: (i) => c.dent(fl(i), look.hull), bottom: look.hull, inner: look.inner, cap: look.cap, floor: look.inner, floorY: 0.07, t: 0.035, sideF: F.ribbed, innerF: F.ribbed, floorF: F.ribbed });
  const hbAt = (x: number) => 0.43 * Math.pow(Math.sin(Math.PI * clamp((x - c.xr) / (c.xf - c.xr), 0.02, 0.98)), 0.75) - 0.04;
  let ride: RideAnchors | undefined;
  const d = c.v.driverSeat();
  for (const s of c.v.parts.filter((p) => has(p, 'SEAT'))) {
    // a caned seat hung under the gunwales
    const x = s.mx - 0.12, w = hbAt(x);
    if (!c.far) c.box(c.dent(s, 0xb89058), x - 0.14, 0.24, z - w, x + 0.14, 0.27, z + w, 0.01, F.fabric);
    if (d && d.mx === s.mx) ride = { kind: 'seat', hip: [x, c.Y(0.34), z], lean: 0.05, grips: [[x + 0.35, c.Y(0.5), z + 0.26], [x + 0.35, c.Y(0.5), z - 0.26]], feet: [[x + 0.5, c.Y(0.12), z + 0.1], [x + 0.5, c.Y(0.12), z - 0.1]] };
  }
  if (!c.far) {
    // the carrying yoke amidships, and the paddle stowed along the bilge
    const xm = (c.xr + c.xf) / 2 + 0.05;
    c.box(look.cap, xm - 0.04, 0.32, z - hbAt(xm), xm + 0.04, 0.35, z + hbAt(xm), 0.01, F.ribbed);
    const pad = c.find((p) => has(p, 'MUSCLE_ARMS'));
    if (pad && pad.hp > 0) oar(c, [pad.mx + 0.75, 0.3, z + 0.12], [pad.mx - 0.55, 0.1, z + 0.16]);
  }
  return { eyeH: 0.98, dx: d?.mx ?? 0, dz: z, hasDriver: !!ride, ride };
}

function kayak(c: Ctx): Pose {
  const look = lookOf(c), F = c.F, z = (c.zl + c.zr) / 2;
  const racing = c.info.material === 'carbon';
  const B = racing ? 0.25 : 0.31, top = racing ? 0.22 : 0.26, camber = 0.07;
  // decked over, fine ends, a cockpit: nothing else is a kayak
  const st = slender(c, c.far ? 8 : 14, (t, e) => ({ hb: Math.max(0.01, B * Math.pow(Math.sin(Math.PI * t), racing ? 0.95 : 0.8)), sheer: top + 0.05 * e * e, keel: (top - 0.08) * Math.pow(e, 6) }), 0.7, 0.45, racing ? 0.01 : 0.04);
  const fl = (i: number) => c.at(Math.round((st[i].x + st[i + 1].x) / 2), Math.round(z))?.float ?? null;
  loft(c, st, { side: (i) => c.dent(fl(i), look.hull), bottom: look.bottom, inner: look.inner, cap: look.cap, floor: look.deck, floorY: null, t: 0.03, camber, sideF: look.hullF, innerF: look.hullF, floorF: look.hullF });
  const d = c.v.driverSeat();
  const seatP = c.find((p) => has(p, 'SEAT'));
  const sx = (seatP?.mx ?? d?.mx ?? (c.xr + c.xf) / 2) - 0.05, peak = top + camber + 0.012;
  let ride: RideAnchors | undefined;
  if (seatP) {
    // the cockpit: a dark well ringed by a coaming, the seat back at its after end
    const ring: V3[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      ring.push([sx + 0.05 + Math.cos(a) * 0.4, peak, z + Math.sin(a) * (B - 0.09)]);
    }
    c.face(c.tint(0x101012), ring, [0, 1, 0], F.dark);
    if (!c.far) {
      for (let i = 0; i < 10; i++) c.rod(look.cap, ring[i], ring[(i + 1) % 10], 0.022, 5, F.dark, 0.022, false);
      c.box(c.dent(seatP, 0x2a2c30), sx - 0.36, peak, z - 0.15, sx - 0.3, peak + 0.2, z + 0.15, 0.02, F.fabric);
    }
    ride = { kind: 'seat', hip: [sx - 0.12, c.Y(peak - 0.04), z], lean: -0.08, grips: [[sx + 0.3, c.Y(peak + 0.22), z + 0.32], [sx + 0.3, c.Y(peak + 0.22), z - 0.32]], feet: [[sx + 0.55, c.Y(peak - 0.02), z + 0.07], [sx + 0.55, c.Y(peak - 0.02), z - 0.07]] };
  }
  if (!c.far) {
    // deck lines forward, the paddle lashed along the after deck
    for (const dx of [0.75, 0.95]) if (sx + dx < c.xf - 0.5) c.rod(c.tint(BLACK), [sx + dx, top + camber * 0.75, z - B * 0.5], [sx + dx, top + camber * 0.75, z + B * 0.5], 0.008, 4, F.dark, 0.008, false);
    if (racing) c.face(look.trim, [[c.xr + 0.5, top + camber + 0.004, z - 0.02], [c.xf - 0.5, top + camber + 0.004, z - 0.02], [c.xf - 0.5, top + camber + 0.004, z + 0.02], [c.xr + 0.5, top + camber + 0.004, z + 0.02]], [0, 1, 0], F.light);
    const pad = c.find((p) => has(p, 'MUSCLE_ARMS'));
    // (a 2 m paddle across the cockpit would stick out of the cell either side)
    const len = Math.min(2.0, c.xf - c.xr - 0.9), xm = (c.xr + c.xf) / 2;
    if (pad && pad.hp > 0) oar(c, [xm + len / 2, top + camber * 0.4 + 0.03, z + 0.2], [xm - len / 2, top + camber * 0.4 + 0.03, z + 0.2], true);
  }
  const eng = c.find(isMotor);
  if (eng) {
    // a little motor on the after deck, its leg over the stern quarter
    const x = Math.max(eng.mx, c.xr + 0.75);
    c.box(c.dent(eng, 0x2c2e32), x - 0.22, top + 0.04, z - 0.1, x + 0.1, top + 0.3, z + 0.1, 0.04, F.fins, F.metal);
    c.box(c.tint(STEEL), x - 0.2, 0.1, z + 0.1, x - 0.14, top + 0.2, z + 0.14, 0.01);
    if (!c.far) c.rod(c.tint(0xb02a20), [x + 0.14, top + 0.12, z], [x + 0.36, top + 0.12, z], 0.07, 8, F.light);
  }
  return { eyeH: 0.86, dx: d?.mx ?? 0, dz: z, hasDriver: !!ride, ride };
}

function jetski(c: Ctx): Pose {
  const look = lookOf(c), F = c.F, z = (c.zl + c.zr) / 2;
  const top = 0.34;
  // a planing hull: full aft, pointed forward, decked; the rider's saddle and bars on a hump along it
  const st = slender(c, c.far ? 8 : 12, (t) => ({ hb: Math.max(0.02, 0.45 * Math.min(1, 0.9 + t * 0.4) * Math.pow(Math.min(1, (1 - t) * 2.6), 0.6)), sheer: top + 0.1 * t * t, keel: t > 0.6 ? 0.3 * Math.pow((t - 0.6) / 0.4, 2) : 0 }), 0.82, 0.4, 0.04);
  const fl = (i: number) => c.at(Math.round((st[i].x + st[i + 1].x) / 2), Math.round(z))?.float ?? null;
  loft(c, st, { side: (i) => c.dent(fl(i), look.hull), bottom: look.bottom, inner: look.inner, cap: look.cap, floor: look.bottom, floorY: null, t: 0.04, sideF: F.light, innerF: F.light, floorF: F.light });
  const d = c.v.driverSeat();
  const sx = d?.mx ?? Math.round((c.xr + c.xf) / 2);
  const bar = sx + 0.42, hump = (pts: [number, number][], hw: number, tint: number, f: TileFrame = F.light) => {
    // a side profile (x, y) drawn `hw` either side of the centre line
    const P3 = (g: number) => pts.map(([x, y]) => [x, y, z + g * hw] as V3);
    c.face(tint, P3(-1), [0, 0, -1], f);
    c.face(tint, P3(1), [0, 0, 1], f);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (a[1] <= top + 1e-6 && b[1] <= top + 1e-6) continue;
      c.face(tint, [[a[0], a[1], z - hw], [b[0], b[1], z - hw], [b[0], b[1], z + hw], [a[0], a[1], z + hw]], [-(b[1] - a[1]), b[0] - a[0], 0], f);
    }
  };
  const xb = c.xr + 0.12, xn = c.xf - 0.5;
  hump([[xb, top], [xn, top + 0.08], [bar + 0.35, top + 0.34], [bar + 0.05, top + 0.5], [bar - 0.1, top + 0.36], [xb + 0.1, top + 0.3]], 0.2, look.hull);
  hump([[xb + 0.12, top + 0.3], [bar - 0.14, top + 0.36], [bar - 0.16, top + 0.46], [xb + 0.3, top + 0.44], [xb + 0.1, top + 0.38]], 0.16, c.tint(0x1c1c20), F.fabric);
  if (!c.far) {
    // bars on a column, a stripe down the hood, the jet nozzle
    c.rod(c.tint(BLACK), [bar, top + 0.46, z], [bar - 0.06, top + 0.62, z], 0.03, 5, F.dark);
    c.rod(c.tint(BLACK), [bar - 0.06, top + 0.62, z - 0.3], [bar - 0.06, top + 0.62, z + 0.3], 0.018, 5, F.dark);
    c.rod(c.tint(STEEL), [c.xr + 0.02, 0.16, z], [c.xr + 0.16, 0.16, z], 0.07, 8, F.metal, 0.09);
    for (const g of [-1, 1]) c.face(look.trim, [[xb + 0.2, top + 0.1, z + g * 0.203], [bar + 0.3, top + 0.16, z + g * 0.203], [bar + 0.3, top + 0.24, z + g * 0.203], [xb + 0.2, top + 0.18, z + g * 0.203]], [0, 0, g], F.light);
  }
  const eng = c.find(isMotor);
  if (eng && eng.hp <= 0) c.box(0x151210, eng.mx - 0.2, top + 0.2, z - 0.205, eng.mx + 0.15, top + 0.33, z + 0.205, 0.01, F.dark);
  lampBox(c.tails, c.xr + 0.11, c.Y(top + 0.22), z, 0.08, 0.03, -1);
  const hasSeat = c.v.parts.some((p) => has(p, 'SEAT'));
  const ride: RideAnchors | undefined = d && hasSeat ? {
    kind: 'motorcycle', hip: [sx - 0.2, c.Y(top + 0.5), z], lean: 0.3,
    grips: [[bar - 0.06, c.Y(top + 0.62), z + 0.27], [bar - 0.06, c.Y(top + 0.62), z - 0.27]],
    feet: [[sx + 0.05, c.Y(top + 0.05), z + 0.3], [sx + 0.05, c.Y(top + 0.05), z - 0.3]],
  } : undefined;
  return { eyeH: 1.25, dx: sx, dz: z, hasDriver: !!ride, ride };
}

function scooter(c: Ctx): Pose {
  const F = c.F, q = [...c.cells.values()].find((o) => o.hull)!;
  const x = q.x, z = q.y, yc = 0.3;
  const hullP = q.float, yellow = c.dent(hullP, 0xe2b714), dark = c.tint(0x26282c);
  // a diver's tow scooter: torpedo body, shrouded propeller, a bar to hang on to
  c.rod(yellow, [x - 0.2, yc, z], [x + 0.22, yc, z], 0.15, 10, F.light);
  c.rod(yellow, [x + 0.22, yc, z], [x + 0.43, yc, z], 0.15, 10, F.light, 0.06);
  c.rod(yellow, [x - 0.34, yc, z], [x - 0.2, yc, z], 0.07, 8, F.light, 0.15);
  c.rod(dark, [x - 0.46, yc, z], [x - 0.3, yc, z], 0.2, 12, F.dark, 0.2, false, true);
  if (!c.far) {
    for (const a of [0.5, 2.07, 3.64, 5.2]) c.rod(dark, [x - 0.36, yc + Math.sin(a) * 0.07, z + Math.cos(a) * 0.07], [x - 0.36, yc + Math.sin(a) * 0.19, z + Math.cos(a) * 0.19], 0.015, 4, F.dark, 0.015, false);
    c.rod(dark, [x - 0.12, yc + 0.14, z], [x - 0.16, yc + 0.3, z], 0.02, 5, F.dark);
    // skids so it stands on the beach
    for (const s of [-1, 1]) c.rod(dark, [x - 0.15, 0.02, z + s * 0.12], [x + 0.2, 0.02, z + s * 0.12], 0.02, 4, F.dark);
    for (const s of [-1, 1]) for (const dx of [-0.1, 0.15]) c.rod(dark, [x + dx, 0.02, z + s * 0.12], [x + dx, yc - 0.1, z + s * 0.08], 0.012, 4, F.dark, 0.012, false);
  }
  c.rod(dark, [x - 0.16, yc + 0.3, z - 0.26], [x - 0.16, yc + 0.3, z + 0.26], 0.018, 5, F.dark);
  if (q.ps.some((p) => has(p, 'LIGHT') || has(p, 'CONE_LIGHT')) && !c.wrecked) lampBox(c.lamps, x + 0.44, c.Y(yc), z, 0.045, 0.045, 1);
  const ride: RideAnchors = {
    kind: 'motorcycle', hip: [x - 0.3, c.Y(0.62), z], lean: 0.45,
    grips: [[x - 0.16, c.Y(yc + 0.3), z + 0.24], [x - 0.16, c.Y(yc + 0.3), z - 0.24]],
    feet: [[x - 0.42, c.Y(0.08), z + 0.16], [x - 0.42, c.Y(0.08), z - 0.16]],
  };
  return { eyeH: 1.15, dx: x, dz: z, hasDriver: true, ride };
}

// --- build -------------------------------------------------------------------------------

export function buildBoat(v: Vehicle, L0: Layout, base: number, info: BoatInfo, far = false): ModelBuild {
  const c = new Ctx(v, L0, base, far, info);
  let deckY: number;
  let pose: Pose;
  switch (info.kind) {
    case 'canoe': pose = canoe(c); deckY = 0.07; break;
    case 'kayak': pose = kayak(c); deckY = 0.1; break;
    case 'jetski': pose = jetski(c); deckY = 0.34; break;
    case 'scooter': pose = scooter(c); deckY = 0; break;
    case 'raft': pose = raft(c); deckY = 0.3; break;
    case 'inflatable': pose = inflatable(c); deckY = 0.1; break;
    case 'hovercraft': pose = hovercraft(c); deckY = STYLES.hovercraft.deck; break;
    case 'catamaran': pose = catamaran(c); deckY = STYLES.catamaran.deck; break;
    default: pose = single(c, info.kind); deckY = STYLES[info.kind].deck;
  }
  return {
    body: null, roof: c.out(c.roof), parts: c.out(c.parts), glass: c.out(c.glass), lamps: c.out(c.lamps), tails: c.out(c.tails), beacons: c.out(c.beacons),
    skin: null, skinJob: null, skinKey: '', layout: c.L,
    eyeH: pose.eyeH, deckY, driverZ: pose.hasDriver ? pose.dz : null, driverX: pose.hasDriver ? pose.dx : undefined, eyeX: pose.hasDriver ? pose.dx + (pose.eyeDx ?? 0.05) : undefined,
    parkedLean: 0, bodyUsesParts: true, ride: pose.ride,
  };
}
