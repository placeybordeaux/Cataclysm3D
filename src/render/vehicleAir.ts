import type * as THREE from 'three';
import { has, type Vehicle, type VehiclePart } from '../game/vehicle';
import { GeomBuilder, type V3 } from './geometry';
import { wheelRadius, type Layout } from './vehicleLayout';
import { Batches, chamferBox, partFrames, tube, wheel } from './vehicleGeom';
import { darkenC, lampBox, seat, steeringWheel, type ModelBuild } from './vehicleModel';
import { rimGrips, type RideAnchors } from './vehicleRider';
import { liveryBody, skinLayoutInfo } from './vehicleSkin';
import type { TileFrame } from './textureSource';

// The "model" look for aircraft: BN's light planes, the biplane, the flying motorbike, the
// passenger / cargo planes and airliners, the business jet, the three fighters, the float
// plane, every helicopter (two-seaters to the Osprey and the gyrocopter) with their wrecks,
// and the blimp / airships. Their templates are frames (collision is the cells), and the
// frame look drew them as a grid of tiles: an airliner was a 41 x 41 m quilt of plates.
//
// What gets drawn is read from the parts, never the prototype id:
//  - the kind: BALLOON cells make an airship; wing parts (WING, but not a race car's spoiler,
//    which BN flags WING too) a fixed-wing craft, a `fighter` if it flies on thrusters, a `jet`
//    if its engines are turbines, else a `plane`; a ROTOR a helicopter. A crashed helicopter
//    that lost its rotor is still one: no wheels or hull, and a turbine or a flight recorder;
//  - the fuselage is lofted along the grid's spine: each row's run of body cells around the
//    centre line is a cross-section, so the nose, cabin, tail boom and a wreck's torn side all
//    come from the cells. Rows with glass get it in the skin (a row of glass right across is a
//    windscreen / canopy), doors open as holes, a row without a roof is an open cockpit;
//  - cells off the spine are surfaces: wing cells (and a helicopter's stub wings, stabilisers
//    and an Osprey's wing) are lofted as aerofoils over exactly their cells, so sweep and
//    taper are BN's; wings mounted on the roof sit high, others low, two wings make a biplane;
//  - PROPELLER parts are propellers (turbofan pods when the engine is a turbine, nozzles for
//    thrusters), ROTOR parts a mast, hub and blades, wheels landing gear at their cells
//    (skids for a helicopter without any), FLOATS pontoons;
//  - an airship is an envelope over its balloon cells and a gondola built wall by wall from
//    the cells under it.
// Paint: grey for the thruster jets, olive for armed or armoured helicopters, white with a
// red band for one carrying beds (medevac), wood and doped canvas for wooden frames, white
// with the spawn paint as trim otherwise. Broken glass is out, broken panels are dark, dead
// wing cells at a tip are gone, a dead rotor hangs; a wreck (half its parts destroyed, a grid
// that lost a side, or a helicopter with no rotor) is scorched and sits on its belly.
//
// The solid body covers the cells it collides with and stays inside them; only things over
// head height (rotor blades, the fin's tip) reach past.
//
// Local frame as vehicleMesh.ts: X = mount x (forward), Z = mount y (right), Y = metres above
// the ground. Everything here is built from y = 0 and lifted by `base` at the end.

export type AirKind = 'plane' | 'jet' | 'fighter' | 'helicopter' | 'airship';

export interface AirInfo {
  kind: AirKind;
}

// BN flags a spoiler WING as well (it is the same downforce maths): only the id tells a race
// car's spoiler from a wing.
const isWing = (p: VehiclePart) => has(p, 'WING') && !/spoiler/.test(p.def.id);
// The hover tanks' repulsor is BALLOON + ROTOR + FLOATS, mounted under the hull.
const isBalloon = (p: VehiclePart) => has(p, 'BALLOON') && p.def.location !== 'under';
const isRotor = (p: VehiclePart) => has(p, 'ROTOR') && !has(p, 'PROPELLER') && p.def.location !== 'under';
const isThruster = (p: VehiclePart) => has(p, 'PROPELLER') && /thruster/.test(p.def.id);
const isProp = (p: VehiclePart) => has(p, 'PROPELLER') && !/thruster/.test(p.def.id);
const isFloat = (p: VehiclePart) => has(p, 'FLOATS') && !has(p, 'BALLOON');
const isGlass = (p: VehiclePart) => has(p, 'WINDSHIELD') || (has(p, 'WINDOW') && !has(p, 'OPENABLE'));
const isDoor = (p: VehiclePart) => has(p, 'OPENABLE') && has(p, 'OBSTACLE');
const isTurbine = (p: VehiclePart) => has(p, 'ENGINE') && /turbine/.test(p.def.id);

/** Is this (frame) grid an aircraft, and which? null = not one: it stays a frame. Read from the parts, never the prototype id. */
export function aircraft(v: Vehicle): AirInfo | null {
  if (!v.parts.length) return null;
  if (v.parts.some((p) => has(p, 'BALLOON') && p.def.location === 'under')) return null;
  if (v.parts.some(isBalloon)) return { kind: 'airship' };
  const wings = v.parts.filter(isWing);
  if (wings.length >= 2 && wings.some((p) => p.def.location === 'structure')) {
    return { kind: v.parts.some(isThruster) ? 'fighter' : v.parts.some(isTurbine) ? 'jet' : 'plane' };
  }
  if (v.parts.some(isRotor)) return { kind: 'helicopter' };
  // A crashed helicopter that lost its rotor: nothing else stands on no wheels and no hull
  // with a turbine or a flight recorder aboard.
  const grounded = !v.wheels.length && !v.parts.some((p) => has(p, 'FLOATS'));
  const avionics = v.parts.some((p) => isTurbine(p) || p.def.id === 'black_box');
  if (grounded && avionics && v.parts.some((p) => has(p, 'CONTROLS') || has(p, 'SEAT'))) return { kind: 'helicopter' };
  return null;
}

// --- solids ------------------------------------------------------------------------------

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mid = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const spow = (v: number, e: number) => Math.sign(v) * Math.abs(v) ** e;

/** Normal of a quad that may have a collapsed edge (a loft closing to a point). */
function quadNormal(a: V3, b: V3, d: V3, e: V3): V3 {
  let n = cross(sub(b, a), sub(d, a));
  if (Math.hypot(n[0], n[1], n[2]) < 1e-9) n = cross(sub(d, a), sub(e, a));
  const l = Math.hypot(n[0], n[1], n[2]);
  return l < 1e-9 ? [0, 1, 0] : [n[0] / l, n[1] / l, n[2] / l];
}

/** Quad wound to face away from `c` (`inward`: toward it, the cabin side of a skin). */
function quadOut(g: GeomBuilder, c: V3, a: V3, b: V3, d: V3, e: V3, f: TileFrame, uv: readonly number[], inward = false): void {
  const n = quadNormal(a, b, d, e);
  const m: V3 = [(a[0] + b[0] + d[0] + e[0]) / 4 - c[0], (a[1] + b[1] + d[1] + e[1]) / 4 - c[1], (a[2] + b[2] + d[2] + e[2]) / 4 - c[2]];
  if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] >= 0 !== inward) g.quad(a, b, d, e, n, uv, f);
  else g.quad(e, d, b, a, [-n[0], -n[1], -n[2]], [uv[2], uv[3], uv[0], uv[1]], f);
}

function triOut(g: GeomBuilder, c: V3, a: V3, b: V3, d: V3, f: TileFrame, inward = false): void {
  const n = quadNormal(a, b, d, d);
  const m: V3 = [(a[0] + b[0] + d[0]) / 3 - c[0], (a[1] + b[1] + d[1]) / 3 - c[1], (a[2] + b[2] + d[2]) / 3 - c[2]];
  const uv = [a[0], a[2], b[0], b[2], d[0], d[2]];
  if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] >= 0 !== inward) g.tri(a, b, d, n, uv, f, [1, 1, 1]);
  else g.tri(d, b, a, [-n[0], -n[1], -n[2]], [uv[4], uv[5], uv[2], uv[3], uv[0], uv[1]], f, [1, 1, 1]);
}

const centroid = (r: V3[]): V3 => {
  const c: V3 = [0, 0, 0];
  for (const p of r) { c[0] += p[0] / r.length; c[1] += p[1] / r.length; c[2] += p[2] / r.length; }
  return c;
};

/** Skin between consecutive rings (same point count), with optional end caps: pods, wings, fins, blades. */
function loftRings(g: GeomBuilder, rings: V3[][], f: TileFrame, caps: 'both' | 'none' | 'first' | 'last' = 'both', cap: TileFrame = f): void {
  const cs = rings.map(centroid);
  for (let i = 0; i + 1 < rings.length; i++) {
    const A = rings[i], B = rings[i + 1], c = mid(cs[i], cs[i + 1]);
    let run = 0;
    for (let k = 0; k < A.length; k++) {
      const k1 = (k + 1) % A.length;
      const len = Math.hypot(A[k1][0] - A[k][0], A[k1][1] - A[k][1], A[k1][2] - A[k][2]);
      const along = Math.hypot(B[k][0] - A[k][0], B[k][1] - A[k][1], B[k][2] - A[k][2]);
      quadOut(g, c, A[k], B[k], B[k1], A[k1], f, [0, run, along, run + len]);
      run += len;
    }
  }
  const end = (i: number, j: number) => {
    const R = rings[i], c = cs[i], inside = cs[j];
    for (let k = 0; k < R.length; k++) triOut(g, inside, c, R[k], R[(k + 1) % R.length], cap);
  };
  if (rings.length > 1 && (caps === 'both' || caps === 'first')) end(0, 1);
  if (rings.length > 1 && (caps === 'both' || caps === 'last')) end(rings.length - 1, rings.length - 2);
}

/** An elliptical ring across x at (x, y, z): pods, nacelles, floats, the envelope. */
function ringX(x: number, y: number, z: number, ry: number, rz: number, sides: number, n = 2): V3[] {
  const out: V3[] = [];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    out.push([x, y + ry * spow(Math.sin(a), 2 / n), z + rz * spow(Math.cos(a), 2 / n)]);
  }
  return out;
}

// --- reading the grid --------------------------------------------------------------------

interface Cell {
  x: number;
  z: number;
  ps: VehiclePart[];
  /** `wing` / `balloon` / `prop`: nothing but that part holds the cell up; `body`: a frame. */
  cls: 'body' | 'wing' | 'prop' | 'balloon';
  /** Part of its row's fuselage section. */
  core: boolean;
  /** A wing mounted on the roof of a body cell. */
  over: boolean;
}

interface Side {
  glass?: VehiclePart;
  door?: VehiclePart;
  board?: VehiclePart;
}

interface Row {
  x: number;
  core: Cell[];
  lo: number; hi: number; top: number; bot: number;
  /** Crew / passenger space: glass, doors, a roof or seats. */
  cabin: boolean;
  roofed: boolean;
  /** Glass across the row (a windscreen, a canopy), not only in its side walls. */
  glassTop: boolean;
  glassTopAlive: boolean;
  L: Side;
  R: Side;
  /** Superellipse exponent of the section: 2 round, higher boxier. */
  n: number;
}

interface Station {
  x: number; lo: number; hi: number; top: number; bot: number; n: number;
}

interface Seg {
  a: Station;
  b: Station;
  row: Row;
  /** The forward-facing step behind a fighter's cockpit: its air intakes. */
  intake?: boolean;
}

const key = (x: number, z: number) => (x + 512) * 1024 + (z + 512);
const BANDS = ['belly', 'belly', 'side', 'window', 'upper', 'roof', 'roof', 'upper', 'window', 'side', 'belly', 'belly'] as const;

const BLACK = 0x232325, STEEL = 0x5a5c60, TYRE = 0x2e2e2c, TRIM = 0xb4b2aa, FLOOR = 0x5a5b5e;
const WOOD = 0x8a6238, CANVAS = 0xc9b98a;

type Frames = ReturnType<typeof partFrames>;

/** Everything the builders share: batches, the grid read into cells and rows, paint. */
class Ctx {
  readonly F: Frames = partFrames();
  readonly parts = new Batches();
  readonly roof = new Batches();
  readonly beacons = new Batches();
  readonly glass = new GeomBuilder();
  readonly lamps = new GeomBuilder();
  readonly cells = new Map<number, Cell>();
  readonly xs: number[];
  readonly xr: number; readonly xf: number; readonly zl: number; readonly zr: number;
  /** The centre line (mount y, a whole or half cell). */
  readonly zc: number;
  /** Half the parts destroyed (burnt out). */
  readonly wrecked: boolean;
  /** A wreck by shape: a grid that lost a side or its rotor. */
  crashed = false;
  paint = 0xd6d8d6;
  belly = 0xa9adb2;
  accent = 0x8a8f96;
  wingPaint = 0xd6d8d6;
  skin: TileFrame;
  constructor(readonly v: Vehicle, readonly kind: AirKind, readonly far: boolean) {
    this.skin = this.F.armor;
    for (const p of v.parts) {
      const k = key(p.mx, p.my);
      let c = this.cells.get(k);
      if (!c) this.cells.set(k, (c = { x: p.mx, z: p.my, ps: [], cls: 'body', core: false, over: false }));
      c.ps.push(p);
    }
    if (!this.cells.size) throw new Error('buildAir: vehicle without parts');
    for (const c of this.cells.values()) {
      const st = c.ps.filter((p) => p.def.location === 'structure');
      const frame = st.some((p) => !isWing(p) && !isBalloon(p) && !has(p, 'PROPELLER'));
      c.cls = frame || !st.length ? 'body' : st.some(isWing) ? 'wing' : st.some(isBalloon) ? 'balloon' : 'prop';
      c.over = c.cls === 'body' && c.ps.some(isWing);
    }
    const all = [...this.cells.values()];
    this.xr = Math.min(...all.map((c) => c.x)) - 0.5; this.xf = Math.max(...all.map((c) => c.x)) + 0.5;
    this.zl = Math.min(...all.map((c) => c.z)) - 0.5; this.zr = Math.max(...all.map((c) => c.z)) + 0.5;
    this.xs = [];
    for (let x = this.xf - 0.5; x >= this.xr + 0.5; x--) this.xs.push(x);
    // The centre line: the median of the rows' body middles, so a wing torn off one side (or
    // a wreck missing half its nose) doesn't drag it over.
    const mids: number[] = [];
    for (const x of this.xs) {
      const zs = this.row(x).filter((c) => c.cls === 'body' || c.cls === 'prop' || c.cls === 'balloon').map((c) => c.z);
      if (zs.length) mids.push((Math.min(...zs) + Math.max(...zs)) / 2);
    }
    mids.sort((a, b) => a - b);
    this.zc = mids.length ? mids[Math.floor((mids.length - 1) / 2)] : (this.zl + this.zr) / 2;
    const body = v.parts.filter((p) => !has(p, 'WHEEL'));
    this.wrecked = body.length > 0 && body.filter((p) => p.hp <= 0).length * 2 >= body.length;
  }
  cell(x: number, z: number): Cell | undefined {
    return this.cells.get(key(x, z));
  }
  row(x: number): Cell[] {
    const out: Cell[] = [];
    for (let z = this.zl + 0.5; z <= this.zr - 0.5; z++) {
      const c = this.cells.get(key(x, z));
      if (c) out.push(c);
    }
    return out;
  }
  /** Scorch a colour: a wreck is darker and pulled toward soot, so it doesn't read as shade. */
  tone(c: number): number {
    if (!this.wrecked && !this.crashed) return c;
    const k = this.wrecked ? 0.5 : 0.72, t = this.wrecked ? 0.45 : 0.25;
    const d = darkenC(c, k), soot = 0x2a2622;
    const ch = (s: number) => Math.round(((d >> s) & 255) * (1 - t) + ((soot >> s) & 255) * t);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
  }
  g = (tint: number) => this.parts.get(tint);
  box(tint: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r = 0.04, side: TileFrame = this.F.metal, top: TileFrame = side, b: Batches = this.parts): void {
    chamferBox(b.get(tint), Math.min(x0, x1), y0, Math.min(z0, z1), Math.max(x0, x1), y1, Math.max(z0, z1), r, side, top);
  }
  tube(tint: number, a: V3, b: V3, r: number, sides = 6, f: TileFrame = this.F.dark): void {
    tube(this.parts.get(tint), a, b, r, f, sides);
  }
  /** A round pod along x through [x, y, z, ry, rz] stations. */
  pod(tint: number, sts: [number, number, number, number, number][], sides = 10, f: TileFrame = this.F.metal, b: Batches = this.parts, n = 2): void {
    loftRings(b.get(tint), sts.map(([x, y, z, ry, rz]) => ringX(x, y, z, ry, rz, this.far ? Math.min(sides, 8) : sides, n)), f);
  }
  /** A solid between two polygons with the same point count: fins, blades, struts. */
  slab(tint: number, a: V3[], b: V3[], f: TileFrame = this.F.metal, bt: Batches = this.parts): void {
    loftRings(bt.get(tint), [a, b], f);
  }
  alive(f: (p: VehiclePart) => boolean): boolean {
    return this.v.parts.some((p) => f(p) && p.hp > 0);
  }
  out(b: Batches | GeomBuilder, base: number): THREE.BufferGeometry | null {
    const g = b instanceof Batches ? b.build() : b.vertexCount ? b.build() : null;
    if (g && base) g.translate(0, base, 0);
    return g;
  }
}

// --- fuselage ----------------------------------------------------------------------------

interface Fus {
  rows: Row[];
  byX: Map<number, Row>;
  runs: Station[][];
  y0: number;
  floorY: number;
  hcab: number;
  walkIn: boolean;
  /** Front / rear rows of the cabin (mount x). */
  cabF: number;
  cabR: number;
  /** Section at x (interpolated), null off the fuselage. */
  sect(x: number): Station | null;
}

const feature = (p: VehiclePart) =>
  ((has(p, 'ROOF') || has(p, 'AISLE')) && !isBalloon(p) && !has(p, 'PROPELLER')) || has(p, 'SEAT') || has(p, 'CONTROLS') || has(p, 'BED') || isDoor(p) || has(p, 'WINDSHIELD') || has(p, 'WINDOW');

/** Read the spine: which cells of each row are fuselage, and how big its section is. */
function readFuselage(c: Ctx, y0: number): Fus {
  const fighter = c.kind === 'fighter';
  // 1. each row's run of body cells around the centre line
  const runs = new Map<number, Cell[]>();
  let m = 0;
  for (const x of c.xs) {
    const cs = c.row(x);
    const ok = (q: Cell) => q.cls === 'body' || q.cls === 'prop' || (q.cls === 'wing' && Math.abs(q.z - c.zc) <= 0.5);
    let seed = cs.filter((q) => ok(q) && Math.abs(q.z - c.zc) <= 0.5);
    if (!seed.length) {
      // a wreck with the middle torn out: the nearest body cell carries the section
      const near = cs.filter((q) => ok(q) && Math.abs(q.z - c.zc) <= 1.5).sort((a, b) => Math.abs(a.z - c.zc) - Math.abs(b.z - c.zc));
      seed = near.slice(0, 1);
    }
    if (!seed.length) continue;
    let lo = Math.min(...seed.map((q) => q.z)), hi = Math.max(...seed.map((q) => q.z));
    for (let q = c.cell(x, lo - 1); q && ok(q); q = c.cell(x, lo - 1)) lo--;
    for (let q = c.cell(x, hi + 1); q && ok(q); q = c.cell(x, hi + 1)) hi++;
    const run: Cell[] = [];
    for (let z = lo; z <= hi; z++) run.push(c.cell(x, z)!);
    runs.set(x, run);
    for (const q of run) if (q.ps.some(feature)) m = Math.max(m, Math.abs(q.z - c.zc) + 0.5);
  }
  // 2. clip: the fuselage is no wider than its cabin (an Osprey's wing runs out of the
  // cabin's row), and behind the cabin it only narrows (an Apache's stub wings, a tail's
  // stabilisers are surfaces, not fuselage)
  const cabinX = [...runs.entries()].filter(([, r]) => r.some((q) => q.ps.some(feature))).map(([x]) => x);
  const cabF = cabinX.length ? Math.max(...cabinX) : c.xf - 0.5, cabR = cabinX.length ? Math.min(...cabinX) : c.xr + 0.5;
  if (!m) m = Infinity;
  let half = m;
  const rows: Row[] = [];
  const byX = new Map<number, Row>();
  for (const x of c.xs) {
    let run = runs.get(x);
    if (!run) { half = Math.min(half, m); continue; }
    if (x >= cabR) half = m;
    run = run.filter((q) => Math.abs(q.z - c.zc) + 0.5 <= half + 1e-6);
    if (!run.length) run = runs.get(x)!.slice().sort((a, b) => Math.abs(a.z - c.zc) - Math.abs(b.z - c.zc)).slice(0, 1);
    if (x < cabR) half = Math.max(...run.map((q) => Math.abs(q.z - c.zc) + 0.5));
    for (const q of run) q.core = true;
    const edgeL = run[0], edgeR = run[run.length - 1];
    const sideOf = (q: Cell): Side => ({
      glass: q.ps.find(isGlass), door: q.ps.find(isDoor),
      board: q.ps.find((p) => has(p, 'FULL_BOARD') || has(p, 'HALF_BOARD')),
    });
    const inner = run.length > 2 ? run.slice(1, -1) : run.length === 2 ? [] : [];
    const top = [...inner, ...(run.every((q) => q.ps.some(isGlass)) && run.length > 1 ? run : [])].flatMap((q) => q.ps.filter(isGlass));
    const cabin = x <= cabF && x >= cabR && run.some((q) => q.ps.some(feature));
    const row: Row = {
      x, core: run, lo: run[0].z - 0.46, hi: edgeR.z + 0.46, top: 0, bot: 0, cabin,
      roofed: run.some((q) => q.ps.some((p) => has(p, 'ROOF') && !isBalloon(p) && !has(p, 'PROPELLER') && p.hp > 0)),
      glassTop: top.length > 0, glassTopAlive: top.some((p) => p.hp > 0),
      L: sideOf(edgeL), R: sideOf(edgeR), n: 2.4,
    };
    rows.push(row);
    byX.set(x, row);
  }
  if (!rows.length) throw new Error('buildAir: no fuselage cells on the centre line');
  // 3. section heights: a cabin you walk in is taller than one you sit in; nose rows sit low,
  // tail rows hang from the roof line and taper to the tail
  const walkIn = !fighter && rows.some((r) => r.cabin && r.core.some((q) => q.ps.some((p) => has(p, 'AISLE') && !isBalloon(p) && !has(p, 'PROPELLER'))));
  const cabRows = rows.filter((r) => r.cabin);
  const wmax = Math.max(...(cabRows.length ? cabRows : rows).map((r) => r.hi - r.lo));
  const hcab = fighter ? Math.min(1.25, 0.55 + 0.25 * wmax) : walkIn ? 2.15 + 0.05 * wmax : Math.min(1.75, 0.95 + 0.28 * wmax);
  const aft = rows.filter((r) => r.x < cabR), nAft = aft.length;
  // a fighter's nose and cockpit are narrower than the body behind them: the step is its intakes
  const lastGlass = fighter ? Math.min(...rows.filter((r) => r.core.some((q) => q.ps.some(isGlass))).map((r) => r.x), c.xf) : Infinity;
  for (const r of rows) {
    const w = r.hi - r.lo;
    if (fighter && r.x >= lastGlass && r.x <= c.xf) {
      const h = Math.max(0.42, (w / 2) * 0.62);
      r.lo = c.zc - h; r.hi = c.zc + h;
    }
    if (r.cabin && !fighter) {
      r.bot = y0; r.top = y0 + hcab; r.n = walkIn ? 2.8 : 2.4;
      continue;
    }
    let h = Math.min(hcab * 0.88, 0.5 + 0.42 * w);
    if (fighter) h = hcab;
    if (r.x > cabF) {
      r.bot = y0 + 0.3 * (hcab - h); r.top = r.bot + h;
    } else if (r.x < cabR) {
      const i = aft.indexOf(r), narrow = r.core.length <= 2 && !fighter;
      const t = narrow ? (i + 0.5) / nAft : 0;
      h *= 1 - 0.45 * t;
      const k = 1 - 0.4 * t, zm = (r.lo + r.hi) / 2;
      if (narrow) { r.lo = zm - (w / 2) * k; r.hi = zm + (w / 2) * k; r.n = 2; }
      r.top = y0 + hcab - 0.12 * (hcab - h); r.bot = r.top - h;
    } else {
      r.bot = y0; r.top = y0 + h;
    }
  }
  // 4. stations: row boundaries carry the smaller of the two sections (so the skin never
  // leaves a row's cells), a row bigger than both its neighbours keeps its own in the middle
  const own = (r: Row, x: number): Station => ({ x, lo: r.lo, hi: r.hi, top: r.top, bot: r.bot, n: r.n });
  const scaled = (r: Row, x: number, s: number, ty: number): Station => {
    const zm = (r.lo + r.hi) / 2, ym = lerp(r.bot, r.top, ty);
    return { x, lo: lerp(zm, r.lo, s), hi: lerp(zm, r.hi, s), top: lerp(ym, r.top, s), bot: lerp(ym, r.bot, s), n: lerp(2, r.n, s) };
  };
  const meet = (a: Row, b: Row, x: number): Station => {
    let lo = Math.max(a.lo, b.lo), hi = Math.min(a.hi, b.hi);
    if (hi - lo < 0.3) { const zm = (a.lo + a.hi + b.lo + b.hi) / 4; lo = zm - 0.15; hi = zm + 0.15; }
    let top = Math.min(a.top, b.top), bot = Math.max(a.bot, b.bot);
    if (top - bot < 0.2) { const ym = (a.top + a.bot + b.top + b.bot) / 4; top = ym + 0.1; bot = ym - 0.1; }
    return { x, lo, hi, top, bot, n: Math.min(a.n, b.n) };
  };
  const stRuns: Station[][] = [];
  const segs: Seg[] = [];
  const flat: { st: Station; toward: number }[] = [];
  const first = rows[0].x, last = rows[rows.length - 1].x;
  let i = 0;
  while (i < rows.length) {
    let j = i;
    while (j + 1 < rows.length && rows[j + 1].x === rows[j].x - 1) j++;
    const sts: Station[] = [];
    const push = (s: Station, r: Row, intake = false) => {
      if (sts.length) segs.push({ a: sts[sts.length - 1], b: s, row: r, intake });
      sts.push(s);
    };
    for (let k = i; k <= j; k++) {
      const r = rows[k];
      const blunt = r.core.some((q) => q.ps.some(isThruster));
      if (k === i) {
        if (r.x === first && !blunt) {
          // the nose: a rounded cap inside the first row
          // (a fighter's is a cone: its radome)
          const cap: [number, number][] = fighter ? [[0, 0.02], [0.3, 0.3], [0.62, 0.6], [0.95, 0.9]] : [[0, 0.02], [0.07, 0.37], [0.22, 0.63], [0.5, 0.87]];
          for (const [d, s] of cap) push(scaled(r, r.x + 0.5 - d, s, 0.42), r);
        } else {
          push(own(r, r.x + 0.5), r);
          flat.push({ st: sts[sts.length - 1], toward: -1 });
        }
      } else {
        const prev = rows[k - 1];
        const st = meet(prev, r, r.x + 0.5);
        if (fighter && prev.x === lastGlass) {
          // the intake step: the narrow forebody ends on a forward-facing wall
          push(own(prev, r.x + 0.5), prev);
          push(own(r, r.x + 0.48), r, true);
        } else push(st, prev);
        const nb = k < j ? meet(r, rows[k + 1], 0) : null;
        const peak = nb && (r.hi - r.lo > Math.max(st.hi - st.lo, nb.hi - nb.lo) + 0.3 || r.top - r.bot > Math.max(st.top - st.bot, nb.top - nb.bot) + 0.15);
        if (peak) push(own(r, r.x), r);
      }
      if (k === j) {
        if (r.x === last && !blunt) {
          // the tail: closes high, on the roof line
          const tail: [number, number][] = k === i ? [[0.78, 0.63], [1, 0.02]] : [[0.5, 0.8], [0.85, 0.45], [1, 0.02]];
          for (const [d, s] of tail) push(scaled(r, r.x + 0.5 - d, s, 0.7), r);
        } else {
          push(own(r, r.x - 0.5), r);
          flat.push({ st: sts[sts.length - 1], toward: 1 });
        }
      }
    }
    stRuns.push(sts);
    i = j + 1;
  }
  const floorY = y0 + (fighter ? hcab - 0.75 : walkIn ? 0.22 : 0.15);
  const fus: Fus = {
    rows, byX, runs: stRuns, y0, floorY, hcab, walkIn, cabF, cabR,
    sect(x) {
      for (const sts of stRuns) {
        if (x > sts[0].x + 0.5 || x < sts[sts.length - 1].x - 0.5) continue;
        if (x >= sts[0].x) return sts[0];
        for (let k = 0; k + 1 < sts.length; k++) {
          const a = sts[k], b = sts[k + 1];
          if (x <= a.x && x >= b.x) {
            const t = a.x === b.x ? 0 : (a.x - x) / (a.x - b.x);
            return { x, lo: lerp(a.lo, b.lo, t), hi: lerp(a.hi, b.hi, t), top: lerp(a.top, b.top, t), bot: lerp(a.bot, b.bot, t), n: lerp(a.n, b.n, t) };
          }
        }
        return sts[sts.length - 1];
      }
      return null;
    },
  };
  skin(c, fus, segs, flat);
  return fus;
}

/** Twelve points round a section: belly, lower side, the window band's sill and head, shoulder, crown (right side up, left side down). */
function sectionRing(s: Station, wb: number, wt: number): V3[] {
  const zc = (s.lo + s.hi) / 2, hw = (s.hi - s.lo) / 2, yc = (s.top + s.bot) / 2, hh = (s.top - s.bot) / 2, e = 2 / s.n;
  const ang = (y: number) => {
    const d = clamp((y - yc) / Math.max(hh, 1e-6), -0.95, 0.95);
    return Math.asin(spow(d, 1 / e));
  };
  const a1 = clamp(ang(wb), -0.45, 0.7), a2 = clamp(ang(wt), a1 + 0.12, 0.98);
  const A = [-Math.PI / 2, -1.05, -0.56, a1, a2, 1.1, Math.PI / 2];
  const pt = (a: number, sg: number): V3 => [s.x, yc + hh * spow(Math.sin(a), e), zc + sg * hw * spow(Math.cos(a), e)];
  return [...A.map((a) => pt(a, 1)), ...[5, 4, 3, 2, 1].map((k) => pt(A[k], -1))];
}

/** Half the section's width at height y (the floor's edge). */
function halfAt(s: Station, y: number): number {
  const yc = (s.top + s.bot) / 2, hh = (s.top - s.bot) / 2, hw = (s.hi - s.lo) / 2;
  const d = Math.abs((y - yc) / Math.max(hh, 1e-6));
  return d >= 1 ? 0 : hw * (1 - d ** s.n) ** (1 / s.n);
}

function skin(c: Ctx, fus: Fus, segs: Seg[], flat: { st: Station; toward: number }[]): void {
  const fighter = c.kind === 'fighter';
  const wb = fus.floorY + (fus.walkIn ? 0.85 : 0.6), wt = fus.floorY + (fus.walkIn ? 1.6 : 1.28);
  const paint = c.tone(c.paint), belly = c.tone(c.belly), dark = c.tone(darkenC(c.paint, 0.5)), door = c.tone(darkenC(c.paint, 0.82)), trim = c.tone(TRIM);
  const F = c.F;
  const rings = new Map<Station, V3[]>();
  const ringOf = (s: Station) => {
    let r = rings.get(s);
    if (!r) rings.set(s, (r = sectionRing(s, wb, wt)));
    return r;
  };
  const centre = (s: Station): V3 => [s.x, (s.top + s.bot) / 2, (s.lo + s.hi) / 2];
  for (const { a, b, row, intake } of segs) {
    const A = ringOf(a), B = ringOf(b), cc = mid(centre(a), centre(b));
    const cabin = row.cabin && !fighter;
    const open = cabin && !row.roofed && !row.glassTop;
    let run = 0;
    for (let s = 0; s < 12; s++) {
      const k1 = (s + 1) % 12, band = BANDS[s], side = s < 6 ? row.R : row.L;
      const len = Math.hypot(A[k1][1] - A[s][1], A[k1][2] - A[s][2]);
      const uv = [a.x, run, b.x, run + len];
      run += len;
      const emit = (bt: Batches, tint: number, inner: boolean, f: TileFrame = c.skin) => {
        quadOut(bt.get(tint), cc, A[s], B[s], B[k1], A[k1], f, uv);
        if (inner && !c.far) quadOut(bt.get(trim), cc, A[s], B[s], B[k1], A[k1], F.metal, uv, true);
      };
      const glaze = () => quadOut(c.glass, cc, A[s], B[s], B[k1], A[k1], F.light, [0, 0, 1, 1]);
      if (intake) { emit(c.parts, 0x151517, false, F.dark); continue; }
      if (!cabin) { emit(c.parts, band === 'belly' ? belly : paint, false); continue; }
      const dead = side.board && side.board.hp <= 0;
      // (the belly is lined too: the floor is flat, the skin under its edges is not)
      if (band === 'belly') emit(c.parts, belly, true);
      else if (band === 'side') {
        if (side.door?.open) continue;
        emit(c.parts, side.door ? (side.door.hp > 0 ? door : dark) : dead ? dark : paint, true);
      } else if (band === 'window') {
        if (side.door) {
          if (side.door.open) continue;
          if (has(side.door, 'WINDOW')) { if (side.door.hp > 0) glaze(); } else emit(c.parts, side.door.hp > 0 ? door : dark, true);
        } else if (side.glass) { if (side.glass.hp > 0 && !c.wrecked) glaze(); }
        else if (!open) emit(c.parts, dead ? dark : paint, true);
      } else if (open) continue;
      else if (row.glassTop) { if (row.glassTopAlive && !c.wrecked) glaze(); }
      else if (band === 'upper') emit(c.parts, paint, true);
      else emit(c.roof, paint, true);
    }
    // the floor: a deck at floorY from wall to wall
    if (cabin) {
      const ha = halfAt(a, fus.floorY), hb = halfAt(b, fus.floorY);
      if (ha > 0.05 || hb > 0.05) {
        const za = (a.lo + a.hi) / 2, zb = (b.lo + b.hi) / 2, y = fus.floorY;
        quadOut(c.g(c.tone(FLOOR)), [cc[0], y - 1, cc[2]], [a.x, y, za - ha], [a.x, y, za + ha], [b.x, y, zb + hb], [b.x, y, zb - hb], F.floor, [a.x, za - ha, b.x, za + ha]);
      }
    }
  }
  // bulkheads where the cabin ends, so you don't look down the hollow tail from a seat
  if (!c.far && !fighter) {
    for (let i = 0; i + 1 < segs.length; i++) {
      const p = segs[i], q = segs[i + 1];
      if (p.b !== q.a || p.row.cabin === q.row.cabin) continue;
      const R = ringOf(p.b), ctr = centre(p.b);
      const into: V3 = [ctr[0] + (p.row.cabin ? 1 : -1), ctr[1], ctr[2]];
      for (let k = 0; k < 12; k++) triOut(c.g(trim), into, ctr, R[k], R[(k + 1) % 12], F.metal, true);
    }
  }
  // flat ends: a thruster's bulkhead, or where a wreck's fuselage broke off
  for (const { st, toward } of flat) {
    const R = ringOf(st), ctr = centre(st);
    const inside: V3 = [ctr[0] + toward, ctr[1], ctr[2]];
    for (let k = 0; k < 12; k++) triOut(c.g(c.tone(0x3a3a3c)), inside, ctr, R[k], R[(k + 1) % 12], F.dark);
  }
}

// --- surfaces: wings, stub wings, stabilisers ----------------------------------------------

interface Surf {
  cells: Cell[];
  zs: number[];
  cols: Map<number, { x0: number; x1: number; dead: boolean }>;
  /** Crosses the centre line (one wing through the fuselage, not two bolted to its sides). */
  spans: boolean;
  /** Only centre-line cells: where the fin stands, not a surface of its own. */
  fin: boolean;
  tail: boolean;
  x0: number; x1: number;
  y: number;
  dih: number;
  thick: number;
}

function readSurfaces(c: Ctx, fus: Fus): Surf[] {
  const all = [...c.cells.values()];
  const wingCells = new Set(all.filter((q) => q.cls === 'wing' || q.over));
  const loose = new Set(all.filter((q) => q.cls === 'body' && !q.core && !q.over));
  const flood = (pool: Set<Cell>): Cell[][] => {
    const seen = new Set<Cell>(), groups: Cell[][] = [];
    for (const start of pool) {
      if (seen.has(start)) continue;
      const cells: Cell[] = [], todo = [start];
      seen.add(start);
      while (todo.length) {
        const q = todo.pop()!;
        cells.push(q);
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          const o = c.cell(q.x + dx, q.z + dz);
          if (o && !seen.has(o) && pool.has(o)) { seen.add(o); todo.push(o); }
        }
      }
      groups.push(cells);
    }
    return groups;
  };
  // Wing cells make the surfaces; a frame cell off the spine (a wing-tip wheel well, a flap)
  // joins the one wing it touches. One touching two wings is a strut between them (the
  // biplane's), and must not weld them into a single slab.
  const groups = flood(wingCells);
  for (let grew = true; grew;) {
    grew = false;
    for (const q of [...loose]) {
      const touch = groups.filter((g) => g.some((o) => Math.abs(o.x - q.x) + Math.abs(o.z - q.z) === 1));
      if (touch.length === 1) { touch[0].push(q); loose.delete(q); grew = true; }
      else if (touch.length > 1) loose.delete(q);
    }
  }
  groups.push(...flood(loose));
  const out: Surf[] = [];
  for (const cells of groups) {
    const cols = new Map<number, { x0: number; x1: number; dead: boolean }>();
    for (const q of cells) {
      const col = cols.get(q.z) ?? { x0: Infinity, x1: -Infinity, dead: true };
      col.x0 = Math.min(col.x0, q.x); col.x1 = Math.max(col.x1, q.x);
      const lift = q.ps.filter((p) => isWing(p) || p.def.location === 'structure');
      if (lift.some((p) => p.hp > 0)) col.dead = false;
      cols.set(q.z, col);
    }
    const zs = [...cols.keys()].sort((a, b) => a - b);
    const xs = cells.map((q) => q.x);
    out.push({
      cells, zs, cols, spans: zs[0] < c.zc && zs[zs.length - 1] > c.zc, fin: zs.every((z) => Math.abs(z - c.zc) <= 0.5),
      tail: false, x0: Math.min(...xs), x1: Math.max(...xs), y: 0, dih: 0, thick: 0.12,
    });
  }
  const real = out.filter((s) => !s.fin);
  if (!real.length) return out;
  // which are the wings and which the tail: the tail is everything wholly behind the biggest
  const big = Math.max(...real.map((s) => s.cells.length));
  const mains = real.filter((s) => s.cells.length >= big * 0.6);
  const mainRear = Math.min(...mains.map((s) => s.x0));
  for (const s of real) s.tail = c.kind === 'helicopter' ? s.x1 < fus.cabR - 1 && !s.cells.some((q) => q.ps.some((p) => isRotor(p) || has(p, 'ENGINE'))) : !mains.includes(s) && s.x1 < mainRear;
  const wingsOnly = mains.filter((s) => !s.tail);
  const biplane = c.kind !== 'helicopter' && wingsOnly.length >= 2 && wingsOnly.every((s) => s.spans);
  const front = Math.max(...wingsOnly.map((s) => s.x1));
  const parasol = c.kind !== 'helicopter' && !fus.walkIn && fus.rows.every((r) => r.core.length === 1) && !fus.rows.some((r) => r.cabin && r.roofed);
  for (const s of real) {
    const rootX = (s.cols.get(s.zs.reduce((a, b) => (Math.abs(b - c.zc) < Math.abs(a - c.zc) ? b : a)))!.x0 + s.x1) / 2;
    const sec = fus.sect(clamp(rootX, s.x0, s.x1)) ?? fus.sect(s.x1) ?? fus.sect(s.x0);
    const top = sec?.top ?? fus.y0 + fus.hcab, bot = sec?.bot ?? fus.y0, h = top - bot;
    if (s.tail) { s.y = bot + h * 0.6; continue; }
    if (c.kind === 'helicopter') {
      // an Osprey's wing carries its rotors over the cabin; an Apache's stubs sit at its waist
      const lifts = s.cells.some((q) => q.ps.some(isRotor));
      s.y = lifts ? top - 0.22 : bot + h * 0.45;
      s.thick = lifts ? 0.14 : 0.2;
    } else if (biplane) {
      s.y = s.x1 === front ? top + 0.55 : bot + h * 0.22;
    } else if (parasol) {
      s.y = top + 0.7;
    } else if (s.cells.some((q) => q.core && q.over && fus.byX.get(q.x)?.cabin)) {
      s.y = top - 0.05;
    } else if (s.spans) {
      s.y = bot + h * 0.55;
    } else {
      s.y = bot + h * 0.3;
      s.dih = 0.05;
    }
  }
  return out;
}

/** Aerofoil points round a chord from the leading edge `le` back to `te` at (y, z). */
function aerofoil(le: number, te: number, y: number, z: number, t: number, coarse: boolean): V3[] {
  const prof: [number, number][] = coarse
    ? [[0, 0], [0.2, 1], [0.6, 0.7], [1, 0.1], [0.6, -0.5], [0.2, -0.6]]
    : [[0, 0], [0.04, 0.5], [0.18, 0.95], [0.4, 1], [0.7, 0.6], [1, 0.1], [1, -0.1], [0.7, -0.35], [0.4, -0.55], [0.18, -0.55], [0.04, -0.4]];
  return prof.map(([f, k]) => [lerp(le, te, f), y + (t / 2) * k, z]);
}

/** Loft the surfaces; returns the height of the surface over each of its cells (for struts, pods, gear). */
function buildSurfaces(c: Ctx, fus: Fus, surfs: Surf[]): Map<Cell, number> {
  const at = new Map<Cell, number>();
  const wood = c.skin === c.F.fabric;
  for (const s of surfs) {
    if (s.fin) continue;
    const yAt = (z: number) => s.y + s.dih * Math.abs(z - c.zc);
    for (const q of s.cells) at.set(q, yAt(q.z));
    // dead cells at a tip are gone (the wing is torn short); dead ones further in are scorched
    let zs = s.zs.slice();
    const outer = (z: number) => !s.spans || Math.abs(z - c.zc) > 1;
    while (zs.length > 1 && s.cols.get(zs[zs.length - 1])!.dead && outer(zs[zs.length - 1])) zs.pop();
    while (zs.length > 1 && s.cols.get(zs[0])!.dead && outer(zs[0])) zs.shift();
    const torn = [zs[0] !== s.zs[0], zs[zs.length - 1] !== s.zs[s.zs.length - 1]];
    const chord = (z: number) => { const col = s.cols.get(z)!; return { le: col.x1 + 0.46, te: col.x0 - 0.46 }; };
    const thick = (le: number, te: number) => clamp((le - te) * s.thick, 0.09, 0.5);
    const sts: { z: number; le: number; te: number; col: number }[] = [];
    // root / tip ends: a surface bolted to the fuselage's side starts inside it (the skin is
    // rounded, the cells are square); a free end is a rounded tip
    const end = (z: number, dir: number, isTorn: boolean) => {
      const { le, te } = chord(z);
      const attached = !isTorn && Math.abs(z - dir - c.zc) < Math.abs(z - c.zc) && !!c.cell(Math.round((le + te) / 2), z - dir)?.core;
      const free = !attached && !isTorn;
      const parasol = attached && s.y > (fus.sect((le + te) / 2)?.top ?? 0);
      const zEnd = attached ? (parasol ? c.zc : z - dir * (0.5 + Math.min(0.9, Math.abs(z - dir - c.zc) + 0.3))) : z + dir * (isTorn ? 0.5 : 0.46);
      const sweep = free ? (le - te) * 0.22 : 0;
      return { z: zEnd, le: le - sweep, te: te + sweep * 0.3, col: z };
    };
    sts.push(end(zs[0], -1, torn[0]));
    for (let i = 0; i + 1 < zs.length; i++) {
      const a = chord(zs[i]), b = chord(zs[i + 1]);
      let le = Math.min(a.le, b.le), te = Math.max(a.te, b.te);
      if (le - te < 0.5) { const m = (a.le + a.te + b.le + b.te) / 4; le = m + 0.3; te = m - 0.3; }
      sts.push({ z: (zs[i] + zs[i + 1]) / 2, le, te, col: zs[i + 1] });
    }
    sts.push(end(zs[zs.length - 1], 1, torn[1]));
    const paint = c.tone(s.tail && !wood ? c.accent : c.wingPaint);
    const g = (dead: boolean) => c.g(dead ? c.tone(darkenC(c.wingPaint, 0.45)) : paint);
    const ring = (i: number) => aerofoil(sts[i].le, sts[i].te, yAt(sts[i].z), sts[i].z, thick(sts[i].le, sts[i].te), c.far);
    for (let i = 0; i + 1 < sts.length; i++) {
      const dead = s.cols.get(sts[i + 1].col)!.dead || (i === 0 && s.cols.get(sts[0].col)!.dead);
      loftRings(g(dead), [ring(i), ring(i + 1)], c.skin, i === 0 ? (sts.length === 2 ? 'both' : 'first') : i + 2 === sts.length ? 'last' : 'none', torn[i === 0 ? 0 : 1] ? c.F.dark : c.skin);
    }
    // navigation lights on the lit wing parts: red to port, green to starboard
    if (!c.far && !c.wrecked) for (const q of s.cells) {
      const lit = q.ps.find((p) => isWing(p) && has(p, 'CIRCLE_LIGHT') && p.hp > 0);
      if (!lit || !zs.includes(q.z) || (q.z !== zs[0] && q.z !== zs[zs.length - 1])) continue;
      const dir = q.z < c.zc ? -1 : 1, y = yAt(q.z);
      c.box(dir < 0 ? 0xff3020 : 0x30ff50, q.x - 0.1, y - 0.03, q.z + dir * 0.42, q.x + 0.1, y + 0.05, q.z + dir * 0.49, 0.02, c.F.light, c.F.light, c.beacons);
    }
  }
  // a parasol wing (the flying motorbike's) stands on a pylon of struts over the pilot
  if (!c.far) for (const s of surfs) {
    if (s.fin || s.tail || s.spans) continue;
    const xm = (s.x0 + s.x1) / 2, sec = fus.sect(xm);
    if (!sec || s.y < sec.top + 0.3) continue;
    const dir = s.zs[0] < c.zc ? -1 : 1;
    for (const dx of [-0.3, 0.3]) c.tube(c.tone(STEEL), [xm + dx, sec.top - 0.15, c.zc + dir * 0.2], [xm + dx * 0.6, s.y, c.zc + dir * 0.75], 0.03, 5);
  }
  // biplane: interplane struts between the two wings, cabane struts off the fuselage
  const wings = surfs.filter((s) => !s.fin && !s.tail && s.spans).sort((a, b) => b.y - a.y);
  if (wings.length >= 2 && c.kind !== 'helicopter' && !c.far) {
    const [up, low] = wings;
    const span = Math.min(up.zs.length, low.zs.length) / 2;
    for (const dz of [-span * 0.75, -0.45, 0.45, span * 0.75]) for (const dx of [-0.25, 0.25]) {
      const z = c.zc + dz, inner = Math.abs(dz) < 1;
      const ly = inner ? (fus.sect((low.x0 + low.x1) / 2)?.top ?? low.y) - 0.1 : low.y;
      c.tube(c.tone(WOOD), [(low.x0 + low.x1) / 2 + dx, ly, z], [(up.x0 + up.x1) / 2 + dx, up.y, z], 0.03, 5);
    }
  }
  return at;
}

/** A swept fin standing on (x0..x0+chord, y0) at z, leaning `cant` m sideways at its tip. */
function fin(c: Ctx, tint: number, x0: number, chord: number, y0: number, h: number, z: number, cant = 0, t = 0.14): void {
  const root: V3[] = [[x0 + chord, y0, z - t / 2], [x0 + chord, y0, z + t / 2], [x0, y0, z + t / 2], [x0, y0, z - t / 2]];
  const tc = chord * 0.45, tx = x0 + 0.02, zt = z + cant, tt = t * 0.45;
  const tip: V3[] = [[tx + tc, y0 + h, zt - tt / 2], [tx + tc, y0 + h, zt + tt / 2], [tx, y0 + h, zt + tt / 2], [tx, y0 + h, zt - tt / 2]];
  c.slab(tint, root, tip, c.skin);
}

// --- rotors, propellers, engines ------------------------------------------------------------

/** Blades round a hub at `o`, spinning about `axis`; `droop` m at the tip (a parked rotor sags). */
function blades(c: Ctx, tint: number, o: V3, axis: 0 | 1 | 2, n: number, R: number, chord: number, th: number, phase: number, droop: number, broken = false): void {
  const u: V3 = axis === 1 ? [1, 0, 0] : axis === 0 ? [0, 0, 1] : [1, 0, 0];
  const w: V3 = axis === 1 ? [0, 0, 1] : [0, 1, 0];
  const ax: V3 = axis === 1 ? [0, 1, 0] : axis === 0 ? [1, 0, 0] : [0, 0, 1];
  for (let i = 0; i < n; i++) {
    const a = phase + (i / n) * Math.PI * 2, cs = Math.cos(a), sn = Math.sin(a);
    const rad: V3 = [u[0] * cs + w[0] * sn, u[1] * cs + w[1] * sn, u[2] * cs + w[2] * sn];
    const tan: V3 = [-u[0] * sn + w[0] * cs, -u[1] * sn + w[1] * cs, -u[2] * sn + w[2] * cs];
    // a broken rotor: stubs of different lengths hanging down
    const len = broken ? Math.min(2.2, R * (0.25 + 0.3 * ((i * 7 + 3) % 5) / 4)) : R;
    const sag = broken ? len * 0.4 : droop;
    const sect = (r: number, k: number, d: number): V3[] => {
      const p: V3 = [o[0] + rad[0] * r - ax[0] * d, o[1] + rad[1] * r - ax[1] * d, o[2] + rad[2] * r - ax[2] * d];
      const hc = (chord * k) / 2, ht = (th * k) / 2;
      return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([s, t]) => [p[0] + tan[0] * hc * s + ax[0] * ht * t, p[1] + tan[1] * hc * s + ax[1] * ht * t, p[2] + tan[2] * hc * s + ax[2] * ht * t] as V3);
    };
    loftRings(c.g(tint), [sect(R * 0.04, 0.6, 0), sect(len * 0.5, 1, sag * 0.25), sect(len, 0.8, sag)], c.F.dark);
  }
}

/** A propeller facing along x at `o`: spinner and blades (one bent stub if it is broken). */
function propeller(c: Ctx, o: V3, r: number, n: number, ok: boolean, dir: 1 | -1 = 1): void {
  const tint = c.tone(c.skin === c.F.fabric ? WOOD : 0x2a2a2c);
  c.pod(c.tone(c.accent), [[o[0] - dir * 0.05, o[1], o[2], r * 0.17, r * 0.17], [o[0] + dir * 0.1, o[1], o[2], r * 0.13, r * 0.13], [o[0] + dir * 0.24, o[1], o[2], 0.02, 0.02]], 8);
  blades(c, tint, [o[0] + dir * 0.06, o[1], o[2]], 0, ok ? n : 1, r, Math.max(0.1, r * 0.17), 0.035, 0.6, 0, !ok);
}

/** Main rotor: mast from `y0`, hub and blades at `y1`. */
function rotor(c: Ctx, x: number, z: number, y0: number, y1: number, R: number, n: number, ok: boolean): void {
  const dark = c.tone(0x303236);
  loftRings(c.g(dark), [ringY(x, y0 - 0.1, z, 0.1, 8), ringY(x, y1, z, 0.08, 8)], c.F.dark);
  loftRings(c.g(dark), [ringY(x, y1 - 0.06, z, 0.26, 8), ringY(x, y1 + 0.08, z, 0.2, 8)], c.F.dark);
  if (c.far && !ok) return;
  blades(c, c.tone(0x26272a), [x, y1, z], 1, n, R, clamp(R * 0.065, 0.2, 0.45), 0.05, 0.5, ok && !c.crashed ? R * 0.035 : Math.min(0.3, R * 0.09), !ok);
}

function ringY(x: number, y: number, z: number, r: number, sides: number): V3[] {
  const out: V3[] = [];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    out.push([x + r * Math.cos(a), y, z + r * Math.sin(a)]);
  }
  return out;
}

/** An engine pod along x at (x, y, z): a turbofan (intake lip, dark fan, exhaust) or a propeller's nacelle. */
function nacelle(c: Ctx, x: number, y: number, z: number, fan: boolean, ok: boolean, r = 0.46): void {
  const paint = c.tone(c.paint);
  if (fan) {
    c.pod(paint, [[x + 0.95, y, z, r * 0.86, r * 0.86], [x + 0.75, y, z, r, r], [x - 0.3, y, z, r, r], [x - 0.95, y, z, r * 0.62, r * 0.62]], 12, c.skin);
    c.pod(0x151517, [[x + 0.96, y, z, r * 0.78, r * 0.78], [x + 0.97, y, z, r * 0.78, r * 0.78]], 12, c.F.fins);
    c.pod(c.tone(0x8a8c90), [[x + 0.98, y, z, r * 0.25, r * 0.25], [x + 1.12, y, z, 0.02, 0.02]], 8);
    c.pod(c.tone(0x3a3a3c), [[x - 0.94, y, z, r * 0.5, r * 0.5], [x - 1.2, y, z, r * 0.2, r * 0.2]], 10, c.F.dark);
  } else {
    c.pod(paint, [[x + 0.38, y, z, r * 0.6, r * 0.6], [x + 0.1, y, z, r, r], [x - 0.9, y, z, r, r], [x - 1.4, y, z, r * 0.35, r * 0.35]], 10, c.skin);
    propeller(c, [x + 0.42, y, z], Math.min(1.25, y - 0.12), 3, ok);
  }
}

// --- undercarriage -----------------------------------------------------------------------

function gear(c: Ctx, fus: Fus, wingY: Map<Cell, number>): void {
  for (const w of c.v.wheels) {
    if (!w.def.wheel || w.def.location !== 'under' || has(w, 'BALLOON')) continue;
    const r = Math.min(wheelRadius(w), fus.y0 + 0.25);
    const width = clamp(((w.def.wheel.width ?? 10) / 100) * 1.1, 0.08, 0.4);
    const flat = w.hp <= 0, h = flat ? r * 0.82 : r;
    const q = c.cell(w.mx, w.my);
    const z = clamp(w.my, c.zc - 50, c.zc + 50);
    wheel(c.g(flat ? 0x3a3636 : TYRE), w.mx, h, z, r, width, c.F, { flat, sides: c.far ? 8 : 12 });
    // an oleo leg up into whatever is above the wheel: the wing, or the fuselage's belly
    const sec = fus.sect(w.mx);
    const zm = sec ? (sec.lo + sec.hi) / 2 : c.zc, wy = q && !q.core ? wingY.get(q) : undefined;
    // (under a high wing the leg goes to the fuselage instead: a 2 m stilt reads wrong)
    const to: V3 | null = wy !== undefined && wy < 1.5 ? [w.mx, wy, z + width / 2 + 0.03]
      : sec ? [w.mx, sec.bot + 0.3, clamp(z + width / 2 + 0.03, zm - halfAt(sec, sec.bot + 0.3), zm + halfAt(sec, sec.bot + 0.3))] : null;
    if (to && to[1] > h + 0.08) {
      c.tube(c.tone(0x9a9ca0), [w.mx, h, z + width / 2 + 0.03], to, 0.035, 6, c.F.chrome);
      c.tube(c.tone(0x9a9ca0), [w.mx, h, z - width / 2], [w.mx, h, z + width / 2 + 0.05], 0.025, 5, c.F.chrome);
    }
  }
}

/** Skids under a helicopter that has no wheels. */
function skids(c: Ctx, fus: Fus): void {
  const rows = fus.rows.filter((r) => r.cabin);
  if (!rows.length) return;
  const half = Math.min(...rows.map((r) => (r.hi - r.lo) / 2));
  const dz = clamp(half - 0.25, 0.3, 1.5);
  const x1 = Math.min(fus.cabF + 0.3, c.xf - 0.3), x0 = Math.max(fus.cabR - 0.3, x1 - 6);
  if (x1 - x0 < 0.8) return;
  const tint = c.tone(0x2c2d30);
  for (const s of [-1, 1]) {
    const z = c.zc + s * dz;
    c.tube(tint, [x0, 0.05, z], [x1, 0.05, z], 0.045, 6);
    c.tube(tint, [x1, 0.05, z], [x1 + 0.3, 0.2, z], 0.045, 6);
    for (const x of [lerp(x0, x1, 0.2), lerp(x0, x1, 0.8)]) {
      const sec = fus.sect(x);
      if (sec) c.tube(tint, [x, 0.05, z], [x, sec.bot + 0.25, c.zc + s * dz * 0.6], 0.035, 5);
    }
  }
}

/** Pontoons along each run of FLOATS cells, strutted to the fuselage. */
function floats(c: Ctx, fus: Fus): void {
  const fl = c.v.parts.filter(isFloat);
  const byZ = new Map<number, VehiclePart[]>();
  for (const p of fl) byZ.set(p.my, [...(byZ.get(p.my) ?? []), p]);
  for (const [z, ps] of byZ) {
    const x1 = Math.max(...ps.map((p) => p.mx)) + 0.46, x0 = Math.min(...ps.map((p) => p.mx)) - 0.46, len = x1 - x0;
    const ok = ps.some((p) => p.hp > 0);
    const tint = c.tone(ok ? c.belly : darkenC(c.belly, 0.5));
    const st = (f: number, ry: number, rz: number, lift: number): [number, number, number, number, number] => [x1 - len * f, 0.3 + lift, z, ry, rz];
    c.pod(tint, [st(0, 0.03, 0.03, 0.2), st(0.08, 0.2, 0.25, 0.08), st(0.3, 0.3, 0.38, 0), st(0.75, 0.28, 0.36, 0), st(1, 0.08, 0.12, 0.12)], 8, c.skin, c.parts, 2.6);
    if (c.far) continue;
    for (const f of [0.3, 0.7]) {
      const x = x1 - len * f, sec = fus.sect(x);
      if (sec) c.tube(c.tone(0x9a9ca0), [x, 0.55, z], [x, sec.bot + 0.3, lerp(z, c.zc, 0.35)], 0.035, 5, c.F.chrome);
    }
  }
}

// --- cabin fittings ----------------------------------------------------------------------

interface Pose {
  eyeH: number;
  dx: number;
  dz: number;
  hasDriver: boolean;
  ride?: RideAnchors;
}

const IDENT = { zOf: (my: number) => my, xOf: (mx: number) => mx } as Layout;

/** Seats, beds, yokes, bulkheads and inner doors on the cells that have them; returns the pilot's pose. */
function fittings(c: Ctx, cells: Cell[], floor: number, ceil: number, wallsOn: (q: Cell) => boolean): Pose {
  const F = c.F;
  // the pilot flies from the controls that have a seat (a second set on a seatless cell is an autopilot's)
  const flown = cells.find((q) => q.ps.some((p) => has(p, 'CONTROLS')) && q.ps.some((p) => has(p, 'SEAT'))) ?? cells.find((q) => q.ps.some((p) => has(p, 'CONTROLS')));
  const d = flown ? { mx: flown.x, my: flown.z } : null;
  let ride: RideAnchors | undefined;
  for (const q of cells) {
    const st = q.ps.find((p) => has(p, 'SEAT')) ?? q.ps.find((p) => has(p, 'BED'));
    if (st && (!c.far || (d && d.mx === q.x && d.my === q.z))) {
      const tint = st.hp > 0 ? (/wood/.test(st.def.id) ? WOOD : /leather/.test(st.def.id) ? 0x4a3226 : 0x34425a) : 0x3a3a3a;
      // (BN's reclining seats are BEDs as well: only a part that is no seat is drawn as a bunk)
      seat(c.g(c.tone(tint)), st, IDENT, 0, floor, floor + 0.45, F, !has(st, 'SEAT'));
    }
    if (q.ps.some((p) => has(p, 'CONTROLS'))) {
      if (!c.far) {
        c.box(BLACK, q.x + 0.36, floor + 0.35, q.z - 0.3, q.x + 0.47, floor + 0.78, q.z + 0.3, 0.03, F.dark, F.dark);
        steeringWheel(c.g(0x1e1e22), q.x + 0.3, floor + 0.8, q.z, 0.13, F.dark);
      }
      if (d && d.mx === q.x && d.my === q.z) {
        const hipX = q.x - 0.1;
        ride = {
          kind: 'seat', hip: [hipX, floor + 0.52, q.z], lean: -0.05,
          grips: rimGrips(q.x + 0.3, floor + 0.8, q.z, 0.13, 0.45),
          feet: [[hipX + 0.5, floor + 0.08, q.z + 0.12], [hipX + 0.5, floor + 0.08, q.z - 0.12]],
        };
      }
    }
    if (c.far || !wallsOn(q)) continue;
    // partitions inside the cabin: a bulkhead across the cell, an inner door in it
    const wall = q.ps.find((p) => has(p, 'FULL_BOARD')), door = q.ps.find(isDoor);
    if (door && !door.open) c.box(c.tone(door.hp > 0 ? 0x6a6c70 : 0x3a3a3a), q.x - 0.04, floor, q.z - 0.46, q.x + 0.04, Math.min(ceil, floor + 1.95), q.z + 0.46, 0.01, F.metal, F.metal);
    else if (wall) c.box(c.tone(wall.hp > 0 ? TRIM : 0x3a3a3a), q.x - 0.05, floor, q.z - 0.5, q.x + 0.05, wall.hp > 0 ? ceil : floor + 0.8, q.z + 0.5, 0.01, F.metal, F.metal);
  }
  return { eyeH: floor + 1.15, dx: d?.mx ?? 0, dz: d?.my ?? c.zc, hasDriver: !!d, ride };
}

/** Guns: a chin gun under the nose, pods under a wing, a door gun out of the side, a pintle anywhere else. */
function guns(c: Ctx, fus: Fus | null, wingY: Map<Cell, number>, deck = 1.0): void {
  for (const gun of c.v.parts.filter((p) => has(p, 'TURRET'))) {
    const q = c.cell(gun.mx, gun.my)!;
    const x = gun.mx, z = gun.my, steel = c.tone(0x2a2b2e);
    if (wingY.has(q) && !q.core) {
      // stores under a wing: a pylon and a rack of tubes
      const y = wingY.get(q)! - 0.12;
      c.box(c.tone(c.paint), x - 0.25, y - 0.18, z - 0.05, x + 0.25, y, z + 0.05, 0.02);
      if (gun.hp > 0) for (const [dy, dz] of [[-0.28, -0.13], [-0.28, 0.13], [-0.5, -0.13], [-0.5, 0.13]]) c.pod(c.tone(0x55584a), [[x + 0.48, y + dy, z + dz, 0.03, 0.03], [x + 0.36, y + dy, z + dz, 0.09, 0.09], [x - 0.45, y + dy, z + dz, 0.09, 0.09]], 6);
      continue;
    }
    const sec = fus?.sect(x);
    if (!sec) {
      // on a deck (an airship's ballista): a post, a stock and a bow
      c.tube(steel, [x, deck, z], [x, deck + 0.75, z], 0.05, 6);
      c.box(c.tone(WOOD), x - 0.35, deck + 0.72, z - 0.05, x + 0.4, deck + 0.82, z + 0.05, 0.02);
      if (gun.hp > 0) c.tube(c.tone(WOOD), [x + 0.3, deck + 0.8, z - 0.42], [x + 0.3, deck + 0.8, z + 0.42], 0.025, 5);
      continue;
    }
    const zm = (sec.lo + sec.hi) / 2, edge = Math.abs(z - zm) > (sec.hi - sec.lo) / 2 - 0.6 && sec.hi - sec.lo > 2;
    if (x >= c.xf - 2.6 || c.kind === 'fighter') {
      const zz = clamp(z, sec.lo + 0.2, sec.hi - 0.2), y = sec.bot + 0.02;
      c.box(steel, x - 0.25, y - 0.2, zz - 0.12, x + 0.2, y + 0.05, zz + 0.12, 0.05, c.F.dark, c.F.dark);
      if (gun.hp > 0) c.tube(steel, [x + 0.15, y - 0.1, zz], [x + 0.66, y - 0.12, zz], 0.035, 6);
    } else if (edge) {
      const dir = z < zm ? -1 : 1, y = fus!.floorY + 1.0, ze = dir < 0 ? sec.lo : sec.hi;
      c.box(steel, x - 0.1, y - 0.08, ze - dir * 0.3, x + 0.1, y + 0.08, ze - dir * 0.02, 0.03, c.F.dark, c.F.dark);
      if (gun.hp > 0) c.tube(steel, [x, y, ze - dir * 0.1], [x + 0.25, y - 0.05, ze + dir * 0.2], 0.03, 6);
    } else {
      c.box(steel, x - 0.2, sec.top - 0.02, z - 0.15, x + 0.2, sec.top + 0.16, z + 0.15, 0.05, c.F.dark, c.F.dark);
      if (gun.hp > 0) c.tube(steel, [x + 0.1, sec.top + 0.1, z], [x + 0.75, sec.top + 0.12, z], 0.03, 6);
    }
  }
}

// --- paint -------------------------------------------------------------------------------

function livery(c: Ctx, L0: Layout): void {
  const v = c.v;
  const struct = v.parts.filter((p) => p.def.location === 'structure' && !isBalloon(p));
  const share = (re: RegExp) => struct.filter((p) => re.test(p.def.id)).length / Math.max(1, struct.length);
  const armed = v.parts.some((p) => has(p, 'TURRET') || /military|^black_box$/.test(p.def.id));
  c.accent = liveryBody(skinLayoutInfo(L0), v.paint);
  if (share(/wood/) > 0.5) {
    // wooden frames: varnished wood, doped canvas wings
    c.paint = WOOD; c.belly = darkenC(WOOD, 0.8); c.wingPaint = CANVAS; c.accent = darkenC(WOOD, 0.85); c.skin = c.F.fabric;
  } else if (c.kind === 'fighter') {
    c.paint = 0x767e86; c.belly = 0x8d949b; c.wingPaint = 0x70787f; c.accent = 0x6a7279;
  } else if (c.kind === 'helicopter' && armed) {
    c.paint = 0x4c5338; c.belly = 0x3e442e; c.wingPaint = 0x464d33; c.accent = 0x3e442e;
  } else if (c.kind === 'helicopter' && v.parts.some((p) => has(p, 'BED'))) {
    c.paint = 0xdad9d2; c.belly = 0xb02a26; c.wingPaint = 0xdad9d2; c.accent = 0xb02a26;
  } else if (share(/carbon/) > 0.5) {
    c.paint = 0x3c3f44; c.belly = 0x2c2e32; c.wingPaint = c.accent;
  } else if (c.kind === 'airship') {
    c.paint = 0xc9ccd0; c.belly = 0x9da1a6; c.wingPaint = 0xd4d6d8;
  } else {
    c.paint = 0xd6d8d6; c.belly = 0xa9adb2; c.wingPaint = 0xd6d8d6;
  }
  // painted civil skins are smooth (the plate swatches read as camouflage on white); the
  // flat swatch is full white, so the paints are taken down to sit with the textured ones
  if (c.skin === c.F.armor && !(c.kind === 'helicopter' && armed)) {
    c.skin = c.F.light;
    for (const k of ['paint', 'belly', 'wingPaint', 'accent'] as const) c[k] = darkenC(c[k], 0.72);
  }
}

// --- fixed wing and rotorcraft -----------------------------------------------------------

function winged(c: Ctx): Pose {
  const v = c.v;
  const heli = c.kind === 'helicopter', fighter = c.kind === 'fighter';
  const rotors = v.parts.filter(isRotor);
  const hasFloats = v.parts.some(isFloat);
  const wheels = v.wheels.filter((w) => w.def.wheel && w.def.location === 'under');
  // a wreck by shape: cells without their mirror image, or a helicopter with no rotor left
  const cellsAll = [...c.cells.values()];
  const lone = cellsAll.filter((q) => !c.cell(q.x, Math.round(2 * c.zc - q.z))).length;
  // (every intact BN aircraft is mirror-symmetric cell for cell)
  c.crashed = c.wrecked || lone >= 2 || (heli && !rotors.length);
  // ground clearance: gear legs, floats, skids; a crashed helicopter lies on its belly
  const maxR = Math.max(0, ...wheels.map((w) => wheelRadius(w)));
  const y0 = hasFloats ? 0.9 : fighter ? 0.8 : wheels.length ? Math.max(0.35, maxR * 1.25) : heli && !c.crashed ? 0.42 : 0.12;
  const fus = readFuselage(c, y0);
  const surfs = readSurfaces(c, fus);
  const wingY = buildSurfaces(c, fus, surfs);
  const paint = c.tone(c.paint), accent = c.tone(c.accent);
  const tailX = c.xr + 0.04;
  const tailSec = fus.sect(tailX + 0.6) ?? fus.sect(fus.rows[fus.rows.length - 1].x);
  const span = c.zr - c.zl, length = c.xf - c.xr;

  // fins: twin canted ones on a split tail (the fighters), else one on the centre line
  const tails = surfs.filter((s) => s.tail && !s.fin);
  const finCells = surfs.filter((s) => s.fin).flatMap((s) => s.cells);
  let finRows = 0;
  for (let x = c.xr + 0.5; x < fus.cabR && finRows < 8; x++, finRows++) {
    if (!finCells.some((q) => q.x === x) && !c.row(x).some((q) => Math.abs(q.z - c.zc) <= 0.5 && q.ps.some(isWing) && surfs.some((s) => s.tail && s.cells.includes(q)))) break;
  }
  const intactTail = fus.rows[fus.rows.length - 1].x <= c.xr + 0.5 + 1e-6 && length >= 3;
  if (fighter && tails.length >= 2 && !tails.some((s) => s.spans)) {
    for (const s of tails) {
      const zi = s.zs.reduce((a, b) => (Math.abs(b - c.zc) < Math.abs(a - c.zc) ? b : a)), dir = zi < c.zc ? -1 : 1;
      const chord = Math.min(2.4, s.x1 - s.x0 + 1.8);
      fin(c, c.tone(c.wingPaint), s.x0 - 0.42, chord, s.y, 1.7, zi, dir * 0.35, 0.1);
    }
  } else if (!heli && intactTail && tailSec) {
    const chord = finRows > 0 ? finRows + 0.6 : clamp(length * 0.14, 1.3, 3);
    fin(c, accent, tailX, chord, tailSec.top - 0.12, clamp(chord * 0.85 + 0.3, 1.2, Math.max(1.6, span * 0.14)), c.zc, 0, clamp(chord * 0.06, 0.1, 0.3));
  }

  // helicopter: rotors, engine cowl, fin and tail rotor
  if (heli) {
    const boom = fus.rows[fus.rows.length - 1].x < fus.cabR - 1 && intactTail;
    const single = rotors.length <= 1;
    for (const r of rotors) {
      const q = c.cell(r.mx, r.my)!;
      const gyro = /gyro/.test(r.def.id);
      const z = single ? c.zc : r.my, sec = single ? fus.sect(r.mx) : null;
      const top = sec ? sec.top : (wingY.get(q) ?? y0 + fus.hcab) + 0.9;
      const hubY = Math.max(top + 0.45, 2.65);
      // blades reach just short of the tail rotor (one rotor) or of the fuselage (an Osprey's pair)
      const reach = single ? (boom ? r.mx - tailX - 0.9 : length * 0.55) : Math.abs(r.my - c.zc) - (fus.byX.get(r.mx) ? (fus.byX.get(r.mx)!.hi - fus.byX.get(r.mx)!.lo) / 2 : 1) + 0.6;
      const R = clamp(reach, 2.4, single ? 8 : 6);
      const n = gyro ? 2 : /military|heavy/.test(r.def.id) ? (single ? 4 : 3) : 3;
      if (!single) {
        // a tilt-rotor's nacelle standing on the wing tip, in hover
        const wy = wingY.get(q) ?? top - 0.9;
        loftRings(c.g(paint), [ringY(r.mx, wy - 0.35, r.my, 0.34, 10), ringY(r.mx, wy + 0.3, r.my, 0.46, 10), ringY(r.mx, hubY - 0.25, r.my, 0.3, 10)], c.skin);
      } else if (sec && !gyro && !c.far) {
        // the engine cowl ("doghouse") under the mast, with an exhaust either side
        const hw = Math.min(0.75, (sec.hi - sec.lo) / 2 - 0.25);
        if (hw > 0.25) {
          c.pod(paint, [[r.mx + 1.0, top - 0.05, z, 0.05, hw * 0.5], [r.mx + 0.5, top + 0.05, z, 0.3, hw], [r.mx - 0.8, top + 0.05, z, 0.3, hw], [r.mx - 1.5, top - 0.05, z, 0.08, hw * 0.4]], 10, c.skin, c.parts, 2.6);
          for (const s of [-1, 1]) c.pod(c.tone(0x2a2a2c), [[r.mx - 0.6, top + 0.12, z + s * hw, 0.09, 0.09], [r.mx - 1.15, top + 0.16, z + s * (hw + 0.08), 0.1, 0.1]], 6, c.F.dark);
        }
      }
      rotor(c, r.mx, z, single ? top : hubY - 0.3, hubY, R, n, r.hp > 0 && !c.wrecked);
      if (gyro && !c.far) {
        // a gyrocopter: a pusher propeller behind the mast and a rudder
        const px = c.xr + 0.12;
        propeller(c, [px, 1.25, c.zc], 0.7, 2, r.hp > 0, -1);
        fin(c, accent, c.xr - 0.02, 0.5, 0.45, 1.3, c.zc, 0, 0.06);
      }
    }
    if (!rotors.length && !c.far) {
      // the rotor is gone: a stub of mast over the engine
      const e = v.parts.find((p) => has(p, 'ENGINE')), x = e ? e.mx : fus.cabR, sec = fus.sect(x);
      if (sec) loftRings(c.g(c.tone(0x303236)), [ringY(x, sec.top - 0.1, c.zc, 0.1, 8), ringY(x, sec.top + 0.3, c.zc, 0.08, 8)], c.F.dark);
    }
    if (boom && tailSec && single && !rotors.some((r) => /gyro/.test(r.def.id))) {
      const yb = tailSec.top - 0.1, h = 1.25;
      fin(c, accent, tailX, 1.2, yb, h, c.zc, 0, 0.12);
      // tail rotor on the fin's left
      const o: V3 = [tailX + 0.35, yb + h - 0.25, c.zc - 0.14];
      c.tube(c.tone(0x303236), [o[0], o[1], c.zc], o, 0.05, 6);
      const tr = rotors[0];
      if (tr || !c.crashed) blades(c, c.tone(0x26272a), o, 2, tr && /military|heavy/.test(tr.def.id) ? 4 : 2, 0.62, 0.12, 0.03, 0.4, 0, !tr || tr.hp <= 0 || c.wrecked);
    }
    // two rotors need no tail rotor: an H tail, a fin on each stabiliser's tip
    if (!single && intactTail) for (const s of tails) {
      const zo = s.zs.reduce((a, b) => (Math.abs(b - c.zc) > Math.abs(a - c.zc) ? b : a));
      fin(c, accent, s.x0 - 0.44, Math.min(1.8, s.x1 - s.x0 + 0.9), s.y - 0.5, 1.7, zo + (zo < c.zc ? -0.3 : 0.3), 0, 0.1);
    }
    if (!wheels.length && !c.crashed) skids(c, fus);
  }

  // engines: propellers, turbofan pods, thruster nozzles
  for (const p of v.parts.filter((q) => has(q, 'PROPELLER'))) {
    const q = c.cell(p.mx, p.my)!;
    const ok = p.hp > 0 && !c.wrecked;
    const eng = v.parts.filter((e) => has(e, 'ENGINE')).sort((a, b) => Math.hypot(a.mx - p.mx, a.my - p.my) - Math.hypot(b.mx - p.mx, b.my - p.my))[0];
    const sec = q.core ? fus.sect(p.mx) : null;
    if (isThruster(p)) {
      if (p.def.location === 'under') {
        // a jump jet's swivelling nozzles on the fuselage's flanks
        if (sec) for (const s of [-1, 1]) {
          const z = s < 0 ? sec.lo : sec.hi, y = lerp(sec.bot, sec.top, 0.35);
          c.pod(c.tone(0x2a2a2c), [[p.mx + 0.3, y, z - s * 0.1, 0.2, 0.2], [p.mx - 0.1, y - 0.12, z + s * 0.12, 0.22, 0.22], [p.mx - 0.3, y - 0.35, z + s * 0.14, 0.2, 0.2]], 8, c.F.dark);
        }
        continue;
      }
      // a jet nozzle out of the tail's bulkhead
      const y = sec ? (sec.top + sec.bot) / 2 : y0 + 0.6, r = sec ? Math.min(0.42, (sec.top - sec.bot) / 2 - 0.08) : 0.35;
      c.pod(c.tone(0x3a3a3e), [[p.mx - 0.3, y, p.my, r, r], [p.mx - 0.52, y, p.my, r * 0.82, r * 0.82]], 10, c.F.fins);
      c.pod(ok ? 0x100c0a : 0x1a1a1a, [[p.mx - 0.5, y, p.my, r * 0.72, r * 0.72], [p.mx - 0.4, y, p.my, r * 0.3, r * 0.3]], 10, c.F.dark);
      continue;
    }
    if (q.core && sec) {
      // on the spine: the nose (tractor) or the tail (pusher)
      const front = p.mx >= (c.xf + c.xr) / 2;
      const y = lerp(sec.bot, sec.top, 0.42), tip = fus.sect(front ? p.mx + 0.3 : p.mx - 0.3) ?? sec;
      propeller(c, [front ? p.mx + 0.32 : p.mx - 0.32, (tip.top + tip.bot) / 2 || y, c.zc], clamp(span * 0.11, 0.6, Math.max(0.6, (tip.top + tip.bot) / 2 - 0.1)), 2, ok, front ? 1 : -1);
      continue;
    }
    // on a wing: slung under it (or sat on a low one), a pylon between
    const turbine = !!eng && isTurbine(eng);
    const near = wingY.get(q) ?? [...wingY.entries()].filter(([w]) => Math.abs(w.z - q.z) <= 1 && Math.abs(w.x - q.x) <= 2).map(([, y]) => y)[0] ?? y0 + 0.8;
    const r = turbine ? clamp(span * 0.02, 0.36, 0.6) : 0.4;
    const y = turbine ? Math.max(near - r - 0.12, r + 0.12) : Math.max(near, r + 0.75);
    if (turbine && near - y > r) c.box(paint, p.mx - 0.6, y + r - 0.1, p.my - 0.06, p.mx + 0.5, near, p.my + 0.06, 0.02, c.skin);
    nacelle(c, turbine ? p.mx : p.mx - 0.2, y, p.my, turbine, ok, r);
  }

  if (hasFloats) floats(c, fus);
  gear(c, fus, wingY);

  // fighter: a bubble canopy over the cockpit's glass rows, the seat sunk into the spine
  const pose = fighter ? cockpit(c, fus) : fittings(c, fus.rows.filter((r) => r.cabin).flatMap((r) => r.core), fus.floorY, fus.y0 + fus.hcab - 0.2, (q) => {
    const r = fus.byX.get(q.x)!;
    return fus.walkIn && q !== r.core[0] && q !== r.core[r.core.length - 1];
  });
  guns(c, fus, wingY);

  // lamps: a landing light under the nose, an anti-collision beacon on the spine
  if (c.alive((p) => has(p, 'CONE_LIGHT') || has(p, 'WIDE_CONE_LIGHT'))) {
    const x = fus.rows[0].x, sec = fus.sect(x);
    if (sec) lampBox(c.lamps, x + 0.02, sec.bot - 0.03, (sec.lo + sec.hi) / 2, 0.09, 0.06, 1);
  }
  if (!c.crashed && !c.far) {
    const x = clamp((fus.cabF + fus.cabR) / 2 - 1, fus.cabR, fus.cabF), sec = fus.sect(x);
    if (sec && !fus.byX.get(Math.round(x))?.glassTop) c.box(0xff3020, x - 0.07, sec.top + 0.005, c.zc - 0.07, x + 0.07, sec.top + 0.11, c.zc + 0.07, 0.03, c.F.light, c.F.light, c.beacons);
  }
  return pose;
}

/** A fighter's cockpit: seats on the spine under a glass bubble. */
function cockpit(c: Ctx, fus: Fus): Pose {
  // the rows from the first pane of glass to the last (the pilot's own row has doors, not panes)
  const glazed = fus.rows.filter((r) => r.core.some((q) => q.ps.some(isGlass))).map((r) => r.x);
  const rows = fus.rows.filter((r) => glazed.length && r.x <= Math.max(...glazed) && r.x >= Math.min(...glazed));
  const floor = fus.floorY;
  const cells = rows.flatMap((r) => r.core);
  const pose = fittings(c, cells, floor, floor + 1, () => false);
  if (rows.length && !c.wrecked) {
    const x1 = rows[0].x + 0.4, x0 = rows[rows.length - 1].x - 0.45, len = x1 - x0;
    const N = Math.max(4, Math.round(len * 2));
    const arcs: V3[][] = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N, x = x1 - len * t;
      const sec = fus.sect(x);
      if (!sec) continue;
      // the bubble peaks a third of the way back
      const k = Math.sin(Math.PI * t ** 0.75) ** 0.6, h = 0.72 * k + 0.02, hw = Math.min(0.55, (sec.hi - sec.lo) / 2 - 0.02) * (0.55 + 0.45 * k);
      const arc: V3[] = [];
      for (let j = 0; j <= 8; j++) {
        const a = (j / 8) * Math.PI;
        arc.push([x, sec.top - 0.06 + h * Math.sin(a) ** 0.8, c.zc + hw * Math.cos(a)]);
      }
      arcs.push(arc);
    }
    for (let i = 0; i + 1 < arcs.length; i++) {
      const row = fus.byX.get(Math.round((arcs[i][0][0] + arcs[i + 1][0][0]) / 2));
      const gl = row?.core.flatMap((q) => q.ps.filter((p) => isGlass(p) || (isDoor(p) && has(p, 'WINDOW')))) ?? [];
      if (gl.length && !gl.some((p) => p.hp > 0)) continue;
      const cc: V3 = [(arcs[i][0][0] + arcs[i + 1][0][0]) / 2, arcs[i][0][1] - 0.2, c.zc];
      for (let j = 0; j < 8; j++) quadOut(c.glass, cc, arcs[i][j], arcs[i + 1][j], arcs[i + 1][j + 1], arcs[i][j + 1], c.F.light, [0, 0, 1, 1]);
    }
  }
  return pose;
}

// --- lighter than air ----------------------------------------------------------------------

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

function airship(c: Ctx): Pose {
  const v = c.v, F = c.F;
  const wood = c.skin === F.fabric;
  const hull = c.tone(c.paint), trimC = c.tone(wood ? darkenC(WOOD, 0.75) : c.accent);
  const all = [...c.cells.values()];
  const car = all.filter((q) => q.cls === 'body');
  const inCar = (x: number, z: number) => c.cell(x, z)?.cls === 'body';
  const FLOOR_Y = 0.3, WALL = 2.2;
  const walled = car.some((q) => q.ps.some((p) => has(p, 'FULL_BOARD') || has(p, 'ROOF') && !isBalloon(p)));
  const top = walled ? WALL : 1.1;

  // the gondola, wall by wall from its cells: boards, half boards (rails), glass, doors
  for (const q of car) {
    c.box(c.tone(wood ? darkenC(WOOD, 0.9) : FLOOR), q.x - 0.5, FLOOR_Y - 0.12, q.z - 0.5, q.x + 0.5, FLOOR_Y, q.z + 0.5, 0.01, wood ? F.fabric : F.metal, wood ? F.ribbed : F.floor);
    const board = q.ps.find((p) => has(p, 'FULL_BOARD')), halfb = q.ps.find((p) => has(p, 'HALF_BOARD')), door = q.ps.find(isDoor), pane = q.ps.find(isGlass);
    DIRS.forEach(([dx, dz]) => {
      if (inCar(q.x + dx, q.z + dz)) return;
      const t = 0.07;
      const x0 = dx > 0 ? q.x + 0.5 - t : q.x - 0.5, x1 = dx < 0 ? q.x - 0.5 + t : q.x + 0.5;
      const z0 = dz > 0 ? q.z + 0.5 - t : q.z - 0.5, z1 = dz < 0 ? q.z - 0.5 + t : q.z + 0.5;
      const panel = (h0: number, h1: number, p: VehiclePart | undefined, tint = hull) => c.box(p && p.hp <= 0 ? c.tone(darkenC(c.paint, 0.5)) : tint, x0, h0, z0, x1, h1, z1, 0.01, c.skin, c.skin);
      if (door) { if (!door.open) panel(FLOOR_Y, top, door, c.tone(darkenC(c.paint, 0.8))); }
      else if (board) panel(FLOOR_Y, board.hp > 0 ? top : 1.0, board);
      else if (pane) {
        panel(FLOOR_Y, 1.0, halfb);
        if (pane.hp > 0 && !c.wrecked) c.glass.box(x0 + 0.02, 1.0, z0 + 0.02, x1 - 0.02, top, z1 - 0.02, 63, F.light, F.light, 1.0);
        c.box(trimC, x0, top - 0.06, z0, x1, top, z1, 0.01);
      } else if (halfb) panel(FLOOR_Y, 1.0, halfb);
      else panel(FLOOR_Y, 0.62, undefined, trimC);
    });
    if (q.ps.some((p) => has(p, 'ROOF') && !isBalloon(p) && p.hp > 0)) c.box(hull, q.x - 0.5, top, q.z - 0.5, q.x + 0.5, top + 0.08, q.z + 0.5, 0.01, c.skin, c.skin, c.roof);
    if (c.far) continue;
    // machinery: the boiler / engine, bunkers and tanks as blocks you walk round
    const eng = q.ps.find((p) => has(p, 'ENGINE'));
    if (eng) {
      c.box(c.tone(0x3a3a3e), q.x - 0.32, FLOOR_Y, q.z - 0.3, q.x + 0.32, FLOOR_Y + 0.7, q.z + 0.3, 0.08, F.fins, F.metal);
      if (/steam/.test(eng.def.id)) c.tube(c.tone(0x2a2a2c), [q.x - 0.15, FLOOR_Y + 0.7, q.z], [q.x - 0.15, FLOOR_Y + 1.5, q.z], 0.08, 8);
    } else if (q.ps.some((p) => has(p, 'CARGO') && has(p, 'OBSTACLE'))) c.box(c.tone(wood ? WOOD : 0x6a6c70), q.x - 0.36, FLOOR_Y, q.z - 0.36, q.x + 0.36, FLOOR_Y + 0.7, q.z + 0.36, 0.05, c.skin, c.skin);
    const mid2 = q.ps.find((p) => has(p, 'FULL_BOARD'));
    if (mid2 && DIRS.every(([dx, dz]) => inCar(q.x + dx, q.z + dz))) c.box(hull, q.x - 0.5, FLOOR_Y, q.z - 0.06, q.x + 0.5, top, q.z + 0.06, 0.01, c.skin, c.skin);
  }
  const pose = fittings(c, car, FLOOR_Y, top, () => false);

  // the envelope: lofted over the balloon cells, clear of your head and of the gondola's roof
  const bal = all.filter((q) => q.ps.some(isBalloon));
  const rowsX = c.xs.filter((x) => bal.some((q) => q.x === x));
  const ext = (x: number) => { const zs = bal.filter((q) => q.x === x).map((q) => q.z); return { lo: Math.min(...zs) - 0.5, hi: Math.max(...zs) + 0.5 }; };
  const wmax = Math.max(...rowsX.map((x) => ext(x).hi - ext(x).lo));
  const rv = clamp(wmax * 0.36, 0.9, 4.2), envBot = top + 0.42, yc = envBot + rv;
  const alive = bal.some((q) => q.ps.some((p) => isBalloon(p) && p.hp > 0)) && !c.wrecked;
  const env = c.tone(alive ? c.wingPaint : darkenC(c.wingPaint, 0.6));
  const xN = rowsX[0] + 0.5, xT = rowsX[rowsX.length - 1] - 0.5, len = xN - xT;
  const sts: [number, number, number, number, number][] = [];
  const N = c.far ? 10 : Math.max(12, Math.min(28, Math.round(len * 1.2)));
  for (let i = 0; i <= N; i++) {
    const t = i / N, x = xN - len * t;
    const e = ext(clamp(Math.round(x), rowsX[rowsX.length - 1], rowsX[0]));
    // a cigar: fullest 40 % back; a holed bag sags
    const k = Math.max(0.03, Math.sin(Math.PI * t ** 0.85) ** 0.6);
    const hw = Math.min((e.hi - e.lo) / 2, (wmax / 2) * (0.25 + 0.75 * k));
    sts.push([x, alive ? yc : yc - rv * 0.35, (e.lo + e.hi) / 2, rv * k * (alive ? 1 : 0.6), i === 0 || i === N ? 0.03 : hw]);
  }
  c.pod(env, sts, c.far ? 10 : 16, wood ? F.fabric : c.skin, c.roof, 2.2);
  if (!c.far) {
    // gores: a darker band round the envelope every few metres
    for (let i = 2; i < N - 1; i += 3) {
      const [x, y, z, ry, rz] = sts[i];
      loftRings(c.roof.get(c.tone(darkenC(c.wingPaint, 0.82))), [ringX(x + 0.04, y, z, ry + 0.012, rz + 0.012, 16, 2.2), ringX(x - 0.04, y, z, ry + 0.012, rz + 0.012, 16, 2.2)], F.metal, 'none');
    }
    // suspension lines from the envelope's belly to the gondola's corners
    const xs = car.map((q) => q.x), zs = car.map((q) => q.z);
    const cx0 = Math.min(...xs) - 0.45, cx1 = Math.max(...xs) + 0.45, cz0 = Math.min(...zs) - 0.45, cz1 = Math.max(...zs) + 0.45;
    for (const x of [cx0, (cx0 + cx1) / 2, cx1]) for (const z of [cz0, cz1]) {
      const dz = z < c.zc ? -1 : 1;
      c.tube(c.tone(0x3a3428), [x, walled ? top : 0.62, z], [x, envBot + rv * 0.35, z + dz * Math.min(0.8, wmax * 0.12)], 0.02, 4);
    }
  }
  // tail fins on the envelope
  if (alive) {
    const [fx, fy, fz, fry, frz] = sts[Math.max(1, N - Math.max(2, Math.round(N * 0.14)))];
    const chord = clamp(len * 0.16, 0.9, 3), h = clamp(rv * 0.75, 0.6, 2.6);
    const fc = c.tone(wood ? darkenC(CANVAS, 0.8) : c.accent);
    const x0 = Math.max(xT + 0.05, fx - chord / 2);
    const upper: V3[] = [[x0 + chord, fy + fry * 0.8, fz - 0.05], [x0 + chord, fy + fry * 0.8, fz + 0.05], [x0, fy + fry * 0.5, fz + 0.05], [x0, fy + fry * 0.5, fz - 0.05]];
    c.slab(fc, upper, upper.map(([x, y, z], i) => [i < 2 ? x0 + chord * 0.45 : x0, y + h, z] as V3), c.skin, c.roof);
    for (const s of [-1, 1]) {
      const side: V3[] = [[x0 + chord, fy + 0.05, fz + s * frz * 0.8], [x0 + chord, fy - 0.05, fz + s * frz * 0.8], [x0, fy - 0.05, fz + s * frz * 0.5], [x0, fy + 0.05, fz + s * frz * 0.5]];
      const reach = Math.min(h, (s < 0 ? fz - frz * 0.5 - c.zl : c.zr - fz - frz * 0.5) + frz * 0.3);
      c.slab(fc, side, side.map(([x, y, z], i) => [i < 2 ? x0 + chord * 0.45 : x0, y, z + s * reach] as V3), c.skin, c.roof);
    }
  }
  // propellers on pylons at their cells
  for (const p of v.parts.filter(isProp)) {
    const pusher = p.mx < (c.xf + c.xr) / 2, y = 1.45;
    c.tube(c.tone(0x4a4c50), [p.mx, inCar(p.mx, p.my) ? FLOOR_Y : 0.05, p.my], [p.mx, y, p.my], 0.05, 6);
    c.pod(c.tone(wood ? WOOD : c.paint), [[p.mx + 0.3, y, p.my, 0.1, 0.1], [p.mx + 0.1, y, p.my, 0.2, 0.2], [p.mx - 0.2, y, p.my, 0.2, 0.2], [p.mx - 0.32, y, p.my, 0.1, 0.1]], 8, c.skin);
    propeller(c, [pusher ? p.mx - 0.32 : p.mx + 0.32, y, p.my], 0.46, 2, p.hp > 0 && !c.wrecked, pusher ? -1 : 1);
  }
  guns(c, null, new Map(), FLOOR_Y);
  if (c.alive((p) => has(p, 'CONE_LIGHT'))) lampBox(c.lamps, Math.max(...car.map((q) => q.x)) + 0.5, 0.8, c.zc, 0.1, 0.06, 1);
  return pose;
}

export function buildAir(v: Vehicle, L0: Layout, base: number, info: AirInfo, far = false): ModelBuild {
  const L: Layout = { ...L0, zOf: (my: number) => my, xOf: (mx: number) => mx };
  const c = new Ctx(v, info.kind, far);
  livery(c, L0);
  const pose = info.kind === 'airship' ? airship(c) : winged(c);
  const ride = pose.ride;
  if (ride && base) {
    for (const p of [ride.hip, ...ride.grips, ...ride.feet]) p[1] += base;
  }
  return {
    body: null, roof: c.out(c.roof, base), parts: c.out(c.parts, base), glass: c.out(c.glass, base), lamps: c.out(c.lamps, base), tails: null, beacons: c.out(c.beacons, base),
    skin: null, skinJob: null, skinKey: '', layout: L,
    eyeH: pose.eyeH, deckY: pose.eyeH - 1.15, driverZ: pose.hasDriver ? pose.dz : null, driverX: pose.hasDriver ? pose.dx : undefined, eyeX: pose.hasDriver ? pose.dx + 0.05 : undefined,
    parkedLean: 0, bodyUsesParts: true, ride,
  };
}
