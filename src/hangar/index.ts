import * as THREE from 'three';
import { Rng } from '../core/rng';
import type { DebugApi } from '../debug';
import { chassisOf, layoutOf, type TemplateId } from '../game/chassis';
import type { Game } from '../game/game';
import { spawnVehicle, type Vehicle } from '../game/vehicle';
import { LEVEL_HEIGHT } from '../world/coords';
import type { Renderer } from '../render/renderer';
import { aircraft } from '../render/vehicleAir';
import { boatHull } from '../render/vehicleBoat';
import { lightRig } from '../render/vehicleLight';
import { legacyLook } from '../render/vehicleModel';
import { deckWalk } from '../render/vehicleMesh';
import { railCar } from '../render/vehicleRail';
import { isCompactor } from '../render/vehicleRoller';
import { armourHull } from '../render/vehicleTank';
import { tankerLoad } from '../render/vehicleTanker';
import { workMachine } from '../render/vehicleWork';
import { h } from '../ui2/dom';
import './hangar.css';

// The vehicle hangar (/?hangar): a debug page for signing off vehicle models. It runs the real
// renderer on the flat test world, stands one prototype on a concrete pad twice, as it was
// drawn before it had a model of its own (the frame fallback) and as it is drawn now, and
// circles them with an orbit camera. Nothing is saved; the simulation is paused.
//
// Automation (tools/hangar-shots.ts): window.hangar.show(proto, opts) resolves once the
// picture is stable.

export interface HangarDeps {
  game: Game;
  renderer: Renderer;
  api: DebugApi;
}

type View = 'both' | 'before' | 'after';
interface Row { id: string; name: string; group: string; len: number; wid: number; cx: number; cy: number }
interface ShowOpts { view?: View; wreck?: boolean; walk?: boolean; water?: boolean; yaw?: number; pitch?: number; dist?: number }

/** List order: the groups that got models, then everything else. */
const GROUPS = ['Aircraft', 'Boats', 'Rail', 'Light rigs', 'Tankers', 'Reclassified', 'Unchanged'];
/**
 * Prototypes whose chassis template changed (not just the builder): the template they had, so
 * the "before" copy can be mapped the old way.
 */
const OLD_TEMPLATE: Record<string, TemplateId> = { formula1_car: 'frame_air' };
/** The pad: tiles around its centre, big enough for two 41 x 41 airliners side by side. */
const PAD = { cx: 24 * 12 + 12, cy: 24 * 12 + 12, rx: 34, ry: 62 };

export async function runHangar({ game, renderer, api }: HangarDeps): Promise<void> {
  document.body.classList.add('hangar');
  document.title = 'Vehicle hangar - Cataclysm3D';
  game.paused = true;
  api.godMode(true);
  api.setWeather('clear');
  api.setHour(13.5);
  renderer.hideViewmodel = true;
  const vs = game.vehicles;
  if (!vs) throw new Error('hangar: no vehicle system');
  const p = game.player;
  const params = new URLSearchParams(location.search);

  // ------------------------------------------------------------------ the pad
  for (let cy = Math.floor((PAD.cy - PAD.ry) / 24); cy <= Math.floor((PAD.cy + PAD.ry) / 24); cy++)
    for (let cx = Math.floor((PAD.cx - PAD.rx) / 24); cx <= Math.floor((PAD.cx + PAD.rx) / 24); cx++) game.map.chunk(cx, cy, 0);
  /** Pave the pad, or flood it so boats can be checked afloat (they ride lower on water). */
  const surface = (ter: string) => {
    for (let y = PAD.cy - PAD.ry; y <= PAD.cy + PAD.ry; y++)
      for (let x = PAD.cx - PAD.rx; x <= PAD.cx + PAD.rx; x++) {
        game.map.setTer(x, y, 0, ter);
        game.map.setFurn(x, y, 0, 'f_null');
      }
  };
  surface('t_concrete');
  Object.assign(p, { x: PAD.cx + 0.5, y: PAD.cy + 0.5, z: 0, yaw: 0, pitch: 0 });
  for (const v of [...vs.list]) if (Math.abs(v.x - PAD.cx) < PAD.rx + 30 && Math.abs(v.y - PAD.cy) < PAD.ry + 30) vs.remove(v);

  // ------------------------------------------------------------------ the list
  const make = (id: string, x = 0.5, y = 0.5, status = 0) => spawnVehicle(vs.vdata, game.data, id, { x, y, z: 0, facing: 0, fuel: 50, status, rng: new Rng(7), items: false });
  const groupOf = (v: Vehicle): string => {
    if (v.protoId in OLD_TEMPLATE) return 'Reclassified';
    const t = chassisOf(v).template;
    if (!t.startsWith('frame')) return tankerLoad(v, layoutOf(v)) ? 'Tankers' : 'Unchanged';
    // the same order as buildVehicleModel: armour, rollers and work machines had models already
    if (armourHull(v) || isCompactor(v) || workMachine(v)) return 'Unchanged';
    if (aircraft(v)) return 'Aircraft';
    if (boatHull(v)) return 'Boats';
    if (railCar(v)) return 'Rail';
    if (lightRig(v)) return 'Light rigs';
    return 'Unchanged';
  };
  const rows: Row[] = [];
  for (const id of Object.keys(vs.vdata.vehicles)) {
    const v = make(id);
    if (!v.parts.length) continue;
    const [x0, y0, x1, y1] = v.bounds();
    rows.push({ id, name: v.name, group: groupOf(v), len: x1 - x0 + 1, wid: y1 - y0 + 1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 });
  }
  const rowOf = (id: string): Row => {
    const r = rows.find((q) => q.id === id);
    if (!r) throw new Error(`hangar: unknown prototype "${id}"`);
    return r;
  };

  // ------------------------------------------------------------------ state
  const st = {
    row: null as Row | null,
    view: 'both' as View,
    wreck: false,
    water: false,
    walk: false,
    filter: '',
    all: params.has('all'),
    before: null as Vehicle | null,
    after: null as Vehicle | null,
  };
  const orbit = { x: PAD.cx, y: PAD.cy, h: 1, yaw: 0.7, pitch: -0.32, dist: 10 };

  // ------------------------------------------------------------------ staging
  /** World centre of each copy: the pair stands side by side across the pad's long axis. */
  const centres = (r: Row): { before: [number, number]; after: [number, number] } => {
    // rotor blades and wing tips overhang the cells: wide craft stand further apart
    const gap = Math.max(1.5, r.wid * 0.45 + (r.wid > 2 ? 1.5 : 0));
    const off = st.view === 'both' ? (r.wid + gap) / 2 : 0;
    return { before: [PAD.cx + 0.5, PAD.cy + 0.5 - off], after: [PAD.cx + 0.5, PAD.cy + 0.5 + off] };
  };
  const place = (r: Row, at: [number, number], old: boolean): Vehicle => {
    // facing 0: mount +x is world +x, mount +y world +y, so the body centre lands on `at`
    const v = make(r.id, Math.round(at[0] - r.cx - 0.5) + 0.5, Math.round(at[1] - r.cy - 0.5) + 0.5, 0);
    v.locked = false;
    if (st.wreck) {
      // BN's "disabled" spawn breaks a handful of parts, which most models shrug off. Burn it
      // out instead: most parts destroyed (the same ones on both copies), a couple of flat tyres.
      v.parts.forEach((q, i) => {
        if (!q.def.flags.includes('WHEEL')) q.hp = (i * 7919) % 10 < 7 ? 0 : Math.round(q.def.durability * 0.2);
      });
      for (const w of v.wheels.slice(0, 2)) w.hp = 0;
      v.version++;
    }
    if (old) {
      legacyLook.add(v);
      const t = OLD_TEMPLATE[r.id];
      if (t) v.template = t;
    }
    vs.add(v);
    return v;
  };
  const frame = () => new Promise<void>((res) => requestAnimationFrame(() => res()));
  const stabilize = async () => {
    api.settle();
    for (let i = 0; i < 4; i++) await frame();
    // vehicle skins are painted in a worker
    await new Promise((res) => setTimeout(res, 250));
    api.settle();
    for (let i = 0; i < 120 && renderer.chunks.stats.pending > 0; i++) await frame();
    await frame();
  };
  const reframe = (r: Row) => {
    const c = centres(r);
    const span = Math.max(r.len, st.view === 'both' ? Math.abs(c.after[1] - c.before[1]) + r.wid : r.wid);
    Object.assign(orbit, {
      x: PAD.cx + 0.5, y: st.view === 'before' ? c.before[1] : st.view === 'after' ? c.after[1] : PAD.cy + 0.5,
      h: Math.min(4, 0.5 + span * 0.07), dist: Math.max(2, span * 0.8 + 0.8),
    });
  };
  const stage = async (r: Row, keepCamera = false) => {
    for (const v of [st.before, st.after]) if (v) vs.remove(v);
    st.before = st.after = null;
    st.row = r;
    const c = centres(r);
    if (st.view !== 'after') st.before = place(r, c.before, true);
    if (st.view !== 'before') st.after = place(r, c.after, false);
    if (st.walk) deckWalk.v = st.after ?? st.before;
    if (!keepCamera) reframe(r);
    setWalk(false);
    refresh();
    await stabilize();
  };
  // one staging at a time: a click during a rebuild queues behind it
  let chain: Promise<unknown> = Promise.resolve();
  const serial = (fn: () => Promise<void>): Promise<void> => {
    const run = chain.then(fn, fn);
    chain = run.catch((e) => {
      console.error('[hangar]', e);
      statusEl.textContent = String((e as Error).message ?? e);
    });
    return run;
  };
  const show = (id: string, o: ShowOpts = {}) => serial(async () => {
    if (o.view) st.view = o.view;
    if (o.wreck !== undefined) st.wreck = o.wreck;
    if (o.water !== undefined && o.water !== st.water) {
      st.water = o.water;
      surface(st.water ? 't_water_dp' : 't_concrete');
    }
    await stage(rowOf(id));
    for (const k of ['yaw', 'pitch', 'dist'] as const) if (o[k] !== undefined) orbit[k] = o[k]!;
    if (o.walk !== undefined) setWalk(o.walk);
    if (o.walk && o.yaw !== undefined) p.yaw = o.yaw;
    await frame();
  });

  /** Walk mode: the survivor stands in (or by) the new model so interiors and hidden roofs can be checked. */
  function setWalk(on: boolean): void {
    st.walk = on;
    deckWalk.v = on ? st.after ?? st.before : null;
    renderer.rig.orbit = on ? null : orbit;
    renderer.rig.mode = 'first';
    const v = st.after ?? st.before;
    if (on && v && st.row) {
      const [wx, wy] = v.mountToWorld(st.row.cx, st.row.cy);
      Object.assign(p, { x: wx, y: wy, z: 0, yaw: Math.PI / 2, pitch: 0 });
    } else if (!on) {
      // Out of walk mode the survivor waits just off the nose: outside both copies (standing
      // in one hides its roof) but close, because the distance LOD (no interiors, coarser
      // detail past 50 m) is measured from the survivor, not the orbit camera.
      Object.assign(p, { x: PAD.cx + 0.5 + (st.row ? st.row.len / 2 + 1.5 : 0), y: PAD.cy + 0.5, z: 0 });
    }
  }

  // ------------------------------------------------------------------ page
  const listEl = h('div', { class: 'hg-list' });
  const statusEl = h('div', { class: 'hg-status' });
  const titleEl = h('div', { class: 'hg-title' });
  const search = h('input', { class: 'hg-search', attrs: { type: 'search', placeholder: 'Filter…', 'data-testid': 'hangar-filter' } });
  const btn = (label: string, on: () => void, id: string) => h('button', { class: 'hg-btn', text: label, attrs: { 'data-id': id }, on: { click: on } });
  const setView = (v: View) => serial(async () => {
    st.view = v;
    if (st.row) await stage(st.row);
  });
  const toggleWreck = () => serial(async () => {
    st.wreck = !st.wreck;
    if (st.row) await stage(st.row, true);
  });
  const toggleWater = () => serial(async () => {
    st.water = !st.water;
    surface(st.water ? 't_water_dp' : 't_concrete');
    refresh();
    await stabilize();
  });
  const toggleAll = () => {
    st.all = !st.all;
    refresh();
  };
  const bar = h('div', { class: 'hg-bar' },
    btn('Side by side (1)', () => void setView('both'), 'both'), btn('Before (2)', () => void setView('before'), 'before'), btn('After (3)', () => void setView('after'), 'after'),
    h('span', { class: 'hg-sep' }),
    btn('Wrecked (W)', () => void toggleWreck(), 'wreck'), btn('On water (O)', () => void toggleWater(), 'water'), btn('Walk inside (I)', () => { setWalk(!st.walk); refresh(); }, 'walk'), btn('Reset camera (R)', () => { if (st.row) reframe(st.row); }, 'reset'),
    h('span', { class: 'hg-sep' }),
    btn('Unchanged vehicles too', toggleAll, 'all'),
  );
  const labels = { before: h('div', { class: 'hg-tag', text: 'BEFORE' }), after: h('div', { class: 'hg-tag hg-tag-after', text: 'AFTER' }) };
  const root = h('div', { class: 'hg-root', attrs: { id: 'hangar' } },
    h('div', { class: 'hg-side' }, h('div', { class: 'hg-head', text: 'Vehicle hangar' }), search, listEl,
      h('div', { class: 'hg-hint', text: '↑/↓ vehicle · drag to orbit · wheel to zoom · I walk inside (WASD, drag to look)' })),
    h('div', { class: 'hg-top' }, titleEl, bar, statusEl),
    labels.before, labels.after,
  );
  document.body.append(root);
  if (params.get('ui') === '0') root.classList.add('hg-bare');

  const visibleRows = () => rows.filter((r) => (st.all || r.group !== 'Unchanged') && (!st.filter || `${r.id} ${r.name}`.toLowerCase().includes(st.filter)));
  function refresh(): void {
    listEl.replaceChildren();
    const vis = visibleRows();
    for (const g of GROUPS) {
      const list = vis.filter((r) => r.group === g);
      if (!list.length) continue;
      listEl.append(h('div', { class: 'hg-group', text: `${g} (${list.length})` }));
      for (const r of list) {
        const el = h('button', { class: `hg-row${r === st.row ? ' on' : ''}`, attrs: { 'data-proto': r.id }, on: { click: () => void show(r.id) } },
          h('span', { text: r.name }), h('span', { class: 'hg-id', text: `${r.id} · ${r.len}×${r.wid}` }));
        listEl.append(el);
      }
    }
    if (!vis.length) listEl.append(h('div', { class: 'hg-group', text: 'Nothing matches' }));
    listEl.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
    titleEl.textContent = st.row ? `${st.row.name} — ${st.row.id} (${st.row.group}, ${st.row.len} × ${st.row.wid} cells)${st.wreck ? ', wrecked' : ''}` : '';
    for (const b of bar.querySelectorAll('button')) {
      const id = b.getAttribute('data-id');
      b.classList.toggle('on', id === st.view || (id === 'wreck' && st.wreck) || (id === 'water' && st.water) || (id === 'walk' && st.walk) || (id === 'all' && st.all));
    }
  }
  search.addEventListener('input', () => {
    st.filter = search.value.trim().toLowerCase();
    refresh();
  });

  // ------------------------------------------------------------------ camera and keys
  const view = renderer.three.domElement;
  let drag: { x: number; y: number } | null = null;
  view.addEventListener('mousedown', (e) => void (drag = { x: e.clientX, y: e.clientY }));
  view.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('mouseup', () => void (drag = null));
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    const dx = (e.clientX - drag.x) * 0.005, dy = (e.clientY - drag.y) * 0.005;
    drag = { x: e.clientX, y: e.clientY };
    if (st.walk) {
      p.yaw += dx;
      p.pitch = Math.max(-1.45, Math.min(1.45, p.pitch - dy));
    } else {
      orbit.yaw += dx;
      orbit.pitch = Math.max(-1.5, Math.min(0.1, orbit.pitch - dy));
    }
  });
  view.addEventListener('wheel', (e) => {
    e.preventDefault();
    orbit.dist = Math.max(1.2, Math.min(140, orbit.dist * Math.exp(e.deltaY * 0.001)));
  }, { passive: false });
  const held = new Set<string>();
  const step = (d: number) => {
    const vis = visibleRows();
    if (!vis.length) return;
    const i = st.row ? vis.indexOf(st.row) : -1;
    void show(vis[Math.max(0, Math.min(vis.length - 1, i + d))].id);
  };
  window.addEventListener('keydown', (e) => {
    if (e.target === search) return;
    held.add(e.code);
    if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
      e.preventDefault();
      step(e.code === 'ArrowDown' ? 1 : -1);
    } else if (e.code === 'Digit1') void setView('both');
    else if (e.code === 'Digit2') void setView('before');
    else if (e.code === 'Digit3') void setView('after');
    else if (e.code === 'KeyW' && !st.walk) void toggleWreck();
    else if (e.code === 'KeyO') void toggleWater();
    else if (e.code === 'KeyI') {
      setWalk(!st.walk);
      refresh();
    } else if (e.code === 'KeyR' && st.row) reframe(st.row);
  });
  window.addEventListener('keyup', (e) => void held.delete(e.code));

  const tmp = new THREE.Vector3();
  const tag = (el: HTMLElement, v: Vehicle | null) => {
    const on = !!v && !st.walk && st.view === 'both' && !!st.row;
    el.style.display = on ? '' : 'none';
    if (!on) return;
    const [wx, wy] = v!.mountToWorld(st.row!.cx, st.row!.cy);
    tmp.set(wx, v!.z * LEVEL_HEIGHT, wy).project(renderer.rig.camera);
    const r = view.getBoundingClientRect();
    el.style.left = `${r.left + ((tmp.x + 1) / 2) * r.width}px`;
    el.style.top = `${Math.min(r.bottom - 30, r.top + ((1 - tmp.y) / 2) * r.height + 24)}px`;
  };
  let last = performance.now();
  const tick = (now: number) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (st.walk && held.size) {
      const sp = (held.has('ShiftLeft') || held.has('ShiftRight') ? 10 : 3) * dt;
      const f = (held.has('KeyW') ? 1 : 0) - (held.has('KeyS') ? 1 : 0), s = (held.has('KeyD') ? 1 : 0) - (held.has('KeyA') ? 1 : 0);
      p.x += (Math.sin(p.yaw) * f + Math.cos(p.yaw) * s) * sp;
      p.y += (-Math.cos(p.yaw) * f + Math.sin(p.yaw) * s) * sp;
    }
    tag(labels.before, st.before);
    tag(labels.after, st.after);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  (window as unknown as { hangar: unknown }).hangar = {
    show,
    rows: () => rows.map((r) => ({ ...r })),
    state: () => ({ proto: st.row?.id ?? null, view: st.view, wreck: st.wreck, water: st.water, walk: st.walk, orbit: { ...orbit } }),
  };
  setWalk(false);
  refresh();
  const first = params.get('proto') ?? visibleRows()[0]?.id ?? rows[0].id;
  await show(first);
}
