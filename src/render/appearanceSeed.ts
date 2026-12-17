// Gallery fixtures can choose cosmetic variants without resetting gameplay identity.
// Weak keys disappear with the creature and never enter save data or combat targeting.
const overrides = new WeakMap<object, number>();
export function appearanceSeed(creature: { uid: number }): number {
  return overrides.get(creature) ?? creature.uid;
}
export function setAppearanceSeed(creature: object, seed: number): void {
  overrides.set(creature, seed >>> 0);
}

/** Hash a uid to 0..1 (per-creature animation offset). */
export function seedOf(uid: number): number {
  const x = Math.sin(uid * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}
