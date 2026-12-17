import type { Rig } from './rig';

/** Adjust a freshly built monster rig once, before it enters the appearance cache.
 * Scale attachment points with their parent so feet, wing tips and facial details
 * stay connected. Keep the base joint order for animation, picking and ragdolls. */
export function varyCreature(rig: Rig, variant: number): void {
  const v = variant % 3;
  if (!v) return;
  const { parts, shape } = rig;
  const wide = v === 1;
  const resize = (match: RegExp, x: number, y: number, z: number) => {
    const factors = [x, y, z];
    parts.forEach((p, i) => {
      if (!match.test(p.name)) return;
      for (let axis = 0; axis < 3; axis++) {
        const k = factors[axis];
        if (k === 1) continue;
        p.size[axis] *= k;
        p.center[axis] *= k;
        for (const child of parts) if (child.parent === i) child.joint[axis] *= k;
      }
    });
  };
  const contour = (match: RegExp, rounded: boolean) => {
    for (const p of parts) if (match.test(p.name)) p.shape = rounded ? 'ball' : 'bevel';
  };
  switch (shape.arch) {
    case 'quadruped':
    case 'critter':
      resize(/^body$/, wide ? 1.24 : 0.87, 1, wide ? 0.94 : 1.1);
      resize(/^leg/, wide ? 1.22 : 0.9, 1, wide ? 1.14 : 0.94);
      contour(/^(body|head|snout)$/, wide);
      for (const p of parts) {
        if (p.name === 'tail' && (shape.variant === 'canine' || shape.variant === 'feline')) {
          p.rest = [wide ? 0.85 : -0.67, 0, 0];
        }
        if (p.name === 'earL' || p.name === 'earR') {
          if (shape.variant === 'canine' && wide) p.rest = [0.1, 0, p.name === 'earL' ? 1.94 : -1.94];
          else if (!wide) p.taper = [1.1, 1, 0.28, 0.36];
        }
      }
      resize(/^ear/, wide ? 1.12 : 0.86, wide ? 0.7 : 1.32, 1);
      resize(/^tail$/, 1, 1, wide ? 0.68 : 1.23);
      resize(/^snout$/, wide ? 1.15 : 0.88, 1, wide ? 0.86 : 1.16);
      break;
    case 'insect':
      contour(/^(thorax|abdomen|head)$/, wide);
      resize(/^abdomen$/, wide ? 1.28 : 0.82, wide ? 1.1 : 0.92, wide ? 0.86 : 1.29);
      resize(/^leg.*u$/, wide ? 0.9 : 1.17, 1, 1);
      resize(/^(ant[RL]|headMand|fang)/, 1, 1, wide ? 0.67 : 1.32);
      break;
    case 'flyer':
      contour(/^(body|head|abdomen)$/, wide);
      for (const p of parts) if (/^wing[RL]$/.test(p.name)) {
        p.taperAxis = 'z';
        p.taper = wide ? [0.72, 1, 1.22, 1] : [1.18, 1, 0.46, 1];
      }
      resize(/^wing([RL]|Hind)/, wide ? 1.23 : 0.86, 1, wide ? 0.82 : 1.33);
      resize(/^(tail|abdomen)$/, wide ? 0.81 : 1.23, 1, wide ? 1.32 : 0.76);
      resize(/^headBeak/, 1, 1, wide ? 1.23 : 0.85);
      break;
    case 'serpent':
      contour(/^head$|^seg/, false);
      resize(/^seg/, wide ? 1.37 : 0.76, 1, wide ? 0.88 : 1.13);
      resize(/^head$/, wide ? 1.27 : 0.86, 1, wide ? 0.91 : 1.18);
      break;
    case 'blob':
      contour(/./, wide);
      parts[1].joint[0] += (wide ? 0.11 : -0.15) * shape.scale;
      resize(/^mass$/, wide ? 1.28 : 0.84, 1, wide ? 0.89 : 1.21);
      resize(/^top$/, wide ? 1.32 : 0.78, wide ? 0.62 : 1.38, 1);
      resize(wide ? /^lumpR/ : /^lumpL/, 1.48, 1.25, 1.18);
      break;
    case 'plant':
      contour(/^bulb$/, wide);
      for (const p of parts) if (p.name.startsWith('petal')) {
        p.taper = wide ? [0.57, 1, 1.16, 1] : [1.2, 1, 0.12, 0.35];
      }
      resize(/^stalk/, wide ? 1.28 : 0.79, 1, wide ? 1.23 : 0.88);
      resize(/^bulb$/, wide ? 1.28 : 0.88, 1, wide ? 1.28 : 0.88);
      resize(/^petal/, wide ? 1.29 : 0.71, wide ? 0.75 : 1.33, 1);
      resize(/^leaf/, wide ? 1.25 : 0.8, 1, wide ? 0.81 : 1.36);
      break;
    case 'machine':
      if (wide) contour(/^(body|head|track[RL])$/, false);
      resize(/^head$/, wide ? 1.27 : 0.86, 1, wide ? 0.94 : 1.14);
      resize(/^track/, wide ? 1.43 : 0.89, 1, wide ? 0.92 : 1.14);
      resize(/^antenna/, 1, wide ? 0.57 : 1.28, 1);
      resize(/^barrel/, wide ? 1.28 : 0.88, wide ? 1.28 : 0.88, wide ? 0.86 : 1.24);
      break;
    case 'humanoid':
    case 'lump':
      contour(/^(body|head|torso)$/, wide);
      resize(/^(body|torso|hips)$/, wide ? 1.17 : 0.88, 1, wide ? 1.12 : 0.91);
      resize(/^(leg|thigh|shin|uArm|fArm)/, wide ? 1.16 : 0.9, 1, wide ? 1.12 : 0.91);
      resize(/^head$/, wide ? 0.95 : 1.12, 1, wide ? 1.09 : 0.93);
      break;
  }
}
