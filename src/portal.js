/**
 * Game-portal glue. The CrazyGames build (tools/package.js) sets window.RAILSIM_PORTAL = 'crazygames' and loads
 * their SDK in index.html. There this module reports loading and gameplay to the portal, follows its mute
 * setting, asks it what device the player is on and makes challenge links that open the game on the portal.
 * Everywhere else (GitHub Pages, itch.io, the dev server) every call does nothing.
 */
const sdk = () => window.CrazyGames?.SDK;

export const portal = {
  name: window.RAILSIM_PORTAL || '',
  on: false,            // the portal SDK initialised and is usable
  device: null,         // 'desktop' | 'tablet' | 'mobile' when the portal says so
  muted: false,         // the portal asked for silence; this wins over the game's own sound setting
  _playing: false,
  _muteFns: [],

  async init() {
    if (this.name !== 'crazygames' || !sdk()) return;
    try {
      // never keep the menu waiting on the portal for more than a few seconds
      await Promise.race([sdk().init(), new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 6000))]);
      if (sdk().environment === 'disabled') return;      // not on a CrazyGames page: every SDK call would throw
      this.on = true;
      this.device = sdk().user?.systemInfo?.device?.type || null;
      const apply = (s) => {
        const m = !!s?.muteAudio;
        if (m === this.muted) return;
        this.muted = m;
        for (const f of this._muteFns) f(m);
      };
      apply(sdk().game.settings);
      sdk().game.addSettingsChangeListener(apply);
    } catch (e) {
      this.on = false;
      console.warn('Portal SDK not available:', e?.message || e);
    }
  },
  _call(fn) {
    if (!this.on) return undefined;
    try { return fn(sdk()); } catch (e) { return undefined; }   // a portal hiccup must never break the game
  },
  loadingStart() { this._call((s) => s.game.loadingStart()); },
  loadingStop() { this._call((s) => s.game.loadingStop()); },
  /** Call every frame with whether the player is driving; the portal only hears the changes. */
  playing(on) {
    on = !!on;
    if (on === this._playing) return;
    this._playing = on;
    this._call((s) => (on ? s.game.gameplayStart() : s.game.gameplayStop()));
  },
  /** A proud moment (new record, gold medal). The portal asks for this to be used sparingly. */
  happy() { this._call((s) => s.game.happytime()); },
  onMute(fn) { this._muteFns.push(fn); },
  /** The portal shows its own full-screen button; a game's own one is not allowed there. */
  get ownsFullscreen() { return this.name === 'crazygames'; },
  inviteParam(k) { return this._call((s) => s.game.getInviteParam(k)) || null; },
  async inviteLink(params) {
    if (!this.on) return null;
    try { return (await sdk().game.inviteLink(params)) || null; } catch (e) { return null; }
  },
};
