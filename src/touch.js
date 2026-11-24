import { portal } from './portal.js';

/**
 * On-screen controls for phones and tablets. Every button presses the same key the keyboard
 * would, so the touch layout can never drift out of step with the real controls.
 */
export const isTouchDevice = () => {
  const forced = new URLSearchParams(location.search).get('touch');
  if (forced !== null) return forced !== '0';
  let pref = null;
  try { pref = localStorage.getItem('rs_touch'); } catch (e) { pref = null; }
  if (pref === '1') return true;
  if (pref === '0') return false;
  if (portal.device) return portal.device !== 'desktop';     // on a portal, its device report beats guessing from the screen
  return matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0;
};

export class TouchUI {
  constructor(game) {
    this.g = game;
    const el = (this.el = document.getElementById('touch'));
    el.hidden = false;
    document.getElementById('hud').classList.add('touch');
    const sp = game.spec, sep = sp.controller !== 'combined' && !game.simple;
    el.innerHTML = `
      <div class="tl">
        <button data-k=" " data-hold class="big horn">HORN</button>
        <button data-k="Enter" class="doors">DOORS</button>
        <div class="row"><button data-k="x">ACK</button><button data-k="r">REV ▲</button><button data-k="f">REV ▼</button></div>
        ${sep ? '<div class="row"><button data-k="q" data-rep>BRAKE −</button><button data-k="e" data-rep>BRAKE +</button></div>' : ''}
        ${sep && sp.brakeSystem !== 'ep' ? '<div class="row"><button data-k="[" data-rep>LOCO −</button><button data-k="]" data-rep>LOCO +</button></div>' : ''}
        ${sep && sp.dynNotches ? '<div class="row"><button data-k="a" data-rep>DYN −</button><button data-k="d" data-rep>DYN +</button></div>' : ''}
      </div>
      <div class="tr">
        <button data-k="w" data-rep class="big up">▲<small>${sep ? 'POWER +' : 'POWER'}</small></button>
        <div id="touchNotch">N</div>
        <button data-k="s" data-rep class="big down">▼<small>${sep ? 'POWER −' : 'BRAKE'}</small></button>
      </div>
      <div class="tt"><button data-k="c">CAM</button><button data-k="p">❚❚</button>${game.assist ? '' : '<button data-k="z">RESET</button>'}<button data-k="Backspace" class="emg">EMERGENCY</button></div>`;
    const fire = (key, type = 'keydown') => dispatchEvent(new KeyboardEvent(type, { key }));
    for (const b of el.querySelectorAll('button')) {
      const key = b.dataset.k;
      let timer = 0;
      const down = (e) => {
        e.preventDefault(); e.stopPropagation();
        b.classList.add('on');
        fire(key);
        if ('rep' in b.dataset) { clearInterval(timer); timer = setInterval(() => fire(key), 230); }
        try { navigator.vibrate?.(8); } catch (err) { /* not allowed */ }
      };
      const up = (e) => {
        e.preventDefault();
        b.classList.remove('on');
        clearInterval(timer);
        if ('hold' in b.dataset) fire(key, 'keyup');
      };
      b.addEventListener('pointerdown', down);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('pointerleave', up);
      b.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    this.notch = document.getElementById('touchNotch');
  }
  update(label, braking) {
    if (this.notch.textContent !== label) this.notch.textContent = label;
    this.notch.className = braking ? 'brk' : label === 'N' || label === 'IDLE' ? '' : 'pwr';
  }
  /** Full screen + landscape, where the browser allows it. Must run inside a tap. */
  static async goFullscreen() {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      await screen.orientation?.lock?.('landscape');
    } catch (e) { /* desktop browsers and iOS refuse: the game still works */ }
  }
}
