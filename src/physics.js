import { clamp, G } from './util.js';

/**
 * Longitudinal train dynamics.
 *  - traction: notch-limited tractive effort, constant-power hyperbola, adhesion (Curtius–Kniffler)
 *  - resistance: Davis equation + curve resistance (Röckl) + gradient over the whole train length
 *  - brakes: electro-pneumatic (EMU), UIC graduated air brake, AAR triple valve (direct release,
 *    auxiliary reservoir depletion), regenerative/dynamic brake with low-speed fade, WSP.
 * All pressures in bar internally.
 */
export const BCMAX = 3.8;

export class TrainPhysics {
  constructor(spec, consist, trackLen) {
    this.spec = spec;
    this.mass = consist.mass * 1000;
    this.massT = consist.mass;
    this.driveMass = consist.driveMass * 1000;
    this.locoMass = consist.locoMass * 1000;
    this.length = consist.length;
    this.meff = this.mass * (spec.rotFactor || 1.06);
    this.ctrl = {};
    this.reset();
  }
  /** Back to the state of a train standing at the platform with the brakes on. */
  reset() {
    const spec = this.spec;
    this.s = 0; this.v = 0; this.a = 0;
    Object.assign(this.ctrl, { power: 0, brake: 0, dyn: 0, auto: 0, ind: 0, reverser: 0, emergency: false, emergencyHandle: false, sand: false });
    // combined controller position for EMU: -(brakeNotches+1)=EB ... 0=N ... +powerNotches
    this.master = -this.spec.brakeNotches; // start with full service
    this.mr = 8.6; this.er = 5; this.bp = 5; this.ar = 5; this.bc = BCMAX * 0.9; this.lbc = spec.brakeSystem === 'ep' ? 0 : BCMAX;
    this.releasing = false;
    this.compressor = false;
    this.te = 0; this.db = 0; this.fric = 0; this.resist = 0; this.gradeF = 0;
    this.wheelslip = false; this.wsp = false; this.rpm = 318; this.enginePower = 0;
    this.penalty = false; // safety-system brake demand (latched until reset at standstill)
    this.doorsOpen = false;
    this.ctrl.ind = spec.brakeSystem === 'ep' ? 0 : 1;
    if (spec.brakeSystem !== 'ep') { this.ctrl.auto = 3; this.er = 5 - this.autoReduction(3); this.bp = this.er; this.ar = this.bp; this.bc = clamp((5 - this.bp) * 2.6, 0, BCMAX); }
    this.odometer = 0;
  }
  /** Rolling start: brakes released and charged, reverser forward, coasting at v. */
  rolling(s, v) {
    const c = this.ctrl;
    this.s = s; this.v = v; this.a = 0;
    c.reverser = 1; c.emergency = false; c.auto = 0; c.ind = 0; c.dyn = 0; c.power = 0; c.brake = 0;
    this.penalty = false; this.doorsOpen = false;
    this.er = 5; this.bp = 5; this.ar = 5; this.bc = 0; this.lbc = 0;
    if (this.spec.controller === 'combined') this.setMaster(0);
  }

  // ---------------------------------------------------------------- automatic brake valve
  get autoPositions() {
    if (this.spec.brakeSystem === 'aar')
      return ['REL', 'MIN', 'SVC 2', 'SVC 3', 'SVC 4', 'SVC 5', 'SVC 6', 'FULL', 'SUPP', 'EMER'];
    return ['REL', 'FAHRT', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'VB', 'SB'];
  }
  autoReduction(i) {
    // bar of brake-pipe reduction from 5.0 for each handle position
    if (this.spec.brakeSystem === 'aar') return [0, 0.45, 0.65, 0.85, 1.0, 1.15, 1.3, 1.45, 1.65, 5][i];
    return [0, 0, 0.35, 0.55, 0.75, 0.95, 1.15, 1.35, 1.5, 5][i];
  }

  get combinedLabel() {
    const m = this.master, sp = this.spec;
    if (m <= -(sp.brakeNotches + 1)) return 'EB';
    if (m < 0) return 'B' + -m;
    if (m === 0) return 'N';
    return 'P' + m;
  }

  // ---------------------------------------------------------------- inputs
  setMaster(m) {
    const sp = this.spec;
    this.master = clamp(m, -(sp.brakeNotches + 1), sp.powerNotches);
    const c = this.ctrl;
    c.power = Math.max(0, this.master);
    c.brake = this.master < 0 ? Math.min(-this.master, sp.brakeNotches) : 0;
    c.emergencyHandle = this.master <= -(sp.brakeNotches + 1);
  }

  // ---------------------------------------------------------------- simulation
  step(dt, env) {
    const sp = this.spec, c = this.ctrl;
    const v = this.v, av = Math.abs(v), kmh = av * 3.6;
    const emg = c.emergency || this.penalty || c.emergencyHandle;
    this._air(dt, emg);

    // --- traction
    let teT = 0;
    const tractionOK = c.reverser !== 0 && !emg && !this.doorsOpen && (sp.brakeSystem === 'ep' ? true : this.bp > 4.2);
    let pfrac = 0;
    if (sp.traction === 'diesel') {
      const n = c.power;
      const rpmT = n > 0 && tractionOK ? 318 + (n / 8) * (1050 - 318) : c.dyn > 0 ? 318 + Math.min(c.dyn, 5) * 70 : 318;
      this.rpm += clamp(rpmT - this.rpm, -55 * dt, 45 * dt);
      pfrac = clamp((this.rpm - 318) / (1050 - 318), 0, 1);
      if (n === 0 || !tractionOK) pfrac = 0;
      else pfrac = Math.min(pfrac, n / 8);
    } else if (tractionOK) pfrac = c.power / sp.powerNotches;
    if (pfrac > 0) {
      const tecap = sp.TEmax * 1000 * (sp.traction === 'diesel' ? Math.min(1, pfrac * 1.5) : pfrac);
      teT = Math.min(tecap, (sp.Pmax * 1000 * pfrac) / Math.max(av, 0.6));
      if (kmh > sp.maxKmh) teT *= clamp((sp.maxKmh + 4 - kmh) / 4, 0, 1);
    }
    this.te += clamp(teT - this.te, -sp.teRate * 2000 * dt, sp.teRate * 1000 * dt);
    // adhesion: Curtius–Kniffler
    const mu = (0.161 + 7.5 / (kmh + 44)) * env.adh * (c.sand ? 1.22 : 1);
    const fadh = mu * this.driveMass * G;
    this.wheelslip = false;
    if (this.te > fadh) { this.wheelslip = true; this.te = fadh * 0.93; }

    // --- dynamic / regenerative brake capacity
    const fade = clamp((kmh - 4) / 8, 0, 1);
    const dbCap = Math.min(sp.regenMax * 1000, (sp.regenPower * 1000) / Math.max(av, 0.5)) * fade;

    // --- friction + electric brake
    let fric = 0, dbF = 0;
    const hsFade = sp.highSpeedBrakeFade ? 1 - 0.32 * clamp((kmh - 70) / 200, 0, 1) : 1;
    if (sp.brakeSystem === 'ep') {
      let demand = 0;
      if (emg) demand = sp.ebDecel * this.mass * hsFade;
      else if (c.brake > 0) demand = (c.brake / sp.brakeNotches) * sp.epDecel * this.mass * hsFade;
      // holding brake: N with zero speed keeps a little air on
      this._demand = demand;
      dbF = emg ? 0 : Math.min(dbCap, demand);
      const fricNeed = demand - dbF;
      const bcT = clamp((fricNeed / (sp.epDecel * this.mass)) * BCMAX, 0, BCMAX * 1.3);
      this.bc += clamp(bcT - this.bc, -2.2 * dt, 2.8 * dt);
      fric = (this.bc / BCMAX) * sp.epDecel * this.mass;
    } else {
      const carsMass = this.mass - this.locoMass;
      const svc = emg ? sp.emgDecel : sp.serviceDecel;
      fric = (this.bc / BCMAX) * svc * carsMass + (Math.max(this.bc, this.lbc) / BCMAX) * (sp.indDecel || 1) * this.locoMass * 0.85;
      if (c.dyn > 0 && c.power === 0 && !emg) dbF = (c.dyn / sp.dynNotches) * dbCap;
      // German loco: blend electric brake automatically with train brake (E-brake priority)
      if (sp.brakeSystem === 'uic' && c.dyn === 0 && this.bc > 0.3 && !emg) dbF = Math.min(dbCap, (this.bc / BCMAX) * 0.4 * this.locoMass * 1.1);
    }
    // wheel-slide protection: braking adhesion limit over all braked axles
    const fadhB = (0.161 + 7.5 / (kmh + 44)) * env.adh * this.mass * G * 0.82 * (c.sand ? 1.15 : 1);
    this.wsp = false;
    if (fric + dbF > fadhB && av > 0.3) { this.wsp = true; const k = fadhB / (fric + dbF); fric *= k; dbF *= k; }
    this.db = dbF; this.fric = fric;

    // --- resistances
    const mt = this.massT;
    const dav = sp.davis;
    let R = dav.A * mt + dav.B * mt * kmh + 0.5 * 1.225 * dav.CdA * av * av;
    const curvR = env.curvature ? 1 / Math.abs(env.curvature) : 1e9;
    if (curvR < 5000) R += mt * (650 / Math.max(curvR - 55, 100));
    this.resist = R;
    const Fg = -this.mass * G * env.grade;
    this.gradeF = Fg;

    // --- integrate (friction-type forces oppose motion; static when stopped)
    const Fdrive = this.te * Math.sign(c.reverser || 1) * (c.reverser === 0 ? 0 : 1) + Fg;
    const Ffric = fric + dbF + (av < 0.05 ? R * 0.5 : R);
    let nv;
    if (av < 0.01) {
      if (Math.abs(Fdrive) <= Ffric) nv = 0;
      else nv = v + ((Fdrive - Math.sign(Fdrive) * Ffric) / this.meff) * dt;
    } else {
      const sgn = Math.sign(v);
      nv = v + ((Fdrive - sgn * Ffric) / this.meff) * dt;
      if (Math.sign(nv) !== sgn && Math.abs(Fdrive) <= Ffric) nv = 0;
    }
    this.a = (nv - v) / dt;
    this.v = nv;
    this.s += nv * dt;
    this.odometer += Math.abs(nv * dt);

    // --- power figures
    const pw = this.te * av;
    this.powerKW = (pw / 0.9 - dbF * av * 0.85) / 1000;
    this.amps = env.lineVolt ? (this.powerKW * 1000) / env.lineVolt : (this.te / 1000) * 1.1;
  }

  _air(dt, emg) {
    const sp = this.spec, c = this.ctrl;
    // compressor governor
    if (this.mr < 7.8) this.compressor = true;
    if (this.mr > 9.8) this.compressor = false;
    if (this.compressor) this.mr += 0.05 * dt;

    if (sp.brakeSystem === 'ep') {
      const t = emg ? 0 : 5;
      this.bp += clamp(t - this.bp, -3.5 * dt, 0.7 * dt);
      this.er = this.bp;
      this.mr -= Math.abs(this.bc * 0.0015) * dt;
      return;
    }
    const L = this.length;
    const pos = c.auto;
    if (emg || pos >= 9) {
      this.er = Math.max(0, this.er - 3 * dt);
      this.bp = Math.max(0, this.bp - (5 / (1 + L / 600)) * dt);
    } else {
      const erT = 5 - this.autoReduction(pos);
      this.er += clamp(erT - this.er, -0.4 * dt, 0.9 * dt);
      const d = this.er - this.bp;
      if (d < 0) {
        const tau = 0.7 + L / 330;
        this.bp += d * (1 - Math.exp(-dt / tau));
      } else {
        const rate = sp.brakeSystem === 'aar' ? 0.85 / (1 + L / 450) : 0.45;
        const dd = Math.min(d, rate * dt);
        if (this.mr > this.bp + 0.2) { this.bp += dd; this.mr -= dd * (0.25 + L / 900); }
      }
    }
    if (sp.brakeSystem === 'uic') {
      // UIC distributor: graduated application AND release, control reservoir ensures inexhaustibility
      const target = emg ? BCMAX : clamp((5.0 - this.bp) * 2.6, 0, BCMAX);
      const rate = target > this.bc ? 0.6 : 0.24;
      this.bc += clamp(target - this.bc, -rate * dt, rate * dt);
    } else {
      // AAR triple valve: application from auxiliary reservoir, direct (full) release, slow recharge
      if (emg && this.bp < 2) {
        this.bc = Math.min(BCMAX * 1.12, this.bc + 1.2 * dt);
        this.releasing = false;
      } else if (this.bp < this.ar - 0.035) {
        const flow = Math.min(this.ar - this.bp, 0.22 * dt);
        if (this.bc < this.ar) { this.ar -= flow; this.bc = Math.min(this.ar, this.bc + flow * 2.5); }
        else this.ar -= flow * 0.15;
        this.releasing = false;
      } else if (this.bp > this.ar + 0.08) {
        this.releasing = true;
      }
      if (this.releasing) {
        this.bc = Math.max(0, this.bc - (0.12 / (1 + L / 1500)) * dt);
        if (this.bp > this.ar) this.ar += Math.min(this.bp - this.ar, 0.014 * dt);
      }
    }
    // independent (locomotive) brake
    const lt = c.ind * BCMAX;
    this.lbc += clamp(lt - this.lbc, -0.45 * dt, 0.7 * dt);
  }

  /** Predicted stopping distance at current deceleration (or service brake if coasting). */
  stoppingDistance() {
    const v = Math.abs(this.v);
    if (v < 0.2) return 0;
    const dec = Math.max(0.05, -this.a);
    return (v * v) / (2 * dec);
  }
}
