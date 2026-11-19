import type * as THREE from 'three';
import { has, type Vehicle, type VehiclePart } from '../game/vehicle';
import { GeomBuilder, type V3 } from './geometry';
import { cddaColor } from './colors';
import type { Layout } from './vehicleLayout';
import { Batches, chamferBox, faceNormal, partFrames, tube, wheel, type PartSwatch } from './vehicleGeom';
import { darkenC, lampBox, steeringWheel, type ModelBuild } from './vehicleModel';
import { extrude, type TurretBuild } from './vehicleTank';
import { isDrum, isTrack } from './vehicleFrame';
import { rimGrips, type RideAnchors } from './vehicleRider';
import type { TileFrame } from './textureSource';

// The "model" look for light rigs: the small things players meet most and push around on foot
// (shopping carts, wheelbarrows, wheelchairs, hospital beds, vendor / water / welding carts,
// swivel chairs, the portable generator and work light), the small things they ride (quad
// bikes, golf carts, unicycles, skateboards), the animal-drawn wagons and the dog sled, and the
// wooden gun carriages. Their templates are frames (collision is the cells), and the frame
// look drew each as a plate with a grey block on it: a shopping cart was a paving slab.
// buildVehicleModel (vehicleModel.ts) asks lightRig() last, just before that fallback.
//
// What gets drawn is read from the parts, never the prototype id, and conservatively: a grid
// that doesn't clearly say what it is (test rigs, odd player builds) stays a frame.
//  - one cell on small wheels is told apart by what it carries and nothing else: a cart basket
//    (shopping cart; BN's laundry cart is part for part the same, so it is one too), a folding
//    basket (folding wagon), a lone trunk (luggage cart), a lone seat (swivel chair), a tank
//    with a faucet (water cart), a welding rig, a fridge / freezer / kitchen (vendor cart), a
//    floodlight (work light); one wheel under a barrow box is a wheelbarrow; a seat with hand
//    rims a wheelchair; a saddle and pedals over one big wheel a unicycle; skateboard wheels a
//    skateboard;
//  - two cells in a line: a cart with a human harness behind it (grocery cart), beds on every
//    cell (hospital bed), appliances on every cell (food cart), a generator head and an engine
//    with no seat (portable generator);
//  - spoilers (BN flags them WING, like an aircraft's) on a long narrow grid with a wheel at each
//    corner, one seat, an engine and no roof are an open-wheel racing car;
//  - a saddle between four wheels at the corners is a quad (without an engine: its bare frame);
//    a roofed two-abreast bench on four small wheels with no glass or doors is a golf cart;
//  - an animal harness with wooden wheels and a seat is a wagon (covered if most of it has a
//    roof), with sled runners a dog sled;
//  - a gun on a wooden frame with a handle (the trail) and wooden wheels, or none, is a gun
//    carriage. The gun rides on a pintle TurretBuild so vehicleMesh.ts aims it and finds its
//    muzzle, exactly as it does a tank's machine guns.
// Sizes are the real things', not the grid's: a quad is 2 m long on its 3 x 3 cells and a golf
// cart 1.3 m wide on its two rows, so nothing reaches past the cells it collides with (push
// handles by a few cm; a carriage's barrel, like every turret barrel, further).
// Carts are grabbed and pushed nose first (src/game/grab.ts turns the vehicle to face the way
// it goes), so push handles are at the rear (-x) and pulled things (wagon tongue, sled
// gangline) lead from the front.
// Paint: chrome wire, a green or red barrow tray, white golf cart, weathered wood, canvas;
// seats, fridges and the like take BN's part colours pulled toward grey. The quad's plastics
// and the folding wagon's fabric take the vehicle's paint. A wreck (half its body parts
// destroyed) is drawn scorched; a destroyed basket is bent and rusty, a dead caster is missing,
// a dead tyre flat, a dead wooden wheel a hub with broken spokes, a dead canvas panel torn out.
//
// Local frame as vehicleMesh.ts: X = mount x (forward), Z = mount y (right), Y = metres above
// the ground (+ `base`, the z-level's floor).

export type LightKind =
  | 'racer' | 'quad' | 'golfcart' | 'unicycle' | 'skateboard' | 'wheelchair'
  | 'shopping' | 'grocery' | 'luggage' | 'foldwagon' | 'wheelbarrow' | 'vendor' | 'water' | 'welder' | 'chair' | 'bed' | 'generator' | 'lighttower'
  | 'wagon' | 'sled' | 'carriage';

export interface LightInfo {
  kind: LightKind;
}

/** Other modules' vehicles (aircraft, boats), whatever else they carry. */
const NOT_LIGHT = ['ROTOR', 'BALLOON', 'PROPELLER', 'FLOATS'];
/** A racing car's wings: BN flags them WING for the downforce maths, but they lift nothing (as chassis/mapping.ts). */
const isSpoiler = (p: VehiclePart): boolean => has(p, 'WING') && /^spoiler/.test(p.def.id);

const BLACK = 0x222224, STEEL = 0x70747a, CHROME = 0xb8bcc2, RUST = 0x7a5a44;
const WOOD = 0x9a7648, WOOD_DARK = 0x6e5234, IRON = 0x2c2e30, BRASS = 0xb8963c;
// Pale paints: drawn on the flat `light` swatch (see Ctx.skin), so these are the colours you get.
const CANVAS = 0xbcb294, WHITE = 0xc6c6be, ENAMEL = 0xb4b8b2, LINEN = 0xc8c8c0;

const isHarness = (p: VehiclePart): boolean => p.def.flags.some((f) => f.startsWith('HARNESS_'));
/** What turns: a harness cell counts as a wheel in BN (the animal's feet) but isn't one. */
const rolling = (v: Vehicle): VehiclePart[] => v.wheels.filter((p) => !isHarness(p));
const dia = (p: VehiclePart): number => p.def.wheel?.diameter ?? 0;
/** A cell's appliance, for vendor carts. */
const appliance = (p: VehiclePart): boolean => has(p, 'FRIDGE') || has(p, 'FREEZER') || (has(p, 'CRAFTER') && has(p, 'FAUCET'));

function cellsOf(v: Vehicle): [number, number][] {
  const out: [number, number][] = [];
  for (const k of v.mounts()) out.push([Math.floor(k / 1024) - 512, (k % 1024) - 512]);
  return out;
}

/** Is this (frame) grid a light rig, and which? null = not one: it stays a frame. Read from the parts, never the prototype id. */
export function lightRig(v: Vehicle): LightInfo | null {
  if (!v.parts.length) return null;
  if (v.parts.some((p) => NOT_LIGHT.some((f) => has(p, f)) || (has(p, 'WING') && !isSpoiler(p)) || /^rail_wheel/.test(p.def.id) || isTrack(p) || isDrum(p))) return null;
  const cells = cellsOf(v);
  const n = cells.length;
  const xs = cells.map(([x]) => x), ys = cells.map(([, y]) => y);
  const len = Math.max(...xs) - Math.min(...xs) + 1, wid = Math.max(...ys) - Math.min(...ys) + 1;
  const any = (f: string) => v.parts.some((p) => has(p, f));
  const id = (re: RegExp) => v.parts.some((p) => re.test(p.def.id));
  const wheels = rolling(v);
  const seats = v.parts.filter((p) => has(p, 'SEAT'));
  const harness = v.parts.filter(isHarness);
  // motors and drivers' controls: pedals, hand rims and harnesses are ENGINEs in BN, so only
  // these say "somebody drives this" rather than pushes it
  const motor = v.parts.some((p) => has(p, 'ENGINE') && !isHarness(p) && !has(p, 'MUSCLE_LEGS') && !has(p, 'MUSCLE_ARMS'));
  // what the rig carries besides its frame and running gear
  const gear = v.parts.filter((p) => p.def.location !== 'structure' && p.def.location !== 'axle' && !has(p, 'WHEEL'));
  const kind = (k: LightKind): LightInfo => ({ kind: k });

  if (any('TURRET')) {
    const wooden = v.parts.filter((p) => p.def.location === 'structure').every((p) => /^frame_wood/.test(p.def.id));
    if (n <= 4 && wooden && id(/^frame_wood_handle/) && !seats.length && !motor && !harness.length && wheels.every((w) => /^wheel_wood/.test(w.def.id))) return kind('carriage');
    return null;
  }
  const animal = harness.filter((p) => !has(p, 'HARNESS_human'));
  if (animal.length) {
    if (motor) return null;
    if (wheels.length >= 2 && wheels.every((w) => /sled_runner/.test(w.def.id))) return kind('sled');
    if (wheels.length >= 4 && wheels.every((w) => /^wheel_wood/.test(w.def.id)) && seats.length) return kind('wagon');
    return null;
  }
  if (!wheels.length) return null;
  /** Four wheels, one at each corner of the grid's two wheel columns. */
  const cornered = (): boolean => {
    const y0 = Math.min(...ys), y1 = Math.max(...ys);
    const cols = new Set(wheels.map((w) => w.mx));
    return wheels.length === 4 && cols.size === 2 && [...cols].every((x) => wheels.some((w) => w.mx === x && w.my === y0) && wheels.some((w) => w.mx === x && w.my === y1));
  };
  const spoilers = v.parts.filter(isSpoiler);
  if (spoilers.length) {
    // wings ahead of or behind the cockpit, not just a boot spoiler on a saloon
    const wide = len >= 5 && wid === 3 && cornered();
    if (spoilers.length >= 2 && wide && seats.length === 1 && seats[0].my > Math.min(...ys) && seats[0].my < Math.max(...ys) && motor && any('CONTROLS') && !any('ROOF') && !harness.length) return kind('racer');
    return null;
  }
  const boarded = any('FULL_BOARD') || any('WINDSHIELD') || any('WINDOW') || any('OPENABLE');

  const saddle = seats.find((p) => has(p, 'CONTROL_WITHOUT_HANDS') && /^saddle/.test(p.def.id));
  if (saddle && n > 1) {
    const y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (cornered() && len <= 3 && wid === 3 && saddle.my > y0 && saddle.my < y1 && !boarded && !any('ROOF') && !any('HALF_BOARD') && !harness.length) return kind('quad');
    return null;
  }
  const small = wheels.every((w) => dia(w) <= 30);
  if (wid === 2 && len >= 2 && len <= 4 && wheels.length === 4 && small && motor && any('CONTROLS') && seats.length >= 2 && !boarded && !harness.length
    && seats.every((s) => v.partsAt(s.mx, s.my).some((p) => has(p, 'ROOF')))) return kind('golfcart');

  if (n === 1) {
    if (harness.length) return null;
    if (wheels.some((w) => has(w, 'NEEDS_WHEEL_MOUNT_SKATEBOARD'))) return kind('skateboard');
    if (wheels.length === 1 && seats.length === 1 && any('MUSCLE_LEGS') && dia(wheels[0]) >= 40 && !motor) return kind('unicycle');
    if (seats.length === 1 && any('MUSCLE_ARMS') && !motor) return kind('wheelchair');
    if (motor || any('CONTROLS') || !small) return null;
    if (wheels.length === 1 && gear.length === 1 && has(gear[0], 'CARGO') && (/barrow/.test(gear[0].def.id) || /barrow/.test(wheels[0].def.id))) return kind('wheelbarrow');
    if (gear.some(appliance)) return seats.length ? null : kind('vendor');
    if (id(/^welding_rig/)) return seats.length ? null : kind('welder');
    if (any('FLUIDTANK') && any('FAUCET') && !seats.length) return kind('water');
    if (any('CIRCLE_LIGHT') && any('BATTERY') && !seats.length) return kind('lighttower');
    if (gear.length !== 1) return null;
    const only = gear[0];
    if (has(only, 'SEAT')) return kind('chair');
    if (/^basketlg_cart/.test(only.def.id)) return kind('shopping');
    if (/^basket/.test(only.def.id) && has(only, 'FOLDABLE')) return kind('foldwagon');
    if (has(only, 'CARGO') && has(only, 'COVERED') && has(only, 'LOCKABLE_CARGO')) return kind('luggage');
    return null;
  }
  if (wid !== 1 || n !== len || n > 3 || !small) return null;
  const at = cells.map(([x, y]) => v.partsAt(x, y));
  if (n === 2 && harness.length === 1 && !motor) {
    // a cart with a harness cell behind it for whoever hauls it
    const hc = at.find((ps) => ps.includes(harness[0]))!;
    if (hc.length === 1 && harness[0].mx === Math.min(...xs) && gear.length === 1 && /^basketlg_cart/.test(gear[0].def.id)) return kind('grocery');
    return null;
  }
  if (harness.length) return null;
  if (at.every((ps) => ps.some((p) => has(p, 'BED'))) && !seats.length && !motor) return kind('bed');
  if (n <= 2 && at.every((ps) => ps.some(appliance)) && !seats.length && !motor && !any('CONTROLS')) return kind('vendor');
  if (n === 2 && motor && v.parts.some((p) => /^generator/.test(p.def.id) && has(p, 'ALTERNATOR')) && !seats.length && !any('CONTROLS')) return kind('generator');
  return null;
}

// --- solids ------------------------------------------------------------------------------

/** Quad / triangle wound away from `c` (the solid's centre), or toward it (`inward`: the inside of a tub). */
function quadOut(g: GeomBuilder, c: V3, a: V3, b: V3, d: V3, e: V3, f: TileFrame, uv: readonly number[], inward = false): void {
  const n = faceNormal(a, b, d);
  const m: V3 = [(a[0] + d[0]) / 2 - c[0], (a[1] + d[1]) / 2 - c[1], (a[2] + d[2]) / 2 - c[2]];
  if ((n[0] * m[0] + n[1] * m[1] + n[2] * m[2] >= 0) !== inward) g.quad(a, b, d, e, n, uv, f);
  else g.quad(e, d, b, a, [-n[0], -n[1], -n[2]], [uv[2], uv[3], uv[0], uv[1]], f);
}

function triOut(g: GeomBuilder, c: V3, a: V3, b: V3, d: V3, f: TileFrame): void {
  const n = faceNormal(a, b, d);
  const m: V3 = [(a[0] + b[0] + d[0]) / 3 - c[0], (a[1] + b[1] + d[1]) / 3 - c[1], (a[2] + b[2] + d[2]) / 3 - c[2]];
  const uv = [0, 0, 1, 0, 0.5, 1];
  if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] >= 0) g.tri(a, b, d, n, uv, f, [1, 1, 1]);
  else g.tri(d, b, a, [-n[0], -n[1], -n[2]], uv, f, [1, 1, 1]);
}

/** A thin sheet seen from both sides (canvas, fenders, flaps): the world material culls back faces. */
function sheet(g: GeomBuilder, a: V3, b: V3, d: V3, e: V3, f: TileFrame, uv: readonly number[] = [0, 0, 1, 1]): void {
  const n = faceNormal(a, b, d);
  g.quad(a, b, d, e, n, uv, f);
  g.quad(e, d, b, a, [-n[0], -n[1], -n[2]], [uv[2], uv[3], uv[0], uv[1]], f);
}

function triSheet(g: GeomBuilder, a: V3, b: V3, d: V3, f: TileFrame): void {
  const n = faceNormal(a, b, d);
  const uv = [0, 0, 1, 0, 0.5, 1];
  g.tri(a, b, d, n, uv, f, [1, 1, 1]);
  g.tri(d, b, a, [-n[0], -n[1], -n[2]], uv, f, [1, 1, 1]);
}

/** A capped cone frustum from a (radius r0) to b (r1): barrels, drums, hubs, gas bottles. */
function frustum(g: GeomBuilder, a: V3, b: V3, r0: number, r1: number, f: TileFrame, cap: TileFrame, sides: number): void {
  const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (!(len > 0)) throw new Error('frustum: zero length');
  const w: V3 = [d[0] / len, d[1] / len, d[2] / len];
  const up: V3 = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let u: V3 = [up[1] * w[2] - up[2] * w[1], up[2] * w[0] - up[0] * w[2], up[0] * w[1] - up[1] * w[0]];
  const ul = Math.hypot(...u);
  u = [u[0] / ul, u[1] / ul, u[2] / ul];
  const vv: V3 = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const ring = (e: V3, r: number, k: number): V3 => {
    const t = (k / sides) * Math.PI * 2, cs = Math.cos(t) * r, sn = Math.sin(t) * r;
    return [e[0] + u[0] * cs + vv[0] * sn, e[1] + u[1] * cs + vv[1] * sn, e[2] + u[2] * cs + vv[2] * sn];
  };
  for (let i = 0; i < sides; i++) {
    quadOut(g, mid, ring(a, r0, i), ring(a, r0, i + 1), ring(b, r1, i + 1), ring(b, r1, i), f, [0, 0, 1, len]);
    if (r0 > 1e-4) triOut(g, mid, a, ring(a, r0, i), ring(a, r0, i + 1), cap);
    if (r1 > 1e-4) triOut(g, mid, b, ring(b, r1, i), ring(b, r1, i + 1), cap);
  }
}

/** A flat ring around an axle along Z (a wooden wheel's felloes, an iron tyre): r0 inner, r1 outer. */
function rimRing(g: GeomBuilder, x: number, y: number, z: number, r0: number, r1: number, w: number, n: number, f: TileFrame): void {
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2, am = (a0 + a1) / 2;
    const p = (a: number, r: number, zz: number): V3 => [x + Math.cos(a) * r, y + Math.sin(a) * r, zz];
    const c: V3 = [x + Math.cos(am) * (r0 + r1) / 2, y + Math.sin(am) * (r0 + r1) / 2, z];
    const z0 = z - w / 2, z1 = z + w / 2;
    quadOut(g, c, p(a0, r1, z0), p(a1, r1, z0), p(a1, r1, z1), p(a0, r1, z1), f, [0, 0, 1, w]);
    quadOut(g, c, p(a0, r0, z0), p(a1, r0, z0), p(a1, r0, z1), p(a0, r0, z1), f, [0, 0, 1, w]);
    for (const zz of [z0, z1]) quadOut(g, c, p(a0, r0, zz), p(a1, r0, zz), p(a1, r1, zz), p(a0, r1, zz), f, [0, 0, 1, r1 - r0]);
  }
}

const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** BN's curses colour for a part pulled toward grey (they are garish), darker when it is destroyed. */
function partTint(p: VehiclePart | undefined, fallback: number): number {
  if (!p) return fallback;
  const name = p.hp > 0 ? p.def.color : p.def.broken_color ?? p.def.color;
  const c = name ? cddaColor(name) : fallback;
  const mix = (s: number) => Math.round(((c >> s) & 255) * 0.55 + 0x60 * 0.45);
  const out = name ? (mix(16) << 16) | (mix(8) << 8) | mix(0) : fallback;
  return p.hp > 0 ? out : darkenC(out, 0.55);
}

// --- build -------------------------------------------------------------------------------

type Frames = ReturnType<typeof partFrames>;
/** x0, x1, z0, z1 */
type Rect = [number, number, number, number];

/** Everything the per-rig builders share: batches, extents, wreck paint, lifted primitives. Heights are metres above the floor. */
class Ctx {
  readonly F: Frames = partFrames();
  readonly parts = new Batches();
  readonly roof = new Batches();
  readonly lamps = new GeomBuilder();
  readonly tails = new GeomBuilder();
  /** Where solids go: `parts`, or a gun's own batch while it is being built around its pivot. */
  private into: Batches = this.parts;
  readonly cells: [number, number][];
  readonly xr: number; readonly xf: number; readonly zl: number; readonly zr: number; readonly xc: number; readonly zc: number;
  readonly wrecked: boolean;
  constructor(readonly v: Vehicle, readonly base: number, readonly far: boolean) {
    this.cells = cellsOf(v);
    if (!this.cells.length) throw new Error('light rig with no cells');
    const xs = this.cells.map(([x]) => x), ys = this.cells.map(([, y]) => y);
    this.xr = Math.min(...xs) - 0.5; this.xf = Math.max(...xs) + 0.5;
    this.zl = Math.min(...ys) - 0.5; this.zr = Math.max(...ys) + 0.5;
    this.xc = (this.xr + this.xf) / 2; this.zc = (this.zl + this.zr) / 2;
    // A wreck: half of the parts that aren't running gear destroyed (as vehicleWork.ts).
    const body = v.parts.filter((p) => !has(p, 'WHEEL') && p.def.location !== 'axle');
    this.wrecked = body.length > 0 && body.filter((p) => p.hp <= 0).length * 2 >= body.length;
  }
  /** A wreck is scorched: darker and pulled toward soot, so it doesn't just read as shade. */
  k(col: number): number {
    if (!this.wrecked) return col;
    const d = darkenC(col, 0.5), soot = 0x2a2622, t = 0.45;
    const ch = (s: number) => Math.round(((d >> s) & 255) * (1 - t) + ((soot >> s) & 255) * t);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
  }
  /**
   * The swatch a paint goes on. The grained swatches are mid-grey (they are multiplied by the
   * tint), so white enamel and canvas on them come out the colour of concrete: the pale paints
   * take the flat white one instead.
   */
  skin(tint: number): TileFrame {
    return tint === WHITE || tint === CANVAS || tint === ENAMEL || tint === LINEN ? this.F.light : this.F.metal;
  }
  Y = (h: number): number => this.base + h;
  P = (p: V3): V3 => [p[0], this.base + p[1], p[2]];
  g(tint: number): GeomBuilder { return this.into.get(this.k(tint)); }
  rg(tint: number): GeomBuilder { return this.roof.get(this.k(tint)); }
  /** Build into a separate batch (a gun around its pivot) for the duration of `fn`. */
  aside(fn: () => void): Batches {
    const b = new Batches(), was = this.into;
    this.into = b;
    try { fn(); } finally { this.into = was; }
    return b;
  }
  box(tint: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r = 0.015, side: TileFrame = this.skin(tint), top: TileFrame = side): void {
    if (!(x1 > x0 && y1 > y0 && z1 > z0)) throw new Error(`light rig box inside out: ${[x0, y0, z0, x1, y1, z1].join(', ')}`);
    chamferBox(this.g(tint), x0, this.Y(y0), z0, x1, this.Y(y1), z1, Math.min(r, (x1 - x0) / 2.2, (z1 - z0) / 2.2), side, top);
  }
  tube(tint: number, a: V3, b: V3, r: number, sides = 5, f: TileFrame = this.F.metal): void {
    tube(this.g(tint), this.P(a), this.P(b), r, f, this.far ? Math.min(sides, 3) : sides);
  }
  /** A bent tube through the points (closed: back to the first). */
  pipe(tint: number, pts: V3[], r: number, sides = 5, f: TileFrame = this.F.metal, closed = false): void {
    for (let i = 0; i + 1 < pts.length; i++) this.tube(tint, pts[i], pts[i + 1], r, sides, f);
    if (closed) this.tube(tint, pts[pts.length - 1], pts[0], r, sides, f);
  }
  cyl(tint: number, a: V3, b: V3, r0: number, r1 = r0, sides = 10, f: TileFrame = this.F.metal, cap: TileFrame = this.F.dark): void {
    frustum(this.g(tint), this.P(a), this.P(b), r0, r1, f, cap, this.far ? Math.min(sides, 6) : sides);
  }
  /** A convex side profile (x, y) extruded across z0..z1. */
  ext(tint: number, loop: [number, number][], z0: number, z1: number, side: TileFrame = this.skin(tint), cap: TileFrame = side): void {
    extrude(this.g(tint), loop.map(([x, y]) => [x, this.Y(y)]), Math.min(z0, z1), Math.max(z0, z1), side, cap, 1, [0.5, 0.5]);
  }
  sheet(tint: number, a: V3, b: V3, d: V3, e: V3, f: TileFrame = this.skin(tint), roof = false): void {
    sheet(roof ? this.rg(tint) : this.g(tint), this.P(a), this.P(b), this.P(d), this.P(e), f);
  }
  /** A strip of sheet round an axle along Z (fenders): angles in radians from +x, counter-clockwise seen from +z. */
  arc(tint: number, x: number, y: number, r: number, a0: number, a1: number, z0: number, z1: number, n: number, f: TileFrame = this.F.metal): void {
    if (this.far) n = Math.max(2, n >> 1);
    for (let i = 0; i < n; i++) {
      const t0 = a0 + ((a1 - a0) * i) / n, t1 = a0 + ((a1 - a0) * (i + 1)) / n;
      this.sheet(tint, [x + Math.cos(t0) * r, y + Math.sin(t0) * r, z0], [x + Math.cos(t0) * r, y + Math.sin(t0) * r, z1], [x + Math.cos(t1) * r, y + Math.sin(t1) * r, z1], [x + Math.cos(t1) * r, y + Math.sin(t1) * r, z0], f);
    }
  }
  /** An open-topped tub lofted from the rect `lo` at y0 to `hi` at y1, walls `t` thick: trays, wagon boxes, bag wells. */
  tub(tint: number, lo: Rect, y0: number, hi: Rect, y1: number, t: number, side: TileFrame = this.skin(tint), inner = tint): void {
    const ring = (r: Rect, y: number, i: number): V3[] => [[r[0] + i, this.Y(y), r[2] + i], [r[1] - i, this.Y(y), r[2] + i], [r[1] - i, this.Y(y), r[3] - i], [r[0] + i, this.Y(y), r[3] - i]];
    const c: V3 = [(lo[0] + lo[1] + hi[0] + hi[1]) / 4, this.Y((y0 + y1) / 2), (lo[2] + lo[3] + hi[2] + hi[3]) / 4];
    const ob = ring(lo, y0, 0), ot = ring(hi, y1, 0), ib = ring(lo, y0 + t, t), it = ring(hi, y1, t);
    const go = this.g(tint), gi = this.g(inner);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      const w = Math.hypot(ob[j][0] - ob[i][0], ob[j][2] - ob[i][2]);
      quadOut(go, c, ob[i], ob[j], ot[j], ot[i], side, [0, y0, w, y1]);
      quadOut(gi, c, ib[i], ib[j], it[j], it[i], side, [0, y0, w, y1], true);
      go.quad(ot[i], it[i], it[j], ot[j], [0, 1, 0], [0, 0, w, t], side);
    }
    go.quad(ob[0], ob[1], ob[2], ob[3], [0, -1, 0], [lo[0], lo[2], lo[1], lo[3]], side);
    gi.quad(ib[3], ib[2], ib[1], ib[0], [0, 1, 0], [lo[0], lo[2], lo[1], lo[3]], side);
  }
  /**
   * Wires across the bilinear patch a-b-d-e (a->b is u, a->e is v): `nu` wires run along v,
   * `nv` along u, not counting the edges (the caller draws those as a thicker frame).
   */
  wires(tint: number, a: V3, b: V3, d: V3, e: V3, nu: number, nv: number, r = 0.006): void {
    if (this.far) { nu = nu >> 1; nv = nv >> 1; }
    for (let i = 1; i <= nu; i++) this.tube(tint, lerp3(a, b, i / (nu + 1)), lerp3(e, d, i / (nu + 1)), r, 3);
    for (let i = 1; i <= nv; i++) this.tube(tint, lerp3(a, e, i / (nv + 1)), lerp3(b, d, i / (nv + 1)), r, 3);
  }
  /**
   * A body lofted through cross-sections along x, each [x, y0, y1, z centre, half width] with its
   * top corners chamfered: a monocoque, a nose cone, sidepods (shapes that taper in plan, which
   * a side profile extruded across z cannot).
   */
  hull(tint: number, st: [number, number, number, number, number][], f: TileFrame = this.skin(tint)): void {
    if (st.length < 2) throw new Error('light rig hull needs two sections');
    const g = this.g(tint);
    const sec = ([x, y0, y1, zc, hw]: [number, number, number, number, number]): V3[] => {
      const ch = Math.min(0.07, hw * 0.5, (y1 - y0) * 0.4);
      return ([[-hw, y0], [hw, y0], [hw, y1 - ch], [hw - ch, y1], [-hw + ch, y1], [-hw, y1 - ch]] as const).map(([z, y]) => [x, this.Y(y), zc + z] as V3);
    };
    const mid = (ps: V3[]): V3 => [ps.reduce((n, q) => n + q[0], 0) / ps.length, ps.reduce((n, q) => n + q[1], 0) / ps.length, ps.reduce((n, q) => n + q[2], 0) / ps.length];
    for (let i = 0; i + 1 < st.length; i++) {
      const a = sec(st[i]), b = sec(st[i + 1]), c = mid([...a, ...b]);
      const run = Math.abs(st[i + 1][0] - st[i][0]);
      for (let k = 0; k < 6; k++) quadOut(g, c, a[k], a[(k + 1) % 6], b[(k + 1) % 6], b[k], f, [0, 0, 1, run]);
      if (i === 0) for (let k = 0; k < 6; k++) triOut(g, c, mid(a), a[k], a[(k + 1) % 6], f);
      if (i + 2 === st.length) for (let k = 0; k < 6; k++) triOut(g, c, mid(b), b[k], b[(k + 1) % 6], f);
    }
  }
  /** A pneumatic / solid tyre on an axle along Z; flat on its rim when dead. */
  tyre(x: number, z: number, r: number, width: number, alive: boolean, rim: PartSwatch = 'rim', rimFrac = 0.62): void {
    wheel(this.g(alive ? 0x9a9a9a : 0x5a5656), x, this.Y(alive ? r : r * 0.82), z, r, width, this.F, { flat: !alive, sides: this.far ? 8 : r > 0.25 ? 16 : 12, rim, rimFrac });
  }
  /** A swivel caster hanging from `top`: fork, stem, wheel (gone when dead: the fork drags). */
  caster(x: number, z: number, top: number, r: number, alive: boolean): void {
    this.tube(STEEL, [x, top, z], [x, r * 2 + 0.02, z], 0.012, 4);
    this.box(STEEL, x - r * 0.9, r * 1.9, z - 0.022, x + r * 0.3, r * 2 + 0.03, z + 0.022, 0.004);
    for (const s of [-1, 1]) this.box(STEEL, x - r * 0.9, r * 0.8, z + s * 0.02 - 0.004, x - r * 0.3, r * 2, z + s * 0.02 + 0.004, 0.001);
    if (alive) this.cyl(0x38383a, [x - r * 0.6, r, z - 0.015], [x - r * 0.6, r, z + 0.015], r, r, 8, this.F.sidewall, this.F.dark);
  }
  /** A wooden wheel on an axle along Z: felloes, an iron tyre, spokes and a hub. Dead: the hub and stumps. */
  spoked(x: number, y: number, z: number, r: number, w: number, spokes: number, alive: boolean): void {
    const n = this.far ? 10 : 20;
    const hub = Math.max(0.05, r * 0.14);
    if (this.far) spokes = Math.ceil(spokes / 2);
    this.cyl(WOOD_DARK, [x, y, z - w * 1.3], [x, y, z + w * 1.3], hub, hub, 8);
    this.cyl(IRON, [x, y, z - w * 1.6], [x, y, z + w * 1.6], hub * 0.45, hub * 0.45, 6);
    if (alive) {
      rimRing(this.g(WOOD), x, this.Y(y), z, r * 0.86, r * 0.975, w, n, this.F.metal);
      rimRing(this.g(IRON), x, this.Y(y), z, r * 0.975, r, w + 0.01, n, this.F.dark);
    }
    for (let i = 0; i < spokes; i++) {
      if (!alive && i % 2) continue;
      const a = (i / spokes) * Math.PI * 2 + 0.2, rr = alive ? r * 0.87 : r * (0.35 + 0.3 * ((i * 7) % 3) / 2);
      this.tube(WOOD, [x + Math.cos(a) * hub * 0.8, y + Math.sin(a) * hub * 0.8, z], [x + Math.cos(a) * rr, y + Math.sin(a) * rr, z], Math.max(0.012, r * 0.03), 4);
    }
  }
  /** A ring of tube in a plane: `u`, `v` the plane's unit axes (push rims, cable coils, harness loops). */
  hoop(tint: number, c: V3, u: V3, v: V3, r: number, tr: number, n = 12): void {
    if (this.far) n = Math.max(6, n >> 1);
    const p = (i: number): V3 => {
      const a = (i / n) * Math.PI * 2, cs = Math.cos(a) * r, sn = Math.sin(a) * r;
      return [c[0] + u[0] * cs + v[0] * sn, c[1] + u[1] * cs + v[1] * sn, c[2] + u[2] * cs + v[2] * sn];
    };
    for (let i = 0; i < n; i++) this.tube(tint, p(i), p(i + 1), tr, 4);
  }
  find(f: (p: VehiclePart) => boolean): VehiclePart | undefined { return this.v.parts.find(f); }
  need(f: (p: VehiclePart) => boolean, what: string): VehiclePart {
    const p = this.v.parts.find(f);
    if (!p) throw new Error(`light rig: no ${what} (lightRig() said there was one)`);
    return p;
  }
  /** Are these parts (mostly) alive? No such part counts as alive: the thing is drawn whole. */
  alive(f: (p: VehiclePart) => boolean): boolean {
    const ps = this.v.parts.filter(f);
    return !ps.length || ps.filter((p) => p.hp > 0).length * 2 > ps.length;
  }
  out(b: Batches | GeomBuilder): THREE.BufferGeometry | null {
    return b instanceof Batches ? b.build() : b.vertexCount ? b.build() : null;
  }
}

interface Pose {
  eyeH: number;
  /** The drawn driver's seat (mount space), if somebody drives it from a seat. */
  seat?: { x: number; z: number };
  ride?: RideAnchors;
  turrets?: TurretBuild[];
}

const isWheel = (p: VehiclePart): boolean => has(p, 'WHEEL') && !isHarness(p);

// --- wire carts --------------------------------------------------------------------------

/**
 * A wire basket: bottom rect at yb (rear) / ybf (front), top rect at yt / ytf, both narrowing to the
 * front so carts nest. Destroyed: rusty, the top racked over and half the wires gone.
 */
function wireBasket(c: Ctx, ok: boolean, x: number, z: number, o: { xb: [number, number]; xt: [number, number]; yb: [number, number]; yt: [number, number]; wb: [number, number]; wt: [number, number]; step?: number }): void {
  const tint = ok ? CHROME : RUST;
  const rack = ok ? 0 : 0.1, sag = ok ? 0 : 0.1;
  const B = (i: 0 | 1, s: number): V3 => [x + o.xb[i], o.yb[i], z + s * o.wb[i]];
  const T = (i: 0 | 1, s: number): V3 => [x + o.xt[i], o.yt[i] - (s > 0 ? sag : 0), z + s * o.wt[i] + rack];
  const step = (o.step ?? 0.065) * (ok ? 1 : 2);
  const count = (a: V3, b: V3) => Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / step) - 1);
  // frame: top and bottom rims, corner wires
  c.pipe(tint, [T(0, -1), T(1, -1), T(1, 1), T(0, 1)], 0.011, 4, c.F.chrome, true);
  c.pipe(tint, [B(0, -1), B(1, -1), B(1, 1), B(0, 1)], 0.009, 4, c.F.chrome, true);
  for (const i of [0, 1] as const) for (const s of [-1, 1]) c.tube(tint, B(i, s), T(i, s), 0.009, 4, c.F.chrome);
  // sides, front, back, floor
  for (const s of [-1, 1]) c.wires(tint, B(0, s), B(1, s), T(1, s), T(0, s), count(B(0, s), B(1, s)), 2);
  c.wires(tint, B(1, -1), B(1, 1), T(1, 1), T(1, -1), count(B(1, -1), B(1, 1)), 2);
  c.wires(tint, B(0, -1), B(0, 1), T(0, 1), T(0, -1), count(B(0, -1), B(0, 1)), 2);
  c.wires(tint, B(0, -1), B(1, -1), B(1, 1), B(0, 1), 3, count(B(0, -1), B(0, 1)));
}

/** Four casters under a rect, with which ones a dead wheel part has lost. */
function casters(c: Ctx, pts: [number, number][], top: number, r: number, w: VehiclePart | undefined): void {
  const dead = !!w && w.hp <= 0;
  pts.forEach(([x, z], i) => c.caster(x, z, top, r, !(dead && (i === 1 || i === 2))));
}

function shoppingCart(c: Ctx, x: number, z: number, harness: VehiclePart | undefined): void {
  const basket = c.need((p) => /^basketlg/.test(p.def.id), 'cart basket');
  const ok = basket.hp > 0;
  const yb = 0.17, rear = x - 0.36, front = x + 0.4;
  // chassis: a U of tube open to the rear so the next cart's basket slides in, uprights raked back to the handle
  c.pipe(STEEL, [[rear, yb, z - 0.25], [front, yb, z - 0.17], [front, yb, z + 0.17], [rear, yb, z + 0.25]], 0.015, 5, c.F.chrome);
  for (const s of [-1, 1]) {
    c.pipe(STEEL, [[rear, yb, z + s * 0.25], [rear - 0.03, 0.52, z + s * 0.265], [x - 0.45, 1.0, z + s * 0.275]], 0.015, 5, c.F.chrome);
    c.tube(STEEL, [x + 0.08, yb, z + s * 0.215], [x + 0.14, 0.51, z + s * 0.225], 0.012, 4, c.F.chrome);
  }
  // the low rack over the chassis
  if (!c.far) c.wires(STEEL, [rear + 0.1, yb + 0.02, z - 0.24], [front, yb + 0.02, z - 0.17], [front, yb + 0.02, z + 0.17], [rear + 0.1, yb + 0.02, z + 0.24], 5, 0, 0.007);
  wireBasket(c, ok, x, z, { xb: [-0.36, 0.4], xt: [-0.43, 0.46], yb: [0.5, 0.54], yt: [0.97, 0.9], wb: [0.25, 0.185], wt: [0.285, 0.215] });
  if (ok) {
    // the child seat: a plastic flap folded against the back gate, its seat board, the leg holes' bar
    c.sheet(0xa83a34, [x - 0.4, 0.94, z - 0.2], [x - 0.4, 0.94, z + 0.2], [x - 0.33, 0.72, z + 0.2], [x - 0.33, 0.72, z - 0.2]);
    c.sheet(0xa83a34, [x - 0.36, 0.72, z - 0.2], [x - 0.36, 0.72, z + 0.2], [x - 0.24, 0.72, z + 0.2], [x - 0.24, 0.72, z - 0.2]);
  }
  if (!harness) {
    c.tube(STEEL, [x - 0.45, 1.0, z - 0.275], [x - 0.45, 1.0, z + 0.275], 0.014, 5, c.F.chrome);
    c.tube(0xa83a34, [x - 0.45, 1.0, z - 0.2], [x - 0.45, 1.0, z + 0.2], 0.021, 6);
  }
  casters(c, [[front - 0.03, z - 0.17], [front - 0.03, z + 0.17], [rear + 0.05, z - 0.25], [rear + 0.05, z + 0.25]], yb, 0.06, c.find(isWheel));
  if (harness) {
    // hauled like a handcart: shafts back from the basket round the cell whoever pulls it stands in
    const hx = harness.mx, hok = harness.hp > 0;
    const y = hok ? 0.95 : 0.3;
    c.pipe(STEEL, [[x - 0.45, 1.0, z - 0.275], [hx + 0.3, y, z - 0.36], [hx - 0.36, y, z - 0.36], [hx - 0.42, y, z - 0.2], [hx - 0.42, y, z + 0.2], [hx - 0.36, y, z + 0.36], [hx + 0.3, y, z + 0.36], [x - 0.45, 1.0, z + 0.275]], 0.016, 5, c.F.chrome);
    if (hok) c.tube(BLACK, [hx - 0.42, y, z - 0.18], [hx - 0.42, y, z + 0.18], 0.022, 6, c.F.dark);
  }
}

function luggageCart(c: Ctx, x: number, z: number): void {
  // a bellhop's cart: carpeted deck on casters under two brass hoops joined by a hanging rail
  const trunk = c.need((p) => has(p, 'CARGO'), 'luggage deck');
  const ok = trunk.hp > 0;
  c.box(BRASS, x - 0.44, 0.17, z - 0.3, x + 0.44, 0.22, z + 0.3, 0.04, c.F.chrome);
  c.box(ok ? 0x7a2a2c : 0x3a2a2a, x - 0.42, 0.22, z - 0.28, x + 0.42, 0.245, z + 0.28, 0.03, c.F.fabric);
  casters(c, [[x + 0.34, z - 0.22], [x + 0.34, z + 0.22], [x - 0.3, z - 0.22], [x - 0.3, z + 0.22]], 0.17, 0.07, c.find(isWheel));
  const lean = ok ? 0 : 0.14;
  const top = ok ? 1.72 : 1.5;
  const hoop = (hx: number): V3[] => [[hx, 0.22, z - 0.27], [hx, top - 0.22, z - 0.27 + lean], [hx, top - 0.06, z - 0.19 + lean], [hx, top, z + lean], [hx, top - 0.06, z + 0.19 + lean], [hx, top - 0.22, z + 0.27 + lean], [hx, 0.22, z + 0.27]];
  for (const hx of [x - 0.4, x + 0.4]) c.pipe(BRASS, hoop(hx), 0.018, 6, c.F.chrome);
  c.tube(BRASS, [x - 0.4, top, z + lean], [x + 0.4, top, z + lean], 0.016, 6, c.F.chrome);
  if (!c.far) for (const hx of [x - 0.4, x + 0.4]) c.cyl(BRASS, [hx, top, z + lean], [hx, top + 0.07, z + lean], 0.03, 0.012, 6, c.F.chrome, c.F.chrome);
}

function foldingWagon(c: Ctx, x: number, z: number): void {
  const basket = c.need((p) => has(p, 'CARGO'), 'wagon tub');
  const ok = basket.hp > 0;
  const cloth = ok ? c.v.paint : darkenC(c.v.paint, 0.5);
  const w = c.find(isWheel);
  const alive = !w || w.hp > 0;
  // four fat little wheels on stub axles
  for (const [wx, s] of [[x + 0.3, -1], [x + 0.3, 1], [x - 0.3, -1], [x - 0.3, 1]] as const) {
    if (alive || s < 0) c.cyl(0x303032, [wx, 0.09, z + s * 0.25], [wx, 0.09, z + s * 0.31], 0.09, 0.09, 10, c.F.tread, c.F.rim);
    c.tube(STEEL, [wx, 0.09, z - 0.02 * s], [wx, 0.09, z + s * 0.25], 0.012, 4);
  }
  // scissor frame down each side and across the ends
  const x0 = x - 0.41, x1 = x + 0.41, y0 = 0.2, y1 = ok ? 0.6 : 0.42;
  for (const s of [-1, 1]) {
    const zz = z + s * 0.235;
    c.tube(BLACK, [x0, y0, zz], [x1, y1, zz], 0.011, 4, c.F.dark);
    c.tube(BLACK, [x0, y1, zz], [x1, y0, zz], 0.011, 4, c.F.dark);
    for (const xx of [x0, x1]) c.tube(BLACK, [xx, 0.12, zz], [xx, y1 + 0.02, zz], 0.013, 4, c.F.dark);
  }
  for (const xx of [x0, x1]) {
    c.tube(BLACK, [xx, y0, z - 0.235], [xx, y1, z + 0.235], 0.011, 4, c.F.dark);
    c.tube(BLACK, [xx, y1, z - 0.235], [xx, y0, z + 0.235], 0.011, 4, c.F.dark);
  }
  // the fabric tub hung inside it
  c.tub(cloth, [x0 + 0.02, x1 - 0.02, z - 0.215, z + 0.215], y0 + 0.02, [x0 + 0.01, x1 - 0.01, z - 0.225, z + 0.225], y1, 0.012, c.F.fabric, darkenC(cloth, 0.75));
  // the pull handle, parked upright against the front
  c.pipe(BLACK, [[x1, 0.16, z], [x1 + 0.05, 0.5, z], [x1 + 0.06, 0.88, z]], 0.013, 5, c.F.dark);
  c.pipe(BLACK, [[x1 + 0.06, 0.88, z - 0.07], [x1 + 0.06, 0.96, z - 0.07], [x1 + 0.06, 0.96, z + 0.07], [x1 + 0.06, 0.88, z + 0.07]], 0.014, 5, c.F.dark, true);
}

function wheelbarrow(c: Ctx, x: number, z: number): Pose {
  const tray = c.need((p) => has(p, 'CARGO'), 'barrow tray');
  const w = c.need(isWheel, 'barrow wheel');
  const ok = tray.hp > 0;
  // green or red, as they come: the vehicle's paint decides which
  const red = ((c.v.paint >> 16) & 255) > ((c.v.paint >> 8) & 255);
  const paint = ok ? (red ? 0x9a2c26 : 0x3f6e3a) : RUST;
  const r = 0.19, wx = x + 0.3;
  c.tyre(wx, z, r, 0.09, w.hp > 0, 'rim', 0.55);
  const wy = w.hp > 0 ? r : r * 0.82;
  for (const s of [-1, 1]) {
    // one stave each side from the grip, under the tray, to the axle; a leg and its brace
    c.pipe(ok ? WOOD : WOOD_DARK, [[x - 0.5, 0.6, z + s * 0.29], [x - 0.12, 0.42, z + s * 0.21], [wx, wy, z + s * 0.065]], 0.018, 5);
    c.tube(BLACK, [x - 0.5, 0.6, z + s * 0.29], [x - 0.39, 0.548, z + s * 0.267], 0.024, 6, c.F.dark);
    c.pipe(STEEL, [[x - 0.02, 0.38, z + s * 0.19], [x - 0.17, 0.02, z + s * 0.24], [x - 0.27, 0.02, z + s * 0.24]], 0.013, 4);
    c.tube(STEEL, [x - 0.17, 0.04, z + s * 0.24], [x - 0.28, 0.49, z + s * 0.245], 0.011, 4);
    // the front strut holding the tray's nose off the wheel
    c.tube(STEEL, [wx, wy, z + s * 0.065], [x + 0.36, 0.6, z + s * 0.2], 0.011, 4);
  }
  c.tube(STEEL, [wx, wy, z - 0.075], [wx, wy, z + 0.075], 0.012, 4);
  c.tube(STEEL, [x - 0.17, 0.02, z - 0.24], [x - 0.17, 0.02, z + 0.24], 0.011, 4);
  // the tray: deep at the back, raking out to a lip over the wheel
  c.tub(paint, [x - 0.2, x + 0.22, z - 0.17, z + 0.17], 0.37, [x - 0.33, x + 0.44, z - 0.31, z + 0.31], ok ? 0.65 : 0.6, 0.014, c.F.metal, darkenC(paint, 0.8));
  return { eyeH: 1.6 };
}

// --- seats on wheels ---------------------------------------------------------------------

function wheelchair(c: Ctx, x: number, z: number): Pose {
  const seat = c.need((p) => has(p, 'SEAT'), 'wheelchair seat');
  const w = c.find(isWheel);
  const alive = !w || w.hp > 0;
  const cloth = partTint(seat, 0x2c3a5a);
  const r = 0.3, ax = x - 0.1, wz = 0.29;
  for (const s of [-1, 1]) {
    c.tyre(ax, z + s * wz, r, 0.035, alive, 'spokes', 0.92);
    // push rim just outside the tyre, on standoffs
    if (c.alive((p) => has(p, 'MUSCLE_ARMS'))) c.hoop(CHROME, [ax, alive ? r : r * 0.82, z + s * (wz + 0.04)], [1, 0, 0], [0, 1, 0], r * 0.86, 0.008, 16);
    // side frame: seat rail, back post up into the push handle, front post down to the footrest
    const fz = z + s * 0.22;
    c.pipe(CHROME, [[x - 0.34, 0.92, fz], [x - 0.24, 0.92, fz], [x - 0.2, 0.5, fz], [x + 0.24, 0.5, fz], [x + 0.3, 0.3, fz], [x + 0.38, 0.11, fz]], 0.012, 5, c.F.chrome);
    c.tube(BLACK, [x - 0.36, 0.92, fz], [x - 0.27, 0.92, fz], 0.018, 6, c.F.dark);
    c.pipe(CHROME, [[x - 0.2, 0.3, fz], [x + 0.3, 0.3, fz]], 0.012, 5, c.F.chrome);
    c.tube(CHROME, [x - 0.2, 0.5, fz], [x - 0.2, 0.3, fz], 0.012, 5, c.F.chrome);
    c.tube(CHROME, [ax, r, fz], [ax, r, z + s * wz], 0.014, 4, c.F.chrome);
    // armrest
    c.pipe(CHROME, [[x - 0.22, 0.72, fz], [x + 0.12, 0.72, fz], [x + 0.14, 0.5, fz]], 0.011, 4, c.F.chrome);
    c.box(BLACK, x - 0.18, 0.725, fz - 0.025, x + 0.1, 0.75, fz + 0.025, 0.01, c.F.dark);
    // footplate and the front caster under the frame
    c.box(BLACK, x + 0.34, 0.1, z + s * 0.04 + (s < 0 ? -0.15 : 0), x + 0.46, 0.115, z + s * 0.04 + (s < 0 ? 0 : 0.15), 0.01, c.F.dark);
    c.caster(x + 0.27, fz, 0.3, 0.065, alive || s < 0);
  }
  // the folding cross-brace under the seat
  if (!c.far) for (const s of [-1, 1]) c.tube(CHROME, [x, 0.3, z + s * 0.22], [x, 0.5, z - s * 0.22], 0.01, 4, c.F.chrome);
  // sling seat and back
  c.box(cloth, x - 0.2, 0.495, z - 0.22, x + 0.24, 0.52, z + 0.22, 0.01, c.F.fabric);
  if (seat.hp > 0) c.box(cloth, x - 0.245, 0.56, z - 0.22, x - 0.225, 0.9, z + 0.22, 0.005, c.F.fabric);
  // the little basket slung under the seat
  const bk = c.find((p) => /^basket/.test(p.def.id));
  if (bk && !c.far) wireBasket(c, bk.hp > 0, x + 0.02, z, { xb: [-0.16, 0.16], xt: [-0.18, 0.18], yb: [0.33, 0.33], yt: [0.47, 0.47], wb: [0.14, 0.14], wt: [0.16, 0.16], step: 0.08 });
  const hipY = c.Y(0.6), hy = c.Y(r + r * 0.86 * 0.9);
  return {
    eyeH: 1.26, seat: { x, z },
    ride: {
      kind: 'seat', hip: [x - 0.04, hipY, z], lean: -0.05,
      // hands on the push rims, just ahead of top dead centre
      grips: [[ax + 0.1, hy, z + wz + 0.04], [ax + 0.1, hy, z - wz - 0.04]],
      feet: [[x + 0.38, c.Y(0.2), z + 0.11], [x + 0.38, c.Y(0.2), z - 0.11]],
    },
  };
}

function swivelChair(c: Ctx, x: number, z: number): void {
  const seat = c.need((p) => has(p, 'SEAT'), 'chair seat');
  const w = c.find(isWheel);
  const cloth = partTint(seat, 0x34363a);
  // five-star base, a caster on each toe
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3, tx = x + Math.cos(a) * 0.3, tz = z + Math.sin(a) * 0.3;
    c.tube(BLACK, [x, 0.13, z], [tx, 0.085, tz], 0.02, 4, c.F.dark);
    if (!(w && w.hp <= 0 && i % 2)) c.cyl(0x303032, [tx, 0.035, tz - 0.02], [tx, 0.035, tz + 0.02], 0.035, 0.035, 8, c.F.sidewall, c.F.dark);
  }
  // gas column, seat pan, the back on its spring bar, arms
  c.cyl(CHROME, [x, 0.1, z], [x, 0.42, z], 0.028, 0.028, 8, c.F.chrome, c.F.chrome);
  c.cyl(BLACK, [x, 0.1, z], [x, 0.25, z], 0.04, 0.04, 8, c.F.dark);
  c.box(BLACK, x - 0.16, 0.42, z - 0.16, x + 0.16, 0.44, z + 0.16, 0.03, c.F.dark);
  c.box(cloth, x - 0.22, 0.44, z - 0.24, x + 0.24, 0.52, z + 0.24, 0.06, c.F.fabric);
  if (seat.hp > 0) {
    c.pipe(BLACK, [[x - 0.12, 0.43, z], [x - 0.27, 0.45, z], [x - 0.29, 0.75, z]], 0.02, 4, c.F.dark);
    // a padded back with its top corners rounded off, not a square board
    c.hull(cloth, [[x - 0.3, 0.6, 1.02, z, 0.22], [x - 0.24, 0.6, 1.02, z, 0.22]], c.F.fabric);
    for (const s of [-1, 1]) {
      c.pipe(BLACK, [[x - 0.05, 0.44, z + s * 0.24], [x - 0.05, 0.66, z + s * 0.27], [x + 0.12, 0.66, z + s * 0.27]], 0.014, 4, c.F.dark);
      c.box(BLACK, x - 0.12, 0.665, z + s * 0.27 - 0.03, x + 0.14, 0.69, z + s * 0.27 + 0.03, 0.012, c.F.dark);
    }
  }
}

function hospitalBed(c: Ctx): void {
  const beds = c.v.parts.filter((p) => has(p, 'BED'));
  const ok = c.alive((p) => has(p, 'BED'));
  const z = c.zc, x0 = c.xr + 0.04, x1 = c.xf - 0.04, hw = 0.43;
  const len = x1 - x0;
  const enamel = ENAMEL, sheetC = ok ? LINEN : 0x8a8478;
  // frame on four legs, a caster under each; BN puts one wheel part under each cell
  c.box(enamel, x0 + 0.03, 0.42, z - hw, x1 - 0.03, 0.48, z + hw, 0.03);
  const legs: [number, number][] = [[x1 - 0.12, z - hw + 0.06], [x1 - 0.12, z + hw - 0.06], [x0 + 0.12, z - hw + 0.06], [x0 + 0.12, z + hw - 0.06]];
  legs.forEach(([lx, lz]) => {
    const w = c.v.wheels.filter(isWheel).sort((a, b) => Math.abs(a.mx - lx) - Math.abs(b.mx - lx))[0];
    c.caster(lx, lz, 0.42, 0.075, !w || w.hp > 0);
  });
  if (!c.far) c.pipe(STEEL, [[x0 + 0.12, 0.2, z - hw + 0.06], [x1 - 0.12, 0.2, z - hw + 0.06], [x1 - 0.12, 0.2, z + hw - 0.06], [x0 + 0.12, 0.2, z + hw - 0.06]], 0.012, 4, c.F.metal, true);
  // mattress: the head third raised (the head is at the back, where whoever pushes it stands)
  const brk = x0 + Math.min(0.75, len * 0.4), rise = ok ? 0.24 : 0.02;
  c.ext(sheetC, [[brk, 0.48], [x1 - 0.06, 0.48], [x1 - 0.06, 0.6], [brk, 0.6]], z - hw + 0.03, z + hw - 0.03);
  c.ext(sheetC, [[x0 + 0.07, 0.48 + rise], [brk, 0.48], [brk, 0.6], [x0 + 0.07, 0.6 + rise]], z - hw + 0.03, z + hw - 0.03);
  if (ok) {
    c.box(0xdcdcd6, x0 + 0.14, 0.6 + rise * 0.55, z - 0.26, x0 + 0.5, 0.66 + rise * 0.55, z + 0.26, 0.08, c.F.light);
    // a blanket over the foot half, in the bed's BN colour
    c.box(partTint(beds[0], 0x6a8aa8), x0 + len * 0.5, 0.6, z - hw + 0.02, x1 - 0.1, 0.615, z + hw - 0.02, 0.02, c.F.fabric);
  }
  // head and foot boards, drop rails beside the chest
  c.box(enamel, x0, 0.36, z - hw, x0 + 0.04, 1.05, z + hw, 0.015);
  c.box(enamel, x1 - 0.04, 0.36, z - hw, x1, 0.86, z + hw, 0.015);
  for (const s of [-1, 1]) {
    const rz = z + s * (hw + 0.02), ra = x0 + 0.3, rb = Math.min(x1 - 0.3, x0 + 1.1);
    c.pipe(CHROME, [[ra, 0.5, rz], [ra, 0.86, rz], [rb, 0.86, rz], [rb, 0.5, rz]], 0.013, 5, c.F.chrome);
    if (!c.far) for (const t of [0.33, 0.66]) c.tube(CHROME, [ra + (rb - ra) * t, 0.5, rz], [ra + (rb - ra) * t, 0.86, rz], 0.009, 4, c.F.chrome);
    c.tube(CHROME, [ra, 0.68, rz], [rb, 0.68, rz], 0.009, 4, c.F.chrome);
  }
  // drip stand at the head
  if (ok && !c.far) {
    const px = x0 + 0.04, pz = z + hw - 0.05;
    c.tube(CHROME, [px, 1.0, pz], [px, 1.9, pz], 0.011, 5, c.F.chrome);
    c.tube(CHROME, [px, 1.9, pz - 0.12], [px, 1.9, pz + 0.02], 0.008, 4, c.F.chrome);
    c.box(0xc8d8e0, px - 0.012, 1.62, pz - 0.15, px + 0.012, 1.86, pz - 0.05, 0.005, c.F.light);
  }
}

// --- work carts --------------------------------------------------------------------------

function vendorCart(c: Ctx): void {
  const z = c.zc, x0 = c.xr + 0.07, x1 = c.xf - 0.06, hw = 0.32;
  const cells = [...c.cells].sort((a, b) => a[0] - b[0]);
  const units = cells.map(([mx, my]) => ({ mx, p: c.v.partsAt(mx, my).find(appliance) }));
  const ices = units.every((u) => !u.p || has(u.p, 'FREEZER'));
  const body = ices ? WHITE : 0xa8acb0, band = ices ? 0x3f78b0 : 0xb03a2c;
  c.box(body, x0, 0.36, z - hw, x1, 0.9, z + hw, 0.04, ices ? c.F.light : c.F.chrome);
  c.box(band, x0 - 0.004, 0.72, z - hw - 0.004, x1 + 0.004, 0.82, z + hw + 0.004, 0.04);
  c.box(0x3a3c40, x0 + 0.05, 0.3, z - hw + 0.05, x1 - 0.05, 0.36, z + hw - 0.05, 0.02, c.F.dark);
  // a pair of wheels under each cell's wheel part; a lone axle gets a prop leg under the nose
  const ws = c.v.wheels.filter(isWheel);
  for (const w of ws) {
    const wx = Math.max(x0 + 0.2, Math.min(x1 - 0.2, w.mx + (ws.length === 1 ? -0.12 : 0)));
    for (const s of [-1, 1]) c.tyre(wx, z + s * (hw + 0.07), 0.17, 0.05, w.hp > 0, 'spokes', 0.85);
    c.tube(STEEL, [wx, 0.17, z - hw - 0.07], [wx, 0.17, z + hw + 0.07], 0.012, 4);
    for (const s of [-1, 1]) c.tube(STEEL, [wx, 0.17, z + s * (hw - 0.06)], [wx, 0.32, z + s * (hw - 0.06)], 0.014, 4);
  }
  if (ws.length === 1) for (const s of [-1, 1]) c.tube(STEEL, [x1 - 0.1, 0.32, z + s * (hw - 0.08)], [x1 - 0.08, 0, z + s * (hw - 0.08)], 0.014, 4);
  for (const { mx, p } of units) {
    if (!p) continue;
    const ok = p.hp > 0;
    const xa = Math.max(x0 + 0.03, mx - 0.4), xb = Math.min(x1 - 0.03, mx + 0.4);
    if (has(p, 'FREEZER')) {
      // sliding lids either side of the umbrella pole
      for (const [a, b] of [[xa, mx - 0.06], [mx + 0.06, xb]] as const) {
        c.box(ok ? 0x54585e : 0x2e2e30, a, 0.9, z - 0.26, b, 0.925, z + 0.26, 0.02, c.F.dark);
        if (ok && !c.far) c.box(CHROME, (a + b) / 2 - 0.06, 0.925, z - 0.02, (a + b) / 2 + 0.06, 0.945, z + 0.02, 0.008, c.F.chrome);
      }
    } else if (has(p, 'FRIDGE')) {
      // a door in each side, a worktop with sauce bottles
      for (const s of [-1, 1]) {
        c.box(partTint(p, 0x8fa6b8), xa + 0.04, 0.42, z + s * hw - 0.008, xb - 0.04, 0.7, z + s * hw + 0.008, 0.004);
        if (!c.far) c.tube(CHROME, [xa + 0.1, 0.62, z + s * (hw + 0.02)], [xb - 0.1, 0.62, z + s * (hw + 0.02)], 0.008, 4, c.F.chrome);
      }
      c.box(0x8e9296, xa, 0.9, z - 0.27, xb, 0.915, z + 0.27, 0.01, c.F.chrome);
      if (ok && !c.far) for (const [dx, col] of [[0.18, 0xb03a2c], [0.27, 0xc8a82c]] as const) {
        c.cyl(col, [mx + dx, 0.915, z - 0.18], [mx + dx, 1.03, z - 0.18], 0.025, 0.025, 6);
        c.cyl(col, [mx + dx, 1.03, z - 0.18], [mx + dx, 1.07, z - 0.18], 0.012, 0.006, 5);
      }
    } else {
      // the kitchen: a griddle, two lidded wells, a tap over a little sink
      c.box(ok ? 0x1e1e20 : 0x141414, xa, 0.9, z - 0.27, mx + 0.02, 0.92, z + 0.27, 0.01, c.F.dark);
      for (const s of [-1, 1]) {
        c.box(CHROME, mx + 0.06, 0.9, z + s * 0.14 - 0.11, mx + 0.26, 0.93, z + s * 0.14 + 0.11, 0.02, c.F.chrome);
        if (ok && !c.far) c.cyl(BLACK, [mx + 0.16, 0.93, z + s * 0.14], [mx + 0.16, 0.96, z + s * 0.14], 0.015, 0.015, 5, c.F.dark);
      }
      c.box(0x2a2c30, mx + 0.29, 0.9, z - 0.12, xb, 0.91, z + 0.12, 0.01, c.F.dark);
      if (ok) c.pipe(CHROME, [[xb - 0.03, 0.9, z + 0.18], [xb - 0.03, 1.08, z + 0.18], [xb - 0.05, 1.1, z + 0.08], [xb - 0.05, 1.05, z + 0.05]], 0.011, 5, c.F.chrome);
    }
  }
  // push bar
  c.pipe(STEEL, [[x0 + 0.02, 0.84, z - 0.28], [c.xr + 0.015, 0.98, z - 0.28], [c.xr + 0.015, 0.98, z + 0.28], [x0 + 0.02, 0.84, z + 0.28]], 0.014, 5, c.F.chrome);
  // the umbrella: ribs always, the canopy unless burnt off
  const px = units.length === 1 ? units[0].mx : c.xc, top = 2.12, rim = 1.9, R = 0.47;
  c.tube(STEEL, [px, 0.9, z], [px, top + 0.04, z], 0.014, 5, c.F.chrome);
  const N = 8;
  const at = (i: number): V3 => [px + Math.cos((i / N) * Math.PI * 2 + Math.PI / N) * R, rim, z + Math.sin((i / N) * Math.PI * 2 + Math.PI / N) * R];
  for (let i = 0; i < N; i++) {
    if (!c.far) c.tube(STEEL, [px, top, z], at(i), 0.006, 3);
    if (c.wrecked) continue;
    const a = at(i), b = at(i + 1), col = i % 2 ? WHITE : band;
    triSheet(c.rg(col), c.P([px, top, z]), c.P(a), c.P(b), c.skin(col));
    c.sheet(col, a, b, [b[0], rim - 0.07, b[2]], [a[0], rim - 0.07, a[2]], undefined, true);
  }
}

function waterCart(c: Ctx, x: number, z: number): void {
  const tank = c.need((p) => has(p, 'FLUIDTANK'), 'water tank');
  const ok = tank.hp > 0;
  const blue = ok ? 0x4a7aa8 : 0x3a4650;
  // tube chassis on casters, two cradles, the push handle
  c.pipe(STEEL, [[x - 0.38, 0.17, z - 0.24], [x + 0.4, 0.17, z - 0.24], [x + 0.4, 0.17, z + 0.24], [x - 0.38, 0.17, z + 0.24]], 0.016, 5, c.F.metal, true);
  casters(c, [[x + 0.34, z - 0.24], [x + 0.34, z + 0.24], [x - 0.3, z - 0.24], [x - 0.3, z + 0.24]], 0.17, 0.06, c.find(isWheel));
  for (const cx of [x - 0.2, x + 0.22]) c.box(STEEL, cx - 0.025, 0.17, z - 0.24, cx + 0.025, 0.3, z + 0.24, 0.008);
  c.pipe(STEEL, [[x - 0.38, 0.17, z - 0.24], [x - 0.47, 0.96, z - 0.24], [x - 0.47, 0.96, z + 0.24], [x - 0.38, 0.17, z + 0.24]], 0.015, 5, c.F.metal);
  // the drum on its side: domed ends, steel straps, a bung, a brass tap at the front
  const ty = 0.52, r = 0.25;
  c.cyl(blue, [x - 0.3, ty, z], [x + 0.32, ty, z], r, r, 14, c.F.metal, c.F.metal);
  c.cyl(blue, [x - 0.35, ty, z], [x - 0.3, ty, z], r * 0.7, r, 14, c.F.metal, c.F.metal);
  c.cyl(blue, [x + 0.32, ty, z], [x + 0.37, ty, z], r, r * 0.7, 14, c.F.metal, c.F.metal);
  if (!c.far) for (const sx of [x - 0.2, x + 0.22]) c.cyl(STEEL, [sx - 0.015, ty, z], [sx + 0.015, ty, z], r + 0.006, r + 0.006, 14);
  if (ok) c.cyl(BLACK, [x, ty + r - 0.01, z], [x, ty + r + 0.035, z], 0.045, 0.045, 8, c.F.dark);
  const tap = c.find((p) => has(p, 'FAUCET'));
  if (tap && tap.hp > 0) {
    c.pipe(BRASS, [[x + 0.36, ty - 0.17, z], [x + 0.44, ty - 0.17, z], [x + 0.45, ty - 0.23, z]], 0.014, 5, c.F.chrome);
    c.tube(0xa83a34, [x + 0.42, ty - 0.15, z - 0.03], [x + 0.42, ty - 0.15, z + 0.03], 0.008, 4);
  }
  // a small wire basket hooked on the handle for the cups
  const bk = c.find((p) => /^basket/.test(p.def.id));
  if (bk && !c.far) wireBasket(c, bk.hp > 0, x - 0.4, z, { xb: [-0.05, 0.08], xt: [-0.06, 0.09], yb: [0.8, 0.8], yt: [0.93, 0.93], wb: [0.18, 0.18], wt: [0.2, 0.2], step: 0.07 });
}

function weldingCart(c: Ctx, x: number, z: number): void {
  const rig = c.need((p) => /^welding_rig/.test(p.def.id), 'welding rig');
  const ok = rig.hp > 0;
  const red = ok ? 0xa8342c : darkenC(0xa8342c, 0.5);
  c.box(0x3a3c40, x - 0.4, 0.15, z - 0.26, x + 0.42, 0.19, z + 0.26, 0.02, c.F.dark);
  casters(c, [[x + 0.36, z - 0.21], [x + 0.36, z + 0.21], [x - 0.3, z - 0.21], [x - 0.3, z + 0.21]], 0.15, 0.06, c.find(isWheel));
  // the power source: a boxy welder with a dial face and louvres, its battery on top
  c.box(red, x - 0.02, 0.19, z - 0.21, x + 0.4, 0.62, z + 0.21, 0.025);
  c.box(0x1c1c1e, x + 0.4, 0.3, z - 0.16, x + 0.408, 0.56, z + 0.16, 0.003, c.F.dark);
  for (const s of [-1, 1]) c.box(darkenC(red, 0.6), x + 0.05, 0.3, z + s * 0.21 - 0.005, x + 0.32, 0.5, z + s * 0.21 + 0.005, 0.002, c.F.fins);
  if (ok && !c.far) for (const dz of [-0.08, 0.06]) c.cyl(0xb8b8b0, [x + 0.408, 0.45, z + dz], [x + 0.43, 0.45, z + dz], 0.03, 0.03, 8, c.F.metal, c.F.chrome);
  const bat = c.find((p) => has(p, 'BATTERY'));
  if (bat) {
    c.box(bat.hp > 0 ? 0x2c2e32 : 0x1a1a1a, x + 0.04, 0.62, z - 0.15, x + 0.34, 0.78, z + 0.15, 0.015, c.F.dark);
    if (!c.far) for (const dz of [-0.08, 0.08]) c.cyl(0xc8a82c, [x + 0.19, 0.78, z + dz], [x + 0.19, 0.81, z + dz], 0.018, 0.018, 6);
  }
  // shielding gas: a tall bottle chained into the back frame, regulator on top
  const bx = x - 0.24, bz = z - 0.08;
  c.cyl(ok ? 0x5a6a5e : 0x3a3e3a, [bx, 0.19, bz], [bx, 1.02, bz], 0.095, 0.095, 12);
  c.cyl(ok ? 0x5a6a5e : 0x3a3e3a, [bx, 1.02, bz], [bx, 1.1, bz], 0.095, 0.04, 12);
  c.cyl(BRASS, [bx, 1.1, bz], [bx, 1.17, bz], 0.03, 0.03, 6, c.F.chrome, c.F.chrome);
  if (ok && !c.far) {
    c.tube(BRASS, [bx, 1.14, bz], [bx + 0.1, 1.14, bz], 0.014, 5, c.F.chrome);
    for (const dx of [0.06, 0.12]) c.cyl(0xd8d8d0, [bx + dx, 1.17, bz - 0.01], [bx + dx, 1.17, bz + 0.02], 0.028, 0.028, 8, c.F.metal, c.F.light);
  }
  c.pipe(STEEL, [[x - 0.39, 0.19, z - 0.24], [x - 0.47, 1.0, z - 0.24], [x - 0.47, 1.0, z + 0.24], [x - 0.39, 0.19, z + 0.24]], 0.015, 5);
  c.tube(STEEL, [x - 0.44, 0.7, z - 0.24], [x - 0.44, 0.7, z + 0.24], 0.012, 4);
  if (!c.far) c.pipe(STEEL, [[x - 0.44, 0.7, bz - 0.11], [bx + 0.1, 0.7, bz - 0.1], [bx + 0.1, 0.7, bz + 0.1], [x - 0.44, 0.7, bz + 0.11]], 0.005, 3);
  // the leads, coiled on a hook beside the bottle, and the torch
  if (ok) {
    c.hoop(0x1a1a1c, [x - 0.3, 0.66, z + 0.2], [1, 0, 0], [0, 1, 0], 0.12, 0.016, 10);
    c.hoop(0x1a1a1c, [x - 0.3, 0.65, z + 0.225], [1, 0, 0], [0, 1, 0], 0.105, 0.014, 10);
    if (!c.far) c.pipe(0xb86a2c, [[x - 0.3, 0.54, z + 0.21], [x - 0.2, 0.4, z + 0.22], [x - 0.14, 0.42, z + 0.22]], 0.012, 4);
  }
}

function generator(c: Ctx): void {
  const z = c.zc, x0 = c.xr + 0.1, x1 = c.xf - 0.1, hw = 0.33, y0 = 0.24, y1 = 0.92;
  const eng = c.need((p) => has(p, 'ENGINE'), 'generator engine');
  const head = c.need((p) => /^generator/.test(p.def.id), 'generator head');
  const cage = 0xc8a022;
  // skid plate and the tube cage everything hangs in
  c.box(0x2e3034, x0, y0 - 0.03, z - hw, x1, y0, z + hw, 0.03, c.F.dark);
  for (const y of [y0, y1]) c.pipe(cage, [[x0, y, z - hw], [x1, y, z - hw], [x1, y, z + hw], [x0, y, z + hw]], 0.022, 6, c.F.metal, true);
  for (const xx of [x0, c.xc, x1]) for (const s of [-1, 1]) c.tube(cage, [xx, y0, z + s * hw], [xx, y1, z + s * hw], 0.022, 6);
  // carrying handles out the back
  for (const s of [-1, 1]) {
    c.tube(cage, [x0, y1, z + s * hw], [c.xr + 0.03, y1, z + s * hw], 0.018, 5);
    c.tube(BLACK, [x0 - 0.02, y1, z + s * hw], [c.xr + 0.02, y1, z + s * hw], 0.024, 6, c.F.dark);
  }
  // engine: finned twin under an air box, a muffler across the end
  const ex = Math.max(x0 + 0.42, Math.min(x1 - 0.5, eng.mx)), eok = eng.hp > 0;
  c.box(eok ? 0x6a6e74 : 0x2e2e30, ex - 0.3, y0, z - 0.2, ex + 0.08, 0.6, z + 0.2, 0.05, c.F.fins);
  c.box(BLACK, ex - 0.26, 0.6, z - 0.16, ex + 0.02, 0.7, z + 0.16, 0.03, c.F.dark);
  c.cyl(0x54565a, [ex - 0.36, 0.45, z - 0.18], [ex - 0.36, 0.45, z + 0.18], 0.06, 0.06, 8);
  if (!c.far) c.tube(0x54565a, [ex - 0.36, 0.45, z + 0.18], [ex - 0.36, 0.45, z + 0.3], 0.02, 5);
  // generator head: a drum on the engine's shaft
  const hok = head.hp > 0;
  c.cyl(partTint(head, 0xb89a2a), [ex + 0.08, 0.44, z], [ex + 0.42, 0.44, z], 0.17, 0.17, 12);
  c.cyl(hok ? 0x2e3034 : 0x1a1a1a, [ex + 0.42, 0.44, z], [ex + 0.5, 0.44, z], 0.17, 0.12, 12, c.F.fins);
  // fuel tank across the top
  const tank = c.find((p) => has(p, 'FLUIDTANK'));
  if (tank) {
    c.box(tank.hp > 0 ? 0x26282c : 0x161616, x0 + 0.06, 0.74, z - 0.27, c.xc + 0.25, 0.9, z + 0.27, 0.06, c.F.metal);
    if (tank.hp > 0) c.cyl(0xa8342c, [x0 + 0.3, 0.9, z], [x0 + 0.3, 0.94, z], 0.05, 0.05, 8);
  }
  // the outlet panel at the front end, with a storage box behind it
  const board = c.find((p) => has(p, 'FULL_BOARD') || has(p, 'CTRL_ELECTRONIC'));
  if (board) {
    c.box(partTint(c.find((p) => has(p, 'FULL_BOARD')), 0xb8b8b0), x1 - 0.36, y0, z - 0.27, x1 - 0.04, 0.7, z + 0.27, 0.03);
    c.box(0x1c1c1e, x1 - 0.04, 0.34, z - 0.22, x1 - 0.03, 0.64, z + 0.22, 0.003, c.F.dark);
    if (!c.far && !c.wrecked) for (const dz of [-0.13, 0, 0.13]) c.box(0xc8c8c0, x1 - 0.03, 0.42, z + dz - 0.035, x1 - 0.022, 0.5, z + dz + 0.035, 0.002, c.F.light);
  }
  const bat = c.find((p) => has(p, 'BATTERY') && p !== head);
  if (bat && !c.far) c.box(0x1e2024, x0 + 0.02, y0, z + 0.06, x0 + 0.2, 0.42, z + 0.26, 0.015, c.F.dark);
  for (const w of c.v.wheels.filter(isWheel)) {
    const wx = Math.max(x0 + 0.2, Math.min(x1 - 0.2, w.mx));
    for (const s of [-1, 1]) c.tyre(wx, z + s * (hw + 0.08), 0.15, 0.07, w.hp > 0);
    c.tube(STEEL, [wx, 0.15, z - hw - 0.08], [wx, 0.15, z + hw + 0.08], 0.014, 4);
  }
}

function lightTower(c: Ctx, x: number, z: number): void {
  const lamp = c.need((p) => has(p, 'CIRCLE_LIGHT'), 'floodlight');
  const ok = lamp.hp > 0 && !c.wrecked;
  const yellow = 0xc8a022;
  // ballast box (the battery) on outriggers, a caster on each toe
  c.box(yellow, x - 0.26, 0.2, z - 0.2, x + 0.26, 0.52, z + 0.2, 0.03);
  c.box(0x2e3034, x - 0.24, 0.52, z - 0.18, x + 0.24, 0.55, z + 0.18, 0.02, c.F.dark);
  const w = c.find(isWheel);
  const toes: [number, number][] = [[x + 0.4, z - 0.4], [x + 0.4, z + 0.4], [x - 0.4, z - 0.4], [x - 0.4, z + 0.4]];
  toes.forEach(([tx, tz], i) => {
    c.tube(yellow, [x + Math.sign(tx - x) * 0.22, 0.24, z + Math.sign(tz - z) * 0.16], [tx, 0.16, tz], 0.018, 5);
    c.caster(tx, tz, 0.17, 0.05, !(w && w.hp <= 0 && (i === 1 || i === 2)));
  });
  if (c.find((p) => has(p, 'CTRL_ELECTRONIC'))) {
    c.box(0x2e3034, x - 0.1, 0.3, z + 0.2, x + 0.1, 0.46, z + 0.235, 0.008, c.F.dark);
    if (!c.far) c.box(0xa8342c, x - 0.02, 0.36, z + 0.235, x + 0.02, 0.4, z + 0.245, 0.004);
  }
  // push bar
  c.pipe(STEEL, [[x - 0.26, 0.4, z - 0.17], [x - 0.42, 0.88, z - 0.17], [x - 0.42, 0.88, z + 0.17], [x - 0.26, 0.4, z + 0.17]], 0.013, 5);
  // telescoping mast; a dead lamp's upper stage has dropped
  const top = ok ? 2.35 : 1.45;
  c.cyl(STEEL, [x, 0.55, z], [x, 1.4, z], 0.04, 0.04, 8, c.F.metal, c.F.metal);
  c.cyl(0x2e3034, [x, 1.36, z], [x, 1.42, z], 0.05, 0.05, 8);
  c.cyl(CHROME, [x, 1.4, z], [x, top, z], 0.028, 0.028, 8, c.F.chrome, c.F.chrome);
  if (!ok) return;
  // four heads on a crossbar, two each way: BN's floodlight is a circle of light
  c.tube(STEEL, [x, top, z - 0.32], [x, top, z + 0.32], 0.018, 5);
  for (const s of [-1, 1]) for (const dir of [-1, 1] as const) {
    const hz = z + s * 0.2, hx = x + dir * 0.03;
    c.box(0x2e3034, Math.min(hx, hx + dir * 0.07), top - 0.2, hz - 0.11, Math.max(hx, hx + dir * 0.07), top - 0.03, hz + 0.11, 0.01, c.F.fins, c.F.dark);
    lampBox(c.lamps, hx + dir * 0.075, c.Y(top - 0.115), hz, 0.095, 0.07, dir);
  }
}

// --- ridden ------------------------------------------------------------------------------

function unicycle(c: Ctx, x: number, z: number): Pose {
  const w = c.need(isWheel, 'unicycle wheel');
  const seat = c.need((p) => has(p, 'SEAT'), 'saddle');
  const r = Math.max(0.3, Math.min(0.36, dia(w) / 200));
  const alive = w.hp > 0, wy = alive ? r : r * 0.82;
  c.tyre(x, z, r, 0.05, alive, 'spokes', 0.9);
  // fork, crown, seat post, a banana saddle with bumpers
  const crown = r * 2 + 0.06, top = 0.96;
  for (const s of [-1, 1]) c.pipe(CHROME, [[x, wy, z + s * 0.055], [x, crown - 0.04, z + s * 0.055], [x, crown, z]], 0.014, 5, c.F.chrome);
  c.tube(CHROME, [x, crown, z], [x, top, z], 0.014, 5, c.F.chrome);
  const leather = partTint(seat, 0x2a2a2c);
  c.ext(leather, [[x - 0.14, top + 0.04], [x - 0.08, top], [x + 0.08, top], [x + 0.14, top + 0.04], [x + 0.13, top + 0.075], [x - 0.13, top + 0.075]], z - 0.06, z + 0.06, c.F.leather);
  // cranks at quarter past nine, a pedal on each
  const peds = c.find((p) => has(p, 'MUSCLE_LEGS'));
  const cr = 0.14, pz = 0.11;
  if (peds && peds.hp > 0) for (const s of [-1, 1]) {
    c.pipe(STEEL, [[x, wy, z + s * 0.06], [x + s * cr, wy, z + s * 0.07], [x + s * cr, wy, z + s * pz]], 0.011, 4);
    c.box(BLACK, x + s * cr - 0.045, wy - 0.012, z + s * pz - 0.04 + s * 0.03, x + s * cr + 0.045, wy + 0.012, z + s * pz + 0.04 + s * 0.03, 0.008, c.F.dark);
  }
  const hip = c.Y(top + 0.15);
  return {
    eyeH: top + 0.83, seat: { x, z },
    ride: {
      kind: 'seat', hip: [x - 0.02, hip, z], lean: 0.08,
      // arms out for balance: there is nothing to hold
      grips: [[x + 0.12, hip + 0.12, z + 0.5], [x + 0.12, hip + 0.12, z - 0.5]],
      feet: [[x + cr - 0.06, c.Y(wy + 0.085), z + pz + 0.03], [x - cr - 0.06, c.Y(wy + 0.085), z - pz - 0.03]],
    },
  };
}

function skateboard(c: Ctx, x: number, z: number): Pose {
  const w = c.find(isWheel);
  const alive = !w || w.hp > 0;
  const deck = c.find((p) => p.def.location === 'structure');
  const paint = deck && deck.hp <= 0 ? WOOD_DARK : c.v.paint;
  const y0 = 0.095, th = 0.013, y1 = y0 + th, hw = 0.1, flat = 0.3, kick0 = 0.24;
  // A popsicle deck, 0.8 m by 0.2 m: a stadium in plan (straight rails, semicircular nose and
  // tail), flat between the trucks and kicked up beyond them, slightly dished across, with a
  // rounded rail. Lofted station by station because both the outline and the kick curve.
  const rise = (u: number) => { const d = Math.max(0, Math.abs(u) - kick0) / (flat + hw - kick0); return 0.05 * d * d; };
  type St = { u: number; a: number };
  const half: St[] = [{ u: 0.12, a: 0 }, { u: kick0, a: 0 }, { u: 0.27, a: 0 }];
  const arcN = c.far ? 3 : 8;
  for (let k = 0; k <= arcN; k++) half.push({ u: flat, a: (k / arcN) * Math.PI / 2 });
  const sts: (St & { s: number })[] = [...half.map((h) => ({ ...h, s: -1 })).reverse(), ...half.map((h) => ({ ...h, s: 1 }))];
  const ts = c.far ? [-1, 0, 1] : [-1, -0.6, 0, 0.6, 1];
  const pt = (st: St & { s: number }, r: number, t: number, yoff: number): V3 => {
    const u = st.s * (st.u + r * Math.sin(st.a)), w = r * Math.cos(st.a);
    return [x + u, c.Y(y0 + rise(u) + yoff + 0.005 * t * t), z + t * w];
  };
  const grip = c.g(0x1a1a1c), under = c.g(paint), ply = c.g(deck && deck.hp <= 0 ? WOOD_DARK : 0xc9a66b);
  const uv = [0, 0, 0.3, 0.3];
  for (let i = 0; i + 1 < sts.length; i++) {
    const a = sts[i], b = sts[i + 1];
    for (let k = 0; k + 1 < ts.length; k++) {
      quadOut(grip, [x, c.Y(-10), z], pt(a, hw - 0.004, ts[k], th), pt(a, hw - 0.004, ts[k + 1], th), pt(b, hw - 0.004, ts[k + 1], th), pt(b, hw - 0.004, ts[k], th), c.F.dark, uv);
      quadOut(under, [x, c.Y(10), z], pt(a, hw - 0.004, ts[k], 0), pt(a, hw - 0.004, ts[k + 1], 0), pt(b, hw - 0.004, ts[k + 1], 0), pt(b, hw - 0.004, ts[k], 0), c.skin(paint), uv);
    }
    // the rail: the plies showing between the grip tape and the painted underside
    for (const t of [-1, 1]) {
      const ma = pt(a, hw, t, th / 2), mb = pt(b, hw, t, th / 2);
      const ref: V3 = [(ma[0] + mb[0]) / 2 - (pt(a, hw, t, 0)[0] - pt(a, 0, t, 0)[0] + pt(b, hw, t, 0)[0] - pt(b, 0, t, 0)[0]) / 2, (ma[1] + mb[1]) / 2, z];
      quadOut(ply, ref, pt(a, hw - 0.004, t, th), ma, mb, pt(b, hw - 0.004, t, th), c.F.metal, uv);
      quadOut(ply, ref, ma, pt(a, hw - 0.004, t, 0), pt(b, hw - 0.004, t, 0), mb, c.F.metal, uv);
    }
  }
  for (const s of [-1, 1]) {
    // truck: baseplate, hanger, axle, two urethane wheels tucked under the rails
    const tx = x + s * 0.2;
    c.box(STEEL, tx - 0.035, 0.07, z - 0.03, tx + 0.035, y0 + 0.004, z + 0.03, 0.006);
    c.tube(STEEL, [tx, 0.034, z - 0.092], [tx, 0.034, z + 0.092], 0.009, 4);
    c.ext(STEEL, [[tx - 0.02, 0.07], [tx - 0.008, 0.03], [tx + 0.008, 0.03], [tx + 0.02, 0.07]], z - 0.045, z + 0.045);
    for (const q of [-1, 1]) if (alive || s * q > 0) c.cyl(0xd8c8a0, [tx, 0.034, z + q * 0.055], [tx, 0.034, z + q * 0.095], 0.034, 0.034, c.far ? 6 : 12, c.F.metal, c.F.metal);
  }
  // standing side-on, front foot over the front truck: turned to face the board's right
  const hip = c.Y(y1 + 0.9);
  return {
    eyeH: y1 + 0.9 + 0.68, seat: { x, z },
    ride: {
      kind: 'seat', hip: [x - 0.02, hip, z], lean: 0.12, turn: Math.PI / 2,
      grips: [[x - 0.34, hip + 0.02, z + 0.12], [x + 0.36, hip + 0.02, z + 0.12]],
      feet: [[x - 0.21, c.Y(y1 + 0.09), z], [x + 0.2, c.Y(y1 + 0.09), z]],
    },
  };
}

function racer(c: Ctx): Pose {
  const v = c.v;
  const seat = c.need((p) => has(p, 'SEAT'), 'racing seat');
  const sx = seat.mx, z = seat.my;
  const X = (dx: number) => sx + dx;
  const ws = v.wheels.filter(isWheel);
  const fwx = Math.max(...ws.map((w) => w.mx)), rwx = Math.min(...ws.map((w) => w.mx));
  // A real single-seater is about 5.6 m by 2 m; BN gives it 8 cells with a wheel cell at each
  // end bar one. Drawn between the two (about 6.4 m): the axles pulled in from BN's wheel cells
  // toward a real wheelbase, so the wings stop short of the outer edge of BN's spoiler cells
  // rather than the car being stretched to fill them.
  const fa = fwx - sx - 0.5, ra = rwx - sx + 1.0;
  const paint = v.paint, carbon = 0x1c1c1e;
  const spoilers = v.parts.filter(isSpoiler);
  const front = spoilers.filter((p) => p.mx > fwx), rear = spoilers.filter((p) => p.mx <= rwx && p.def.location !== 'structure');
  const vanes = spoilers.filter((p) => !front.includes(p) && !rear.includes(p));
  const noseX = fa + 1.1;
  // fat slicks, the rears fatter, bare on their uprights
  const rf = 0.33, rr = 0.345, wf = 0.33, wr = 0.4, zf = 0.85, zr = 0.83;
  for (const w of ws) {
    const isF = w.mx === fwx, s = w.my > z ? 1 : -1;
    c.tyre(X(isF ? fa : ra), z + s * (isF ? zf : zr), isF ? rf : rr, isF ? wf : wr, w.hp > 0, 'rim', 0.52);
  }
  // the plank and floor between the wheels
  c.box(carbon, X(ra + 0.45), 0.05, z - 0.66, X(0.7), 0.09, z + 0.66, 0.1, c.F.dark);
  // nose cone and the front of the tub, tapering to a point over the front wing
  c.hull(paint, [[X(noseX), 0.17, 0.23, z, 0.05], [X(fa + 0.6), 0.15, 0.34, z, 0.11], [X(fa), 0.13, 0.47, z, 0.17], [X(1.4), 0.1, 0.56, z, 0.25], [X(0.62), 0.09, 0.62, z, 0.32]]);
  // the tub: a floor and two high sides the driver sits down between
  c.hull(paint, [[X(0.62), 0.09, 0.2, z, 0.32], [X(-0.5), 0.09, 0.2, z, 0.32]]);
  for (const s of [-1, 1]) c.hull(paint, [[X(0.62), 0.2, 0.62, z + s * 0.27, 0.05], [X(-0.5), 0.2, 0.62, z + s * 0.27, 0.05]]);
  // engine cover narrowing to the gearbox, the airbox and roll hoop over it running back into a spine
  c.hull(paint, [[X(-0.5), 0.09, 0.62, z, 0.32], [X(-1.3), 0.1, 0.52, z, 0.24], [X(ra + 0.2), 0.14, 0.4, z, 0.14], [X(ra - 0.4), 0.18, 0.36, z, 0.1]]);
  c.hull(paint, [[X(-0.5), 0.58, 1.08, z, 0.14], [X(-0.85), 0.55, 1.0, z, 0.13], [X(ra + 0.3), 0.38, 0.52, z, 0.04]]);
  c.box(0x0c0c0e, X(-0.5), 0.8, z - 0.09, X(-0.49), 1.02, z + 0.09, 0.03, c.F.dark);
  // sidepods: radiator mouths beside the cockpit, pinched in toward the rear tyres
  for (const s of [-1, 1]) {
    c.hull(paint, [[X(0.35), 0.1, 0.5, z + s * 0.5, 0.18], [X(-0.5), 0.1, 0.48, z + s * 0.48, 0.17], [X(ra + 0.65), 0.1, 0.34, z + s * 0.36, 0.1]]);
    c.box(0x0c0c0e, X(0.35), 0.16, z + s * 0.5 - 0.14, X(0.36), 0.44, z + s * 0.5 + 0.14, 0.03, c.F.dark);
  }
  // wishbones, pushrods and track rods out to the uprights; driveshafts at the back
  for (const s of [-1, 1]) {
    const up = z + s * (zf - wf / 2 - 0.02);
    for (const [y, yi] of [[0.2, 0.15], [0.46, 0.44]] as const) c.pipe(carbon, [[X(fa + 0.32), yi, z + s * 0.14], [X(fa), y, up], [X(fa - 0.35), yi, z + s * 0.19]], 0.014, 4, c.F.dark);
    c.tube(carbon, [X(fa), 0.21, up], [X(fa - 0.05), 0.45, z + s * 0.17], 0.012, 4, c.F.dark);
    if (!c.far) c.tube(carbon, [X(fa + 0.12), 0.4, up], [X(fa + 0.14), 0.38, z + s * 0.15], 0.01, 4, c.F.dark);
    const ur = z + s * (zr - wr / 2 - 0.02);
    for (const [y, yi] of [[0.2, 0.18], [0.48, 0.36]] as const) c.pipe(carbon, [[X(ra + 0.4), yi, z + s * 0.18], [X(ra), y, ur], [X(ra - 0.3), yi, z + s * 0.1]], 0.014, 4, c.F.dark);
    c.tube(STEEL, [X(ra), rr, z + s * 0.1], [X(ra), rr, ur], 0.02, 5);
  }
  // front wing under the nose tip: a main plane and a flap each side between end plates, hung
  // from the nose. BN has a spoiler part per third of it.
  const fx0 = noseX - 0.42, fx1 = noseX + 0.02, span = 0.98;
  for (const s of [-1, 0, 1]) {
    const part = front.find((p) => Math.sign(p.my - z) === s);
    if (front.length && (!part || part.hp <= 0)) continue;
    const z0 = z + (s < 0 ? -span : s > 0 ? 0.33 : -0.33), z1 = z + (s < 0 ? -0.33 : s > 0 ? span : 0.33);
    c.ext(carbon, [[X(fx0), 0.11], [X(fx1), 0.08], [X(fx1), 0.1], [X(fx0), 0.14]], z0, z1, c.F.dark);
    if (s === 0) {
      for (const q of [-1, 1]) c.tube(carbon, [X(noseX - 0.2), 0.12, z + q * 0.07], [X(noseX - 0.25), 0.2, z + q * 0.05], 0.012, 4, c.F.dark);
      continue;
    }
    c.ext(paint, [[X(fx0 - 0.02), 0.25], [X(fx0 + 0.2), 0.15], [X(fx0 + 0.2), 0.17], [X(fx0 - 0.02), 0.28]], s < 0 ? z0 + 0.02 : z0 + 0.1, s < 0 ? z1 - 0.1 : z1 - 0.02);
    const ez = z + s * span;
    c.ext(paint, [[X(fx0 - 0.06), 0.06], [X(fx1), 0.06], [X(fx1), 0.2], [X(fx0 - 0.06), 0.32]], ez - 0.012, ez + 0.012);
  }
  // rear wing high on its end plates over the gearbox, a beam wing under it, the rain light
  const wx0 = ra - 0.75, wx1 = ra - 0.2, wspan = 0.5;
  c.box(carbon, X(ra - 0.52), 0.34, z - 0.02, X(ra - 0.38), 0.84, z + 0.02, 0.005, c.F.dark);
  if (!rear.length || rear.some((p) => p.hp > 0)) {
    for (const s of [-1, 1]) c.ext(paint, [[X(wx0), 0.3], [X(wx1), 0.3], [X(wx1 + 0.04), 1.0], [X(wx0), 1.0]], z + s * wspan - 0.012, z + s * wspan + 0.012);
    c.ext(carbon, [[X(wx0 + 0.06), 0.9], [X(wx1 - 0.02), 0.8], [X(wx1 - 0.01), 0.83], [X(wx0 + 0.06), 0.95]], z - wspan, z + wspan, c.F.dark);
    c.ext(paint, [[X(wx0 + 0.01), 0.99], [X(wx0 + 0.2), 0.93], [X(wx0 + 0.2), 0.95], [X(wx0 + 0.01), 1.0]], z - wspan, z + wspan);
    c.ext(carbon, [[X(wx0 + 0.15), 0.42], [X(wx1 - 0.1), 0.38], [X(wx1 - 0.1), 0.4], [X(wx0 + 0.15), 0.45]], z - wspan, z + wspan, c.F.dark);
  }
  lampBox(c.tails, X(ra - 0.41), c.Y(0.27), z, 0.04, 0.05, -1);
  // the floor's turning vanes ahead of the rear tyres, where BN hangs its side spoilers
  for (const p of vanes) {
    if (p.hp <= 0) continue;
    const s = p.my > z ? 1 : -1;
    c.ext(carbon, [[X(ra + 0.5), 0.09], [X(ra + 0.95), 0.09], [X(ra + 0.95), 0.11], [X(ra + 0.5), 0.2]], z + s * 0.66, z + s * 0.98, c.F.dark);
    c.ext(paint, [[X(ra + 0.48), 0.07], [X(ra + 0.97), 0.07], [X(ra + 0.97), 0.16], [X(ra + 0.48), 0.26]], z + s * 0.98 - 0.01, z + s * 0.98 + 0.01);
  }
  // cockpit: a moulded seat, a small wheel on its column, a wind deflector, mirrors on stalks
  const leather = partTint(seat, 0x2a2a2c);
  c.box(leather, X(-0.44), 0.2, z - 0.21, X(0.05), 0.235, z + 0.21, 0.03, c.F.leather);
  if (seat.hp > 0) c.ext(leather, [[X(-0.48), 0.2], [X(-0.36), 0.2], [X(-0.45), 0.7], [X(-0.5), 0.7]], z - 0.2, z + 0.2, c.F.leather);
  const wx = X(0.28), wy = 0.52;
  if (c.find((p) => has(p, 'CONTROLS'))) steeringWheel(c.g(0x1e1e22), wx, c.Y(wy), z, 0.12, c.F.dark);
  if (!c.wrecked) c.ext(0x2a3238, [[X(0.6), 0.62], [X(0.66), 0.62], [X(0.58), 0.7], [X(0.56), 0.7]], z - 0.2, z + 0.2, c.F.dark);
  if (!c.far) for (const s of [-1, 1]) {
    c.tube(carbon, [X(0.45), 0.6, z + s * 0.3], [X(0.48), 0.7, z + s * 0.42], 0.01, 4, c.F.dark);
    c.box(paint, X(0.45), 0.68, z + s * 0.42 - 0.06, X(0.5), 0.75, z + s * 0.42 + 0.06, 0.015);
  }
  if (!v.driverSeat()) return { eyeH: 0.95 };
  // lying back in the tub, legs out under the cowl, eyes just over its edge
  const hipX = X(-0.2), hip = c.Y(0.34);
  return {
    eyeH: 0.95, seat: { x: hipX, z },
    ride: {
      kind: 'seat', hip: [hipX, hip, z], lean: -0.3,
      grips: rimGrips(wx, c.Y(wy), z, 0.12, 0.45),
      feet: [[X(0.55), c.Y(0.3), z + 0.1], [X(0.55), c.Y(0.3), z - 0.1]],
    },
  };
}

function quad(c: Ctx): Pose {
  const v = c.v;
  const saddle = c.need((p) => has(p, 'SEAT'), 'quad saddle');
  const sx = saddle.mx, sz = saddle.my;
  const X = (dx: number) => sx + dx;
  const engine = c.find((p) => has(p, 'ENGINE') && !isHarness(p));
  const bare = !engine;
  const paint = v.paint, plastic = (k = 1) => (k === 1 ? paint : darkenC(paint, k));
  const r = 0.31, tw = 0.26, wbx = 0.68, wz = 0.5;
  const ws = v.wheels.filter(isWheel);
  // the real thing is 2 m by 1.2 m: BN's corner wheel cells pulled in to that, front ones at the front
  const corner = (front: boolean, right: boolean): VehiclePart | undefined =>
    ws.find((w) => (w.mx > sx) === front && (w.my > sz) === right) ?? ws.find((w) => (w.my > sz) === right);
  for (const front of [true, false]) for (const s of [-1, 1]) {
    const w = corner(front, s > 0), ok = !w || w.hp > 0;
    c.tyre(X(front ? wbx : -wbx), sz + s * wz, r, tw, ok, 'rim', 0.5);
  }
  // frame: a cradle of tube, swingarm to the rear axle, wishbones and shocks to the front hubs
  for (const s of [-1, 1]) {
    const fz = sz + s * 0.15;
    c.pipe(IRON, [[X(-0.72), 0.7, fz], [X(-0.2), 0.3, fz], [X(0.6), 0.3, fz], [X(0.74), 0.5, fz], [X(0.5), 0.68, fz], [X(-0.72), 0.7, fz]], 0.024, 5, c.F.dark);
    c.tube(IRON, [X(-0.2), 0.3, fz], [X(-0.12), 0.7, fz], 0.02, 5, c.F.dark);
    c.tube(IRON, [X(0.28), 0.3, fz], [X(0.34), 0.69, fz], 0.02, 5, c.F.dark);
    c.tube(IRON, [X(-0.18), 0.34, fz], [X(-wbx), r, sz + s * 0.22], 0.024, 5, c.F.dark);
    c.pipe(IRON, [[X(0.5), 0.3, fz], [X(wbx), r - 0.08, sz + s * (wz - tw / 2 - 0.02)], [X(0.76), 0.34, fz]], 0.018, 4, c.F.dark);
    c.pipe(IRON, [[X(0.54), 0.5, fz], [X(wbx), r + 0.08, sz + s * (wz - tw / 2 - 0.02)], [X(0.74), 0.5, fz]], 0.016, 4, c.F.dark);
    c.tube(CHROME, [X(0.62), 0.66, fz], [X(wbx), r, sz + s * (wz - tw / 2 - 0.06)], 0.022, 6, c.F.chrome);
  }
  c.tube(STEEL, [X(-wbx), r, sz - wz], [X(-wbx), r, sz + wz], 0.03, 6);
  c.tube(CHROME, [X(-0.56), r + 0.04, sz], [X(-0.36), 0.68, sz], 0.028, 6, c.F.chrome);
  for (const xx of [-0.7, 0.5]) c.tube(IRON, [X(xx), 0.69, sz - 0.15], [X(xx), 0.69, sz + 0.15], 0.02, 5, c.F.dark);
  // straddle seat
  const sok = saddle.hp > 0;
  c.ext(sok ? 0x1e1e20 : 0x3a3632, [[X(-0.72), 0.72], [X(-0.02), 0.74], [X(0), 0.86], [X(-0.36), 0.895], [X(-0.72), 0.93]], sz - 0.16, sz + 0.16, c.F.leather);
  if (engine) c.box(engine.hp > 0 ? 0x6a6e74 : 0x2a2a2c, X(-0.12), 0.3, sz - 0.14, X(0.3), 0.64, sz + 0.14, 0.04, c.F.fins);
  const steer = c.find((p) => has(p, 'CONTROLS') && !has(p, 'SEAT'));
  const barX = X(0.26), barY = 1.1;
  if (steer || bare) c.tube(IRON, [X(0.58), 0.4, sz], [X(0.3), bare ? 0.98 : 1.06, sz], 0.02, 5, c.F.dark);
  if (!bare) {
    // plastics: nose, tank cover, tail, a fender arched over each tyre, footwells between them
    c.ext(plastic(), [[X(0.3), 0.64], [X(0.98), 0.64], [X(1.0), 0.76], [X(0.72), 0.86], [X(0.4), 0.95], [X(0.3), 0.9]], sz - 0.25, sz + 0.25);
    c.ext(plastic(0.85), [[X(-0.04), 0.64], [X(0.32), 0.64], [X(0.34), 0.94], [X(0.2), 0.97], [X(-0.04), 0.86]], sz - 0.18, sz + 0.18);
    c.ext(plastic(), [[X(-1.0), 0.68], [X(-0.6), 0.64], [X(-0.6), 0.8], [X(-1.0), 0.82]], sz - 0.25, sz + 0.25);
    for (const s of [-1, 1]) {
      const z0 = sz + s * 0.25, z1 = sz + s * (wz + tw / 2 + 0.02);
      c.arc(plastic(), X(wbx), r, r + 0.09, 0.35, Math.PI - 0.25, Math.min(z0, z1), Math.max(z0, z1), 8);
      c.arc(plastic(), X(-wbx), r, r + 0.09, 0.25, Math.PI - 0.35, Math.min(z0, z1), Math.max(z0, z1), 8);
      c.box(BLACK, X(-0.33), 0.3, Math.min(z0 - s * 0.07, z1 - s * 0.08), X(0.33), 0.33, Math.max(z0 - s * 0.07, z1 - s * 0.08), 0.02, c.F.dark);
    }
    c.box(0x1c1c1e, X(0.985), 0.66, sz - 0.2, X(1.0), 0.74, sz + 0.2, 0.004, c.F.fins);
    if (c.alive((p) => has(p, 'CONE_LIGHT')) && c.find((p) => has(p, 'CONE_LIGHT'))) for (const s of [-1, 1]) lampBox(c.lamps, X(1.0), c.Y(0.79), sz + s * 0.15, 0.06, 0.035, 1);
    lampBox(c.tails, X(-1.0), c.Y(0.76), sz, 0.1, 0.03, -1);
    // tube racks over the nose and the tail, the trunk strapped on the back one
    for (const [xa, xb, y] of [[0.5, 0.98, 0.93], [-1.0, -0.6, 0.86]] as const) {
      c.pipe(IRON, [[X(xa), y, sz - 0.36], [X(xb), y, sz - 0.36], [X(xb), y, sz + 0.36], [X(xa), y, sz + 0.36]], 0.014, 4, c.F.dark, true);
      if (!c.far) for (const t of [0.25, 0.5, 0.75]) c.tube(IRON, [X(xa), y, sz - 0.36 + 0.72 * t], [X(xb), y, sz - 0.36 + 0.72 * t], 0.01, 4, c.F.dark);
      for (const s of [-1, 1]) c.tube(IRON, [X((xa + xb) / 2), y, sz + s * 0.3], [X((xa + xb) / 2), y - 0.12, sz + s * 0.22], 0.012, 4, c.F.dark);
    }
    const trunk = c.find((p) => has(p, 'CARGO') && !has(p, 'SEAT'));
    if (trunk) c.box(trunk.hp > 0 ? 0x2a2c30 : 0x161616, X(-0.98), 0.875, sz - 0.3, X(-0.62), 1.14, sz + 0.3, 0.04, c.F.dark);
    if (c.find((p) => has(p, 'MUFFLER'))) c.cyl(CHROME, [X(-0.3), 0.42, sz + 0.24], [X(-0.9), 0.52, sz + 0.26], 0.05, 0.05, 8, c.F.chrome);
    c.pipe(BLACK, [[X(0.96), 0.5, sz - 0.26], [X(1.02), 0.56, sz - 0.24], [X(1.02), 0.56, sz + 0.24], [X(0.96), 0.5, sz + 0.26]], 0.018, 5, c.F.dark);
    if (steer) {
      // swept bars with grips, the instrument pod ahead of them
      c.pipe(CHROME, [[barX - 0.06, barY + 0.02, sz - 0.38], [barX + 0.04, barY - 0.03, sz - 0.12], [barX + 0.04, barY - 0.03, sz + 0.12], [barX - 0.06, barY + 0.02, sz + 0.38]], 0.015, 5, c.F.chrome);
      for (const s of [-1, 1]) c.tube(BLACK, [barX - 0.06, barY + 0.02, sz + s * 0.38], [barX - 0.02, barY, sz + s * 0.27], 0.022, 6, c.F.dark);
      c.box(plastic(0.7), X(0.34), 0.98, sz - 0.1, X(0.48), 1.09, sz + 0.1, 0.03);
    }
  }
  if (!v.driverSeat()) return { eyeH: 1.6 };
  const hip = c.Y(0.99);
  return {
    eyeH: 1.66, seat: { x: X(-0.24), z: sz },
    ride: {
      kind: 'motorcycle', hip: [X(-0.24), hip, sz], lean: 0.3,
      grips: [[barX - 0.04, c.Y(barY + 0.01), sz + 0.33], [barX - 0.04, c.Y(barY + 0.01), sz - 0.33]],
      feet: [[X(0.0), c.Y(0.42), sz + 0.32], [X(0.0), c.Y(0.42), sz - 0.32]],
    },
  };
}

function golfCart(c: Ctx): Pose {
  const v = c.v;
  const zc = c.zc, W = 0.64;
  const x0 = c.xr + 0.2, x1 = c.xf - 0.2;
  const ctl = c.need((p) => has(p, 'CONTROLS'), 'golf cart controls');
  const seats = v.parts.filter((p) => has(p, 'SEAT'));
  const sxr = ctl.mx;
  const front = seats.filter((s) => s.mx === sxr), back = seats.filter((s) => s.mx < sxr);
  const body = WHITE, trim = 0x2a2c30;
  // tyres: BN's corner wheels at a golf cart's track, not the cells'
  const ws = v.wheels.filter(isWheel);
  const r = 0.22, fx = x1 - 0.42, rx = x0 + 0.42;
  for (const w of ws) c.tyre(w.mx > c.xc ? fx : rx, zc + (w.my > zc ? 1 : -1) * (W - 0.11), r, 0.2, w.hp > 0, 'rim', 0.55);
  // chassis between the wheels; the cowl, seat pod and tail above them, wide enough to be the fenders
  const dash = x1 - 0.78, pod0 = sxr - 0.52, pod1 = sxr + 0.12;
  c.box(trim, x0 + 0.06, 0.2, zc - W + 0.24, x1 - 0.06, 0.32, zc + W - 0.24, 0.04, c.F.dark);
  c.ext(body, [[dash, 0.46], [x1 - 0.02, 0.46], [x1, 0.56], [x1 - 0.16, 0.74], [dash + 0.06, 0.86], [dash, 0.86]], zc - W, zc + W);
  c.box(trim, dash - 0.02, 0.3, zc - W, x1 - 0.72, 0.335, zc + W, 0.02, c.F.dark);
  c.box(trim, pod1, 0.3, zc - W, dash, 0.335, zc + W, 0.02, c.F.floor);
  c.box(body, pod0, 0.3, zc - W, pod1, 0.6, zc + W, 0.05);
  const tail0 = x0;
  c.ext(body, [[tail0, 0.46], [pod0, 0.46], [pod0, 0.62], [tail0 + 0.04, 0.6]], zc - W, zc + W);
  c.box(trim, x1 - 0.02, 0.3, zc - W + 0.1, x1 + 0.05, 0.42, zc + W - 0.1, 0.02, c.F.dark);
  c.box(trim, x0 - 0.05, 0.3, zc - W + 0.1, x0 + 0.02, 0.42, zc + W - 0.1, 0.02, c.F.dark);
  for (const s of [-1, 1]) lampBox(c.tails, tail0, c.Y(0.53), zc + s * (W - 0.14), 0.06, 0.035, -1);
  if (c.find((p) => has(p, 'CONE_LIGHT')) && c.alive((p) => has(p, 'CONE_LIGHT'))) for (const s of [-1, 1]) lampBox(c.lamps, x1 - 0.005, c.Y(0.6), zc + s * (W - 0.2), 0.07, 0.04, 1);
  // benches: a cushion and a backrest per seat part, shared back-to-back with the rear row
  const side = (p: VehiclePart) => zc + (p.my > zc ? 0.3 : -0.3);
  for (const s of front) {
    const t = partTint(s, 0xc8bca0), sz = side(s);
    c.box(t, sxr - 0.44, 0.6, sz - 0.28, sxr + 0.1, 0.7, sz + 0.28, 0.05, c.F.leather);
    if (s.hp > 0) c.ext(t, [[sxr - 0.5, 0.76], [sxr - 0.42, 0.76], [sxr - 0.47, 1.12], [sxr - 0.55, 1.12]], sz - 0.28, sz + 0.28, c.F.leather);
  }
  for (const s of [-1, 1]) c.tube(trim, [sxr - 0.48, 0.6, zc + s * 0.56], [sxr - 0.5, 0.95, zc + s * 0.56], 0.016, 4, c.F.dark);
  if (back.length) {
    for (const s of back) {
      const t = partTint(s, 0xc8bca0), sz = side(s);
      c.box(t, pod0 - 0.5, 0.62, sz - 0.28, pod0 - 0.04, 0.71, sz + 0.28, 0.05, c.F.leather);
      if (s.hp > 0) c.ext(t, [[sxr - 0.62, 0.78], [sxr - 0.56, 0.78], [sxr - 0.56, 1.1], [sxr - 0.6, 1.1]], sz - 0.28, sz + 0.28, c.F.leather);
    }
    // the rear riders' footboard hung off the tail
    c.ext(trim, [[x0 - 0.16, 0.26], [x0 + 0.02, 0.3], [x0 + 0.02, 0.33], [x0 - 0.16, 0.29]], zc - W + 0.08, zc + W - 0.08, c.F.floor);
  } else if (pod0 - tail0 > 0.3) {
    // the bag well, and the hoop the bags are strapped to
    const well = c.alive((p) => has(p, 'CARGO') && !has(p, 'SEAT') && p.mx < sxr);
    c.tub(well ? body : darkenC(body, 0.5), [tail0 + 0.04, pod0 - 0.06, zc - W + 0.04, zc + W - 0.04], 0.6, [tail0 + 0.02, pod0 - 0.04, zc - W + 0.02, zc + W - 0.02], 0.8, 0.025, undefined, trim);
    c.pipe(CHROME, [[pod0 - 0.1, 0.8, zc - W + 0.1], [pod0 - 0.1, 1.05, zc - W + 0.1], [pod0 - 0.1, 1.05, zc + W - 0.1], [pod0 - 0.1, 0.8, zc + W - 0.1]], 0.014, 5, c.F.chrome);
  }
  // steering wheel on its column out of the dash
  const dz = zc + (ctl.my > zc ? 0.3 : -0.3);
  const wx = sxr + 0.36, wy = 0.98;
  steeringWheel(c.g(0x1e1e22), wx, c.Y(wy), dz, 0.16, c.F.dark);
  // the sun roof on four posts, the front pair framing the (glassless) windscreen
  const roofed = c.alive((p) => has(p, 'ROOF'));
  const top = 1.86, pz = W - 0.07;
  const rearPost = back.length ? x0 + 0.1 : pod0 + 0.02;
  if (roofed || !c.wrecked) for (const s of [-1, 1]) {
    c.tube(trim, [dash + 0.03, 0.86, zc + s * pz], [dash - 0.14, top, zc + s * pz], 0.02, 5, c.F.dark);
    c.tube(trim, [rearPost, 0.6, zc + s * pz], [rearPost - 0.06, top, zc + s * pz], 0.02, 5, c.F.dark);
  }
  if (roofed) {
    c.tube(trim, [dash - 0.14, top - 0.03, zc - pz], [dash - 0.14, top - 0.03, zc + pz], 0.018, 5, c.F.dark);
    c.tube(trim, [dash - 0.02, 1.2, zc - pz], [dash - 0.02, 1.2, zc + pz], 0.012, 4, c.F.dark);
    chamferBox(c.rg(body), Math.max(c.xr + 0.03, rearPost - 0.32), c.Y(top), zc - W - 0.02, dash + 0.14, c.Y(top + 0.07), zc + W + 0.02, 0.1, c.F.light, c.F.light);
  }
  const hipX = sxr - 0.18;
  return {
    eyeH: 1.43, seat: { x: hipX, z: dz },
    ride: {
      kind: 'seat', hip: [hipX, c.Y(0.77), dz], lean: -0.05,
      grips: rimGrips(wx, c.Y(wy), dz, 0.16, 0.45),
      feet: [[sxr + 0.42, c.Y(0.43), dz + 0.11], [sxr + 0.42, c.Y(0.43), dz - 0.11]],
    },
  };
}

// --- animal-drawn ------------------------------------------------------------------------

/**
 * The wagon / sled itself: the cells that carry something. Harness cells and bare frames out
 * among them (the dog sled's lead bar) are the team's.
 */
function bodySpan(c: Ctx): { x0: number; x1: number } {
  const xs = c.cells.filter(([x, y]) => c.v.partsAt(x, y).some((p) => !isHarness(p) && p.def.location !== 'structure')).map(([x]) => x);
  if (!xs.length) throw new Error('light rig: a harness with nothing behind it');
  return { x0: Math.min(...xs) - 0.5, x1: Math.max(...xs) + 0.5 };
}

function wagon(c: Ctx): Pose {
  const v = c.v, zc = c.zc;
  const { x0: bx0, x1: bx1 } = bodySpan(c);
  const W = (c.zr - c.zl) / 2 - 0.42;
  const seats = v.parts.filter((p) => has(p, 'SEAT'));
  const drv = v.driverSeat();
  const sx = drv ? drv.mx : Math.max(...seats.map((s) => s.mx));
  const ws = v.wheels.filter(isWheel);
  const mid = (bx0 + bx1) / 2;
  // big wheels behind, smaller ones under the driver so the axle can swing under the box
  const rr = 0.62, rf = 0.5, rax = bx0 + 0.74, fax = bx1 - 0.56, wz = W + 0.2;
  for (const [ax, r, rear] of [[rax, rr, true], [fax, rf, false]] as const) {
    for (const s of [-1, 1]) {
      const w = ws.find((q) => (q.mx < mid) === rear && (q.my > zc) === (s > 0));
      c.spoked(ax, r, zc + s * wz, r, 0.08, 12, !w || w.hp > 0);
    }
    c.box(WOOD_DARK, ax - 0.06, r - 0.06, zc - wz + 0.05, ax + 0.06, r + 0.06, zc + wz - 0.05, 0.01);
    c.box(WOOD_DARK, ax - 0.07, r + 0.06, zc - W + 0.1, ax + 0.07, 1.0, zc + W - 0.1, 0.01);
  }
  c.tube(WOOD_DARK, [rax, rr - 0.02, zc], [fax, rf, zc], 0.04, 4);
  // the box: plank sides round a plank floor
  const y0 = 1.0, y1 = 1.58, fx = bx1 - 0.3;
  const boxOk = c.alive((p) => has(p, 'CARGO') && !has(p, 'SEAT'));
  c.tub(boxOk ? WOOD : WOOD_DARK, [bx0 + 0.06, fx, zc - W, zc + W], y0 - 0.05, [bx0 + 0.06, fx, zc - W, zc + W], y1, 0.045, c.F.ribbed, darkenC(WOOD, 0.85));
  if (!c.far) for (const s of [-1, 1]) for (let x = bx0 + 0.5; x < fx - 0.2; x += 0.9) c.box(WOOD_DARK, x - 0.035, y0 - 0.05, zc + s * (W + 0.015) - 0.02, x + 0.035, y1 + 0.02, zc + s * (W + 0.015) + 0.02, 0.005);
  // driver's bench across the box, a footboard raked out ahead of it
  const benchY = 1.74;
  for (const s of seats.filter((q) => q.mx === sx)) {
    const z0 = Math.max(zc - W - 0.02, s.my - 0.5), z1 = Math.min(zc + W + 0.02, s.my + 0.5);
    c.box(s.hp > 0 ? WOOD : WOOD_DARK, sx - 0.34, benchY - 0.05, z0, sx + 0.04, benchY, z1, 0.01, c.F.ribbed);
    if (s.hp > 0) c.box(WOOD, sx - 0.4, benchY + 0.16, z0, sx - 0.355, benchY + 0.4, z1, 0.008, c.F.ribbed);
  }
  for (const s of [-1, 1]) {
    c.box(WOOD_DARK, sx - 0.3, y1, zc + s * (W - 0.02) - 0.03, sx, benchY - 0.05, zc + s * (W - 0.02) + 0.03, 0.008);
    c.tube(WOOD_DARK, [sx - 0.38, y1, zc + s * (W - 0.02)], [sx - 0.38, benchY + 0.4, zc + s * (W - 0.02)], 0.022, 4);
  }
  c.ext(WOOD, [[fx - 0.02, y0], [bx1 - 0.05, y0 + 0.2], [bx1 - 0.07, y0 + 0.24], [fx - 0.02, y0 + 0.05]], zc - W + 0.1, zc + W - 0.1, c.F.ribbed);
  // tongue, doubletree, and the neck yoke with a bow per harness cell
  const har = v.parts.filter(isHarness);
  const hx = Math.max(...har.map((p) => p.mx));
  if (hx + 0.5 > bx1) {
    const tip = hx + 0.42;
    c.tube(WOOD, [fax, rf, zc], [tip, 0.8, zc], 0.04, 4);
    c.box(WOOD_DARK, bx1 + 0.02, 0.56, zc - 0.75, bx1 + 0.1, 0.62, zc + 0.75, 0.01);
    c.box(WOOD_DARK, tip - 0.12, 0.8, c.zl + 0.3, tip - 0.04, 0.86, c.zr - 0.3, 0.01);
    for (const h of har) {
      if (h.hp <= 0) continue;
      const y = 0.8, bx = tip - 0.08;
      c.pipe(WOOD, [[bx, y, h.my - 0.17], [bx, y - 0.3, h.my - 0.15], [bx, y - 0.42, h.my], [bx, y - 0.3, h.my + 0.15], [bx, y, h.my + 0.17]], 0.018, 4);
      if (!c.far) c.tube(IRON, [bx1 + 0.06, 0.6, zc + Math.sign(h.my - zc) * 0.6], [bx - 0.1, 0.55, h.my], 0.008, 3);
    }
  }
  // the bonnet: canvas over hoops, the end ones raked out, where BN roofs the cells
  const roofs = v.parts.filter((p) => has(p, 'ROOF'));
  const cells = c.cells.filter(([x]) => x + 0.5 > bx0 && x - 0.5 < bx1).length;
  if (roofs.length * 2 >= cells) {
    const n = Math.max(3, Math.round((bx1 - bx0) * 1.25) + 1), seg = c.far ? 6 : 10, H = 1.25;
    const bow = (i: number, k: number): V3 => {
      const t = i / (n - 1), a = (k / seg) * Math.PI;
      const rake = (t === 0 ? -0.22 : t === 1 ? 0.22 : 0) * Math.sin(a);
      // flat-topped: a squared-off arch, not a half circle
      const cs = Math.cos(a), sn = Math.sin(a);
      const zz = Math.sign(cs) * Math.pow(Math.abs(cs), 0.7), yy = Math.pow(sn, 0.7);
      return [bx0 + 0.26 + (fx + 0.03 - bx0 - 0.26) * t + rake, y1 + yy * H, zc - zz * (W + 0.03)];
    };
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < seg; k++) c.tube(WOOD_DARK, bow(i, k), bow(i, k + 1), 0.022, 4);
      if (i + 1 >= n) continue;
      // a panel between two hoops is torn out where most of its roof parts are destroyed
      const xm = (bow(i, 0)[0] + bow(i + 1, 0)[0]) / 2;
      const over = roofs.filter((p) => Math.abs(p.mx - xm) <= 0.75);
      if (over.length && over.filter((p) => p.hp > 0).length * 2 < over.length) continue;
      for (let k = 0; k < seg; k++) {
        const lift = (p: V3): V3 => [p[0], p[1] + 0.025, p[2]];
        c.sheet(CANVAS, lift(bow(i, k)), lift(bow(i + 1, k)), lift(bow(i + 1, k + 1)), lift(bow(i, k + 1)), undefined, true);
      }
    }
  }
  if (!drv) return { eyeH: benchY + 0.75 };
  const dz = Math.max(zc - W + 0.3, Math.min(zc + W - 0.3, drv.my));
  const hipX = sx - 0.14;
  return {
    eyeH: benchY + 0.75, seat: { x: hipX, z: dz },
    ride: {
      kind: 'seat', hip: [hipX, c.Y(benchY + 0.08), dz], lean: 0,
      // holding the lines
      grips: [[hipX + 0.38, c.Y(benchY + 0.26), dz + 0.14], [hipX + 0.38, c.Y(benchY + 0.26), dz - 0.14]],
      feet: [[bx1 - 0.2, c.Y(y0 + 0.22), dz + 0.12], [bx1 - 0.2, c.Y(y0 + 0.22), dz - 0.12]],
    },
  };
}

function sled(c: Ctx): Pose {
  const v = c.v, zc = c.zc;
  const { x0: bx0, x1: bx1 } = bodySpan(c);
  const R = 0.56, bedY = 0.34;
  // bent ash, paler than a wagon's weathered boards, so the lattice shows against snow or grass
  const ASH = 0xb8935a, ASH_DARK = 0x8a6c40;
  const runners = v.wheels.filter(isWheel);
  // a runner each side, curled up at the nose into the brush bow; a broken one ends short
  for (const s of [-1, 1]) {
    const mine = runners.filter((p) => (p.my > zc) === (s > 0));
    const ok = !mine.length || mine.filter((p) => p.hp > 0).length * 2 > mine.length;
    const rz = zc + s * R;
    if (ok) c.pipe(ASH, [[bx0 + 0.05, 0.03, rz], [bx1 - 0.42, 0.03, rz], [bx1 - 0.2, 0.1, rz], [bx1 - 0.09, 0.28, rz], [bx1 - 0.06, 0.48, rz]], 0.032, 4);
    else c.pipe(ASH_DARK, [[bx0 + 0.05, 0.03, rz], [bx0 + 1.3, 0.03, rz]], 0.032, 4);
    // stanchions up to the bed rail, which climbs to the handle at the back
    const xs = [bx0 + 0.42, bx0 + 1.05, bx0 + 1.7, bx1 - 0.6].filter((x) => x < bx1 - 0.45);
    const railZ = zc + s * (R - 0.06);
    for (const x of xs) c.tube(ASH, [x, 0.05, rz], [x, bedY, railZ], 0.02, 4);
    c.tube(ASH, [bx0 + 0.3, bedY, railZ], [bx1 - 0.45, bedY, railZ], 0.022, 4);
    c.tube(ASH, [bx0 + 0.4, 0.95, railZ], [bx1 - 0.45, bedY + 0.03, railZ], 0.02, 4);
    c.tube(ASH, [bx0 + 0.42, bedY, railZ], [bx0 + 0.38, 1.02, railZ], 0.022, 4);
    if (!c.far) for (const x of xs.slice(1)) {
      const t = (x - (bx0 + 0.4)) / (bx1 - 0.45 - (bx0 + 0.4));
      c.tube(ASH, [x, bedY, railZ], [x, 0.95 + (bedY + 0.03 - 0.95) * t, railZ], 0.014, 4);
    }
  }
  const hz = R - 0.06;
  c.pipe(ASH, [[bx0 + 0.38, 1.02, zc - hz], [bx0 + 0.34, 1.1, zc - hz * 0.6], [bx0 + 0.34, 1.1, zc + hz * 0.6], [bx0 + 0.38, 1.02, zc + hz]], 0.022, 5);
  c.pipe(ASH, [[bx1 - 0.06, 0.48, zc - R], [bx1 - 0.03, 0.5, zc - R * 0.5], [bx1 - 0.03, 0.5, zc + R * 0.5], [bx1 - 0.06, 0.48, zc + R]], 0.026, 5);
  // slatted bed and its cross pieces
  const nSlat = c.far ? 3 : 5;
  for (let i = 0; i < nSlat; i++) {
    const sz = zc - hz + 0.06 + ((hz * 2 - 0.12) * i) / (nSlat - 1);
    c.box(ASH, bx0 + 0.3, bedY, sz - 0.045, bx1 - 0.45, bedY + 0.02, sz + 0.045, 0.005, c.F.ribbed);
  }
  for (const x of [bx0 + 0.42, bx0 + 1.05, bx0 + 1.7, bx1 - 0.6]) if (x < bx1 - 0.45) c.tube(ASH_DARK, [x, bedY - 0.01, zc - hz], [x, bedY - 0.01, zc + hz], 0.018, 4);
  // the load: BN's wood boxes as lashed crates on their cells
  for (const b of v.parts.filter((p) => has(p, 'CARGO') && !has(p, 'SEAT'))) {
    if (b.hp <= 0) continue;
    c.box(WOOD_DARK, b.mx - 0.38, bedY + 0.02, zc - 0.36, b.mx + 0.38, bedY + 0.4, zc + 0.36, 0.01, c.F.ribbed);
    c.box(WOOD, b.mx - 0.4, bedY + 0.4, zc - 0.38, b.mx + 0.4, bedY + 0.43, zc + 0.38, 0.01, c.F.ribbed);
    if (!c.far) c.pipe(0x8a7a5a, [[b.mx, bedY, zc - hz], [b.mx, bedY + 0.44, zc - 0.38], [b.mx, bedY + 0.44, zc + 0.38], [b.mx, bedY, zc + hz]], 0.008, 3, c.F.fabric);
  }
  // the driver's seat at the nose (where BN puts it), a foot bar ahead of it
  const drv = v.driverSeat();
  const seat = v.parts.find((p) => has(p, 'SEAT'));
  const sx = drv ? drv.mx : seat ? seat.mx : bx1 - 0.5;
  if (seat) {
    c.box(seat.hp > 0 ? ASH : ASH_DARK, sx - 0.3, 0.5, zc - 0.3, sx + 0.1, 0.535, zc + 0.3, 0.01, c.F.ribbed);
    for (const s of [-1, 1]) c.tube(ASH_DARK, [sx - 0.25, bedY, zc + s * 0.26], [sx - 0.33, 0.86, zc + s * 0.26], 0.018, 4);
    for (const s of [-1, 1]) c.tube(ASH_DARK, [sx + 0.05, bedY, zc + s * 0.26], [sx + 0.05, 0.5, zc + s * 0.26], 0.018, 4);
    if (seat.hp > 0) c.box(ASH, sx - 0.35, 0.66, zc - 0.3, sx - 0.31, 0.86, zc + 0.3, 0.008, c.F.ribbed);
  }
  c.tube(ASH_DARK, [bx1 - 0.22, 0.2, zc - R], [bx1 - 0.22, 0.2, zc + R], 0.02, 4);
  // gangline out to the team: tug lines to a collar on each harness cell, a spreader at the lead
  const har = v.parts.filter(isHarness);
  const lead = Math.max(bx1, ...har.map((p) => p.mx + 0.3), ...c.cells.map(([x]) => x + 0.3));
  if (lead > bx1 + 0.1) {
    const rope = 0x8a7a5a;
    c.pipe(rope, [[bx1 - 0.03, 0.5, zc], [bx1 + 0.3, 0.06, zc], [lead, 0.03, zc]], 0.012, 4, c.F.fabric);
    for (const h of har) {
      if (h.hp <= 0) continue;
      const tz = zc + Math.sign(h.my - zc) * 0.62;
      c.tube(rope, [h.mx - 0.42, 0.04, zc], [h.mx + 0.05, 0.04, tz], 0.009, 3, c.F.fabric);
      c.hoop(0x3a2c22, [h.mx + 0.2, 0.035, tz], [1, 0, 0], [0, 0, 1], 0.14, 0.022, 8);
    }
    const sp = c.cells.find(([x, y]) => x > bx1 && c.v.partsAt(x, y).every((p) => !isHarness(p)));
    if (sp) c.box(ASH, sp[0] - 0.03, 0.01, sp[1] - 0.32, sp[0] + 0.03, 0.06, sp[1] + 0.32, 0.01);
  }
  if (!drv) return { eyeH: 1.25 };
  return {
    eyeH: 1.25, seat: { x: sx - 0.12, z: zc },
    ride: {
      kind: 'seat', hip: [sx - 0.12, c.Y(0.61), zc], lean: 0.02,
      grips: [[sx + 0.24, c.Y(0.82), zc + 0.14], [sx + 0.24, c.Y(0.82), zc - 0.14]],
      feet: [[bx1 - 0.24, c.Y(0.3), zc + 0.12], [bx1 - 0.24, c.Y(0.3), zc - 0.12]],
    },
  };
}

// --- gun carriages -----------------------------------------------------------------------

/** The gun around its pivot at the origin, muzzle toward +x; returns pivot-to-muzzle (m). */
function gunOf(c: Ctx, gun: VehiclePart): number {
  const id = gun.def.id;
  if (/gatling/.test(id)) {
    // a bundle of barrels in a frame, brass breech casing, a stick of cartridges on top, the crank
    c.cyl(BRASS, [-0.45, 0, 0], [-0.08, 0, 0], 0.1, 0.1, 12, c.F.chrome);
    c.cyl(IRON, [-0.5, 0, 0], [-0.45, 0, 0], 0.07, 0.1, 10, c.F.dark);
    const nb = c.far ? 3 : 6;
    for (let i = 0; i < nb; i++) {
      const a = (i / nb) * Math.PI * 2;
      c.tube(0x5a5e64, [-0.08, Math.cos(a) * 0.066, Math.sin(a) * 0.066], [0.78, Math.cos(a) * 0.066, Math.sin(a) * 0.066], 0.02, 5);
    }
    for (const x of [0.3, 0.74]) c.cyl(BRASS, [x, 0, 0], [x + 0.025, 0, 0], 0.095, 0.095, 10, c.F.chrome, c.F.chrome);
    for (const s of [-1, 1]) c.tube(BRASS, [-0.45, 0, s * 0.12], [0.76, 0, s * 0.12], 0.012, 4, c.F.chrome);
    c.box(IRON, -0.3, 0.08, -0.03, -0.18, 0.42, 0.03, 0.005, c.F.dark);
    c.pipe(IRON, [[-0.4, 0, 0.1], [-0.4, 0, 0.2], [-0.4, -0.1, 0.2], [-0.4, -0.1, 0.27]], 0.012, 4, c.F.dark);
    c.tube(STEEL, [0, 0, -0.17], [0, 0, 0.17], 0.03, 6);
    return 0.78;
  }
  if (/ballista|crossbow|bow/.test(id)) {
    // a great crossbow: stock, a bow of two limbs, the string drawn back to the nut, a bolt laid in
    c.box(WOOD, -0.8, -0.05, -0.05, 0.8, 0.04, 0.05, 0.008);
    for (const s of [-1, 1]) {
      c.pipe(0xa88a58, [[0.74, 0, s * 0.04], [0.68, 0, s * 0.22], [0.54, 0, s * 0.38], [0.4, 0, s * 0.48]], 0.032, 5);
      c.tube(0xc8c0a0, [0.4, 0, s * 0.48], [-0.28, 0.05, 0], 0.006, 3, c.F.fabric);
    }
    c.tube(WOOD_DARK, [-0.28, 0.055, 0], [0.7, 0.055, 0], 0.012, 4);
    c.cyl(IRON, [0.7, 0.055, 0], [0.82, 0.055, 0], 0.022, 0.001, 4, c.F.dark);
    c.cyl(WOOD_DARK, [-0.72, 0, -0.1], [-0.72, 0, 0.1], 0.035, 0.035, 6);
    if (!c.far) for (const s of [-1, 1]) c.tube(IRON, [-0.72, -0.08, s * 0.1], [-0.72, 0.08, s * 0.1], 0.008, 3);
    return 0.82;
  }
  if (/rifle|cannon|howitzer|mortar|ordnance/.test(id)) {
    // a muzzle-loading field rifle: a plain tapering wrought-iron tube, the knob on the breech
    c.cyl(IRON, [-0.72, 0, 0], [-0.66, 0, 0], 0.035, 0.05, 8, c.F.dark);
    c.cyl(IRON, [-0.66, 0, 0], [-0.6, 0, 0], 0.03, 0.09, 8, c.F.dark);
    c.cyl(IRON, [-0.6, 0, 0], [-0.45, 0, 0], 0.118, 0.118, 12, c.F.dark);
    c.cyl(IRON, [-0.45, 0, 0], [1.2, 0, 0], 0.118, 0.066, 12, c.F.dark);
    c.cyl(IRON, [1.2, 0, 0], [1.26, 0, 0], 0.066, 0.076, 12, c.F.dark);
    c.cyl(0x0c0c0c, [1.255, 0, 0], [1.262, 0, 0], 0.04, 0.04, 8, c.F.dark);
    c.cyl(IRON, [0, 0, -0.2], [0, 0, 0.2], 0.045, 0.045, 8, c.F.dark);
    return 1.26;
  }
  // some other gun on the carriage: a receiver and a barrel on a pintle
  c.box(IRON, -0.3, -0.06, -0.06, 0.25, 0.08, 0.06, 0.01, c.F.dark);
  c.tube(IRON, [0.25, 0.01, 0], [0.9, 0.01, 0], 0.025, 6, c.F.dark);
  c.tube(STEEL, [0, 0, -0.17], [0, 0, 0.17], 0.03, 6);
  return 0.9;
}

function carriage(c: Ctx): Pose {
  const v = c.v;
  const gun = c.need((p) => has(p, 'TURRET'), 'gun');
  const gx = gun.mx, gz = gun.my;
  const trail = c.find((p) => /^frame_wood_handle/.test(p.def.id));
  const ws = v.wheels.filter(isWheel);
  const olive = 0x5c5c3c;
  let pivot: V3;
  if (ws.length) {
    // field carriage: two tall wheels on a wooden axle, cheeks holding the trunnions, the trail to the ground
    const r = 0.6, ax = gx - 0.1, wz = 0.82;
    for (const w of ws) c.spoked(ax, r, gz + Math.sign(w.my - gz) * wz, r, 0.08, 14, w.hp > 0);
    c.box(olive, ax - 0.07, r - 0.07, gz - wz + 0.06, ax + 0.07, r + 0.07, gz + wz - 0.06, 0.01);
    for (const s of [-1, 1]) {
      c.ext(olive, [[ax - 0.5, r + 0.04], [ax + 0.32, r + 0.04], [ax + 0.32, r + 0.3], [ax + 0.2, r + 0.46], [ax - 0.02, r + 0.46], [ax - 0.5, r + 0.2]], gz + s * 0.2, gz + s * 0.27);
      if (!c.far) c.box(IRON, ax - 0.02, r + 0.455, gz + s * 0.235 - 0.04, ax + 0.2, r + 0.475, gz + s * 0.235 + 0.04, 0.004, c.F.dark);
    }
    const tok = !trail || trail.hp > 0;
    const tx = trail && tok ? trail.mx - 0.44 : ax - 0.75;
    c.ext(tok ? olive : darkenC(olive, 0.6), [[ax - 0.05, r - 0.06], [ax - 0.05, r + 0.2], [tx, 0.18], [tx, 0.03]], gz - 0.2, gz + 0.2);
    if (tok) {
      // the lunette for the limber and the handspike for whoever points it
      c.hoop(IRON, [tx - 0.02, 0.1, gz], [1, 0, 0], [0, 0, 1], 0.045, 0.012, 8);
      if (!c.far) c.tube(WOOD, [tx + 0.2, 0.22, gz + 0.08], [tx + 0.03, 0.62, gz + 0.08], 0.018, 5);
    }
    c.cyl(STEEL, [ax - 0.38, r + 0.12, gz], [ax - 0.38, r + 0.36, gz], 0.022, 0.022, 6);
    if (/gatling/.test(gun.def.id)) {
      // cartridge chests on the axle either side of the gun
      for (const s of [-1, 1]) {
        c.box(olive, ax - 0.2, r + 0.07, gz + s * 0.47 - 0.16, ax + 0.2, r + 0.36, gz + s * 0.47 + 0.16, 0.01);
        c.box(IRON, ax - 0.21, r + 0.36, gz + s * 0.47 - 0.17, ax + 0.21, r + 0.38, gz + s * 0.47 + 0.17, 0.01, c.F.dark);
      }
    } else if (!c.far) {
      // the rammer slung along the trail, a bucket under the axle
      c.tube(WOOD, [ax - 0.55, r - 0.02, gz + 0.3], [ax + 0.3, r + 0.1, gz + 0.3], 0.016, 4);
      c.cyl(WOOD_DARK, [ax - 0.15, r - 0.32, gz - 0.35], [ax - 0.15, r - 0.1, gz - 0.35], 0.07, 0.085, 8);
    }
    pivot = [ax + 0.09, r + 0.46, gz];
  } else {
    // a static stand: crossed sills, a braced post, a drag beam back over the handle cell
    c.box(WOOD_DARK, gx - 0.44, 0, gz - 0.06, gx + 0.44, 0.09, gz + 0.06, 0.01);
    c.box(WOOD_DARK, gx - 0.06, 0, gz - 0.44, gx + 0.06, 0.09, gz + 0.44, 0.01);
    c.box(WOOD, gx - 0.06, 0.09, gz - 0.06, gx + 0.06, 0.92, gz + 0.06, 0.01);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) c.tube(WOOD_DARK, [gx + dx * 0.38, 0.08, gz + dz * 0.38], [gx + dx * 0.05, 0.62, gz + dz * 0.05], 0.028, 4);
    if (trail && trail.hp > 0) {
      c.ext(WOOD, [[gx - 0.05, 0.4], [gx - 0.05, 0.52], [trail.mx - 0.42, 0.12], [trail.mx - 0.42, 0.02]], gz - 0.05, gz + 0.05);
      c.tube(WOOD_DARK, [trail.mx - 0.4, 0.08, gz - 0.22], [trail.mx - 0.4, 0.08, gz + 0.22], 0.022, 5);
    }
    c.cyl(IRON, [gx, 0.92, gz], [gx, 1.0, gz], 0.05, 0.035, 8, c.F.dark);
    pivot = [gx, 1.02, gz];
  }
  if (gun.hp <= 0 || c.wrecked) return { eyeH: 1.6 };
  // the gun rides its own pivot so vehicleMesh.ts can lay it (turretAim) and find the muzzle
  let len = 0;
  const b = c.aside(() => { len = gunOf(c, gun); });
  const geo = b.build();
  // gunOf drew at the origin through the lifted primitives: take the floor level back out
  geo?.translate(0, -c.base, 0);
  return { eyeH: 1.6, turrets: [{ part: null, geo: null, pivot: [0, 0, 0], gun: null, mgs: [{ part: gun, geo, pivot: [pivot[0], c.Y(pivot[1]), pivot[2]], len, onTurret: false }] }] };
}

export function buildLight(v: Vehicle, L0: Layout, base: number, info: LightInfo, far = false): ModelBuild {
  const L: Layout = { ...L0, zOf: (my: number) => my, xOf: (mx: number) => mx };
  const c = new Ctx(v, base, far);
  // the one-cell rigs sit on the cell that carries their load (a grocery cart's other cell is its harness)
  const load = v.parts.find((p) => p.def.location !== 'structure' && !isHarness(p)) ?? v.parts[0];
  const x = load.mx, z = load.my;
  const still: Pose = { eyeH: 1.6 };
  let pose: Pose;
  switch (info.kind) {
    case 'shopping': shoppingCart(c, x, z, undefined); pose = still; break;
    case 'grocery': shoppingCart(c, x, z, c.need((p) => has(p, 'HARNESS_human'), 'cart harness')); pose = still; break;
    case 'luggage': luggageCart(c, x, z); pose = still; break;
    case 'foldwagon': foldingWagon(c, x, z); pose = still; break;
    case 'wheelbarrow': pose = wheelbarrow(c, x, z); break;
    case 'wheelchair': pose = wheelchair(c, x, z); break;
    case 'chair': swivelChair(c, x, z); pose = still; break;
    case 'bed': hospitalBed(c); pose = still; break;
    case 'vendor': vendorCart(c); pose = still; break;
    case 'water': waterCart(c, x, z); pose = still; break;
    case 'welder': weldingCart(c, x, z); pose = still; break;
    case 'generator': generator(c); pose = still; break;
    case 'lighttower': lightTower(c, x, z); pose = still; break;
    case 'unicycle': pose = unicycle(c, x, z); break;
    case 'skateboard': pose = skateboard(c, x, z); break;
    case 'racer': pose = racer(c); break;
    case 'quad': pose = quad(c); break;
    case 'golfcart': pose = golfCart(c); break;
    case 'wagon': pose = wagon(c); break;
    case 'sled': pose = sled(c); break;
    case 'carriage': pose = carriage(c); break;
    default: throw new Error(`buildLight: no model for kind ${String((info as { kind: unknown }).kind)}`);
  }
  // only what BN lets you drive has a driver's eye and a body in the seat
  const driven = !!v.driverSeat() && !!pose.seat;
  return {
    body: null, roof: c.out(c.roof), parts: c.out(c.parts), glass: null, lamps: c.out(c.lamps), tails: c.out(c.tails), beacons: null,
    skin: null, skinJob: null, skinKey: '', layout: L,
    eyeH: pose.eyeH, driverZ: driven ? pose.seat!.z : null, driverX: driven ? pose.seat!.x : undefined, eyeX: driven ? pose.seat!.x + 0.05 : undefined,
    parkedLean: 0, bodyUsesParts: true, ride: driven ? pose.ride : undefined, turrets: pose.turrets,
  };
}
