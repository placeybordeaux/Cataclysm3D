import type * as THREE from 'three';
import { has, type Vehicle, type VehiclePart } from '../game/vehicle';
import { GeomBuilder, type V3 } from './geometry';
import type { Layout } from './vehicleLayout';
import { Batches, chamferBox, faceNormal, hash, partFrames, tube } from './vehicleGeom';
import { darkenC, lampBox, steeringWheel, type ModelBuild } from './vehicleModel';
import { extrude } from './vehicleTank';
import { wheelRuns } from './vehicleFrame';
import { rimGrips, type RideAnchors } from './vehicleRider';
import type { TileFrame } from './textureSource';

// The "model" look for rail vehicles: BN's passenger car, electric tram, coal hopper, the
// motorized draisines, the miniature (park) train loco and the hand trolley. Their templates
// are frames (collision is the cells), and the frame look drew them as a grid of tiles on
// road tyres: a passenger car was a field of plates with seats on it.
//
// What gets drawn is read from the parts, never the prototype id:
//  - a rail vehicle is one whose every wheel is a RAIL wheel. The rails run along mount x: BN
//    puts the wheels of an axle in the same column (the 2-seat draisine is 3 long and 5 wide,
//    its wheels at x = +-1 on rows y = -1 and 3), so axles lie across and nothing is turned;
//  - running gear: flanged steel wheels on axles at the wheel cells (the flange toward the
//    middle of the gauge, both sides on a centre rail), a bogie where two wheel cells follow
//    each other along a rail, an axlebox on a leaf spring otherwise, solebars over the wheel
//    rows, buffers and a coupler at both ends. A lone "pair of wheels" part on a one-rail grid
//    (the trolley, the miniature loco) is an axle with a wheel either side;
//  - the kind: one or two cells are a ride-on loco (an engine) or a hand trolley; four or more
//    open cargo cells make a hopper (with whatever cab and engine hood the grid has in front);
//    a grid that is mostly roofed is a carriage, a tram if it has controls; anything else is a
//    draisine: an open deck with benches, an engine box and end rails;
//  - the carbody is fitted to the cells: every wall cell (boards, windows, doors, half boards)
//    draws its panel on the grid's outside edge, the roof arches over the rows that still have
//    a roof part, benches stand on the seat cells, the engine and tanks where BN has them.
//    BN gives the tram an electric motor and a storage battery but no pantograph or pole, so it
//    gets a roof equipment box and none is invented.
// A wreck (half its parts destroyed) is drawn burnt with the glass out and the load gone; a
// broken board is a dark dented stump, broken glass is missing, a dead roof row is open sky, a
// dead wheel is rusted and sunk.
//
// Like the tanks and the work machines, the body covers the cells it collides with and stays
// inside them: buffers and couplers end at the cell edge, the end walls sit a hand in from it.
//
// Local frame as vehicleMesh.ts: X = mount x (forward), Z = mount y (right), Y = metres above
// the ground (+ `base`, the z-level's floor).

export type RailKind = 'coach' | 'tram' | 'hopper' | 'draisine' | 'loco' | 'trolley';

export interface RailInfo {
  kind: RailKind;
}

const STEEL = 0x6c6e72, TREAD = 0xa4a6aa, RUST = 0x5a4034, BLACK = 0x232325, UNDER = 0x2e2e31;
const CREAM = 0xd6ccaa, ROOF_GREY = 0x5e6064, TIMBER = 0x8a6a42, COAL = 0x26262a, BRASS = 0xb08a3a;

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const key = (mx: number, my: number) => (mx + 512) * 1024 + (my + 512);

type WallKind = 'board' | 'glass' | 'door' | 'half';

/** What stands in a cell as a wall, if anything (the same reading as the frame look's). */
function wallOf(ps: VehiclePart[]): { kind: WallKind; part: VehiclePart } | null {
  const door = ps.find((p) => has(p, 'OPENABLE') && has(p, 'OBSTACLE'));
  if (door) return { kind: 'door', part: door };
  const glass = ps.find((p) => has(p, 'WINDSHIELD') || (has(p, 'WINDOW') && !has(p, 'OPENABLE')));
  if (glass) return { kind: 'glass', part: glass };
  const board = ps.find((p) => has(p, 'FULL_BOARD'));
  if (board) return { kind: 'board', part: board };
  const half = ps.find((p) => has(p, 'HALF_BOARD'));
  if (half) return { kind: 'half', part: half };
  return null;
}

/** An open load space: cargo that isn't a seat, a door pocket or an aisle locker. */
const isBin = (p: VehiclePart) => has(p, 'CARGO') && !has(p, 'SEAT') && !has(p, 'OBSTACLE') && !has(p, 'AISLE');

/** Cells of the open-topped load block (no roof over them), as mount keys. */
function binCells(v: Vehicle): Set<number> {
  const out = new Set<number>();
  for (const p of v.parts) if (isBin(p) && !v.partsAt(p.mx, p.my).some((q) => has(q, 'ROOF'))) out.add(key(p.mx, p.my));
  return out;
}

/** Is this (frame) grid a rail vehicle, and which? null = not one: it stays a frame. Read from the parts, never the prototype id. */
export function railCar(v: Vehicle): RailInfo | null {
  const ws = v.wheels;
  // A road vehicle with one rail wheel bolted on still drives on its tyres: all of them, or none.
  if (!ws.length || !ws.every((w) => has(w, 'RAIL'))) return null;
  let mounts = 0, roofed = 0;
  for (const k of v.mounts()) {
    mounts++;
    if (v.partsAt(Math.floor(k / 1024) - 512, (k % 1024) - 512).some((p) => has(p, 'ROOF'))) roofed++;
  }
  if (mounts <= 2) return { kind: v.engines.length ? 'loco' : 'trolley' };
  if (binCells(v).size >= 4) return { kind: 'hopper' };
  // The tram's roof parts cover its inside cells only (15 of 35): a third is "mostly roofed".
  if (roofed * 3 >= mounts) return { kind: v.controls() ? 'tram' : 'coach' };
  return { kind: 'draisine' };
}

// --- solids ------------------------------------------------------------------------------

/** Quad wound to face away from `ref` (toward it with `inside`: the inner skin of a hopper). */
function quadRef(g: GeomBuilder, ref: V3, a: V3, b: V3, d: V3, e: V3, f: TileFrame, uv: readonly number[], inside = false): void {
  const n = faceNormal(a, b, d);
  const m: V3 = [(a[0] + d[0]) / 2 - ref[0], (a[1] + d[1]) / 2 - ref[1], (a[2] + d[2]) / 2 - ref[2]];
  if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] >= 0 !== inside) g.quad(a, b, d, e, n, uv, f);
  else g.quad(e, d, b, a, [-n[0], -n[1], -n[2]], [uv[2], uv[3], uv[0], uv[1]], f);
}

function triRef(g: GeomBuilder, ref: V3, a: V3, b: V3, d: V3, f: TileFrame, inside = false): void {
  const n = faceNormal(a, b, d);
  const m: V3 = [(a[0] + b[0] + d[0]) / 3 - ref[0], (a[1] + b[1] + d[1]) / 3 - ref[1], (a[2] + b[2] + d[2]) / 3 - ref[2]];
  const uv = [a[0], a[2], b[0], b[2], d[0], d[2]];
  if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] >= 0 !== inside) g.tri(a, b, d, n, uv, f, [1, 1, 1]);
  else g.tri(d, b, a, [-n[0], -n[1], -n[2]], [uv[4], uv[5], uv[2], uv[3], uv[0], uv[1]], f, [1, 1, 1]);
}

/** A cylinder from a to b with capped ends (wheels, axles, boilers, tanks; shared with vehicleTanker.ts). */
export function cyl(g: GeomBuilder, a: V3, b: V3, r: number, f: TileFrame, cap: TileFrame, sides = 10): void {
  tube(g, a, b, r, f, sides);
  const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(d[0], d[1], d[2]) || 1;
  const w: V3 = [d[0] / len, d[1] / len, d[2] / len];
  const up: V3 = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let u: V3 = [up[1] * w[2] - up[2] * w[1], up[2] * w[0] - up[0] * w[2], up[0] * w[1] - up[1] * w[0]];
  const ul = Math.hypot(...u);
  u = [u[0] / ul, u[1] / ul, u[2] / ul];
  const vv: V3 = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  for (const e of [a, b]) for (let i = 0; i < sides; i++) {
    const p = (k: number): V3 => {
      const t = (k / sides) * Math.PI * 2, cs = Math.cos(t) * r, sn = Math.sin(t) * r;
      return [e[0] + u[0] * cs + vv[0] * sn, e[1] + u[1] * cs + vv[1] * sn, e[2] + u[2] * cs + vv[2] * sn];
    };
    triRef(g, mid, e, p(i), p(i + 1), cap);
  }
}

/** A convex cross-section (z, y) extruded along x0..x1: roofs. The end caps are optional (a run of roof rows only closes where it stops). */
function extrudeX(g: GeomBuilder, loop: [number, number][], x0: number, x1: number, side: TileFrame, cap: TileFrame, capLo = true, capHi = true): void {
  const n = loop.length;
  const cz = loop.reduce((s, p) => s + p[0], 0) / n, cy = loop.reduce((s, p) => s + p[1], 0) / n;
  const c: V3 = [(x0 + x1) / 2, cy, cz];
  let run = 0;
  for (let i = 0; i < n; i++) {
    const [az, ay] = loop[i], [bz, by] = loop[(i + 1) % n];
    const len = Math.hypot(bz - az, by - ay);
    quadRef(g, c, [x0, ay, az], [x1, ay, az], [x1, by, bz], [x0, by, bz], side, [x0, run, x1, run + len]);
    run += len;
  }
  for (const [x, on] of [[x0, capLo], [x1, capHi]] as const) {
    if (!on) continue;
    for (let i = 0; i < n; i++) {
      const [az, ay] = loop[i], [bz, by] = loop[(i + 1) % n];
      triRef(g, c, [x, cy, cz], [x, ay, az], [x, by, bz], cap);
    }
  }
}

interface Rect { x0: number; x1: number; z0: number; z1: number; y: number }

/** The four sloped (or upright) sides between a rectangle at one height and another above it. */
function frustum(g: GeomBuilder, lo: Rect, hi: Rect, f: TileFrame, inside = false): void {
  const ref: V3 = [(lo.x0 + lo.x1 + hi.x0 + hi.x1) / 4, (lo.y + hi.y) / 2, (lo.z0 + lo.z1 + hi.z0 + hi.z1) / 4];
  const ring = (r: Rect): V3[] => [[r.x0, r.y, r.z0], [r.x1, r.y, r.z0], [r.x1, r.y, r.z1], [r.x0, r.y, r.z1]];
  const a = ring(lo), b = ring(hi);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const len = Math.hypot(a[j][0] - a[i][0], a[j][2] - a[i][2]);
    quadRef(g, ref, a[i], a[j], b[j], b[i], f, [0, lo.y, len, hi.y], inside);
  }
}

// --- build -------------------------------------------------------------------------------

type Frames = ReturnType<typeof partFrames>;

/** Everything the per-kind builders share: batches, extents, paint, lifted primitives. */
class Ctx {
  readonly F: Frames = partFrames();
  readonly parts = new Batches();
  readonly roof = new Batches();
  readonly glass = new GeomBuilder();
  readonly lamps = new GeomBuilder();
  readonly tails = new GeomBuilder();
  readonly cells: [number, number][] = [];
  private readonly set = new Set<number>();
  readonly xr: number; readonly xf: number; readonly zl: number; readonly zr: number; readonly zc: number;
  readonly wrecked: boolean;
  constructor(readonly v: Vehicle, readonly base: number, readonly far: boolean) {
    for (const k of v.mounts()) {
      this.cells.push([Math.floor(k / 1024) - 512, (k % 1024) - 512]);
      this.set.add(k);
    }
    if (!this.cells.length) throw new Error('buildRail: a vehicle with no mounts');
    const xs = this.cells.map(([x]) => x), ys = this.cells.map(([, y]) => y);
    this.xr = Math.min(...xs) - 0.5; this.xf = Math.max(...xs) + 0.5;
    this.zl = Math.min(...ys) - 0.5; this.zr = Math.max(...ys) + 0.5;
    this.zc = (this.zl + this.zr) / 2;
    // A wreck: half of the parts that aren't wheels destroyed (as the work machines judge it).
    const body = v.parts.filter((p) => !has(p, 'WHEEL'));
    this.wrecked = body.length > 0 && body.filter((p) => p.hp <= 0).length * 2 >= body.length;
  }
  hasCell(mx: number, my: number): boolean {
    return this.set.has(key(mx, my));
  }
  /** A paint as this vehicle wears it: a wreck is scorched, darker and pulled toward soot. */
  col(k: number): number {
    if (!this.wrecked) return k;
    const d = darkenC(k, 0.5), soot = 0x2a2622, t = 0.45;
    const ch = (s: number) => Math.round(((d >> s) & 255) * (1 - t) + ((soot >> s) & 255) * t);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
  }
  Y = (h: number) => this.base + h;
  g = (tint: number) => this.parts.get(tint);
  box(tint: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r = 0.02, side: TileFrame = this.F.metal, top: TileFrame = side): void {
    chamferBox(this.parts.get(tint), x0, this.Y(y0), z0, x1, this.Y(y1), z1, Math.min(r, (x1 - x0) / 2.2, (z1 - z0) / 2.2), side, top);
  }
  /** A convex side profile (x, y) extruded across z. */
  ext(tint: number, loop: [number, number][], z0: number, z1: number, side: TileFrame = this.F.metal, cap: TileFrame = side): void {
    extrude(this.parts.get(tint), loop.map(([x, y]) => [x, this.Y(y)]), Math.min(z0, z1), Math.max(z0, z1), side, cap, 1, [0.5, 0.5]);
  }
  cyl(tint: number, a: V3, b: V3, r: number, sides = 10, f: TileFrame = this.F.metal, cap: TileFrame = this.F.dark): void {
    cyl(this.parts.get(tint), [a[0], this.Y(a[1]), a[2]], [b[0], this.Y(b[1]), b[2]], r, f, cap, this.far ? Math.min(sides, 8) : sides);
  }
  tube(tint: number, a: V3, b: V3, r: number, sides = 5, f: TileFrame = this.F.dark): void {
    tube(this.parts.get(tint), [a[0], this.Y(a[1]), a[2]], [b[0], this.Y(b[1]), b[2]], r, f, sides);
  }
  glassPane(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    this.glass.box(x0, this.Y(y0), z0, x1, this.Y(y1), z1, 63, this.F.light, this.F.light, this.Y(y0));
  }
  out(b: Batches | GeomBuilder): THREE.BufferGeometry | null {
    return b instanceof Batches ? b.build() : b.vertexCount ? b.build() : null;
  }
}

// --- running gear ------------------------------------------------------------------------

interface Gear {
  /** Drawn wheel radius and the top of the floor that clears it. */
  r: number;
  deck: number;
  /** Wheel rows (z of each rail) and the middle of the gauge. */
  rows: number[];
  mid: number;
}

/**
 * One flanged wheel around an axle along z: tread, a flange on the gauge side(s), a dished web
 * and a hub. `dir` is the outside of the gauge (0 = a centre rail: flanged both sides).
 */
function railWheel(c: Ctx, x: number, z: number, r0: number, dir: -1 | 0 | 1, alive: boolean): void {
  // a destroyed wheel is a rusted, undersized disc: the car has dropped onto it
  const r = alive ? r0 : r0 * 0.88;
  const w = Math.min(0.12, r * 0.5);
  const y = r;
  const sides = c.far ? 8 : r > 0.25 ? 16 : 12;
  const tread = c.col(alive ? TREAD : RUST), web = c.col(alive ? 0x5c5e63 : darkenC(RUST, 0.8));
  c.cyl(tread, [x, y, z - w / 2], [x, y, z + w / 2], r, sides, c.F.chrome, c.F.metal);
  for (const s of dir === 0 ? [-1, 1] : [-dir]) c.cyl(web, [x, y, z + s * (w / 2)], [x, y, z + s * (w / 2 + 0.03)], r + Math.max(0.03, r * 0.14), sides, c.F.metal, c.F.metal);
  if (c.far) return;
  c.cyl(web, [x, y, z - w / 2 - 0.035], [x, y, z + w / 2 + 0.035], r * 0.34, 8, c.F.metal, c.F.dark);
}

/**
 * Wheels, axles, bogies / axleboxes and solebars. `scale` draws BN's 50 cm rail wheel nearer a
 * real one under the big cars (0.7 m) and leaves the draisines theirs.
 */
function runningGear(c: Ctx, scale: number): Gear {
  const ws = c.v.wheels;
  const rows = [...new Set(ws.map((w) => w.my))].sort((a, b) => a - b);
  const mid = (rows[0] + rows[rows.length - 1]) / 2;
  const r = Math.max(0.1, Math.min(0.5, (Math.max(...ws.map((w) => w.def.wheel?.diameter ?? 50)) / 200) * scale));
  const deck = 2 * r + 0.12;
  const dirOf = (my: number): -1 | 0 | 1 => (my < mid - 0.01 ? -1 : my > mid + 0.01 ? 1 : 0);
  // One rail's worth of wheel rows: each wheel part is a pair on its own axle (BN's "pair of
  // small rail wheels"), and a grid with a single such axle gets a second so it can stand.
  const single = rows.length === 1;
  const half = Math.min(0.32, (c.zr - c.zl) / 2 - 0.16);
  const cols = [...new Set(ws.map((w) => w.mx))];
  const split = single && cols.length === 1 && c.xf - c.xr < 1.5 ? [-0.27, 0.27] : [0];
  const axle = c.col(UNDER);
  for (const w of ws) {
    const alive = w.hp > 0;
    for (const dx of split) {
      const x = w.mx + dx;
      if (single) {
        for (const s of [-1, 1] as const) railWheel(c, x, w.my + s * half, r, s, alive);
        c.tube(axle, [x, r, w.my - half], [x, r, w.my + half], Math.max(0.025, r * 0.16), 6);
        if (!c.far) for (const s of [-1, 1]) c.box(axle, x - r * 0.45, r - r * 0.4, w.my + s * (half + 0.07) - 0.03, x + r * 0.45, deck - 0.1, w.my + s * (half + 0.07) + 0.03, 0.01);
      } else railWheel(c, x, w.my, r, dirOf(w.my), alive);
    }
  }
  if (single) return { r, deck, rows, mid };
  // axles: every wheel of a column on one shaft
  for (const x of cols) {
    const zs = ws.filter((w) => w.mx === x).map((w) => w.my);
    if (zs.length > 1) c.tube(axle, [x, r, Math.min(...zs)], [x, r, Math.max(...zs)], 0.05, 6);
  }
  for (const run of wheelRuns(ws, 'x')) {
    const dir = dirOf(run.at);
    const side = dir === 0 ? 1 : dir;
    const zo = run.at + side * 0.14;
    // solebar over the rail, the length of the car
    c.box(axle, c.xr + 0.16, deck - 0.28, zo - 0.05, c.xf - 0.16, deck - 0.1, zo + 0.05, 0.01, c.F.dark);
    if (c.far) continue;
    if (run.hi > run.lo) {
      // a bogie: a side frame over the run's axleboxes, a bolster across to the middle of the gauge
      const xm = (run.lo + run.hi) / 2;
      c.ext(axle, [[run.lo - 0.42, r - 0.08], [run.hi + 0.42, r - 0.08], [run.hi + 0.42, r + 0.06], [xm + 0.3, r + 0.2], [xm - 0.3, r + 0.2], [run.lo - 0.42, r + 0.06]], zo - 0.04, zo + 0.04, c.F.dark);
      c.box(axle, xm - 0.14, r + 0.02, Math.min(zo, mid), xm + 0.14, r + 0.18, Math.max(zo, mid), 0.01, c.F.dark);
      for (const dx of [-0.16, 0.16]) c.cyl(c.col(STEEL), [xm + dx, r + 0.18, zo], [xm + dx, deck - 0.1, zo], 0.05, 6, c.F.ribbed);
    }
    for (const w of run.parts) {
      // axlebox, and where the wheel is on its own a leaf spring under the solebar
      c.box(c.col(BLACK), w.mx - 0.1, r - 0.1, zo - 0.07, w.mx + 0.1, r + 0.1, zo + 0.07, 0.03, c.F.dark);
      if (run.hi > run.lo) continue;
      for (const dx of [-0.34, 0.34]) c.tube(axle, [w.mx + dx, r + 0.25, zo], [w.mx, r + 0.15, zo], 0.03, 4, c.F.ribbed);
    }
  }
  return { r, deck, rows, mid };
}

/** Headstocks, buffers over the outer rails and a coupler on the centre line, at both ends. */
function endGear(c: Ctx, g: Gear, buffers: boolean): void {
  const tint = c.col(UNDER);
  const za = Math.max(c.zl + 0.08, g.rows[0] - 0.45), zb = Math.min(c.zr - 0.08, g.rows[g.rows.length - 1] + 0.45);
  for (const [xe, d] of [[c.xf, 1], [c.xr, -1]] as const) {
    c.box(tint, Math.min(xe - d * 0.24, xe - d * 0.1), g.deck - 0.32, za, Math.max(xe - d * 0.24, xe - d * 0.1), g.deck - 0.08, zb, 0.01, c.F.dark);
    // the coupler: a drawbar and a knuckle that stops at the cell edge
    c.box(c.col(BLACK), Math.min(xe - d * 0.1, xe - d * 0.01), g.deck - 0.27, g.mid - 0.07, Math.max(xe - d * 0.1, xe - d * 0.01), g.deck - 0.13, g.mid + 0.07, 0.02, c.F.dark);
    if (!buffers || g.rows.length < 2) continue;
    for (const z of [g.rows[0], g.rows[g.rows.length - 1]]) {
      c.cyl(c.col(STEEL), [xe - d * 0.1, g.deck - 0.2, z], [xe - d * 0.04, g.deck - 0.2, z], 0.06, 8);
      c.cyl(c.col(BLACK), [xe - d * 0.04, g.deck - 0.2, z], [xe - d * 0.005, g.deck - 0.2, z], 0.15, 10, c.F.dark, c.F.metal);
    }
  }
}

// --- carbody -----------------------------------------------------------------------------

interface ShellOpts {
  floor: number;
  /** Top of the lower panels (the window sill), top of the windows, top of the wall. */
  waist: number;
  head: number;
  top: number;
  /** Body colour (below the waist and over the windows) and the window band's. */
  lower: number;
  upper: number;
  /** Posts carry on up to the roof over half boards and open sides. */
  roofed: boolean;
  /** How far the end walls sit in from the cell edge (room for the buffers). */
  endInset: number;
}

const WALL_T = 0.1, SIDE_INSET = 0.02;

/**
 * The walls of an enclosure: every wall cell of `region` draws its panel on each edge that
 * faces out of the region, by what the part is. Wall cells inside it are partitions.
 */
function shell(c: Ctx, region: Set<number>, o: ShellOpts): void {
  const inR = (x: number, y: number) => region.has(key(x, y));
  const y0 = o.floor - 0.16;
  for (const [mx, my] of c.cells) {
    if (!inR(mx, my)) continue;
    const w = wallOf(c.v.partsAt(mx, my));
    if (!w) continue;
    const open = DIRS.map(([dx, dy]) => !inR(mx + dx, my + dy));
    const dead = w.part.hp <= 0;
    const dent = (k: number) => c.col(dead ? darkenC(k, 0.5) : k);
    if (!open.some(Boolean)) {
      if (c.far) continue;
      // a partition runs across the car if the floor carries on fore or aft of it
      const across = !wallOf(c.v.partsAt(mx + 1, my)) || !wallOf(c.v.partsAt(mx - 1, my));
      const h = w.kind === 'half' ? o.floor + 0.95 : w.kind === 'glass' || w.kind === 'door' ? o.waist : dead ? o.waist : o.top;
      if (across) c.box(dent(o.lower), mx - 0.04, o.floor, my - 0.5, mx + 0.04, h, my + 0.5, 0.01);
      else c.box(dent(o.lower), mx - 0.5, o.floor, my - 0.04, mx + 0.5, h, my + 0.04, 0.01);
      if (w.kind === 'glass' && !dead && !c.wrecked) {
        if (across) c.glassPane(mx - 0.012, h, my - 0.5, mx + 0.012, o.head, my + 0.5);
        else c.glassPane(mx - 0.5, h, my - 0.012, mx + 0.5, o.head, my + 0.012);
      }
      continue;
    }
    DIRS.forEach(([dx, dy], i) => {
      if (!open[i]) return;
      const inset = dx !== 0 ? o.endInset : SIDE_INSET;
      // along the edge: side walls stop at the end walls' outer faces and the other way round
      let s0 = -0.5, s1 = 0.5;
      if (dy !== 0) {
        if (open[0]) s1 -= o.endInset;
        if (open[1]) s0 += o.endInset;
      } else {
        if (open[2]) s1 -= SIDE_INSET;
        if (open[3]) s0 += SIDE_INSET;
      }
      /** (s along the edge, t in from the wall's outer face) -> (x, z). */
      const at = (s: number, t: number): [number, number] => (dx !== 0 ? [mx + dx * (0.5 - inset - t), my + s] : [mx + s, my + dy * (0.5 - inset - t)]);
      const bx = (tint: number, sa: number, sb: number, ya: number, yb: number, ta = 0, tb = WALL_T, f: TileFrame = c.F.metal) => {
        const [xa, za] = at(sa, ta), [xb, zb] = at(sb, tb);
        c.box(tint, Math.min(xa, xb), ya, Math.min(za, zb), Math.max(xa, xb), yb, Math.max(za, zb), 0.004, f);
      };
      const pane = (sa: number, sb: number, ya: number, yb: number) => {
        const [xa, za] = at(sa, WALL_T / 2 - 0.012), [xb, zb] = at(sb, WALL_T / 2 + 0.012);
        c.glassPane(Math.min(xa, xb), ya, Math.min(za, zb), Math.max(xa, xb), yb, Math.max(za, zb));
      };
      const posts = (ya: number, yb: number, tint: number) => {
        bx(tint, s0, s0 + 0.07, ya, yb);
        bx(tint, s1 - 0.07, s1, ya, yb);
      };
      const lower = dent(o.lower), upper = dent(o.upper);
      if (w.kind === 'board') {
        bx(lower, s0, s1, y0, o.waist);
        if (dead) return void bx(lower, s0, s1, o.waist, o.waist + 0.2 + 0.25 * hash(mx, my, 5), 0.02, WALL_T - 0.02);
        bx(upper, s0, s1, o.waist, o.head);
        bx(lower, s0, s1, o.head, o.top);
      } else if (w.kind === 'half') {
        bx(lower, s0, s1, y0, o.waist);
        if (!dead && !c.far) bx(c.col(BLACK), s0, s1, o.waist, o.waist + 0.04, -0.012, WALL_T + 0.012, c.F.dark);
        if (o.roofed) {
          posts(o.waist, o.head, upper);
          bx(lower, s0, s1, o.head, o.top);
        }
      } else {
        // a window or a door: sill panel, posts, a header, and the glass (or the leaf) between
        const door = w.kind === 'door';
        const glazed = !dead && !c.wrecked && (!door || has(w.part, 'WINDOW'));
        if (!door) bx(lower, s0, s1, y0, o.waist);
        posts(door ? y0 : o.waist, o.head, door ? lower : upper);
        bx(lower, s0, s1, o.head, o.top);
        if (door) {
          // a door slid (or swung) open is out of the way: the doorway stands clear to the sill
          bx(lower, s0, s1, y0, o.floor);
          if (w.part.open) return;
          const leaf = dent(darkenC(o.lower, 0.78));
          bx(leaf, s0 + 0.07, s1 - 0.07, o.floor, glazed ? o.waist : o.head, 0.03, WALL_T - 0.02);
          if (glazed) {
            bx(leaf, s0 + 0.07, s0 + 0.15, o.waist, o.head, 0.03, WALL_T - 0.02);
            bx(leaf, s1 - 0.15, s1 - 0.07, o.waist, o.head, 0.03, WALL_T - 0.02);
            pane(s0 + 0.15, s1 - 0.15, o.waist, o.head);
          }
          if (!c.far) bx(c.col(0xb0b2b6), s0 + 0.16, s0 + 0.2, o.floor + 0.55, o.floor + 0.8, -0.01, 0.03, c.F.chrome);
        } else if (glazed) pane(s0 + 0.07, s1 - 0.07, o.waist, o.head);
      }
      // a belt rail along the waist ties the panels together
      if (!c.far && w.kind !== 'half' && !(w.kind === 'door') && !dead) bx(c.col(darkenC(o.lower, 0.7)), s0, s1, o.waist - 0.03, o.waist + 0.03, -0.012, 0.02);
    });
  }
}

/** Bounds of a set of cells, and whether it fills them (a plain rectangle). */
function regionBox(region: Set<number>): { x0: number; x1: number; z0: number; z1: number; filled: boolean } {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const k of region) {
    const mx = Math.floor(k / 1024) - 512, my = (k % 1024) - 512;
    x0 = Math.min(x0, mx); x1 = Math.max(x1, mx); z0 = Math.min(z0, my); z1 = Math.max(z1, my);
  }
  return { x0, x1, z0, z1, filled: region.size === (x1 - x0 + 1) * (z1 - z0 + 1) };
}

/**
 * The roof over an enclosure, in the roof batch (it hides in the top-down view): an arch across
 * a rectangular one, row by row so a row whose roof parts are destroyed is open sky; flat
 * plates over the roofed cells of an odd-shaped one. Returns the crown's height and which rows
 * (mount x) still have their roof, for whatever is mounted on it.
 */
function roofOver(c: Ctx, region: Set<number>, o: ShellOpts, tint: number): { crown: number; ok: (x: number) => boolean } {
  const b = regionBox(region);
  const paint = c.col(tint), lining = c.col(CREAM);
  if (!b.filled || b.z1 - b.z0 < 1) {
    for (const k of region) {
      const mx = Math.floor(k / 1024) - 512, my = (k % 1024) - 512;
      if (!c.v.partsAt(mx, my).some((p) => has(p, 'ROOF') && p.hp > 0)) continue;
      chamferBox(c.roof.get(paint), mx - 0.5, c.Y(o.top), my - 0.5, mx + 0.5, c.Y(o.top + 0.08), my + 0.5, 0.02, c.F.metal, c.F.metal);
    }
    return { crown: o.top + 0.08, ok: (x) => c.v.parts.some((p) => p.mx === x && has(p, 'ROOF') && p.hp > 0) };
  }
  const za = b.z0 - 0.5 + SIDE_INSET, zb = b.z1 + 0.5 - SIDE_INSET;
  const rise = Math.min(0.46, 0.12 + (zb - za) * 0.05);
  const N = c.far ? 6 : 12;
  const loop: [number, number][] = [];
  // an elliptical arch: steep at the eaves, flat over the aisle
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    loop.push([za + (zb - za) * t, c.Y(o.top + 0.05 + rise * Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2)))]);
  }
  loop.push([zb, c.Y(o.top)], [za, c.Y(o.top)]);
  const rowRoof = (x: number) => c.v.parts.filter((p) => p.mx === x && has(p, 'ROOF'));
  const ok = (x: number): boolean => {
    if (x < b.x0 || x > b.x1) return false;
    // rows of wall cells carry no roof part of their own (the tram's ends, the hopper cab's
    // glass rows): they stand or fall with the nearest row that does
    let ps = rowRoof(x);
    for (let d = 1; !ps.length && d <= b.x1 - b.x0; d++) ps = [...rowRoof(x - d), ...rowRoof(x + d)];
    return ps.length ? ps.filter((p) => p.hp > 0).length * 2 > ps.length : !c.wrecked;
  };
  // the eaves stop a little short of the cell edge at the ends, over the end walls
  const eave = Math.max(0.02, o.endInset - 0.08);
  for (let x = b.x0; x <= b.x1; x++) {
    if (!ok(x)) continue;
    const xa = x - 0.5 + (x === b.x0 ? eave : 0), xb = x + 0.5 - (x === b.x1 ? eave : 0);
    extrudeX(c.roof.get(paint), loop, xa, xb, c.F.metal, c.F.metal, !ok(x - 1), !ok(x + 1));
    // the ceiling lining, a hair under the roof's own underside
    c.roof.get(lining).quad([xa, c.Y(o.top - 0.004), za + 0.1], [xb, c.Y(o.top - 0.004), za + 0.1], [xb, c.Y(o.top - 0.004), zb - 0.1], [xa, c.Y(o.top - 0.004), zb - 0.1], [0, -1, 0], [xa, za, xb, zb], c.F.metal);
  }
  return { crown: o.top + 0.05 + rise, ok };
}

/** The floor of an enclosure or a deck: one slab over a rectangle of cells, else a plate per cell. */
function floorOver(c: Ctx, region: Set<number>, y: number, thick: number, tint: number, top: TileFrame, endInset: number): void {
  const b = regionBox(region);
  const slab = (x0: number, x1: number, z0: number, z1: number) => {
    const xa = x0 <= c.xr + 0.01 ? x0 + endInset : x0, xb = x1 >= c.xf - 0.01 ? x1 - endInset : x1;
    c.box(tint, xa, y - thick, z0 <= c.zl + 0.01 ? z0 + SIDE_INSET : z0, xb, y, z1 >= c.zr - 0.01 ? z1 - SIDE_INSET : z1, 0.01, c.F.dark, top);
  };
  if (b.filled) return slab(b.x0 - 0.5, b.x1 + 0.5, b.z0 - 0.5, b.z1 + 0.5);
  for (const k of region) {
    const mx = Math.floor(k / 1024) - 512, my = (k % 1024) - 512;
    slab(mx - 0.5, mx + 0.5, my - 0.5, my + 0.5);
  }
}

/** A bench across z0..z1 facing forward: a plinth, a cushion and a raked back. */
function bench(c: Ctx, x: number, z0: number, z1: number, floor: number, tint: number, dead: boolean): void {
  const t = c.col(dead ? darkenC(tint, 0.45) : tint);
  c.box(c.col(UNDER), x - 0.2, floor, z0 + 0.06, x + 0.12, floor + 0.32, z1 - 0.06, 0.02, c.F.dark);
  c.box(t, x - 0.28, floor + 0.32, z0 + 0.03, x + 0.22, floor + 0.45, z1 - 0.03, 0.04, c.F.fabric);
  if (dead) return;
  c.ext(t, [[x - 0.36, floor + 0.4], [x - 0.24, floor + 0.4], [x - 0.3, floor + 1.0], [x - 0.4, floor + 1.0]], z0 + 0.03, z1 - 0.03, c.F.fabric);
}

/** Benches on every seat cell: seats side by side in a row share one. */
function benches(c: Ctx, floor: number, tint: number): void {
  const seats = c.v.parts.filter((p) => has(p, 'SEAT'));
  for (const run of wheelRuns(seats, 'y')) bench(c, run.at, run.lo - 0.5 + 0.05, run.hi + 0.5 - 0.05, floor, tint, run.parts.every((p) => p.hp <= 0));
}

interface Pose {
  eyeH: number;
  deckY: number;
  ride?: RideAnchors;
}

/** The driver on the controls' seat (bench top 0.45 over `floor`), a hand wheel on a column ahead. */
function driverAt(c: Ctx, floor: number, desk: boolean): Pick<Pose, 'ride' | 'eyeH'> {
  const d = c.v.driverSeat();
  if (!d) return { eyeH: floor + 1.6 };
  const x = d.mx, z = d.my;
  const wx = x + 0.42, wy = floor + 0.98;
  if (desk && !c.far) {
    c.ext(c.col(BLACK), [[x + 0.46, floor], [x + 0.8, floor], [x + 0.8, floor + 0.95], [x + 0.56, floor + 0.95], [x + 0.46, floor + 0.8]], z - 0.4, z + 0.4, c.F.dark);
    for (const s of [-1, 1]) c.tube(c.col(BRASS), [x + 0.6, floor + 0.95, z + s * 0.28], [x + 0.57, floor + 1.1, z + s * 0.28], 0.018, 5, c.F.chrome);
  }
  if (!c.far) steeringWheel(c.g(0x1e1e22), wx, c.Y(wy), z, 0.17, c.F.dark);
  if (!c.v.partsAt(x, z).some((p) => has(p, 'SEAT'))) return { eyeH: floor + 1.6 };
  const hipX = x - 0.06;
  return {
    eyeH: floor + 1.15,
    ride: {
      kind: 'seat', hip: [hipX, c.Y(floor + 0.52), z], lean: -0.05,
      grips: rimGrips(wx, c.Y(wy), z, 0.17, 0.45),
      feet: [[hipX + 0.5, c.Y(floor + 0.08), z + 0.12], [hipX + 0.5, c.Y(floor + 0.08), z - 0.12]],
    },
  };
}

/** Headlamps where the CONE_LIGHT parts are, on the outward end face of their cell; tail lamps at the other end. */
function lights(c: Ctx, y: number, inset: number, tail: boolean): void {
  for (const l of c.v.parts.filter((p) => (has(p, 'CONE_LIGHT') || has(p, 'WIDE_CONE_LIGHT')) && p.hp > 0)) {
    const d = c.hasCell(l.mx + 1, l.my) && !c.hasCell(l.mx - 1, l.my) ? -1 : 1;
    const z = Math.max(c.zl + 0.25, Math.min(c.zr - 0.25, l.my));
    if (!c.far) c.box(c.col(BLACK), l.mx + d * (0.5 - inset) - 0.02, y - 0.13, z - 0.17, l.mx + d * (0.5 - inset) + 0.02, y + 0.13, z + 0.17, 0.01, c.F.dark);
    lampBox(c.lamps, l.mx + d * (0.5 - inset + 0.02), c.Y(y), z, 0.13, 0.09, d);
  }
  if (tail) for (const z of [c.zl + 0.35, c.zr - 0.35]) lampBox(c.tails, c.xr + inset, c.Y(y), z, 0.09, 0.06, -1);
}

/** Tanks slung under the floor where BN has a fuel tank (not on a wheel's or the engine's own cell). */
function slungTanks(c: Ctx, g: Gear): void {
  if (c.far) return;
  for (const t of c.v.parts.filter((p) => has(p, 'FLUIDTANK') && (p.def.capacity ?? 0) >= 20000)) {
    const ps = c.v.partsAt(t.mx, t.my);
    if (ps.some((p) => has(p, 'WHEEL') || has(p, 'ENGINE'))) continue;
    // inboard of the solebar on that side
    const z = t.my + (t.my < g.mid ? 0.18 : t.my > g.mid ? -0.18 : 0);
    const y = g.deck - 0.34;
    c.cyl(c.col(t.hp > 0 ? 0x4a4c50 : RUST), [t.mx - 0.38, y, z], [t.mx + 0.38, y, z], Math.min(0.22, y - 0.12), 10, c.F.metal, c.F.metal);
    for (const dx of [-0.22, 0.22]) c.box(c.col(BLACK), t.mx + dx - 0.02, y, z - 0.24, t.mx + dx + 0.02, g.deck - 0.1, z + 0.24, 0.005, c.F.dark);
  }
}

// --- carriages and trams -------------------------------------------------------------------

function carriage(c: Ctx, tram: boolean): Pose {
  const g = runningGear(c, 1.4);
  const f = g.deck;
  const o: ShellOpts = { floor: f, waist: f + 0.85, head: f + 1.8, top: f + 2.02, lower: tram ? 0xa2352a : 0x2f5d48, upper: CREAM, roofed: true, endInset: 0.13 };
  const all = new Set(c.cells.map(([x, y]) => key(x, y)));
  floorOver(c, all, f, 0.1, c.col(0x6a5a48), c.F.floor, o.endInset);
  shell(c, all, o);
  const { crown, ok: roofAt } = roofOver(c, all, o, ROOF_GREY);
  endGear(c, g, true);
  slungTanks(c, g);
  const b = regionBox(all);
  if (!c.far) {
    benches(c, f, tram ? 0x7a5a36 : 0x7a2f2a);
    // equipment boxes under the floor between the wheels of a long car
    const axles = [...new Set(c.v.wheels.map((w) => w.mx))].sort((p, q) => p - q);
    let gap = { a: 0, b: 0 };
    for (let i = 0; i + 1 < axles.length; i++) if (axles[i + 1] - axles[i] > gap.b - gap.a) gap = { a: axles[i], b: axles[i + 1] };
    if (gap.b - gap.a >= 5) {
      const xm = (gap.a + gap.b) / 2, len = Math.min(1.6, (gap.b - gap.a) / 2 - 1);
      // hung under the body sides where they show, with a truss rod along each sill
      for (const s of [-1, 1]) {
        const z = s < 0 ? c.zl + 0.45 : c.zr - 0.45;
        c.box(c.col(UNDER), xm - len, 0.3, z - 0.35, xm + len, f - 0.1, z + 0.35, 0.03, c.F.dark);
        const zt = s < 0 ? c.zl + 0.1 : c.zr - 0.1, drop = f - 0.42;
        const xs = [gap.a + 0.9, xm - len - 0.5, xm + len + 0.5, gap.b - 0.9];
        c.tube(c.col(BLACK), [xs[0], f - 0.12, zt], [xs[1], drop, zt], 0.025, 4);
        c.tube(c.col(BLACK), [xs[1], drop, zt], [xs[2], drop, zt], 0.025, 4);
        c.tube(c.col(BLACK), [xs[2], drop, zt], [xs[3], f - 0.12, zt], 0.025, 4);
        for (const x of [xs[1], xs[2]]) c.box(c.col(BLACK), x - 0.03, drop, zt - 0.03, x + 0.03, f - 0.1, zt + 0.03, 0.005, c.F.dark);
      }
    }
    // ceiling lamps where BN has aisle lights
    for (const l of c.v.parts.filter((p) => has(p, 'AISLE_LIGHT') && p.hp > 0)) c.lamps.box(l.mx - 0.12, c.Y(o.top - 0.05), l.my - 0.12, l.mx + 0.12, c.Y(o.top - 0.006), l.my + 0.12, 63, c.F.light, c.F.light, c.Y(o.top - 0.05));
  }
  if (b.filled && !c.wrecked && !c.far) {
    const mz = (b.z0 + b.z1) / 2;
    if (tram) {
      // BN's tram runs off a storage battery: resistor / battery cases on the roof, no pole
      if (c.v.engines.some((e) => e.hp > 0 && e.def.fuel_type === 'battery') && c.cells.every(([x]) => roofAt(x))) {
        const xm = (b.x0 + b.x1) / 2, len = Math.min(1.5, (b.x1 - b.x0) / 2 - 0.6);
        chamferBox(c.roof.get(c.col(0x3c3e42)), xm - len, c.Y(crown - 0.03), mz - 0.55, xm + len, c.Y(crown + 0.3), mz + 0.55, 0.08, c.F.fins, c.F.metal);
      }
      // a destination box over the windscreen
      if (roofAt(b.x1)) chamferBox(c.roof.get(c.col(BLACK)), b.x1 + 0.5 - o.endInset - 0.3, c.Y(crown - 0.06), mz - 0.6, b.x1 + 0.5 - o.endInset - 0.08, c.Y(crown + 0.16), mz + 0.6, 0.03, c.F.dark, c.F.dark);
    } else {
      // torpedo ventilators down the crown
      for (let x = b.x0 + 1; x <= b.x1 - 1; x += 2) if (roofAt(x)) chamferBox(c.roof.get(c.col(darkenC(ROOF_GREY, 0.75))), x - 0.22, c.Y(crown - 0.03), mz - 0.14, x + 0.22, c.Y(crown + 0.1), mz + 0.14, 0.06, c.F.metal, c.F.metal);
    }
  }
  lights(c, f + 0.5, o.endInset, tram);
  return { ...driverAt(c, f, true), deckY: f };
}

// --- hopper ------------------------------------------------------------------------------

function hopper(c: Ctx): Pose {
  const g = runningGear(c, 1.4);
  const f = g.deck;
  const v = c.v;
  const bin = binCells(v);
  // the cab: the roofed cells and the full-height walls (boards, glass, doors) around them
  const cabCells = new Set<number>(), hood: [number, number][] = [], deckCells = new Set<number>();
  for (const [mx, my] of c.cells) {
    const k = key(mx, my);
    if (bin.has(k)) continue;
    deckCells.add(k);
    const ps = v.partsAt(mx, my);
    const w = wallOf(ps);
    if (ps.some((p) => has(p, 'ROOF')) || (w && w.kind !== 'half')) cabCells.add(k);
    else if (w || ps.some((p) => has(p, 'ENGINE'))) hood.push([mx, my]);
  }
  const YELLOW = 0xc8961e;
  const o: ShellOpts = { floor: f, waist: f + 0.9, head: f + 1.7, top: f + 1.9, lower: YELLOW, upper: YELLOW, roofed: true, endInset: 0.13 };
  floorOver(c, deckCells, f, 0.1, c.col(0x3a3b3e), c.F.floor, o.endInset);
  shell(c, cabCells, o);
  if (cabCells.size) roofOver(c, cabCells, o, 0x4a4c50);
  endGear(c, g, true);
  slungTanks(c, g);
  if (!c.far) benches(c, f, 0x2c2c30);

  // the engine hood: a low casing over the half-board cells, the engine's own cell raised
  const hoodTop = f + 0.82;
  for (const [mx, my] of hood) {
    const ps = v.partsAt(mx, my);
    const eng = ps.find((p) => has(p, 'ENGINE'));
    const dead = ((eng ?? wallOf(ps)?.part)?.hp ?? 1) <= 0;
    const x0 = c.hasCell(mx - 1, my) ? mx - 0.5 : mx - 0.5 + o.endInset, x1 = c.hasCell(mx + 1, my) ? mx + 0.5 : mx + 0.5 - o.endInset;
    const z0 = c.hasCell(mx, my - 1) ? my - 0.5 : my - 0.5 + SIDE_INSET, z1 = c.hasCell(mx, my + 1) ? my + 0.5 : my + 0.5 - SIDE_INSET;
    const tint = c.col(dead ? darkenC(YELLOW, 0.5) : YELLOW);
    c.box(tint, x0, f, z0, x1, hoodTop, z1, 0.01);
    if (!eng) continue;
    c.box(tint, x0 + 0.04, hoodTop, z0 + 0.06, x1 - 0.04, hoodTop + 0.3, z1 - 0.06, 0.06, c.F.fins, c.F.metal);
    if (c.far) continue;
    const front = !c.hasCell(mx + 1, my) ? 1 : !c.hasCell(mx - 1, my) ? -1 : 0;
    if (front) c.box(c.col(BLACK), (front > 0 ? x1 : x0) - 0.015, f + 0.12, z0 + 0.1, (front > 0 ? x1 : x0) + 0.015, hoodTop - 0.1, z1 - 0.1, 0.005, c.F.fins, c.F.dark);
    if (eng.hp > 0 && !c.wrecked) {
      c.cyl(c.col(BLACK), [mx - 0.15, hoodTop + 0.3, my + 0.25], [mx - 0.15, hoodTop + 0.75, my + 0.25], 0.06, 8);
      c.cyl(c.col(BLACK), [mx - 0.15, hoodTop + 0.72, my + 0.25], [mx - 0.15, hoodTop + 0.8, my + 0.25], 0.085, 8);
    }
  }

  // the hopper over the open cargo cells: an upright rim band, sheets sloping in to the doors
  // between the rails, the inner skin drawn too so it reads as a tub from above
  const hb = regionBox(bin);
  const inset = (edge: number, lim: number, end: number, d: 1 | -1) => (Math.abs(edge - lim) < 0.01 ? edge + d * end : edge + d * 0.04);
  const X0 = inset(hb.x0 - 0.5, c.xr, o.endInset, 1), X1 = inset(hb.x1 + 0.5, c.xf, o.endInset, -1);
  const Z0 = inset(hb.z0 - 0.5, c.zl, SIDE_INSET + 0.05, 1), Z1 = inset(hb.z1 + 0.5, c.zr, SIDE_INSET + 0.05, -1);
  const binParts = v.parts.filter(isBin).filter((p) => bin.has(key(p.mx, p.my)));
  const binDead = binParts.filter((p) => p.hp <= 0).length * 2 >= binParts.length;
  const red = c.col(binDead ? darkenC(0x7a3626, 0.55) : 0x7a3626), redIn = darkenC(red, 0.6);
  const yt = f + 1.5, ym = f + 0.7, yb = Math.min(0.38, f - 0.3);
  const xm = (X0 + X1) / 2, zm = (Z0 + Z1) / 2;
  const sx = Math.min(0.55, (X1 - X0) * 0.2), sz = Math.min(0.85, (Z1 - Z0) * 0.3);
  const rect = (x0: number, x1: number, z0: number, z1: number, y: number): Rect => ({ x0, x1, z0, z1, y: c.Y(y) });
  const shrink = (r: Rect, d: number): Rect => ({ x0: r.x0 + d, x1: r.x1 - d, z0: r.z0 + d, z1: r.z1 - d, y: r.y });
  const top = rect(X0, X1, Z0, Z1, yt), mid = rect(X0, X1, Z0, Z1, ym), bot = rect(xm - sx, xm + sx, zm - sz, zm + sz, yb);
  const T = 0.05;
  frustum(c.g(red), mid, top, c.F.metal);
  frustum(c.g(red), bot, mid, c.F.metal);
  frustum(c.g(redIn), shrink(mid, T), shrink(top, T), c.F.metal, true);
  frustum(c.g(redIn), shrink(bot, T), shrink(mid, T), c.F.metal, true);
  // the rim, the door plate under the chute and its floor inside
  const ti = shrink(top, T);
  for (const [a, b2, d, e] of [
    [[top.x0, top.y, top.z0], [top.x1, top.y, top.z0], [ti.x1, ti.y, ti.z0], [ti.x0, ti.y, ti.z0]],
    [[top.x1, top.y, top.z1], [top.x0, top.y, top.z1], [ti.x0, ti.y, ti.z1], [ti.x1, ti.y, ti.z1]],
    [[top.x0, top.y, top.z1], [top.x0, top.y, top.z0], [ti.x0, ti.y, ti.z0], [ti.x0, ti.y, ti.z1]],
    [[top.x1, top.y, top.z0], [top.x1, top.y, top.z1], [ti.x1, ti.y, ti.z1], [ti.x1, ti.y, ti.z0]],
  ] as V3[][]) quadRef(c.g(red), [xm, c.Y(yt - 1), zm], a, b2, d, e, c.F.metal, [0, 0, 1, T]);
  c.box(c.col(BLACK), bot.x0 - 0.04, yb - 0.1, bot.z0 - 0.04, bot.x1 + 0.04, yb + 0.02, bot.z1 + 0.04, 0.02, c.F.dark);
  if (!c.far) {
    // a lip round the rim and upright stiffeners down the band
    c.box(red, X0 - 0.03, yt - 0.1, Z0 - 0.03, X1 + 0.03, yt - 0.02, Z0 + 0.02, 0.005);
    c.box(red, X0 - 0.03, yt - 0.1, Z1 - 0.02, X1 + 0.03, yt - 0.02, Z1 + 0.03, 0.005);
    c.box(red, X0 - 0.03, yt - 0.1, Z0, X0 + 0.02, yt - 0.02, Z1, 0.005);
    c.box(red, X1 - 0.02, yt - 0.1, Z0, X1 + 0.03, yt - 0.02, Z1, 0.005);
    const rib = darkenC(red, 0.8);
    const nx = Math.max(1, Math.round((X1 - X0) / 0.75)), nz = Math.max(1, Math.round((Z1 - Z0) / 0.75));
    for (let i = 0; i <= nx; i++) {
      const x = X0 + ((X1 - X0) * i) / nx;
      for (const z of [Z0 - 0.03, Z1 - 0.01]) c.box(rib, Math.max(X0 - 0.03, x - 0.03), ym, z, Math.min(X1 + 0.03, x + 0.03), yt - 0.1, z + 0.04, 0.005);
    }
    for (let i = 1; i < nz; i++) {
      const z = Z0 + ((Z1 - Z0) * i) / nz;
      for (const x of [X0 - 0.03, X1 - 0.01]) c.box(rib, x, ym, z - 0.03, x + 0.04, yt - 0.1, z + 0.03, 0.005);
    }
  }
  // the load: BN's hopper carries mine spoil as items; the heap rides higher with more in it
  if (!c.wrecked && !binDead) {
    const items = binParts.reduce((n, p) => n + p.items.length, 0);
    const level = yt - 0.42 + Math.min(0.3, items * 0.03);
    const N = c.far ? 3 : 6;
    const h = (i: number, j: number): V3 => {
      const u = i / N, w = j / N;
      const edge = Math.sin(Math.PI * u) * Math.sin(Math.PI * w);
      return [ti.x0 + (ti.x1 - ti.x0) * u, c.Y(level + 0.34 * Math.sqrt(edge) + (edge > 0 ? 0.1 * (hash(i, j, v.uid % 97) - 0.5) : 0)), ti.z0 + (ti.z1 - ti.z0) * w];
    };
    const coal = c.g(COAL);
    const below: V3 = [xm, c.Y(level - 5), zm];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      triRef(coal, below, h(i, j), h(i + 1, j), h(i + 1, j + 1), c.F.tread);
      triRef(coal, below, h(i, j), h(i + 1, j + 1), h(i, j + 1), c.F.tread);
    }
  }
  // handrails along the open walkways beside the hopper
  if (!c.far && !c.wrecked) {
    for (const [mx, my] of c.cells) {
      if (cabCells.has(key(mx, my)) || bin.has(key(mx, my)) || wallOf(v.partsAt(mx, my)) || v.partsAt(mx, my).some((p) => has(p, 'ENGINE'))) continue;
      for (const dz of [-1, 1]) {
        if (c.hasCell(mx, my + dz)) continue;
        const z = my + dz * (0.5 - 0.06);
        c.tube(c.col(YELLOW), [mx - 0.5, f + 0.9, z], [mx + 0.5, f + 0.9, z], 0.025, 5, c.F.metal);
        c.tube(c.col(YELLOW), [mx, f, z], [mx, f + 0.9, z], 0.025, 5, c.F.metal);
      }
    }
  }
  lights(c, f + 0.45, o.endInset, true);
  return { ...driverAt(c, f, true), deckY: f };
}

// --- draisine ----------------------------------------------------------------------------

/** An engine in the open: a finned casing on the deck, an exhaust, and its tank on top. */
function engineBox(c: Ctx, f: number): void {
  for (const e of c.v.engines) {
    const dead = e.hp <= 0;
    const x = e.mx, z = e.my;
    c.box(c.col(dead ? RUST : 0x4a4c52), x - 0.36, f, z - 0.3, x + 0.36, f + 0.5, z + 0.3, 0.05, c.F.fins, c.F.metal);
    if (c.far) continue;
    c.box(c.col(BLACK), x - 0.4, f, z - 0.34, x + 0.4, f + 0.06, z + 0.34, 0.02, c.F.dark);
    if (dead) continue;
    c.tube(c.col(BLACK), [x - 0.3, f + 0.4, z + 0.33], [x - 0.3, f + 0.85, z + 0.33], 0.035, 6);
    const tank = c.v.partsAt(x, z).find((p) => has(p, 'FLUIDTANK'));
    if (tank) c.cyl(c.col(tank.hp > 0 ? 0xa83228 : RUST), [x - 0.2, f + 0.62, z - 0.05], [x + 0.25, f + 0.62, z - 0.05], 0.12, 8, c.F.metal, c.F.metal);
  }
}

function draisine(c: Ctx): Pose {
  const g = runningGear(c, 1.1);
  const f = g.deck;
  const YELLOW = 0xc89a22;
  const all = new Set(c.cells.map(([x, y]) => key(x, y)));
  const roofed = c.v.parts.some((p) => has(p, 'ROOF'));
  const o: ShellOpts = { floor: f, waist: f + 0.62, head: f + 1.75, top: f + 1.9, lower: YELLOW, upper: YELLOW, roofed, endInset: 0.1 };
  // a planked deck on a steel frame
  floorOver(c, all, f, 0.07, c.col(TIMBER), c.F.ribbed, o.endInset);
  if (!c.far) for (const [xe, d] of [[c.xf, 1], [c.xr, -1]] as const) c.box(c.col(UNDER), Math.min(xe - d * 0.1, xe - d * 0.16), f - 0.2, c.zl + 0.04, Math.max(xe - d * 0.1, xe - d * 0.16), f - 0.07, c.zr - 0.04, 0.01, c.F.dark);
  shell(c, all, o);
  if (roofed) roofOver(c, all, o, ROOF_GREY);
  endGear(c, g, false);
  engineBox(c, f);
  if (!c.far) benches(c, f, 0x3a4a36);
  // end rails: across both ends wherever no panel stands, on posts at the cell joints
  if (!c.wrecked) {
    for (const [mx, my] of c.cells) {
      if (wallOf(c.v.partsAt(mx, my))) continue;
      for (const d of [1, -1]) {
        if (c.hasCell(mx + d, my)) continue;
        const x = mx + d * (0.5 - o.endInset - 0.03);
        const za = my - 0.5 + (c.hasCell(mx, my - 1) ? 0 : 0.06), zb = my + 0.5 - (c.hasCell(mx, my + 1) ? 0 : 0.06);
        c.tube(c.col(YELLOW), [x, f + 0.85, za], [x, f + 0.85, zb], 0.028, 5, c.F.metal);
        if (c.far) continue;
        c.tube(c.col(YELLOW), [x, f + 0.45, za], [x, f + 0.45, zb], 0.02, 4, c.F.metal);
        c.tube(c.col(YELLOW), [x, f, za + 0.03], [x, f + 0.85, za + 0.03], 0.028, 5, c.F.metal);
        if (!c.hasCell(mx, my + 1)) c.tube(c.col(YELLOW), [x, f, zb - 0.03], [x, f + 0.85, zb - 0.03], 0.028, 5, c.F.metal);
      }
    }
  }
  // on the headstocks, under the deck: there is no body to carry them
  lights(c, f - 0.14, o.endInset, c.v.engines.length > 0);
  return { ...driverAt(c, f, false), deckY: f };
}

// --- one- and two-cell stock: the ride-on loco, the hand trolley -------------------------------

function loco(c: Ctx): Pose {
  const g = runningGear(c, 1.3);
  const f = g.deck;
  const v = c.v;
  const z = c.zc;
  const eng = v.engines[0];
  if (!eng) throw new Error('buildRail: a loco without an engine');
  const steam = v.engines.some((e) => /coal|wood|charcoal/.test(e.def.fuel_type ?? ''));
  const GREEN = 0x2c6a3c, RED = 0xa02a24;
  // running plate and buffer beams
  c.box(c.col(BLACK), c.xr + 0.05, f - 0.1, z - 0.36, c.xf - 0.05, f, z + 0.36, 0.02, c.F.dark, c.F.floor);
  for (const [xe, d] of [[c.xf, 1], [c.xr, -1]] as const) c.box(c.col(RED), Math.min(xe - d * 0.02, xe - d * 0.08), f - 0.2, z - 0.38, Math.max(xe - d * 0.02, xe - d * 0.08), f + 0.02, z + 0.38, 0.01);
  const ex = eng.mx, dead = eng.hp <= 0;
  // which way is the engine's free end: the boiler's smokebox (or the hood's grille) faces it
  const d = c.hasCell(ex - 1, eng.my) && !c.hasCell(ex + 1, eng.my) ? 1 : c.hasCell(ex + 1, eng.my) ? -1 : 1;
  const body = c.col(dead ? darkenC(GREEN, 0.5) : GREEN);
  if (steam) {
    const r = 0.25, yc = f + r + 0.04;
    c.cyl(body, [ex - d * 0.5, yc, z], [ex + d * 0.3, yc, z], r, 14, c.F.metal, c.F.dark);
    c.cyl(c.col(BLACK), [ex + d * 0.3, yc, z], [ex + d * 0.42, yc, z], r + 0.012, 14, c.F.dark, c.F.dark);
    c.box(c.col(BLACK), ex - 0.3, f, z - 0.16, ex + 0.34, yc - r * 0.6, z + 0.16, 0.02, c.F.dark);
    if (!dead && !c.wrecked) {
      c.cyl(c.col(BLACK), [ex + d * 0.34, yc + r * 0.8, z], [ex + d * 0.34, yc + r + 0.3, z], 0.055, 8, c.F.dark, c.F.dark);
      c.cyl(c.col(BLACK), [ex + d * 0.34, yc + r + 0.28, z], [ex + d * 0.34, yc + r + 0.35, z], 0.085, 8, c.F.dark, c.F.dark);
      c.cyl(c.col(BRASS), [ex - d * 0.08, yc + r * 0.85, z], [ex - d * 0.08, yc + r + 0.15, z], 0.085, 8, c.F.chrome, c.F.chrome);
    }
    if (!c.far) {
      for (const t of [-0.28, 0.08]) c.cyl(c.col(BRASS), [ex + d * t, yc, z], [ex + d * (t + 0.03), yc, z], r + 0.008, 14, c.F.chrome, c.F.chrome);
      // cylinders beside the smokebox, a rod back along the wheels
      for (const s of [-1, 1]) {
        c.cyl(c.col(BLACK), [ex + d * 0.12, g.r + 0.04, z + s * 0.4], [ex + d * 0.4, g.r + 0.04, z + s * 0.4], 0.055, 8, c.F.dark, c.F.metal);
        c.tube(c.col(TREAD), [ex + d * 0.12, g.r + 0.04, z + s * 0.4], [ex - d * 0.6, g.r, z + s * 0.4], 0.014, 4, c.F.chrome);
      }
    }
    // a lamp bracket on the smokebox (lit only if BN gave it a headlight: see below)
    if (!c.far) c.box(c.col(BLACK), ex + d * 0.42 - 0.03, yc + r * 0.55, z - 0.05, ex + d * 0.42 + 0.03, yc + r * 0.55 + 0.1, z + 0.05, 0.02, c.F.dark);
  } else {
    c.box(body, ex - 0.42, f, z - 0.3, ex + 0.42, f + 0.5, z + 0.3, 0.05, c.F.metal);
    if (!c.far) c.box(c.col(BLACK), ex + d * 0.42 - 0.01, f + 0.08, z - 0.22, ex + d * 0.42 + 0.012, f + 0.42, z + 0.22, 0.005, c.F.fins, c.F.dark);
  }
  for (const l of v.parts.filter((p) => (has(p, 'CONE_LIGHT') || has(p, 'WIDE_CONE_LIGHT')) && p.hp > 0)) lampBox(c.lamps, d > 0 ? c.xf - 0.04 : c.xr + 0.04, c.Y(f + 0.2), l.my, 0.07, 0.05, d);
  // the driver rides astride the tender: its top is the seat, the bunker at the back holds the coal
  const seat = v.parts.find((p) => has(p, 'SEAT'));
  const ds = v.driverSeat();
  if (!seat && !ds) return { eyeH: f + 1.2, deckY: f };
  const sx = (seat ?? ds!).mx, top = 0.62;
  const tender = c.col(seat && seat.hp <= 0 ? darkenC(GREEN, 0.5) : GREEN);
  if (sx !== ex) {
    c.box(tender, sx - 0.45, f, z - 0.27, sx + 0.38, top - 0.04, z + 0.27, 0.04, c.F.metal);
    c.box(c.col(0x3a2a22), sx - 0.2, top - 0.04, z - 0.2, sx + 0.3, top, z + 0.2, 0.04, c.F.leather);
    const bunker = v.partsAt(sx, (seat ?? ds!).my).find((p) => p.def.location === 'fuel_source');
    if (bunker) {
      c.box(tender, sx - 0.45, top - 0.04, z - 0.27, sx - 0.24, top + 0.22, z + 0.27, 0.03, c.F.metal);
      if (bunker.hp > 0 && bunker.charges > 0 && !c.wrecked) c.box(COAL, sx - 0.42, top + 0.2, z - 0.24, sx - 0.27, top + 0.27, z + 0.24, 0.04, c.F.tread);
    }
  } else c.box(c.col(0x3a2a22), sx - 0.25, f + 0.5, z - 0.2, sx + 0.2, f + 0.56, z + 0.2, 0.04, c.F.leather);
  if (!ds) return { eyeH: f + 1.2, deckY: f };
  // the regulator: a pair of handles on the backhead, where the hands go
  const gx = sx + 0.42, gy = top + 0.3;
  if (!c.far) for (const s of [-1, 1]) c.tube(c.col(BRASS), [gx + 0.08, gy - 0.12, z + s * 0.1], [gx, gy, z + s * 0.14], 0.015, 5, c.F.chrome);
  if (!seat) return { eyeH: f + 1.2, deckY: f };
  return {
    eyeH: top + 0.72, deckY: f,
    ride: {
      kind: 'seat', hip: [sx, c.Y(top + 0.07), z], lean: 0.08,
      grips: [[gx, c.Y(gy), z + 0.14], [gx, c.Y(gy), z - 0.14]],
      feet: [[sx + 0.25, c.Y(f + 0.05), z + 0.32], [sx + 0.25, c.Y(f + 0.05), z - 0.32]],
    },
  };
}

function trolley(c: Ctx): Pose {
  const g = runningGear(c, 1.3);
  const f = g.deck;
  const x0 = c.xr + 0.06, x1 = c.xf - 0.06, z0 = c.zl + 0.08, z1 = c.zr - 0.08;
  // a timber platform on a steel frame
  c.box(c.col(UNDER), x0 + 0.04, f - 0.1, z0 + 0.04, x1 - 0.04, f - 0.04, z1 - 0.04, 0.01, c.F.dark);
  c.box(c.col(TIMBER), x0, f - 0.04, z0, x1, f, z1, 0.01, c.F.ribbed);
  // a load space is a tub of low sideboards; a seat is a bench
  const bins = c.v.parts.filter(isBin);
  for (const b of bins) {
    const t = c.col(b.hp > 0 ? darkenC(TIMBER, 0.85) : darkenC(TIMBER, 0.45));
    const h = b.hp > 0 ? 0.24 : 0.08;
    const xa = Math.max(x0, b.mx - 0.5), xb = Math.min(x1, b.mx + 0.5);
    for (const z of [z0, z1 - 0.04]) c.box(t, xa, f, z, xb, f + h, z + 0.04, 0.005, c.F.ribbed);
    if (!c.hasCell(b.mx + 1, b.my)) c.box(t, xb - 0.04, f, z0, xb, f + h, z1, 0.005, c.F.ribbed);
    if (!c.hasCell(b.mx - 1, b.my)) c.box(t, xa, f, z0, xa + 0.04, f + h, z1, 0.005, c.F.ribbed);
  }
  if (!c.far) benches(c, f, 0x3a4a36);
  // the push handle at the rear
  if (!c.wrecked) {
    const hx = x0 + 0.03;
    for (const z of [z0 + 0.06, z1 - 0.06]) c.tube(c.col(STEEL), [hx, f - 0.04, z], [hx - 0.02, f + 0.6, z], 0.02, 5, c.F.metal);
    c.tube(c.col(STEEL), [hx - 0.02, f + 0.6, z0 + 0.06], [hx - 0.02, f + 0.6, z1 - 0.06], 0.022, 5, c.F.metal);
  }
  return { ...driverAt(c, f, false), deckY: f };
}

export function buildRail(v: Vehicle, L0: Layout, base: number, info: RailInfo, far = false): ModelBuild {
  const L: Layout = { ...L0, zOf: (my: number) => my, xOf: (mx: number) => mx };
  if (!v.wheels.length) throw new Error(`buildRail: ${info.kind} without wheels`);
  const c = new Ctx(v, base, far);
  let pose: Pose;
  switch (info.kind) {
    case 'coach': pose = carriage(c, false); break;
    case 'tram': pose = carriage(c, true); break;
    case 'hopper': pose = hopper(c); break;
    case 'draisine': pose = draisine(c); break;
    case 'loco': pose = loco(c); break;
    case 'trolley': pose = trolley(c); break;
    default: throw new Error(`buildRail: no model for kind ${String((info as { kind: unknown }).kind)}`);
  }
  const d = v.driverSeat();
  return {
    body: null, roof: c.out(c.roof), parts: c.out(c.parts), glass: c.out(c.glass), lamps: c.out(c.lamps), tails: c.out(c.tails), beacons: null,
    skin: null, skinJob: null, skinKey: '', layout: L,
    eyeH: pose.eyeH, deckY: pose.deckY, driverZ: d ? d.my : null, driverX: d ? d.mx : undefined, eyeX: d ? d.mx + 0.05 : undefined,
    parkedLean: 0, bodyUsesParts: true, ride: pose.ride,
  };
}
