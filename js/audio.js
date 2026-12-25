/* ==========================================================
   js/audio.js — Bộ tổng hợp âm thanh WebAudio thủ tục (0 file rời)
   ========================================================== */
(function () {
  window.TBA = window.TBA || {};

  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.noiseBuf = null;
      this.muted = false;
      this.bgmTimer = null;
      this.bgmStep = 0;
      this.bgmActive = false;
    }

    unlock() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 0.42;
        this.master.connect(this.ctx.destination);
        this.noiseBuf = this._createNoiseBuffer();
      }
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
    }

    _createNoiseBuffer() {
      const len = this.ctx.sampleRate * 0.6;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      return buf;
    }

    setMuted(m) {
      this.muted = !!m;
      if (this.master) {
        this.master.gain.value = this.muted ? 0 : 0.42;
      }
    }

    toggleMute() {
      this.setMuted(!this.muted);
      return this.muted;
    }

    _tone(freqStart, freqEnd, dur, type = "triangle", vol = 0.22, delay = 0) {
      if (!this.ctx || this.muted) return;
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(30, freqStart), now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, freqEnd), now + dur);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    _noise(dur, filterFreq = 1800, type = "bandpass", vol = 0.16, delay = 0) {
      if (!this.ctx || !this.noiseBuf || this.muted) return;
      const now = this.ctx.currentTime + delay;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const filter = this.ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.setValueAtTime(filterFreq, now);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      src.start(now);
      src.stop(now + dur + 0.02);
    }

    playSlash(comboStep = 1, element = "fire") {
      this.unlock();
      const pitch = comboStep === 3 ? 620 : comboStep === 2 ? 520 : 440;
      const mul = element === "lightning" ? 1.25 : element === "ice" ? 1.1 : element === "void" ? 0.85 : 1;
      this._noise(0.11, 1800 * mul, "bandpass", 0.14);
      this._tone(pitch * mul, 140 * mul, 0.11, "sawtooth", 0.11);
    }

    playHit(heavy = false) {
      this.unlock();
      if (heavy) {
        this._tone(210, 48, 0.18, "sawtooth", 0.25);
        this._noise(0.14, 900, "lowpass", 0.2);
      } else {
        this._tone(290, 90, 0.09, "triangle", 0.17);
        this._noise(0.06, 2200, "bandpass", 0.1);
      }
    }

    playClash() {
      this.unlock();
      this._tone(1680, 1220, 0.24, "square", 0.15);
      this._tone(2420, 1850, 0.2, "triangle", 0.14, 0.01);
      this._noise(0.18, 4200, "highpass", 0.16);
    }

    playDash() {
      this.unlock();
      this._noise(0.13, 1400, "bandpass", 0.13);
      this._tone(420, 180, 0.12, "sine", 0.1);
    }

    playLightning() {
      this.unlock();
      this._noise(0.16, 3600, "highpass", 0.18);
      this._tone(980, 140, 0.16, "sawtooth", 0.16);
    }

    playIce() {
      this.unlock();
      this._tone(1120, 620, 0.16, "triangle", 0.15);
      this._tone(1680, 1320, 0.18, "sine", 0.12, 0.03);
      this._noise(0.12, 3200, "highpass", 0.09);
    }

    playVoid() {
      this.unlock();
      this._tone(180, 42, 0.34, "sawtooth", 0.2);
      this._tone(320, 75, 0.28, "sine", 0.16, 0.02);
    }

    playExplosion() {
      this.unlock();
      this._tone(130, 28, 0.36, "sawtooth", 0.28);
      this._noise(0.32, 650, "lowpass", 0.24);
    }

    playUltimate() {
      this.unlock();
      this._tone(220, 880, 0.28, "sawtooth", 0.2);
      this._tone(330, 1320, 0.32, "triangle", 0.18, 0.08);
      this._tone(110, 55, 0.45, "square", 0.18, 0.15);
      this._noise(0.38, 2200, "bandpass", 0.18, 0.1);
    }

    playSynergy() {
      this.unlock();
      [523, 659, 784, 1046].forEach((f, i) => {
        this._tone(f, f * 1.03, 0.38, "triangle", 0.2, i * 0.055);
      });
      this._noise(0.45, 2800, "bandpass", 0.16, 0.06);
    }

    playPickup() {
      this.unlock();
      this._tone(560, 1040, 0.14, "sine", 0.16);
      this._tone(780, 1320, 0.16, "triangle", 0.13, 0.06);
    }

    playRevive() {
      this.unlock();
      this._tone(440, 880, 0.26, "sine", 0.18);
      this._tone(660, 1175, 0.3, "triangle", 0.16, 0.09);
    }

    playWallSlam() {
      this.unlock();
      this._tone(155, 36, 0.26, "square", 0.28);
      this._noise(0.22, 520, "lowpass", 0.24);
    }

    playKO() {
      this.unlock();
      this._tone(190, 42, 0.55, "sawtooth", 0.28);
      this._noise(0.48, 700, "lowpass", 0.22);
    }

    playStart() {
      this.unlock();
      [330, 440, 660].forEach((f, i) => {
        this._tone(f, f, 0.16, "triangle", 0.16, i * 0.09);
      });
    }

    playShot() {
      this.unlock();
      this._tone(900, 300, 0.06, "square", 0.08);
    }

    playWind() {
      this.unlock();
      this._noise(0.24, 1100, "bandpass", 0.14);
      this._tone(360, 620, 0.2, "sine", 0.09);
    }

    playHeal() {
      this.unlock();
      this._tone(523, 784, 0.2, "sine", 0.12);
      this._tone(659, 1046, 0.24, "triangle", 0.1, 0.06);
    }

    startBgm() {
      this.unlock();
      if (this.bgmActive) return;
      this.bgmActive = true;
      const bassNotes = [73.4, 73.4, 87.3, 98.0, 73.4, 73.4, 110.0, 98.0];
      const leadNotes = [293.7, 0, 349.2, 392.0, 440.0, 0, 392.0, 349.2];
      this.bgmTimer = setInterval(() => {
        if (!this.bgmActive || this.muted || !this.ctx || this.ctx.state !== "running") return;
        const step = this.bgmStep % 8;
        const b = bassNotes[step];
        const l = leadNotes[step];
        this._tone(b, b * 0.96, 0.14, "sawtooth", 0.045);
        if (l > 0) this._tone(l, l, 0.09, "square", 0.018, 0.02);
        if (step % 2 === 0) this._tone(110, 42, 0.09, "sine", 0.08);
        else this._noise(0.04, 4800, "highpass", 0.028);
        this.bgmStep++;
      }, 175);
    }

    stopBgm() {
      this.bgmActive = false;
      if (this.bgmTimer) {
        clearInterval(this.bgmTimer);
        this.bgmTimer = null;
      }
    }
  }

  window.TBA.audio = new SoundEngine();
})();
