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
//    roof (and the boards / glass / doors round them) a cabin or wheelhouse with its roof in
//    the `roof` batch, a lone windscreen a console with a screen;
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
    for (const q of hull) q.cabin = !!q.roof || (!!q.wall && this.around(q).some((o) => o.hull && o.roof));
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
  constructor(c: Ctx, o: { bow: number; stern: number; sternInset?: number; bowLen?: number }) {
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
      this.zl.push(l); this.zr.push(r);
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
    if (kind === 'galleon') Object.assign(k, { hull: 0x5a3e28, bottom: 0x3a2a1e, cabin: 0x6e4c2c, roof: 0x8a6a40 });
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
    if (kind === 'catamaran') Object.assign(k, { cabin: 0x50545a, roof: 0xdcdcd6, deck: 0x9a9da0, wallF: F.light, hullF: F.light });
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
}

const STYLES: Record<'rowboat' | 'motorboat' | 'skimmer' | 'workboat' | 'patrol' | 'barge' | 'sailboat' | 'catamaran' | 'galleon' | 'cutter' | 'hovercraft', Style> = {
  rowboat: { deck: 0.2, sheer: 0.6, bulwark: 0.12, roof: 1.75, bowRise: 0.14, keelBow: 0.5, t: 0.05, bow: 0, stern: 0.86, open: true },
  motorboat: { deck: 0.28, sheer: 0.8, bulwark: 0.15, roof: 1.8, bowRise: 0.14, keelBow: 0.45, t: 0.06, bow: 0, stern: 0.94, open: true },
  skimmer: { deck: 0.4, sheer: 0.5, bulwark: 0.3, roof: 0.7, bowRise: 0, keelBow: 0.4, t: 0.06, bow: 0, stern: 0.94, open: false },
  workboat: { deck: 0.45, sheer: 0.72, bulwark: 0.42, roof: 2.0, bowRise: 0.3, keelBow: 0.45, t: 0.07, bow: 0, stern: 0.94, open: false },
  patrol: { deck: 0.55, sheer: 0.72, bulwark: 0.5, roof: 2.0, bowRise: 0.35, keelBow: 0.4, t: 0.08, bow: 0, stern: 0.95, open: false },
  barge: { deck: 0.3, sheer: 1.0, bulwark: 0.2, roof: 2.0, bowRise: 0, keelBow: 0.6, t: 0.22, bow: 0.88, stern: 0.88, open: false },
  sailboat: { deck: 0.85, sheer: 0.98, bulwark: 0.5, roof: 1.95, bowRise: 0.4, keelBow: 0.4, t: 0.09, bow: 0, stern: 0.9, open: false },
  catamaran: { deck: 1.0, sheer: 1.0, bulwark: 0.55, roof: 2.0, bowRise: 0, keelBow: 0.5, t: 0.08, bow: 0.72, stern: 1, open: false },
  galleon: { deck: 1.3, sheer: 1.45, bulwark: 0.75, roof: 2.0, bowRise: 0.9, keelBow: 0.45, t: 0.12, bow: 0, stern: 0.88, open: false },
  cutter: { deck: 1.25, sheer: 1.35, bulwark: 0.7, roof: 2.1, bowRise: 0.85, keelBow: 0.35, t: 0.1, bow: 0, stern: 0.96, open: false },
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
  const posts = new Set<string>();
  const post = (x: number, z: number, y0: number, y1: number, tint: number) => {
    const [px, pz] = P.clip(x, z, 0.05), k = `${px.toFixed(2)},${pz.toFixed(2)}`;
    if (posts.has(k) || c.far) return;
    posts.add(k);
    c.box(tint, px - 0.04, y0, pz - 0.04, px + 0.04, y1, pz + 0.04, 0.01, F.dark);
  };
  /** A cell edge as a plan segment, pulled onto the outline where it faces open water. */
  const edge = (q: Cell, dx: number, dy: number): [P2, P2, V3] | null => {
    const m = 0.02;
    let A: P2, B: P2;
    if (dy) { A = P.clip(q.x - 0.5, q.y + dy * 0.5, m); B = P.clip(q.x + 0.5, q.y + dy * 0.5, m); }
    else { A = P.clip(q.x + dx * 0.5, q.y - 0.5, m); B = P.clip(q.x + dx * 0.5, q.y + 0.5, m); }
    return Math.hypot(B[0] - A[0], B[1] - A[1]) < 0.05 ? null : [A, B, [dx, 0, dy]];
  };
  const cabinPaint = (p: VehiclePart | null) => c.dent(p, look.cabin);
  const roofed = (q: Cell | undefined): boolean => !!q && q.hull && q.cabin && !c.wrecked && (q.roof ? q.roof.hp > 0 : c.around(q).some((o) => o.roof && o.roof.hp > 0));
  /** One wall of a cell along an edge: `ext` = on the hull's side (it stands on the gunwale, not the deck). */
  const wall = (q: Cell, dx: number, dy: number, ext: boolean, top: number | null) => {
    const e = edge(q, dx, dy);
    if (!e || !q.wall) return;
    const [A, B, out] = e, p = q.wp!, dead = p.hp <= 0;
    const foot: P2 = ext ? [P.sheer(A[0]) - 0.01, P.sheer(B[0]) - 0.01] : [deck, deck];
    const rail: P2 = ext ? [P.sheer(A[0]) + S.bulwark, P.sheer(B[0]) + S.bulwark] : [deck + 0.9, deck + 0.9];
    const up = (h: number): P2 => [h, h];
    const full = top ?? Math.max(rail[0], rail[1]) + 0.75;
    if (q.wall === 'half') {
      // a destroyed bulwark is a gap with a splintered stub
      if (dead) c.slab(c.dent(p, look.hull), A, B, foot, [lerp(foot[0], rail[0], 0.3), lerp(foot[1], rail[1], 0.45)], TH, out, look.wallF);
      else {
        c.slab(top === null ? look.hull : cabinPaint(p), A, B, foot, rail, TH, out, look.wallF);
        if (!c.far) c.slab(look.cap, A, B, rail, [rail[0] + 0.04, rail[1] + 0.04], TH + 0.03, out, F.metal);
      }
    } else if (q.wall === 'full') {
      c.slab(cabinPaint(p), A, B, foot, dead ? [lerp(foot[0], full, 0.55), lerp(foot[1], full, 0.3)] : up(full), TH, out, look.wallF);
      if (c.info.kind === 'galleon' && ext && dx < 0 && !dead && top !== null && !c.far) {
        // the great cabin's stern lights: leaded panes in gilt frames across the transom
        const y0 = Math.max(foot[0], foot[1]) + 0.75, w = (a: number, b: number, lo: number, hi: number, o: number, tint: number, f: TileFrame) => {
          const p0 = mix2(A, B, a), p1 = mix2(A, B, b);
          c.face(tint, [[p0[0] - o, y0 + lo, p0[1]], [p1[0] - o, y0 + lo, p1[1]], [p1[0] - o, y0 + hi, p1[1]], [p0[0] - o, y0 + hi, p0[1]]], [-1, 0, 0], f);
        };
        w(0.12, 0.88, -0.06, 0.76, 0.008, c.tint(0xb8923c), F.metal);
        w(0.18, 0.82, 0, 0.7, 0.014, c.tint(0x1c2c3c), F.dark);
        w(0.485, 0.515, 0, 0.7, 0.018, c.tint(0xb8923c), F.metal);
      }
    } else if (q.wall === 'glass') {
      const sill = Math.max(foot[0], foot[1], deck + 0.95), head = top === null ? sill + 0.55 : full - 0.14;
      c.slab(cabinPaint(null), A, B, foot, up(sill), TH, out, look.wallF);
      if (!dead) c.pane(A, B, sill, head, out);
      if (top !== null) c.slab(cabinPaint(null), A, B, up(head), up(full), TH, out, look.wallF);
      for (const E of [A, B]) post(E[0], E[1], sill, top === null ? head : full, look.trim);
    } else {
      // a door (or a gate in the bulwark): the leaf when shut, the opening when open or broken off
      const head = top === null ? Math.max(rail[0], rail[1]) : full - 0.14;
      if (top !== null) c.slab(cabinPaint(null), A, B, up(head), up(full), TH, out, look.wallF);
      if (!p.open && !dead) {
        const a = mix2(A, B, 0.06), b = mix2(A, B, 0.94);
        c.slab(shade(cabinPaint(null), 0.72), a, b, top === null ? foot : up(Math.max(foot[0], foot[1])), top === null ? rail : up(head), TH * 0.7, out, look.wallF);
        if (!c.far) {
          const h = mix2(a, b, 0.8), o: V3 = [out[0] * 0.03, 0, out[2] * 0.03];
          c.box(c.tint(0xb0a060), h[0] + o[0] - 0.025, lerp(foot[0], head, 0.5), h[1] + o[2] - 0.025, h[0] + o[0] + 0.025, lerp(foot[0], head, 0.5) + 0.05, h[1] + o[2] + 0.025, 0.01, F.chrome);
        }
      }
      for (const E of [A, B]) post(E[0], E[1], Math.max(foot[0], foot[1]), head, look.trim);
    }
  };
  /** A wall cell with no outside edge: a bulkhead / gun tub / windscreen through its middle, toward its wall neighbours. */
  const through = (q: Cell, top: number | null) => {
    const p = q.wp!, dead = p.hp <= 0;
    const nb = DIRS.map(([dx, dy]) => c.at(q.x + dx, q.y + dy)).map((o) => !!o?.hull && !!o.wall);
    // alone, or the end of a run: carry on to the far edge so the run closes its cell
    const count = nb.filter(Boolean).length;
    const run = (i: number) => nb[i] || (count === 0 && i >= 2) || (count === 1 && nb[i ^ 1]);
    const h = q.wall === 'half' ? deck + 0.9 : top ?? deck + (q.wall === 'glass' ? 0.8 : 1.6);
    for (let i = 0; i < 4; i++) {
      if (!run(i)) continue;
      const [dx, dy] = DIRS[i];
      const A: P2 = [q.x, q.y], B: P2 = P.clip(q.x + dx * 0.5, q.y + dy * 0.5, 0.02);
      const out: V3 = dx ? [0, 0, 1] : [1, 0, 0];
      // centre the slab on the cell's middle line
      const off = TH / 2, A2: P2 = [A[0] + out[0] * off, A[1] + out[2] * off], B2: P2 = [B[0] + out[0] * off, B[1] + out[2] * off];
      if (q.wall === 'door') {
        if (!p.open && !dead) c.slab(shade(cabinPaint(null), 0.72), A2, B2, [deck, deck], [h - 0.14, h - 0.14], TH * 0.7, out, look.wallF);
        if (top !== null) c.slab(cabinPaint(null), A2, B2, [h - 0.14, h - 0.14], [h, h], TH, out, look.wallF);
      } else if (q.wall === 'glass') {
        // a console with a screen on it (motor boats), or a glazed bulkhead under a roof
        const sill = top === null ? h : deck + 0.95;
        c.slab(cabinPaint(null), A2, B2, [deck, deck], [sill, sill], top === null ? 0.2 : TH, out, look.wallF);
        if (!dead) c.pane(A2, B2, sill, top === null ? sill + 0.5 : h - 0.14, out);
        if (top !== null) c.slab(cabinPaint(null), A2, B2, [h - 0.14, h - 0.14], [h, h], TH, out, look.wallF);
      } else c.slab(cabinPaint(p), A2, B2, [deck, deck], dead ? [lerp(deck, h, 0.4), lerp(deck, h, 0.25)] : [h, h], TH, out, look.wallF);
    }
    if (q.wall === 'glass' && top === null && !dead && !c.far) {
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
    for (const [dx, dy] of DIRS) {
      const o = c.at(q.x + dx, q.y + dy), ext = !o?.hull;
      if (q.cabin ? !ext && o!.cabin : !ext) continue;
      wall(q, dx, dy, ext, q.cabin ? roofY : null);
      drawn = true;
    }
    if (!drawn && (q.cabin || !elbow(q))) through(q, q.cabin && roofed(q) ? roofY : null);
  }

  // roofs (their own batch: the top-down view lifts them off), posts under their free corners
  for (const q of cells) {
    if (!roofed(q)) continue;
    const cloth = !!q.roof && /cloth/.test(q.roof.def.id);
    const tint = cloth ? look.canvas : look.roof, g = c.roof.get(tint);
    const y0 = cloth ? roofY + 0.04 : roofY, y1 = roofY + 0.08;
    const k = (dx: number, dy: number): V3 => { const [x, z] = P.clip(q.x + dx * 0.5, q.y + dy * 0.5); return [x, 0, z]; };
    const at = (p: V3, y: number): V3 => [p[0], y, p[2]];
    const a = k(-1, -1), b = k(1, -1), d = k(1, 1), e = k(-1, 1);
    c.face(g, [at(a, y1), at(b, y1), at(d, y1), at(e, y1)], [0, 1, 0], cloth ? F.fabric : F.metal);
    c.face(g, [at(a, y0), at(b, y0), at(d, y0), at(e, y0)], [0, -1, 0], cloth ? F.fabric : F.metal);
    for (const [dx, dy] of DIRS) {
      if (roofed(c.at(q.x + dx, q.y + dy))) continue;
      const [p0, p1] = dy ? [k(-1, dy), k(1, dy)] : [k(dx, -1), k(dx, 1)];
      c.face(g, [at(p0, y0 - (cloth ? 0.12 : 0)), at(p1, y0 - (cloth ? 0.12 : 0)), at(p1, y1), at(p0, y1)], [dx, 0, dy], cloth ? F.fabric : F.metal);
    }
    for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      // a free corner of the roof: one or three of the four cells round it are under it
      const n = [[0, 0], [cx, 0], [0, cy], [cx, cy]].filter(([dx, dy]) => roofed(c.at(q.x + dx, q.y + dy))).length;
      if (n === 1 || n === 3) post(q.x + cx * 0.5, q.y + cy * 0.5, deck, roofY, cloth ? c.tint(0xb8bcc0) : look.trim);
    }
  }
  // a wooden ship's cabin top is a deck of its own: a rail round it (the tall stern of a galleon)
  if (c.info.kind === 'galleon' && !c.far) for (const q of cells) {
    if (!roofed(q)) continue;
    for (const [dx, dy] of DIRS) {
      if (roofed(c.at(q.x + dx, q.y + dy))) continue;
      const e = edge(q, dx, dy);
      if (!e) continue;
      const g = c.roof.get(look.hull);
      c.slab(g, e[0], e[1], [roofY + 0.08, roofY + 0.08], [roofY + 0.5, roofY + 0.5], 0.06, e[2], F.ribbed);
      c.slab(c.roof.get(c.tint(0xb8923c)), e[0], e[1], [roofY + 0.5, roofY + 0.5], [roofY + 0.56, roofY + 0.56], 0.09, e[2], F.metal);
    }
  }

  const topOf = (q: Cell) => (roofed(q) ? roofY + 0.08 : deck);
  const drv = helm(c);
  const sternCol = P.c0;
  let ride: RideAnchors | undefined;
  const thwarts = new Set<number>();
  for (const q of cells) {
    const { x, y, ps } = q;
    const find = (f: string) => ps.find((p) => has(p, f));
    if (!c.far) {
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
      const scoop = find('SCOOP');
      if (scoop) c.box(c.dent(scoop, 0x2a2c30), P.xf - 0.5, 0.08, P.zL(P.xf - 0.5) + 0.25, P.xf - 0.2, 0.3, P.zR(P.xf - 0.5) - 0.25, 0.03, F.fins);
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
    if (pad && !c.far && pad.hp > 0) {
      if (S.open) {
        // oars shipped: laid on the thwarts along the inside of each gunwale, blades aft (out in
        // their rowlocks they would reach a metre past the cells), the rowlocks standing empty
        for (const s of [-1, 1]) {
          const xa = Math.min(x + 0.9, P.xf - 0.9), xb = Math.max(P.xr + 0.25, x - 1.2);
          const zin = (xx: number) => (s < 0 ? P.zL(xx) : P.zR(xx)) - s * (S.t + 0.1);
          const z = s < 0 ? Math.max(zin(xa), zin(xb)) : Math.min(zin(xa), zin(xb));
          const side = s < 0 ? P.zL(x + 0.2) : P.zR(x + 0.2), sh = P.sheer(x + 0.2);
          c.rod(STEEL, [x + 0.2, sh, side - s * 0.03], [x + 0.2, sh + 0.07, side - s * 0.03], 0.02, 4);
          oar(c, [xa, deck + 0.37, z], [xb, deck + 0.37, z]);
        }
      } else oar(c, [x + 0.4, deck + 0.05, y + 0.3], [x - 0.45, deck + 0.05, y + 0.38]);
    }
  }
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
      if (!c.far) {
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
  return { eyeH: deck + (S.open ? 1.1 : 1.2), dx: d?.mx ?? 0, dz: d?.my ?? 0, eyeDx: -0.12, hasDriver: !!d && hasSeat, ride };
}

const mix2 = (a: P2, b: P2, t: number): P2 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];

// --- single hulls: rowboats to cutters ---------------------------------------------------

/** Stations for a hull under the platform: sheer rising to the bow, the keel raked up to the stem. */
function hullStations(P: Plat, S: Style, o: { bothEnds?: boolean; chine?: number; cf?: number } = {}): Sta[] {
  const n = P.n, len = P.xf - P.xr;
  const Tb = clamp(len * 0.4, 1, 5), Tk = clamp(len * 0.3, 1, 4);
  const sheer = (x: number) => S.sheer + S.bowRise * Math.pow(Math.max(0, 1 - (P.xf - x) / Tb), 2);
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
    return { x, zl: P.zL(x), zr: P.zR(x), keel: k, chine: k + (s - k) * (o.chine ?? 0.2), cf: o.cf ?? 0.86, sheer: s };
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
  if (c.far) return;
  const strip = (x0: number, x1: number, f0: number, f1: number, tint: number, off = 0.012, lean = 0, f: TileFrame = F.light) => {
    for (const g of [-1, 1]) c.face(tint, [sidePoint(P, st, x0, f0, g, off), sidePoint(P, st, x1, f0, g, off), sidePoint(P, st, x1 + lean, f1, g, off), sidePoint(P, st, x0 + lean, f1, g, off)], [0, 0.1, g], f);
  };
  for (let k = 0; k < P.n; k++) {
    const x0 = P.xs[k], x1 = P.xs[k + 1];
    // rubbing strake under the gunwale
    strip(x0, x1, 0.86, 0.97, look.cap, 0.015, 0, F.metal);
    if (c.info.kind === 'galleon') {
      // the ochre wale, and a gun port in every column that isn't bow or stern
      strip(x0, x1, 0.52, 0.66, c.tint(0xb8923c), 0.012, 0, F.metal);
      if (k > 1 && k < P.n - 3) strip(x0 + 0.34, x0 + 0.66, 0.24, 0.48, c.tint(0x1a1512), 0.014, 0, F.dark);
    }
    for (const g of [-1, 1]) {
      // a staved-in plank where the hull part on this side is destroyed
      const fl = c.at(P.c0 + k, g < 0 ? P.lo[k] : P.hi[k])?.float;
      if (!fl || fl.hp > 0) continue;
      const pt = (dx: number, f: number) => sidePoint(P, st, x0 + dx, f, g, 0.016);
      c.face(0x151210, [pt(0.25, 0.3), pt(0.5, 0.18), pt(0.78, 0.38), pt(0.7, 0.72), pt(0.42, 0.8), pt(0.3, 0.6)], [0, 0.1, g], F.dark);
    }
  }
  if (look.slash !== null && P.n >= 4) {
    // the service slash: a broad band and a narrow one, leaning forward, a third of the way back from the bow
    const xa = P.xf - Math.max(1.8, (P.xf - P.xr) * 0.36), w = Math.min(1.1, (P.xf - P.xr) * 0.08);
    strip(xa, xa + w, 0.04, 0.84, look.slash, 0.013, w * 0.9);
    strip(xa + w * 1.25, xa + w * 1.55, 0.04, 0.84, shade(look.slash, 0.55), 0.013, w * 0.9);
  }
}

function single(c: Ctx, kind: keyof typeof STYLES): Pose {
  const S = STYLES[kind], look = lookOf(c);
  // an outboard needs the transom's width of its cell to hang in
  const motorAft = S.open && c.v.parts.some((p) => isMotor(p) && p.mx === Math.round(c.xr + 0.5));
  const P = new Plat(c, { bow: S.bow, stern: S.stern, sternInset: motorAft ? 0.24 : 0 });
  const barge = kind === 'barge';
  const st = hullStations(P, S, { bothEnds: barge, cf: barge ? 0.95 : 0.86, chine: barge ? 0.12 : 0.2 });
  monoHull(c, P, S, look, st);
  if (barge && !c.far) {
    // mooring bitts on the side decks, a rust streak of a hold
    for (const x of [P.xr + 0.7, P.xf - 0.7]) for (const g of [-1, 1]) {
      const z = (g < 0 ? P.zL(x) : P.zR(x)) - g * S.t * 0.5;
      for (const dx of [-0.12, 0.12]) c.rod(c.tint(0xb8a020), [x + dx, P.sheer(x), z], [x + dx, P.sheer(x) + 0.22, z], 0.045, 6);
    }
  }
  if (kind === 'cutter' || kind === 'patrol') mastAndRadar(c, P, S, look);
  if (kind === 'galleon' && !c.far && !c.wrecked) {
    // the stern lantern on its iron crook over the taffrail
    const z = (P.zl[0] + P.zr[0]) / 2, y = S.deck + S.roof + 0.56;
    c.rod(c.roof.get(c.tint(BLACK)), [P.xr + 0.12, y, z], [P.xr + 0.12, y + 0.5, z], 0.025, 5, c.F.dark);
    c.box(c.roof.get(c.tint(0xb8923c)), P.xr + 0.02, y + 0.5, z - 0.1, P.xr + 0.22, y + 0.56, z + 0.1, 0.03, c.F.metal);
    c.box(c.roof.get(c.tint(0xb8923c)), P.xr + 0.02, y + 0.8, z - 0.1, P.xr + 0.22, y + 0.88, z + 0.1, 0.05, c.F.metal);
    c.lamps.box(P.xr + 0.05, c.Y(y + 0.56), z - 0.07, P.xr + 0.19, c.Y(y + 0.8), z + 0.07, 63, c.F.light, c.F.light, c.Y(y + 0.56));
  }
  return fitOut(c, P, S, look);
}

/** A signal mast with a radar bar on the wheelhouse roof: what makes a grey box a patrol craft. */
function mastAndRadar(c: Ctx, P: Plat, S: Style, look: Look): void {
  if (c.far || c.wrecked) return;
  const roofs = [...c.cells.values()].filter((q) => q.hull && q.roof && q.roof.hp > 0);
  if (!roofs.length) return;
  const x = Math.min(...roofs.map((q) => q.x)) + 0.1, zs = roofs.map((q) => q.y);
  const z = (Math.min(...zs) + Math.max(...zs)) / 2, y = P.deck + S.roof + 0.08;
  const g = c.roof.get(look.trim);
  const h = c.info.kind === 'cutter' ? 2.6 : 1.5;
  c.rod(g, [x, y, z], [x, y + h, z], 0.06, 6, c.F.dark, 0.035);
  c.rod(g, [x, y + h * 0.7, z - 0.7], [x, y + h * 0.7, z + 0.7], 0.025, 4, c.F.dark);
  for (const s of [-1, 1]) c.rod(g, [x - 0.5, y, z + s * 0.35], [x, y + h * 0.55, z], 0.025, 4, c.F.dark);
  c.box(c.roof.get(c.tint(0xe8e8e2)), x + 0.02, y + h * 0.42, z - 0.5, x + 0.14, y + h * 0.42 + 0.1, z + 0.5, 0.03, c.F.light);
  c.rod(g, [x + 0.08, y + h * 0.42 - 0.12, z], [x + 0.08, y + h * 0.42, z], 0.05, 6, c.F.dark);
}

// --- catamaran ---------------------------------------------------------------------------

function catamaran(c: Ctx): Pose {
  const S = STYLES.catamaran, look = lookOf(c);
  const P = new Plat(c, { bow: S.bow, stern: S.stern, bowLen: 1.6 });
  P.deck = S.deck;
  P.sheer = () => S.sheer;
  const bands = floatBands(c.v, c.v.parts.filter((p) => has(p, 'FLOATS')));
  if (bands.length !== 2) throw new Error(`buildBoat: catamaran ${c.v.protoId} has ${bands.length} hulls`);
  const under = S.deck - 0.16;
  const inner: number[] = [];
  for (const [ya, yb] of bands) {
    // each hull: a slim loft under its band of floats, fine at the bow, a little tucked at the stern
    const mid = (ya + yb) / 2, hbMax = (yb - ya + 1) / 2 - 0.04, out = mid < (c.zl + c.zr) / 2 ? -1 : 1;
    inner.push(mid - out * hbMax);
    const xs: number[] = [];
    for (let x = P.xr; x < P.xf - 1e-6; x += 0.5) xs.push(x);
    xs.push(P.xf);
    const st: Sta[] = xs.map((x) => {
      const d = P.xf - x, a = x - P.xr;
      const hb = Math.max(0.03, hbMax * Math.min(1, Math.pow(d / 2.6, 0.7)) * Math.min(1, 0.8 + a * 0.2));
      // the outer side follows the deck edge so nothing overhangs open water
      const lim = out < 0 ? P.zL(x) : P.zR(x);
      const m = out < 0 ? Math.max(mid, lim + hb) : Math.min(mid, lim - hb);
      const keel = d < 2.2 ? S.sheer * 0.45 * Math.pow(1 - d / 2.2, 2) : a < 1 ? 0.18 * (1 - a) : 0;
      return { x, zl: m - hb, zr: m + hb, keel, chine: keel + (S.sheer - keel) * 0.3, cf: 0.7, sheer: S.sheer };
    });
    const flOf = (i: number) => c.at(Math.round((st[i].x + st[i + 1].x) / 2), out < 0 ? ya : yb)?.float ?? null;
    loft(c, st, { side: (i) => c.dent(flOf(i), look.hull), bottom: look.bottom, inner: look.inner, cap: look.cap, floor: look.deck, floorY: null, t: S.t, sideF: look.hullF, innerF: look.hullF, floorF: look.deckF });
  }
  // the bridge deck: a slab over both hulls, its underside the tunnel roof
  plate(c, look.deck, P, 0, S.deck, true, look.deckF);
  band(c, look.hull, P, 0, under, 0, S.deck, true, look.hullF);
  const [il, ir] = inner.sort((a, b) => a - b);
  c.face(look.bottom, [[P.xr, under, il], [P.xf, under, il], [P.xf, under, ir], [P.xr, under, ir]], [0, -1, 0], c.F.metal);
  if (!c.far) for (const g of [-1, 1]) {
    // a red cove line along each topside
    const z = g < 0 ? c.zl : c.zr;
    c.face(look.trim, [[P.xr + 0.3, S.deck - 0.3, z - g * 0.045 + g * 0.06], [P.xf - 2.2, S.deck - 0.3, z - g * 0.045 + g * 0.06], [P.xf - 2.2, S.deck - 0.22, z - g * 0.045 + g * 0.06], [P.xr + 0.3, S.deck - 0.22, z - g * 0.045 + g * 0.06]], [0, 0, g], c.F.light);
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
