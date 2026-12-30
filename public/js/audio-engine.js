/**
 * Wusper Runn - Deep Multi-Layered Acoustic & Foley Web Audio Engine
 * Zero plastic beeps. Built with stereo convolution reverb, analog soft saturation,
 * master dynamics compression, spatial board panning, wooden marimba harmonics,
 * sub-bass chest punch, jelly formant sweeps, FM bell shimmers, and concert harp arpeggios.
 */

export class RunnAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.sfxBus = null;
    this.punchBus = null;
    this.reverbSend = null;
    this.reverbNode = null;
    this.bgmBus = null;
    this.compressor = null;
    this.pinkNoiseBuffer = null;
    this.brownNoiseBuffer = null;

    this.sfxVolume = 0.85;
    this.bgmVolume = 0.28;
    this.muted = false;
    this.bgmEnabled = true;
    this.bgmTimer = null;
    this.bgmStep = 0;

    // Lush F-Lydian / Major 9th ascending combo scale (Hz)
    this.comboScale = [
      349.23, // F4
      392.00, // G4
      440.00, // A4
      523.25, // C5
      587.33, // D5
      659.25, // E5
      739.99, // F#5 (Lydian sparkle)
      783.99, // G5
      880.00, // A5
      1046.50, // C6
      1174.66, // D6
      1318.51  // E6
    ];

    // Warm jazz/storybook chord voicings for combo & BGM layers
    this.chords = [
      [174.61, 220.00, 261.63, 329.63, 392.00], // Fmaj9
      [196.00, 246.94, 293.66, 349.23, 440.00], // G9sus / Dm7/G
      [164.81, 196.00, 246.94, 293.66, 392.00], // Em7(add11)
      [146.83, 174.61, 220.00, 261.63, 329.63]  // Dm9
    ];
  }

  ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this._buildMasterGraph();
      this._buildNoiseBuffers();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (this.bgmEnabled && !this.bgmTimer) {
      this._startBgmLoop();
    }
  }

  setSfxVolume(v) {
    this.sfxVolume = Math.max(0, Math.min(1, v));
    this._applyVolumes();
  }

  setBgmVolume(v) {
    this.bgmVolume = Math.max(0, Math.min(1, v));
    this._applyVolumes();
  }

  setMuted(m) {
    this.muted = !!m;
    this._applyVolumes();
  }

  setBgmEnabled(on) {
    this.bgmEnabled = !!on;
    if (this.bgmEnabled && this.ctx && !this.bgmTimer) {
      this._startBgmLoop();
    } else if (!this.bgmEnabled && this.bgmTimer) {
      clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
    this._applyVolumes();
  }

  _applyVolumes() {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1.0, now, 0.02);
    if (this.sfxBus) {
      this.sfxBus.gain.setTargetAtTime(this.sfxVolume, now, 0.02);
    }
    if (this.bgmBus) {
      this.bgmBus.gain.setTargetAtTime(this.bgmEnabled ? this.bgmVolume : 0, now, 0.05);
    }
  }

  _buildMasterGraph() {
    const ctx = this.ctx;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -14;
    this.compressor.knee.value = 18;
    this.compressor.ratio.value = 4.2;
    this.compressor.attack.value = 0.003;
    this.compressor.release.value = 0.14;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 1.0;

    // Warm studio convolution reverb
    this.reverbNode = ctx.createConvolver();
    this.reverbNode.buffer = this._createStudioImpulse(1.55, 2.8);

    const reverbFilter = ctx.createBiquadFilter();
    reverbFilter.type = 'lowpass';
    reverbFilter.frequency.value = 3400;

    const reverbWet = ctx.createGain();
    reverbWet.gain.value = 0.34;

    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 1.0;

    // Warm analog soft-clipper for punch bus (sub & drum body)
    const shaper = ctx.createWaveShaper();
    shaper.curve = this._createWarmCurve(2.2);
    shaper.oversample = '2x';

    this.punchBus = ctx.createGain();
    this.punchBus.gain.value = 1.0;

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = this.sfxVolume;

    this.bgmBus = ctx.createGain();
    this.bgmBus.gain.value = this.bgmEnabled ? this.bgmVolume : 0;

    // Routing
    this.punchBus.connect(shaper);
    shaper.connect(this.sfxBus);

    this.reverbSend.connect(this.reverbNode);
    this.reverbNode.connect(reverbFilter);
    reverbFilter.connect(reverbWet);
    reverbWet.connect(this.sfxBus);

    this.sfxBus.connect(this.compressor);
    this.bgmBus.connect(this.compressor);
    this.compressor.connect(this.masterGain);
    this.masterGain.connect(ctx.destination);
  }

  _createWarmCurve(drive) {
    const n = 1024;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
    }
    return curve;
  }

  _createStudioImpulse(duration, decay) {
    const ctx = this.ctx;
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * duration);
    const buf = ctx.createBuffer(2, len, rate);

    const earlyTaps = [0.011, 0.019, 0.029, 0.043, 0.061];
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / rate;
        const env = Math.pow(1 - i / len, decay);
        const white = (Math.random() * 2 - 1);
        // Gentle progressive low-pass damping for warm wooden hall tail
        const alpha = 0.25 + 0.55 * Math.exp(-t * 2.4);
        lp = lp + alpha * (white - lp);
        data[i] = lp * env * 0.48;
      }
      // Inject crisp early wooden reflections
      for (let k = 0; k < earlyTaps.length; k++) {
        const idx = Math.floor((earlyTaps[k] + ch * 0.0023) * rate);
        if (idx < len) {
          data[idx] += (0.32 - k * 0.05) * (k % 2 === 0 ? 1 : -1);
        }
      }
    }
    return buf;
  }

  _buildNoiseBuffers() {
    const ctx = this.ctx;
    const len = ctx.sampleRate * 2;

    // Pink noise (Paul Kellet filter)
    const pink = ctx.createBuffer(1, len, ctx.sampleRate);
    const pData = pink.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      pData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.06;
      b6 = w * 0.115926;
    }
    this.pinkNoiseBuffer = pink;

    // Brown noise for deep rumble & soft felt impact
    const brown = ctx.createBuffer(1, len, ctx.sampleRate);
    const brData = brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      brData[i] = last * 2.8;
    }
    this.brownNoiseBuffer = brown;
  }

  _makePanner(pan) {
    const ctx = this.ctx;
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-0.75, Math.min(0.75, pan || 0));
      return p;
    }
    const g = ctx.createGain();
    return g;
  }

  _colToPan(col, cols = 8) {
    return ((col / Math.max(1, cols - 1)) * 2 - 1) * 0.58;
  }

  // ---- Core Synthesized Acoustic Instruments ----

  _playWoodMarimba(freq, time, velocity = 0.45, pan = 0, reverbAmt = 0.35) {
    const ctx = this.ctx;
    const p = this._makePanner(pan);
    const dry = ctx.createGain();
    dry.gain.value = 1.0;
    p.connect(dry);
    dry.connect(this.sfxBus);

    if (reverbAmt > 0) {
      const wet = ctx.createGain();
      wet.gain.value = reverbAmt;
      p.connect(wet);
      wet.connect(this.reverbSend);
    }

    // 1. Fundamental wooden bar resonance
    const o1 = ctx.createOscillator();
    const g1 = ctx.createGain();
    o1.type = 'sine';
    o1.frequency.setValueAtTime(freq * 1.008, time);
    o1.frequency.exponentialRampToValueAtTime(freq, time + 0.018);
    g1.gain.setValueAtTime(0.0001, time);
    g1.gain.linearRampToValueAtTime(velocity, time + 0.004);
    g1.gain.exponentialRampToValueAtTime(0.0001, time + 0.42);
    o1.connect(g1);
    g1.connect(p);
    o1.start(time);
    o1.stop(time + 0.44);

    // 2. Authentic marimba 4th harmonic overtone (3.98x)
    const o2 = ctx.createOscillator();
    const g2 = ctx.createGain();
    o2.type = 'triangle';
    o2.frequency.setValueAtTime(freq * 3.98, time);
    g2.gain.setValueAtTime(0.0001, time);
    g2.gain.linearRampToValueAtTime(velocity * 0.24, time + 0.002);
    g2.gain.exponentialRampToValueAtTime(0.0001, time + 0.11);
    o2.connect(g2);
    g2.connect(p);
    o2.start(time);
    o2.stop(time + 0.12);

    // 3. Soft yarn mallet transient burst
    if (this.pinkNoiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.pinkNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(Math.min(4800, freq * 3.2), time);
      bp.Q.value = 2.4;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(velocity * 0.55, time);
      ng.gain.exponentialRampToValueAtTime(0.0001, time + 0.022);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(p);
      ns.start(time, Math.random() * 1.2, 0.03);
    }
  }

  _playSubPunch(time, startHz = 138, endHz = 44, gainVal = 0.52, dur = 0.15) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startHz, time);
    osc.frequency.exponentialRampToValueAtTime(endHz, time + dur * 0.72);
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gainVal, time + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    osc.connect(g);
    g.connect(this.punchBus);
    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  _playJellyPop(time, baseFreq = 260, pan = 0, gainVal = 0.28) {
    const ctx = this.ctx;
    const p = this._makePanner(pan);
    p.connect(this.sfxBus);

    // Resonant liquid membrane pop
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseFreq * 0.72, time);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.65, time + 0.048);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.25, time + 0.095);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(baseFreq * 1.8, time);
    bp.frequency.exponentialRampToValueAtTime(baseFreq * 4.2, time + 0.055);
    bp.Q.value = 5.5;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gainVal, time + 0.007);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.11);

    osc.connect(bp);
    bp.connect(g);
    g.connect(p);
    osc.start(time);
    osc.stop(time + 0.12);
  }

  _playFmBell(freq, time, gainVal = 0.14, pan = 0, dur = 0.75) {
    const ctx = this.ctx;
    const p = this._makePanner(pan);
    const dry = ctx.createGain();
    dry.gain.value = 0.55;
    const wet = ctx.createGain();
    wet.gain.value = 0.85;
    p.connect(dry);
    dry.connect(this.sfxBus);
    p.connect(wet);
    wet.connect(this.reverbSend);

    const carrier = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const outGain = ctx.createGain();

    carrier.type = 'sine';
    mod.type = 'sine';
    carrier.frequency.setValueAtTime(freq, time);
    mod.frequency.setValueAtTime(freq * 2.008, time);

    modGain.gain.setValueAtTime(freq * 1.6, time);
    modGain.gain.exponentialRampToValueAtTime(0.01, time + dur * 0.45);

    outGain.gain.setValueAtTime(0.0001, time);
    outGain.gain.linearRampToValueAtTime(gainVal, time + 0.005);
    outGain.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(outGain);
    outGain.connect(p);

    carrier.start(time);
    mod.start(time);
    carrier.stop(time + dur + 0.03);
    mod.stop(time + dur + 0.03);
  }

  _playHarpPluck(freq, time, gainVal = 0.18, pan = 0) {
    const ctx = this.ctx;
    const p = this._makePanner(pan);
    const wet = ctx.createGain();
    wet.gain.value = 0.7;
    p.connect(this.sfxBus);
    p.connect(wet);
    wet.connect(this.reverbSend);

    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc.type = 'triangle';
    osc2.type = 'sine';
    osc.frequency.setValueAtTime(freq, time);
    osc2.frequency.setValueAtTime(freq * 2, time);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(freq * 6, time);
    lp.frequency.exponentialRampToValueAtTime(freq * 1.4, time + 0.55);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gainVal, time + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.85);

    const g2 = ctx.createGain();
    g2.gain.value = 0.25;

    osc.connect(lp);
    osc2.connect(g2);
    g2.connect(lp);
    lp.connect(g);
    g.connect(p);

    osc.start(time);
    osc2.start(time);
    osc.stop(time + 0.88);
    osc2.stop(time + 0.88);
  }

  _playTaiko(time, intensity = 1.0) {
    const ctx = this.ctx;
    // Deep drumhead pitch drop
    this._playSubPunch(time, 165, 34, 0.65 * intensity, 0.34);

    // Drum shell resonance
    const body = ctx.createOscillator();
    const bg = ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(210, time);
    body.frequency.exponentialRampToValueAtTime(78, time + 0.18);
    bg.gain.setValueAtTime(0.28 * intensity, time);
    bg.gain.exponentialRampToValueAtTime(0.0001, time + 0.24);
    body.connect(bg);
    bg.connect(this.punchBus);
    body.start(time);
    body.stop(time + 0.26);

    // Organic brown-noise skin slap + room tail
    if (this.brownNoiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.brownNoiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(950, time);
      lp.frequency.exponentialRampToValueAtTime(160, time + 0.28);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.45 * intensity, time);
      ng.gain.exponentialRampToValueAtTime(0.0001, time + 0.32);
      ns.connect(lp);
      lp.connect(ng);
      ng.connect(this.punchBus);
      ng.connect(this.reverbSend);
      ns.start(time, Math.random() * 0.8, 0.35);
    }
  }

  // ---- Game Event Sound Designers ----

  playPick(col = 3) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const pan = this._colToPan(col);
    this._playWoodMarimba(360 + col * 14, now, 0.22, pan, 0.15);
    this._playJellyPop(now, 240, pan, 0.16);
  }

  playSwap(col = 3) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const pan = this._colToPan(col);
    const p = this._makePanner(pan);
    p.connect(this.sfxBus);

    // Velvety filtered pink-noise air whoosh
    if (this.pinkNoiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.pinkNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(420, now);
      bp.frequency.exponentialRampToValueAtTime(1450, now + 0.085);
      bp.Q.value = 1.8;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.32, now + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.105);
      ns.connect(bp);
      bp.connect(g);
      g.connect(p);
      ns.start(now, Math.random() * 1.1, 0.12);
    }

    // Soft elastic stretch tone
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(185, now);
    osc.frequency.exponentialRampToValueAtTime(285, now + 0.075);
    og.gain.setValueAtTime(0.0001, now);
    og.gain.linearRampToValueAtTime(0.11, now + 0.015);
    og.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
    osc.connect(og);
    og.connect(p);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  playInvalid() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Dual hollow wooden thud
    [0, 0.075].forEach((offset, i) => {
      const t = now + offset;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      const f = i === 0 ? 175 : 138;
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * 0.72, t + 0.07);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 520;
      g.gain.setValueAtTime(0.24, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
      osc.connect(lp);
      lp.connect(g);
      g.connect(this.sfxBus);
      osc.start(t);
      osc.stop(t + 0.09);
    });
  }

  playLand(velocity = 0.5, col = 3) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const pan = this._colToPan(col);
    const v = Math.max(0.15, Math.min(1.0, velocity));
    // Cushioned jelly bounce landing
    this._playSubPunch(now, 108, 52, 0.16 * v, 0.075);
    this._playJellyPop(now, 190 + col * 10, pan, 0.11 * v);
  }

  /**
   * 5-Layer Complex Match Clear Impact
   */
  playMatch(combo = 1, matchSize = 3, col = 3.5) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const pan = this._colToPan(col);
    const idx = Math.min(this.comboScale.length - 1, Math.max(0, combo - 1));
    const rootFreq = this.comboScale[idx];
    const power = Math.min(1.4, 0.82 + (matchSize - 3) * 0.16 + Math.min(combo, 6) * 0.08);

    // Layer 1: Deep physical sub-bass chest thump + layered taiko punch on combos/big clears
    this._playSubPunch(now, 155 + combo * 5, 38, 0.52 * power, 0.18);
    if (combo >= 2 || matchSize >= 4) {
      this._playTaiko(now + 0.008, Math.min(1.15, 0.58 + combo * 0.11 + (matchSize - 3) * 0.08));
    }

    // Layer 1b: Crisp organic wood-snap transient for unmistakable tactile hit clarity
    if (this.pinkNoiseBuffer) {
      const snap = ctx.createBufferSource();
      snap.buffer = this.pinkNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1650 + idx * 90, now);
      bp.Q.value = 2.6;
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.001, now);
      sg.gain.linearRampToValueAtTime(0.32 * power, now + 0.004);
      sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);
      const sp = this._makePanner(pan);
      snap.connect(bp);
      bp.connect(sg);
      sg.connect(sp);
      sp.connect(this.punchBus);
      snap.start(now, Math.random() * 0.6, 0.06);
    }

    // Layer 2: Warm wooden marimba root + harmony third/fifth on combos
    this._playWoodMarimba(rootFreq, now, 0.40 * power, pan, 0.40);
    if (combo >= 2 || matchSize >= 4) {
      const fifth = rootFreq * 1.498;
      this._playWoodMarimba(fifth, now + 0.028, 0.28 * power, pan * 0.5 + 0.18, 0.48);
    }
    if (combo >= 4) {
      this._playWoodMarimba(rootFreq * 2, now + 0.052, 0.24 * power, -pan * 0.4, 0.58);
    }

    // Layer 3: Staggered juicy jelly formant pops (proportional to matchSize)
    const popCount = Math.min(5, matchSize);
    for (let i = 0; i < popCount; i++) {
      this._playJellyPop(
        now + i * 0.024,
        255 + idx * 24 + i * 42,
        pan + (i - 1.5) * 0.14,
        0.25
      );
    }

    // Layer 4: Stereo FM crystalline bell shimmer into warm studio reverb
    this._playFmBell(rootFreq * 2, now + 0.010, 0.11 * power, -0.28 + pan * 0.4, 0.72);
    if (combo >= 3) {
      this._playFmBell(rootFreq * 2.5, now + 0.048, 0.10 * power, 0.28 + pan * 0.4, 0.90);
    }

    // Layer 5: Escalating concert harp flourish on Combo 2+ or 4+ matches
    if (combo >= 2 || matchSize >= 4) {
      const chord = combo >= 4
        ? [rootFreq, rootFreq * 1.25, rootFreq * 1.5, rootFreq * 1.875, rootFreq * 2.25]
        : [rootFreq, rootFreq * 1.25, rootFreq * 1.5, rootFreq * 1.875];
      chord.forEach((f, i) => {
        this._playHarpPluck(f, now + 0.022 + i * 0.028, 0.15, pan + (i - 1.5) * 0.22);
      });
    }
  }

  playLineBlast(col = 3.5) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const pan = this._colToPan(col);

    // Deep taiko impact + sweeping wind-chime glissando
    this._playTaiko(now, 0.9);

    if (this.pinkNoiseBuffer) {
      const ns = ctx.createBufferSource();
      ns.buffer = this.pinkNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(320, now);
      bp.frequency.exponentialRampToValueAtTime(3600, now + 0.22);
      bp.Q.value = 3.2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.55, now + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
      ns.connect(bp);
      bp.connect(g);
      g.connect(this.sfxBus);
      g.connect(this.reverbSend);
      ns.start(now, Math.random() * 0.8, 0.32);
    }

    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    notes.forEach((f, i) => {
      this._playFmBell(f, now + i * 0.026, 0.11, -0.5 + i * 0.25, 0.55);
    });
  }

  playBomb(col = 3.5) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const pan = this._colToPan(col);

    // Heavy layered taiko + warm sub boom + crackle + rich chord
    this._playTaiko(now, 1.25);
    this._playTaiko(now + 0.055, 0.72);

    const chord = [261.63, 329.63, 392.0, 523.25, 659.25];
    chord.forEach((f, i) => {
      this._playWoodMarimba(f, now + 0.015 + i * 0.018, 0.26, pan + (i - 2) * 0.16, 0.55);
      this._playFmBell(f * 2, now + 0.03 + i * 0.022, 0.09, (i - 2) * 0.22, 0.9);
    });
  }

  playRainbow() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    this._playTaiko(now, 1.15);
    const gliss = [349.23, 440.0, 523.25, 659.25, 783.99, 880.0, 1046.5, 1318.51, 1567.98];
    gliss.forEach((f, i) => {
      const t = now + i * 0.038;
      const p = -0.65 + (i / (gliss.length - 1)) * 1.3;
      this._playHarpPluck(f, t, 0.18, p);
      this._playFmBell(f * 1.5, t + 0.015, 0.09, -p * 0.6, 1.05);
    });
  }

  playAttackSend() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Elastic slingshot launch + rising marimba triad
    this._playSubPunch(now, 110, 240, 0.34, 0.14);
    [440, 587.33, 783.99].forEach((f, i) => {
      this._playWoodMarimba(f, now + i * 0.035, 0.25, -0.3 + i * 0.3, 0.35);
    });
  }

  playAttackReceive() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Sticky heavy honey splat + warning wooden double-block
    this._playTaiko(now, 0.95);
    this._playJellyPop(now + 0.02, 140, -0.25, 0.35);
    this._playJellyPop(now + 0.06, 125, 0.25, 0.32);
    this._playWoodMarimba(293.66, now + 0.08, 0.26, 0, 0.25);
  }

  playCountdown(isGo = false) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (!isGo) {
      this._playWoodMarimba(440, now, 0.32, 0, 0.35);
      this._playSubPunch(now, 120, 55, 0.28, 0.1);
    } else {
      this._playTaiko(now, 0.95);
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        this._playHarpPluck(f, now + i * 0.025, 0.18, (i - 1.5) * 0.25);
        this._playFmBell(f, now + i * 0.02, 0.1, (i - 1.5) * 0.2, 0.8);
      });
    }
  }

  playVictory() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._playTaiko(now, 1.0);
    const fanfare = [
      { f: 349.23, t: 0.0 },
      { f: 440.00, t: 0.09 },
      { f: 523.25, t: 0.18 },
      { f: 698.46, t: 0.28 },
      { f: 880.00, t: 0.38 },
      { f: 1046.50, t: 0.50 }
    ];
    fanfare.forEach((n, i) => {
      this._playWoodMarimba(n.f, now + n.t, 0.32, (i - 2.5) * 0.15, 0.5);
      this._playHarpPluck(n.f, now + n.t + 0.01, 0.18, -(i - 2.5) * 0.15);
      this._playFmBell(n.f * 2, now + n.t + 0.02, 0.08, 0, 1.1);
    });
  }

  playFeverStart() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._playTaiko(now, 1.15);
    this._playTaiko(now + 0.11, 0.92);
    const sweep = [349.23, 440.0, 523.25, 659.25, 739.99, 880.0, 1046.5, 1318.51];
    sweep.forEach((f, i) => {
      const t = now + 0.02 + i * 0.034;
      const p = -0.6 + (i / (sweep.length - 1)) * 1.2;
      this._playHarpPluck(f, t, 0.19, p);
      this._playWoodMarimba(f, t + 0.01, 0.22, -p * 0.5, 0.55);
      this._playFmBell(f * 2, t + 0.018, 0.095, p * 0.7, 1.15);
    });
  }

  playMilestone() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._playSubPunch(now, 140, 48, 0.36, 0.12);
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this._playWoodMarimba(f, now + i * 0.042, 0.26, (i - 1.5) * 0.2, 0.45);
      this._playFmBell(f * 2, now + 0.015 + i * 0.042, 0.09, -(i - 1.5) * 0.2, 0.85);
    });
  }

  playAchievement() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Warm resonant downbeat + celebratory storybook Fmaj9 medal fanfare
    this._playTaiko(now, 0.88);
    this._playSubPunch(now + 0.18, 130, 44, 0.42, 0.16);
    const notes = [
      { f: 349.23, t: 0.00, v: 0.30 },
      { f: 440.00, t: 0.06, v: 0.32 },
      { f: 523.25, t: 0.12, v: 0.34 },
      { f: 659.25, t: 0.19, v: 0.36 },
      { f: 783.99, t: 0.27, v: 0.38 },
      { f: 1046.50, t: 0.36, v: 0.42 }
    ];
    notes.forEach((n, i) => {
      const p = -0.45 + (i / (notes.length - 1)) * 0.9;
      this._playWoodMarimba(n.f, now + n.t, n.v, p, 0.58);
      this._playHarpPluck(n.f, now + n.t + 0.012, 0.20, -p * 0.7);
      this._playFmBell(n.f * 2, now + n.t + 0.02, 0.10, p * 0.5, 1.25);
    });
  }

  playDefeat() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [392.0, 349.23, 329.63, 261.63];
    notes.forEach((f, i) => {
      this._playWoodMarimba(f, now + i * 0.14, 0.26, 0, 0.55);
      this._playHarpPluck(f * 0.5, now + i * 0.14, 0.14, 0);
    });
  }

  // ---- Gentle Cozy Acoustic BGM Loop ----

  _startBgmLoop() {
    if (this.bgmTimer) return;
    const stepMs = 360; // ~83 BPM eighth-note warm groove
    this.bgmTimer = setInterval(() => {
      if (!this.ctx || !this.bgmEnabled || this.muted || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime + 0.02;
      const bar = Math.floor(this.bgmStep / 8) % this.chords.length;
      const beat = this.bgmStep % 8;
      const chord = this.chords[bar];

      // Soft upright-bass pizzicato on beat 0 and 4
      if (beat === 0 || beat === 4) {
        const bassFreq = beat === 0 ? chord[0] * 0.5 : chord[2] * 0.5;
        this._playBgmTone(bassFreq, now, 0.24, 0.45, 'sine', -0.1);
      }

      // Gentle warm felt-marimba arpeggio
      const arpPattern = [1, 2, 3, 4, 2, 3, 4, 1];
      const noteFreq = chord[arpPattern[beat]];
      if (beat % 2 === 0 || beat === 7) {
        this._playBgmTone(noteFreq * 2, now, 0.075, 0.38, 'triangle', (beat - 3.5) * 0.12);
      }

      // Warm chord pad swell on bar start
      if (beat === 0) {
        chord.slice(1, 4).forEach((f, idx) => {
          this._playBgmPad(f, now, 0.042, 2.7, (idx - 1) * 0.35);
        });
      }

      this.bgmStep++;
    }, stepMs);
  }

  _playBgmTone(freq, time, gainVal, dur, type = 'triangle', pan = 0) {
    const ctx = this.ctx;
    const p = this._makePanner(pan);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, time);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gainVal, time + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    osc.connect(lp);
    lp.connect(g);
    g.connect(p);
    p.connect(this.bgmBus);

    osc.start(time);
    osc.stop(time + dur + 0.04);
  }

  _playBgmPad(freq, time, gainVal, dur, pan = 0) {
    const ctx = this.ctx;
    const p = this._makePanner(pan);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, time);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gainVal, time + 0.65);
    g.gain.linearRampToValueAtTime(gainVal * 0.7, time + dur - 0.5);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    osc.connect(g);
    g.connect(p);
    p.connect(this.bgmBus);

    osc.start(time);
    osc.stop(time + dur + 0.05);
  }
}
