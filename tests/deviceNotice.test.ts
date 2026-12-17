import { describe, expect, it } from 'vitest';
import { shouldShowDeviceNotice, type DeviceSignals } from '../src/ui/deviceNotice';

const phone: DeviceSignals = { anyFinePointer: false, primaryCoarse: true, touchPoints: 5, override: null, dismissed: false };
const desktop: DeviceSignals = { anyFinePointer: true, primaryCoarse: false, touchPoints: 0, override: null, dismissed: false };

describe('shouldShowDeviceNotice', () => {
  it('shows on a touch-only phone', () => expect(shouldShowDeviceNotice(phone)).toBe(true));
  it('skips a desktop', () => expect(shouldShowDeviceNotice(desktop)).toBe(false));
  it('skips a tablet with a mouse attached', () => expect(shouldShowDeviceNotice({ ...phone, anyFinePointer: true })).toBe(false));
  it('skips a touchscreen laptop', () => expect(shouldShowDeviceNotice({ ...desktop, touchPoints: 10 })).toBe(false));
  it('skips a coarse report with no touch points', () => expect(shouldShowDeviceNotice({ ...phone, touchPoints: 0 })).toBe(false));
  it('remembers Try anyway', () => expect(shouldShowDeviceNotice({ ...phone, dismissed: true })).toBe(false));
  it('?device= overrides everything', () => {
    expect(shouldShowDeviceNotice({ ...desktop, override: 'touch' })).toBe(true);
    expect(shouldShowDeviceNotice({ ...phone, override: 'desktop' })).toBe(false);
    expect(shouldShowDeviceNotice({ ...phone, dismissed: true, override: 'touch' })).toBe(true);
  });
  it('rejects unknown ?device= values', () => expect(() => shouldShowDeviceNotice({ ...desktop, override: 'phone' })).toThrow(/device=phone/));
});
