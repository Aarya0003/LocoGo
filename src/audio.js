import { clamp } from './util.js';

/** Fully procedural train audio (no samples). */
export class TrainAudio {
  constructor(spec, route, opts = {}) {
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    const c = this.ctx;
    this.spec = spec; this.route = route;
    this.master = c.createGain(); this.master.gain.value = 0.7;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
    this.master.connect(comp).connect(c.destination);
    this.inCab = true;
    this.cabFilter = c.createBiquadFilter(); this.cabFilter.type = 'lowpass'; this.cabFilter.frequency.value = 2400;
    this.cabFilter.connect(this.master);
    const out = this.cabFilter;
    const noiseBuf = (type) => {
      const len = c.sampleRate * 2, b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        if (type === 'brown') { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w;
      }
      return b;
    };
    this.white = noiseBuf('white'); this.brown = noiseBuf('brown');
    const loop = (buf) => { const s = c.createBufferSource(); s.buffer = buf; s.loop = true; s.start(); return s; };
    // rolling rumble
    this.rumble = c.createGain(); this.rumble.gain.value = 0;
    const rf = c.createBiquadFilter(); rf.type = 'lowpass'; rf.frequency.value = 180;
    loop(this.brown).connect(rf).connect(this.rumble).connect(out);
    // wind / air
    this.wind = c.createGain(); this.wind.gain.value = 0;
    this.windF = c.createBiquadFilter(); this.windF.type = 'bandpass'; this.windF.Q.value = 0.6; this.windF.frequency.value = 500;
    loop(this.white).connect(this.windF).connect(this.wind).connect(out);
    // flange squeal in curves
    this.squeal = c.createGain(); this.squeal.gain.value = 0;
    const sq = c.createOscillator(); sq.type = 'sine'; sq.frequency.value = 3100; sq.start();
    const sqm = c.createOscillator(); sqm.frequency.value = 7; const sqmg = c.createGain(); sqmg.gain.value = 140; sqm.connect(sqmg).connect(sq.frequency); sqm.start();
    sq.connect(this.squeal).connect(out);
    // brake hiss
    this.hiss = c.createGain(); this.hiss.gain.value = 0;
    const hf = c.createBiquadFilter(); hf.type = 'highpass'; hf.frequency.value = 2500;
    loop(this.white).connect(hf).connect(this.hiss).connect(out);
    // brake shoe grind at low speed
    this.grind = c.createGain(); this.grind.gain.value = 0;
    const gf = c.createBiquadFilter(); gf.type = 'bandpass'; gf.frequency.value = 1700; gf.Q.value = 8;
    loop(this.white).connect(gf).connect(this.grind).connect(out);
    // compressor thump
    this.comp = c.createGain(); this.comp.gain.value = 0;
    const cf = c.createBiquadFilter(); cf.type = 'lowpass'; cf.frequency.value = 400;
    const cl = c.createOscillator(); cl.type = 'square'; cl.frequency.value = 13; const clg = c.createGain(); clg.gain.value = 0.5;
    const compAmp = c.createGain(); compAmp.gain.value = 0.5; cl.connect(clg).connect(compAmp.gain); cl.start();
    loop(this.brown).connect(cf).connect(compAmp).connect(this.comp).connect(out);
    // transformer hum (electric)
    this.hum = c.createGain(); this.hum.gain.value = 0;
    if (spec.sound.hum) {
      const h = c.createOscillator(); h.type = 'sawtooth'; h.frequency.value = spec.sound.hum;
      const hl = c.createBiquadFilter(); hl.type = 'lowpass'; hl.frequency.value = 300;
      h.connect(hl).connect(this.hum).connect(out); h.start();
    }
    // traction motor / inverter tones
    this.motor = c.createGain(); this.motor.gain.value = 0;
    this.motor.connect(out);
    this.tones = [];
    const mk = (type, g) => { const o = c.createOscillator(); o.type = type; const gg = c.createGain(); gg.gain.value = g; o.connect(gg).connect(this.motor); o.start(); this.tones.push({ o, g: gg }); return o; };
    if (spec.sound.motor === 'diesel') {
      // prime mover: firing frequency + harmonics + turbo whine
      this.eng = mk('sawtooth', 0.5); this.eng2 = mk('square', 0.18); this.turbo = mk('sine', 0.0);
      const lf = c.createBiquadFilter(); lf.type = 'lowpass'; lf.frequency.value = 900;
      this.motor.disconnect(); this.motor.connect(lf).connect(out);
      this.engNoise = c.createGain(); this.engNoise.gain.value = 0.15;
      const enf = c.createBiquadFilter(); enf.type = 'lowpass'; enf.frequency.value = 220;
      loop(this.brown).connect(enf).connect(this.engNoise).connect(this.motor);
      this.motor.gain.value = 0.25;
    } else {
      this.carrier = mk('sawtooth', 0.12); this.mt1 = mk('triangle', 0.3); this.mt2 = mk('sine', 0.18);
      const bp = c.createBiquadFilter(); bp.type = 'highpass'; bp.frequency.value = 160;
      this.motor.disconnect(); this.motor.connect(bp).connect(out);
    }
    // horn
    this.horn = c.createGain(); this.horn.gain.value = 0;
    const hfil = c.createBiquadFilter(); hfil.type = 'lowpass'; hfil.frequency.value = 2600;
    this.horn.connect(hfil).connect(this.master);
    const chords = { in: [311, 370], jp: [349, 440, 523], de: [370, 466], us: [277.2, 329.6, 392, 440, 554.4] };
    const hd = opts.horn && opts.horn.id !== 'stock' ? opts.horn : null;
    this.hornMelody = hd?.melody || null;
    for (const f of hd?.notes || chords[spec.sound.horn] || [400]) {
      const o = c.createOscillator(); o.type = hd?.wave || 'sawtooth'; o.frequency.value = f;
      const v = c.createOscillator(); v.frequency.value = 5.5; const vg = c.createGain(); vg.gain.value = f * 0.004; v.connect(vg).connect(o.frequency); v.start();
      const g = c.createGain(); g.gain.value = 0.22; o.connect(g).connect(this.horn); o.start();
    }
    this.jointAcc = 0;
    this.jointSpacing = route.env === 'mumbai' ? 13 : route.env === 'arizona' ? 39 : 0;
    this.lastS = null;
  }

  resume() { if (this.ctx.state !== 'running') this.ctx.resume(); }
  setMuted(m) { this.master.gain.setTargetAtTime(m ? 0 : 0.7, this.ctx.currentTime, 0.05); }
  setCab(inCab) { this.inCab = inCab; this.cabFilter.frequency.setTargetAtTime(inCab ? 2400 : 9000, this.ctx.currentTime, 0.2); }

  hornOn(on) {
    if (this.hornMelody) {
      clearInterval(this._mel);
      if (on) { let i = 0; const play = () => this.beep(this.hornMelody[i++ % this.hornMelody.length], 0.16, 0.2, 'sawtooth'); play(); this._mel = setInterval(play, 170); }
      return;
    }
    this.horn.gain.setTargetAtTime(on ? 0.5 : 0, this.ctx.currentTime, on ? 0.04 : 0.12);
  }
  thunder() {
    const c = this.ctx, t = c.currentTime;
    const s = c.createBufferSource(); s.buffer = this.brown; s.loop = true;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 170;
    const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1.6, t + 0.06); g.gain.exponentialRampToValueAtTime(0.4, t + 0.6); g.gain.exponentialRampToValueAtTime(0.001, t + 3.2);
    s.connect(f).connect(g).connect(this.master); s.start(t, Math.random()); s.stop(t + 3.3);
  }
  /** A startled moo / bleat. */
  animal() {
    const c = this.ctx, t = c.currentTime;
    const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(205, t); o.frequency.linearRampToValueAtTime(150, t + 0.25); o.frequency.linearRampToValueAtTime(128, t + 0.95);
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 520; f.Q.value = 1.6;
    const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.3, t + 0.08); g.gain.setValueAtTime(0.3, t + 0.7); g.gain.linearRampToValueAtTime(0, t + 1.0);
    o.connect(f).connect(g).connect(this.master); o.start(t); o.stop(t + 1.05);
  }
  _chuff(vol) {
    const c = this.ctx, t = c.currentTime;
    const s = c.createBufferSource(); s.buffer = this.white;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 430; f.Q.value = 0.8;
    const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.015); g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    s.connect(f).connect(g).connect(this.cabFilter); s.start(t, Math.random()); s.stop(t + 0.18);
  }

  click(vol = 0.5, freq = 900) {
    const c = this.ctx, t = c.currentTime;
    const s = c.createBufferSource(); s.buffer = this.white;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.4;
    const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    s.connect(f).connect(g).connect(this.cabFilter);
    s.start(t, Math.random()); s.stop(t + 0.12);
  }
  beep(freq = 1000, dur = 0.25, vol = 0.25, type = 'square') {
    const c = this.ctx, t = c.currentTime;
    const o = c.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.01); g.gain.setValueAtTime(vol, t + dur - 0.02); g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  }
  chime(notes, step = 0.32, vol = 0.18) {
    const c = this.ctx, t0 = c.currentTime;
    notes.forEach((f, i) => {
      const t = t0 + i * step;
      const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const o2 = c.createOscillator(); o2.type = 'sine'; o2.frequency.value = f * 2.01;
      const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + step * 2.6);
      const g2 = c.createGain(); g2.gain.value = 0.25;
      o.connect(g); o2.connect(g2).connect(g); g.connect(this.master);
      o.start(t); o2.start(t); o.stop(t + step * 3); o2.stop(t + step * 3);
    });
  }
  doorSound(open) {
    const c = this.ctx, t = c.currentTime;
    const s = c.createBufferSource(); s.buffer = this.white;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = open ? 1800 : 1200; f.Q.value = 0.8;
    const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.25, t + 0.05); g.gain.exponentialRampToValueAtTime(0.001, t + 1.4);
    s.connect(f).connect(g).connect(this.master); s.start(t); s.stop(t + 1.5);
    setTimeout(() => this.click(0.6, 400), open ? 1200 : 1500);
  }
  departureCue() {
    const env = this.route.env;
    if (env === 'tokyo') this.chime([784, 659, 523, 659, 784, 1047, 988, 784], 0.28, 0.14);
    else if (env === 'mumbai') { this.beep(2100, 0.12, 0.2, 'triangle'); setTimeout(() => this.beep(2100, 0.12, 0.2, 'triangle'), 260); }
    else if (env === 'rhine') this.beep(2800, 0.6, 0.12, 'sine');
  }

  update(dt, st) {
    const c = this.ctx, now = c.currentTime;
    const v = Math.abs(st.v), kmh = v * 3.6, sp = this.spec;
    const set = (p, x, tc = 0.08) => p.setTargetAtTime(x, now, tc);
    set(this.rumble.gain, clamp(v / 30, 0, 1) * 0.55);
    set(this.wind.gain, clamp(Math.pow(v / 60, 1.6), 0, 1) * (this.inCab ? 0.35 : 0.6));
    set(this.windF.frequency, 300 + v * 18);
    set(this.squeal.gain, clamp((Math.abs(st.curv) * 1000 - 1.1) * 0.12, 0, 0.08) * clamp((v - 2) / 6, 0, 1) * (st.curv && 1 / Math.abs(st.curv) < 700 ? 1 : 0));
    set(this.hiss.gain, clamp(st.bpRate * -0.25, 0, 0.35) + (st.release ? 0.04 : 0));
    set(this.grind.gain, clamp(st.bc / 3.8, 0, 1) * clamp(1 - kmh / 25, 0, 1) * (kmh > 0.5 ? 0.12 : 0));
    set(this.comp.gain, st.compressor ? 0.12 : 0, 0.3);
    set(this.hum.gain, sp.sound.hum ? 0.03 + clamp(Math.abs(st.powerKW) / (sp.Pmax || 1), 0, 1) * 0.06 : 0);
    if (sp.sound.motor === 'diesel') {
      const fire = (st.rpm / 60) * 8;
      set(this.eng.frequency, fire); set(this.eng2.frequency, fire * 0.5);
      set(this.turbo.frequency, 400 + Math.pow(st.rpm / 1050, 2) * 3200);
      set(this.tones[2].g.gain, clamp((st.rpm - 600) / 450, 0, 1) * 0.05);
      set(this.motor.gain, 0.18 + clamp((st.rpm - 318) / 732, 0, 1) * 0.35);
      set(this.engNoise.gain, 0.12 + clamp((st.rpm - 318) / 732, 0, 1) * 0.3);
    } else {
      const load = clamp((st.te + st.db) / (sp.TEmax * 1000 * 0.6), 0, 1);
      // asynchronous carrier at low speed, then stepped synchronous modes, then quiet one-pulse
      let carrier;
      if (kmh < 12) carrier = sp.sound.motor === 'vvvf_jp' ? 1050 : 780;
      else if (kmh < 30) carrier = 300 + kmh * 27;
      else if (kmh < 55) carrier = 200 + kmh * 16;
      else carrier = kmh * 9;
      const mf = 30 + kmh * (sp.sound.motor === 'vvvf_jp' ? 14 : sp.sound.motor === 'loco_de' ? 7.5 : 11);
      set(this.carrier.frequency, carrier, 0.03);
      set(this.mt1.frequency, mf, 0.03); set(this.mt2.frequency, mf * 2.02, 0.03);
      set(this.tones[0].g.gain, kmh < 70 ? 0.12 : 0.03);
      set(this.motor.gain, load * (sp.sound.motor === 'loco_de' ? 0.32 : 0.28) * (kmh < 0.3 && st.te < 1 ? 0 : 1) * (sp.sound.motor === 'steam' ? 0 : 1), 0.06);
    }
    // rail joints / turnouts: two clicks per bogie
    if (this.lastS === null) this.lastS = st.s;
    let ds = st.s - this.lastS; this.lastS = st.s;
    if (Math.abs(ds) > 50) ds = 0;                     // a jump (new run, retry) is not 50 m of rail joints
    if (sp.sound.motor === 'steam' && v > 0.15) {
      // four exhaust beats per turn of the driving wheels
      this.chuffAcc = (this.chuffAcc || 0) + Math.abs(ds);
      if (this.chuffAcc > 0.55) { this.chuffAcc = 0; this._chuff(0.12 + clamp(st.te / (sp.TEmax * 600), 0, 1) * 0.5); }
    }
    if (this.jointSpacing && v > 0.5) {
      this.jointAcc += Math.abs(ds);
      if (this.jointAcc > this.jointSpacing) {
        this.jointAcc -= this.jointSpacing;
        const vol = clamp(0.15 + v / 40, 0, 0.6);
        const wb = 2.5 / Math.max(v, 1) * 1000;
        this.click(vol, 700);
        setTimeout(() => this.click(vol * 0.9, 760), wb);
        setTimeout(() => this.click(vol * 0.7, 680), (14.6 / Math.max(v, 1)) * 1000);
        setTimeout(() => this.click(vol * 0.65, 720), ((14.6 + 2.5) / Math.max(v, 1)) * 1000);
      }
    }
    if (st.joint) { const vol = clamp(0.2 + v / 30, 0, 0.7); this.click(vol, 600); setTimeout(() => this.click(vol, 650), (2.5 / Math.max(v, 1)) * 1000); }
  }
}
