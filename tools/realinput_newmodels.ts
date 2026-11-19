// Real-input scenario for the vehicles that got models in 2026-11 (docs/VEHICLES.md "Aircraft,
// boats, rail, light rigs and tankers"): a quad bike, a golf cart and the open-wheel racer are
// each put on a road and driven with real W / space / V / e presses through xdotool. `cdda.*`
// only sets the scene (the vehicle at the wheel on a clear road) and reads the result. Checks:
// it is still a frame template (collision is the cells), it pulls away and covers ground, the
// chase camera frames it, and `e` gets the driver out. Plugged into tools/realinput.ts
// (run: --only newmodels).

import type { DriveCtx } from './realinput_drive';

type Scenario = [name: string, what: string, run: () => Promise<void>];

const CASES: [proto: string, holdMs: number, minRun: number][] = [
  ['quad_bike', 3500, 8],
  ['golf_cart', 4000, 5],
  ['formula1_car', 3000, 10],
];

export function newModelScenarios(c: DriveCtx): Scenario[] {
  const { js, check, shot, sleep } = c;
  return [
    ['newmodels', 'vehicle models of 2026-11: a quad bike, a golf cart and the open-wheel racer driven down a road (pulls away, chase camera, e gets out)', async () => {
      for (const [proto, holdMs, minRun] of CASES) {
        const set = await js<Record<string, any> | string>(`(() => {
          const vs = cdda.vehicleSystem;
          if (vs.driving) { vs.driving.velocity = 0; vs.releaseControls(); }
          const r = cdda.roadTrip(${JSON.stringify(proto)});
          if (!r) return 'no straight road';
          const v = vs.driving;
          if (!v) return 'not at the wheel';
          for (const o of [...vs.list]) if (o !== v && Math.hypot(o.x - v.x, o.y - v.y) < 90) vs.remove(o);
          cdda.clearMonsters();
          window.__nm = { x0: v.x, y0: v.y };
          return { proto: v.protoId, template: v.template, parts: v.parts.length };
        })()`);
        if (!check(`${proto}: at the wheel on a road`, typeof set !== 'string', set)) continue;
        const s = set as Record<string, any>;
        check(`${proto}: a frame template (the cells are the collision)`, String(s.template).startsWith('frame'), s.template);
        await c.toGameplay();
        await sleep(600);
        for (let i = 0; i < 4 && (await js<string>(`cdda.renderer.rig.mode`)) !== 'third'; i++) { await c.x().key('v'); await sleep(250); }
        await shot(`newmodels-${proto}-start`);
        await c.x().hold('w', holdMs);
        const run = await js<{ d: number; v: number; driving: boolean }>(`(() => { const v = cdda.vehicleSystem.driving, s = window.__nm; return { d: v ? Math.hypot(v.x - s.x0, v.y - s.y0) : -1, v: v ? v.velocity : 0, driving: !!v }; })()`);
        check(`${proto}: W pulls away and covers ${minRun} m`, run.driving && run.d >= minRun, run);
        await shot(`newmodels-${proto}-moving`);
        for (let i = 0; i < 12 && Math.abs(await js<number>(`cdda.vehicleSystem.driving?.velocity ?? 0`)) > 0.2; i++) await c.x().hold('space', 400);
        check(`${proto}: space brings it to a stop`, Math.abs(await js<number>(`cdda.vehicleSystem.driving?.velocity ?? 0`)) <= 0.2);
        await c.x().key('e');
        await sleep(900);
        // an open rig has no door to walk to: e at the driver's place is the way out
        for (let i = 0; i < 3 && (await js<boolean>(`!!cdda.vehicleSystem.driving || !!cdda.vehicleSystem.stations.view()`)); i++) { await c.x().key('e'); await sleep(900); }
        check(`${proto}: e gets the driver out`, !(await js<boolean>(`!!cdda.vehicleSystem.driving || !!cdda.vehicleSystem.stations.view()`)));
        await shot(`newmodels-${proto}-out`);
      }
    }],
  ];
}
