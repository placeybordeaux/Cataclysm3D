// "This game needs a keyboard and mouse" notice for phones and touch-only tablets
// (docs/MOBILE.md has the reasoning for not building a touch interface).
//
// It runs before the game data downloads (tens of MB) so a phone visitor isn't made to wait
// for a game they can't play, and it never blocks: "Try anyway" carries on and is remembered.
// A tablet with a mouse attached reports a fine pointer and never sees it.
//
// ?device=touch shows it on any machine (QA), ?device=desktop skips it.

import './deviceNotice.css';

const DISMISS_KEY = 'cdda3d.deviceNoticeDismissed';

export interface DeviceSignals {
  /** matchMedia('(any-pointer: fine)'): some attached pointer is a mouse/trackpad/pen. */
  anyFinePointer: boolean;
  /** matchMedia('(pointer: coarse)'): the primary pointer is a finger. */
  primaryCoarse: boolean;
  /** navigator.maxTouchPoints > 0. */
  touchPoints: number;
  /** The ?device= value, or null. */
  override: string | null;
  /** The player already chose "Try anyway". */
  dismissed: boolean;
}

/** Pure so the decision is unit-tested. Unknown ?device= values fail loudly. */
export function shouldShowDeviceNotice(s: DeviceSignals): boolean {
  if (s.override !== null) {
    if (s.override === 'touch') return true;
    if (s.override === 'desktop') return false;
    throw new Error(`?device=${s.override}: expected touch or desktop`);
  }
  if (s.dismissed) return false;
  // Both conditions: a touchscreen laptop has a coarse-capable screen but also a trackpad
  // (any-pointer: fine), and some desktop browsers misreport `pointer` with no touch points.
  return s.primaryCoarse && !s.anyFinePointer && s.touchPoints > 0;
}

function readSignals(): DeviceSignals {
  let dismissed = false;
  try {
    dismissed = localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    // storage blocked: ask every visit
  }
  return {
    anyFinePointer: matchMedia('(any-pointer: fine)').matches,
    primaryCoarse: matchMedia('(pointer: coarse)').matches,
    touchPoints: navigator.maxTouchPoints ?? 0,
    override: new URLSearchParams(location.search).get('device'),
    dismissed,
  };
}

/** Resolves when the player may continue to the game; shows the notice first if needed. */
export function deviceNoticeGate(): Promise<void> {
  if (!shouldShowDeviceNotice(readSignals())) return Promise.resolve();
  return new Promise((resolve) => {
    const url = location.origin + location.pathname;
    const el = document.createElement('div');
    el.id = 'device-notice';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-labelledby', 'dn-title');
    el.innerHTML = `
      <div class="dn-card">
        <h1 id="dn-title">Best on a computer</h1>
        <p>Cataclysm3D is a first-person survival game played with a <b>keyboard and mouse</b>:
        mouse aim, WASD movement and about fifty keyboard commands for inventory, crafting,
        driving and the rest. There are no touch controls, and the 3D world is built for
        desktop graphics.</p>
        <p>Open it on a laptop or desktop:</p>
        <div class="dn-url">${url.replace(/[&<>"]/g, '')}</div>
        <div class="dn-actions">
          <button class="dn-primary" data-act="send"></button>
          <button data-act="anyway">Try anyway</button>
        </div>
        <p class="dn-small">On a tablet? A Bluetooth keyboard and mouse may work: connect them
        and reload.</p>
      </div>`;
    const send = el.querySelector<HTMLButtonElement>('[data-act="send"]')!;
    // The share sheet is the quickest way to get the link onto another device (message,
    // email, AirDrop); without it, the clipboard.
    const canShare = typeof navigator.share === 'function';
    send.textContent = canShare ? 'Send link to my computer' : 'Copy link';
    send.addEventListener('click', () => {
      if (canShare) {
        navigator.share({ title: 'Cataclysm3D', text: 'Play Cataclysm3D on a computer', url }).catch(() => {
          // dismissed share sheet: nothing to do
        });
        return;
      }
      navigator.clipboard?.writeText(url).then(
        () => (send.textContent = 'Link copied'),
        () => (send.textContent = 'Copy failed: use the address above'),
      );
    });
    el.querySelector('[data-act="anyway"]')!.addEventListener('click', () => {
      try {
        localStorage.setItem(DISMISS_KEY, '1');
      } catch {
        // not persisted: they'll be asked again next visit
      }
      el.remove();
      resolve();
    });
    document.body.appendChild(el);
  });
}
