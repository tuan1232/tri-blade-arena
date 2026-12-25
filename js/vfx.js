/* ==========================================================
   js/vfx.js — Hệ thống hiệu ứng ánh sáng Neon siêu nhẹ (No shadowBlur spam)
   Tối ưu cứng cho iGPU Vega 7: Particle Pool 450 + globalCompositeOperation='lighter'
   ========================================================== */
(function () {
  window.TBA = window.TBA || {};

  const MAX_PARTICLES = 450;
  const MAX_AFTERIMAGES = 60;

  class VFXManager {
    constructor() {
      this.particles = [];
      this.afterimages = [];
      this.slashes = [];
      this.rings = [];
      this.bolts = [];
      this.texts = [];
      this.glows = [];
      this.stars = [];
      this.glowSprites = new Map();
      this.ambientDust = [];
      for (let i = 0; i < 40; i++) {
        this.ambientDust.push({
          x: Math.random() * 1280,
          y: Math.random() * 720,
          vx: (Math.random() - 0.5) * 20,
          vy: -8 - Math.random() * 14,
          size: 1.4 + Math.random() * 2.2,
          color: i % 3 === 0 ? "#00f0ff" : i % 3 === 1 ? "#c084fc" : "#fde047",
          phase: Math.random() * Math.PI * 2
        });
      }
      this.vignetteTimer = 0;
      this.vignetteColor = "#000000";
      this.shakeMag = 0;
      this.shakeX = 0;
      this.shakeY = 0;
      this.hitStop = 0;
      this.slowMoTimer = 0;
      this.slowMoScale = 1;
      this.flashAlpha = 0;
      this.flashColor = "#ffffff";
    }

    reset() {
      this.particles.length = 0;
      this.afterimages.length = 0;
      this.slashes.length = 0;
      this.rings.length = 0;
      this.bolts.length = 0;
      this.texts.length = 0;
      this.glows.length = 0;
      this.stars.length = 0;
      this.vignetteTimer = 0;
      this.shakeMag = 0;
      this.hitStop = 0;
      this.slowMoTimer = 0;
      this.slowMoScale = 1;
      this.flashAlpha = 0;
    }

    _getGlowSprite(color) {
      let sp = this.glowSprites.get(color);
      if (sp) return sp;
      const c = document.createElement("canvas");
      c.width = 64;
      c.height = 64;
      const gctx = c.getContext("2d");
      const grad = gctx.createRadialGradient(32, 32, 2, 32, 32, 32);
      grad.addColorStop(0, color);
      grad.addColorStop(0.35, color);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      gctx.fillStyle = grad;
      gctx.fillRect(0, 0, 64, 64);
      this.glowSprites.set(color, c);
      return c;
    }

    drawGlowAt(ctx, x, y, r, color, alpha = 0.5) {
      const sp = this._getGlowSprite(color);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = alpha;
      ctx.drawImage(sp, x - r, y - r, r * 2, r * 2);
      ctx.restore();
    }

    addGlow(x, y, r, color, life = 0.35) {
      if (this.glows.length > 60) this.glows.shift();
      this.glows.push({ x, y, r, color, life, maxLife: life });
    }

    addStarFlare(x, y, size = 28, color = "#fef08a", life = 0.09) {
      if (this.stars.length > 36) this.stars.shift();
      this.stars.push({ x, y, size, color, life, maxLife: life, angle: Math.random() * 0.5 });
    }

    triggerVignette(color = "#000000", dur = 0.6) {
      this.vignetteColor = color;
      this.vignetteTimer = Math.max(this.vignetteTimer, dur);
    }

    addShake(mag) {
      this.shakeMag = Math.min(24, Math.max(this.shakeMag, mag));
    }

    triggerHitStop(sec) {
      this.hitStop = Math.max(this.hitStop, Math.min(0.09, sec));
    }

    triggerSlowMo(dur, scale = 0.28) {
      this.slowMoTimer = Math.max(this.slowMoTimer, dur);
      this.slowMoScale = scale;
    }

    flash(color = "#ffffff", alpha = 0.28) {
      this.flashColor = color;
      this.flashAlpha = Math.max(this.flashAlpha, alpha);
    }

    spawnParticle(x, y, vx, vy, size, color, life, drag = 0.92, shape = "circle") {
      if (this.particles.length >= MAX_PARTICLES) {
        this.particles.shift();
      }
      this.particles.push({ x, y, vx, vy, size, color, life, maxLife: life, drag, shape });
    }

    burst(x, y, count, color, speedMin = 80, speedMax = 340, sizeMin = 2.5, sizeMax = 6, life = 0.42, shape = "circle") {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = speedMin + Math.random() * (speedMax - speedMin);
        const sz = sizeMin + Math.random() * (sizeMax - sizeMin);
        this.spawnParticle(x, y, Math.cos(a) * sp, Math.sin(a) * sp, sz, color, life * (0.65 + Math.random() * 0.55), 0.91, shape);
      }
    }

    sparks(x, y, angle, count, color, spread = 0.7, speed = 380) {
      for (let i = 0; i < count; i++) {
        const a = angle + (Math.random() - 0.5) * spread;
        const sp = speed * (0.5 + Math.random() * 0.8);
        this.spawnParticle(x, y, Math.cos(a) * sp, Math.sin(a) * sp, 3 + Math.random() * 3, color, 0.22 + Math.random() * 0.16, 0.88, "spark");
      }
    }

    addSlash(x, y, angle, radius, arc, color, color2 = "#ffffff", width = 18, life = 0.18) {
      this.slashes.push({ x, y, angle, radius, arc, color, color2, width, life, maxLife: life });
    }

    addRing(x, y, startR, endR, color, width = 6, life = 0.32, fillAlpha = 0) {
      this.rings.push({ x, y, startR, endR, color, width, life, maxLife: life, fillAlpha });
    }

    addAfterimage(x, y, radius, angle, color, life = 0.22) {
      if (this.afterimages.length >= MAX_AFTERIMAGES) {
        this.afterimages.shift();
      }
      this.afterimages.push({ x, y, radius, angle, color, life, maxLife: life });
    }

    addLightning(x1, y1, x2, y2, color = "#00f0ff", life = 0.18, segments = 6, width = 4) {
      const pts = [{ x: x1, y: y1 }];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      for (let i = 1; i < segments; i++) {
        const t = i / segments;
        const jitter = (Math.random() - 0.5) * Math.min(46, len * 0.25);
        pts.push({ x: x1 + dx * t + nx * jitter, y: y1 + dy * t + ny * jitter });
      }
      pts.push({ x: x2, y: y2 });
      this.bolts.push({ pts, color, life, maxLife: life, width });
    }

    addText(x, y, text, color = "#ffffff", size = 18, life = 0.72) {
      this.texts.push({
        x: x + (Math.random() - 0.5) * 18,
        y: y - 10,
        vy: -56 - Math.random() * 26,
        text,
        color,
        size,
        life,
        maxLife: life
      });
    }

    update(realDt) {
      if (this.hitStop > 0) {
        this.hitStop = Math.max(0, this.hitStop - realDt);
      }

      if (this.slowMoTimer > 0) {
        this.slowMoTimer = Math.max(0, this.slowMoTimer - realDt);
        if (this.slowMoTimer === 0) this.slowMoScale = 1;
      }

      if (this.shakeMag > 0.1) {
        this.shakeX = (Math.random() * 2 - 1) * this.shakeMag;
        this.shakeY = (Math.random() * 2 - 1) * this.shakeMag;
        this.shakeMag *= Math.pow(0.001, realDt);
      } else {
        this.shakeMag = 0;
        this.shakeX = 0;
        this.shakeY = 0;
      }

      if (this.flashAlpha > 0) {
        this.flashAlpha = Math.max(0, this.flashAlpha - realDt * 1.45);
      }

      if (this.vignetteTimer > 0) {
        this.vignetteTimer = Math.max(0, this.vignetteTimer - realDt);
      }

      for (let i = 0; i < this.ambientDust.length; i++) {
        const d = this.ambientDust[i];
        d.x += d.vx * realDt;
        d.y += d.vy * realDt;
        d.phase += realDt * 2.2;
        if (d.y < 10) {
          d.y = 710;
          d.x = Math.random() * 1280;
        }
        if (d.x < 10) d.x = 1270;
        else if (d.x > 1270) d.x = 10;
      }

      const dt = realDt;
      for (let i = this.glows.length - 1; i >= 0; i--) {
        const g = this.glows[i];
        g.life -= dt;
        if (g.life <= 0) this.glows.splice(i, 1);
      }
      for (let i = this.stars.length - 1; i >= 0; i--) {
        const s = this.stars[i];
        s.life -= dt;
        if (s.life <= 0) this.stars.splice(i, 1);
      }
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const d = Math.pow(p.drag, dt * 60);
        p.vx *= d;
        p.vy *= d;
      }

      for (let i = this.afterimages.length - 1; i >= 0; i--) {
        const a = this.afterimages[i];
        a.life -= dt;
        if (a.life <= 0) this.afterimages.splice(i, 1);
      }

      for (let i = this.slashes.length - 1; i >= 0; i--) {
        const s = this.slashes[i];
        s.life -= dt;
        if (s.life <= 0) this.slashes.splice(i, 1);
      }

      for (let i = this.rings.length - 1; i >= 0; i--) {
        const r = this.rings[i];
        r.life -= dt;
        if (r.life <= 0) this.rings.splice(i, 1);
      }

      for (let i = this.bolts.length - 1; i >= 0; i--) {
        const b = this.bolts[i];
        b.life -= dt;
        if (b.life <= 0) this.bolts.splice(i, 1);
      }

      for (let i = this.texts.length - 1; i >= 0; i--) {
        const t = this.texts[i];
        t.life -= dt;
        if (t.life <= 0) {
          this.texts.splice(i, 1);
          continue;
        }
        t.y += t.vy * dt;
        t.vy *= Math.pow(0.25, dt);
      }
    }

    drawUnder(ctx) {
      // Hạt bụi neon nền trôi chậm
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < this.ambientDust.length; i++) {
        const d = this.ambientDust[i];
        ctx.globalAlpha = 0.14 + Math.sin(d.phase) * 0.09;
        ctx.fillStyle = d.color;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.size, 0, Math.PI * 2);
        ctx.fill();
      }

      // Quầng sáng radial cached sprite
      for (let i = 0; i < this.glows.length; i++) {
        const g = this.glows[i];
        const ratio = g.life / g.maxLife;
        const sp = this._getGlowSprite(g.color);
        ctx.globalAlpha = ratio * 0.55;
        const rr = g.r * (0.9 + (1 - ratio) * 0.35);
        ctx.drawImage(sp, g.x - rr, g.y - rr, rr * 2, rr * 2);
      }

      // Tàn ảnh Dash
      for (let i = 0; i < this.afterimages.length; i++) {
        const a = this.afterimages[i];
        const ratio = a.life / a.maxLife;
        ctx.globalAlpha = ratio * 0.42;
        ctx.fillStyle = a.color;
        ctx.beginPath();
        ctx.arc(a.x, a.y, a.radius * (0.85 + (1 - ratio) * 0.2), 0, Math.PI * 2);
        ctx.fill();
      }

      // Vòng sóng xung kích
      for (let i = 0; i < this.rings.length; i++) {
        const r = this.rings[i];
        const t = 1 - r.life / r.maxLife;
        const radius = r.startR + (r.endR - r.startR) * (1 - Math.pow(1 - t, 3));
        const alpha = 1 - t;
        if (r.fillAlpha > 0) {
          ctx.globalAlpha = alpha * r.fillAlpha;
          ctx.fillStyle = r.color;
          ctx.beginPath();
          ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = alpha * 0.9;
        ctx.strokeStyle = r.color;
        ctx.lineWidth = Math.max(1.5, r.width * (1 - t * 0.7));
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore();
    }

    drawOver(ctx) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";

      // Vệt chém lưỡi liềm
      for (let i = 0; i < this.slashes.length; i++) {
        const s = this.slashes[i];
        const ratio = s.life / s.maxLife;
        const startA = s.angle - s.arc * 0.5;
        const endA = s.angle + s.arc * 0.5;
        ctx.globalAlpha = ratio * 0.85;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.width * (0.4 + ratio * 0.8);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.radius, startA, endA);
        ctx.stroke();

        ctx.globalAlpha = ratio;
        ctx.strokeStyle = s.color2;
        ctx.lineWidth = Math.max(2, s.width * 0.34 * ratio);
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.radius * 1.03, startA + 0.08, endA - 0.08);
        ctx.stroke();
      }

      // Tia sét gấp khúc
      for (let i = 0; i < this.bolts.length; i++) {
        const b = this.bolts[i];
        const ratio = b.life / b.maxLife;
        ctx.globalAlpha = ratio * 0.8;
        ctx.strokeStyle = b.color;
        ctx.lineWidth = b.width * (0.6 + ratio);
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(b.pts[0].x, b.pts[0].y);
        for (let k = 1; k < b.pts.length; k++) {
          ctx.lineTo(b.pts[k].x, b.pts[k].y);
        }
        ctx.stroke();

        ctx.globalAlpha = ratio;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = Math.max(1.2, b.width * 0.35);
        ctx.stroke();
      }

      // Hạt sáng
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        const ratio = p.life / p.maxLife;
        ctx.globalAlpha = ratio;
        if (p.shape === "spark") {
          ctx.strokeStyle = p.color;
          ctx.lineWidth = Math.max(1.5, p.size * 0.65);
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - p.vx * 0.045, p.y - p.vy * 0.045);
          ctx.stroke();
        } else if (p.shape === "diamond") {
          const sz = p.size * (0.4 + ratio * 0.7);
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y - sz);
          ctx.lineTo(p.x + sz, p.y);
          ctx.lineTo(p.x, p.y + sz);
          ctx.lineTo(p.x - sz, p.y);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(1, p.size * ratio), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Chớp sao 4 cánh khi trúng chiêu nặng / crit
      for (let i = 0; i < this.stars.length; i++) {
        const s = this.stars[i];
        const ratio = s.life / s.maxLife;
        const r = s.size * (0.65 + (1 - ratio) * 0.85);
        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.angle);
        ctx.globalAlpha = ratio;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.moveTo(0, -r);
        ctx.lineTo(r * 0.18, -r * 0.18);
        ctx.lineTo(r, 0);
        ctx.lineTo(r * 0.18, r * 0.18);
        ctx.lineTo(0, r);
        ctx.lineTo(-r * 0.18, r * 0.18);
        ctx.lineTo(-r, 0);
        ctx.lineTo(-r * 0.18, -r * 0.18);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      ctx.restore();

      // Số sát thương & chữ trạng thái
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let i = 0; i < this.texts.length; i++) {
        const t = this.texts[i];
        const ratio = t.life / t.maxLife;
        const pop = ratio > 0.8 ? 1 + (1 - (1 - ratio) / 0.2) * 0.35 : 1;
        ctx.globalAlpha = Math.min(1, ratio * 1.4);
        ctx.font = `900 ${Math.round(t.size * pop)}px "Segoe UI", system-ui, sans-serif`;
        ctx.lineWidth = 4;
        ctx.strokeStyle = "rgba(5, 8, 16, 0.9)";
        ctx.strokeText(t.text, t.x, t.y);
        ctx.fillStyle = t.color;
        ctx.fillText(t.text, t.x, t.y);
      }
      ctx.restore();
    }

    drawScreenFlash(ctx, w, h) {
      if (this.vignetteTimer > 0.01) {
        const alpha = Math.min(0.6, this.vignetteTimer * 0.9);
        const vg = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.28, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
        vg.addColorStop(0, "rgba(0,0,0,0)");
        vg.addColorStop(1, "rgba(2,4,12,0.88)");
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
      if (this.flashAlpha <= 0.01) return;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = this.flashAlpha;
      ctx.fillStyle = this.flashColor;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }

  window.TBA.vfx = new VFXManager();
})();
