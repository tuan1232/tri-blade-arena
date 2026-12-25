/* ==========================================================
   js/input.js — Điều khiển & Gán phím ổn định cho 1–4 người chơi
   - Dùng KeyboardEvent.code (miễn nhiễm lỗi Unikey/Telex trên Windows)
   - Input Buffer 120ms (không mất nút khi dính Hit-stop / cuối đòn)
   - Tự chống kẹt phím khi Alt-Tab / mất focus / chuột phải
   - Hỗ trợ tự động Tay cầm (Gamepad API 1–4) song song bàn phím
   ========================================================== */
(function () {
  window.TBA = window.TBA || {};

  const STORAGE_KEY_V2 = "tba_keybinds_v2";
  const STORAGE_KEY_V1 = "tba_keybinds_v1";
  const BUFFER_MS = 120;

  const ACTIONS = [
    { id: "up", label: "Lên" },
    { id: "down", label: "Xuống" },
    { id: "left", label: "Trái" },
    { id: "right", label: "Phải" },
    { id: "attack", label: "Đánh (Combo)" },
    { id: "dash", label: "Lướt / Né" },
    { id: "skill", label: "Kỹ năng" },
    { id: "ult", label: "Tuyệt kỹ (Nộ)" }
  ];

  // Preset mặc định: giữ quen tay P1-P3 trên Laptop, P4 cụm Numpad (hoặc chuyển sang Preset 4P Laptop)
  const PRESET_LAPTOP = [
    {
      up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD",
      attack: "KeyF", dash: "KeyG", skill: "KeyC", ult: "KeyV"
    },
    {
      up: "KeyI", down: "KeyK", left: "KeyJ", right: "KeyL",
      attack: "KeyU", dash: "KeyO", skill: "KeyY", ult: "KeyP"
    },
    {
      up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
      attack: "Comma", dash: "Period", skill: "Slash", ult: "ShiftRight"
    },
    {
      up: "Numpad8", down: "Numpad5", left: "Numpad4", right: "Numpad6",
      attack: "Numpad1", dash: "Numpad2", skill: "Numpad3", ult: "Numpad0"
    }
  ];

  // Preset 4 Người trên 1 Laptop 14" KHÔNG có Numpad (32 phím tách 4 cụm không trùng)
  const PRESET_LAPTOP_4P = [
    {
      up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD",
      attack: "KeyQ", dash: "KeyE", skill: "KeyC", ult: "KeyV"
    },
    {
      up: "KeyT", down: "KeyG", left: "KeyF", right: "KeyH",
      attack: "KeyR", dash: "KeyY", skill: "KeyB", ult: "KeyN"
    },
    {
      up: "KeyI", down: "KeyK", left: "KeyJ", right: "KeyL",
      attack: "KeyU", dash: "KeyO", skill: "KeyM", ult: "KeyP"
    },
    {
      up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
      attack: "Comma", dash: "Period", skill: "Slash", ult: "ShiftRight"
    }
  ];

  // Preset Bàn phím Fullsize có Numpad
  const PRESET_FULLSIZE = [
    {
      up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD",
      attack: "KeyF", dash: "KeyG", skill: "KeyC", ult: "KeyV"
    },
    {
      up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
      attack: "Comma", dash: "Period", skill: "Slash", ult: "ShiftRight"
    },
    {
      up: "Numpad8", down: "Numpad5", left: "Numpad4", right: "Numpad6",
      attack: "Numpad1", dash: "Numpad2", skill: "Numpad3", ult: "Numpad0"
    },
    {
      up: "KeyI", down: "KeyK", left: "KeyJ", right: "KeyL",
      attack: "KeyU", dash: "KeyO", skill: "KeyY", ult: "KeyP"
    }
  ];

  function cloneBindings(src) {
    return src.map((obj) => Object.assign({}, obj));
  }

  function formatKeyCode(code) {
    if (!code) return "?";
    if (code.startsWith("Key")) return code.slice(3);
    if (code.startsWith("Digit")) return code.slice(5);
    if (code.startsWith("Numpad")) return "Num" + code.slice(6);
    const map = {
      ArrowUp: "↑",
      ArrowDown: "↓",
      ArrowLeft: "←",
      ArrowRight: "→",
      Comma: ",",
      Period: ".",
      Slash: "/",
      Backslash: "\\",
      Semicolon: ";",
      Quote: "'",
      BracketLeft: "[",
      BracketRight: "]",
      ShiftLeft: "L-Shift",
      ShiftRight: "R-Shift",
      ControlLeft: "L-Ctrl",
      ControlRight: "R-Ctrl",
      AltLeft: "L-Alt",
      AltRight: "R-Alt",
      Space: "Space",
      Enter: "Enter",
      NumpadEnter: "NumEnt",
      Minus: "-",
      Equal: "=",
      Backquote: "`"
    };
    return map[code] || code;
  }

  class InputManager {
    constructor() {
      this.bindings = this.loadBindings();
      this.down = new Set();
      this.pressed = new Set();
      this.bufferedUntil = new Map();
      this.gpPrevButtons = [[], [], [], []];
      this.captureCallback = null;
      this.inMatch = false;
      this.testModalOpen = false;
      this.onAnyChange = null;
      this.boundCodes = new Set();
      this._rebuildBoundSet();

      window.addEventListener("keydown", (e) => this._onKeyDown(e), { passive: false });
      window.addEventListener("keyup", (e) => this._onKeyUp(e));
      window.addEventListener("blur", () => this.clearAllKeys());
      window.addEventListener("contextmenu", () => {
        if (this.inMatch) this.clearAllKeys();
      });
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) this.clearAllKeys();
      });
    }

    clearAllKeys() {
      this.down.clear();
      this.pressed.clear();
      this.bufferedUntil.clear();
      if (this.onAnyChange) this.onAnyChange();
    }

    _rebuildBoundSet() {
      this.boundCodes.clear();
      this.bindings.forEach((b) => {
        Object.values(b).forEach((code) => this.boundCodes.add(code));
      });
    }

    loadBindings() {
      try {
        const raw2 = localStorage.getItem(STORAGE_KEY_V2);
        if (raw2) {
          const parsed2 = JSON.parse(raw2);
          if (Array.isArray(parsed2) && parsed2.length === 4) {
            return cloneBindings(parsed2);
          }
        }
        // Kế thừa phím P1..P3 từ bản cũ nếu người chơi đã từng chỉnh
        const raw1 = localStorage.getItem(STORAGE_KEY_V1);
        if (raw1) {
          const parsed1 = JSON.parse(raw1);
          if (Array.isArray(parsed1) && parsed1.length === 3) {
            const merged = cloneBindings(parsed1);
            merged.push(Object.assign({}, PRESET_LAPTOP[3]));
            return merged;
          }
        }
      } catch (_) {}
      return cloneBindings(PRESET_LAPTOP);
    }

    saveBindings() {
      this._rebuildBoundSet();
      try {
        localStorage.setItem(STORAGE_KEY_V2, JSON.stringify(this.bindings));
      } catch (_) {}
    }

    applyPreset(name) {
      if (name === "fullsize") {
        this.bindings = cloneBindings(PRESET_FULLSIZE);
      } else if (name === "laptop4p") {
        this.bindings = cloneBindings(PRESET_LAPTOP_4P);
      } else {
        this.bindings = cloneBindings(PRESET_LAPTOP);
      }
      this.saveBindings();
    }

    assignKey(playerIdx, actionId, newCode) {
      const oldCode = this.bindings[playerIdx][actionId];
      let swappedWith = null;

      for (let p = 0; p < 4; p++) {
        for (const act of ACTIONS) {
          if (p === playerIdx && act.id === actionId) continue;
          if (this.bindings[p][act.id] === newCode) {
            this.bindings[p][act.id] = oldCode;
            swappedWith = `P${p + 1} (${act.label})`;
          }
        }
      }
      this.bindings[playerIdx][actionId] = newCode;
      this.saveBindings();
      return { swappedWith, oldCode, newCode };
    }

    startCapture(cb) {
      this.captureCallback = cb;
    }

    cancelCapture() {
      this.captureCallback = null;
    }

    _onKeyDown(e) {
      const code = e.code || e.key;

      if (this.captureCallback) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const cb = this.captureCallback;
        this.captureCallback = null;
        if (code === "Escape") {
          cb(null);
        } else {
          cb(code);
        }
        return;
      }

      if ((this.inMatch || this.testModalOpen) && (this.boundCodes.has(code) || code.startsWith("Arrow") || code === "Space")) {
        e.preventDefault();
      }

      // Bỏ qua auto-repeat của hệ điều hành để tránh spam pressed giả
      if (!e.repeat && !this.down.has(code)) {
        this.pressed.add(code);
        this.bufferedUntil.set(code, performance.now() + BUFFER_MS);
      }
      this.down.add(code);
      if (this.onAnyChange && this.testModalOpen) this.onAnyChange();
    }

    _onKeyUp(e) {
      const code = e.code || e.key;
      this.down.delete(code);
      if (this.onAnyChange && this.testModalOpen) this.onAnyChange();
    }

    consumeFrame() {
      this.pressed.clear();
    }

    consumeBuffer(code) {
      this.bufferedUntil.delete(code);
    }

    _hasBuffered(code, now) {
      const exp = this.bufferedUntil.get(code);
      if (!exp) return false;
      if (now <= exp) return true;
      this.bufferedUntil.delete(code);
      return false;
    }

    _pollGamepad(slotIdx) {
      if (!navigator.getGamepads) return null;
      const pads = navigator.getGamepads();
      const gp = pads && pads[slotIdx];
      if (!gp || !gp.connected) return null;

      const prev = this.gpPrevButtons[slotIdx] || [];
      const btnDown = (i) => !!(gp.buttons[i] && gp.buttons[i].pressed);
      const btnJust = (i) => btnDown(i) && !prev[i];

      let mx = gp.axes[0] || 0;
      let my = gp.axes[1] || 0;
      if (Math.hypot(mx, my) < 0.22) {
        mx = 0;
        my = 0;
      }
      if (btnDown(14)) mx -= 1;
      if (btnDown(15)) mx += 1;
      if (btnDown(12)) my -= 1;
      if (btnDown(13)) my += 1;

      const state = {
        moveX: Math.max(-1, Math.min(1, mx)),
        moveY: Math.max(-1, Math.min(1, my)),
        attackDown: btnDown(0) || btnDown(2),
        attackPressed: btnJust(0) || btnJust(2),
        dashPressed: btnJust(1) || btnJust(5),
        skillPressed: btnJust(3) || btnJust(4),
        ultPressed: btnJust(7) || btnJust(6)
      };

      this.gpPrevButtons[slotIdx] = gp.buttons.map((b) => !!(b && b.pressed));
      return state;
    }

    getPlayerState(slotIdx) {
      const now = performance.now();
      const b = this.bindings[slotIdx] || this.bindings[0];
      const left = this.down.has(b.left);
      const right = this.down.has(b.right);
      const up = this.down.has(b.up);
      const down = this.down.has(b.down);
      const attackDown = this.down.has(b.attack);
      const skillDown = this.down.has(b.skill);

      const attackPressed = this.pressed.has(b.attack) || this._hasBuffered(b.attack, now);
      const skillPressed = this.pressed.has(b.skill) || this._hasBuffered(b.skill, now);
      const dashPressed = this.pressed.has(b.dash) || this._hasBuffered(b.dash, now);
      const ultPressed =
        this.pressed.has(b.ult) ||
        this._hasBuffered(b.ult, now) ||
        (attackDown && skillDown && (attackPressed || skillPressed));

      let moveX = (right ? 1 : 0) - (left ? 1 : 0);
      let moveY = (down ? 1 : 0) - (up ? 1 : 0);

      // Gộp thêm tay cầm nếu có cắm
      const gp = this._pollGamepad(slotIdx);
      if (gp) {
        if (Math.hypot(moveX, moveY) < 0.05) {
          moveX = gp.moveX;
          moveY = gp.moveY;
        }
        return {
          moveX,
          moveY,
          attackDown: attackDown || gp.attackDown,
          attackPressed: attackPressed || gp.attackPressed,
          dashPressed: dashPressed || gp.dashPressed,
          skillPressed: skillPressed || gp.skillPressed,
          ultPressed: ultPressed || gp.ultPressed,
          codes: b
        };
      }

      return {
        moveX,
        moveY,
        attackDown,
        attackPressed,
        dashPressed,
        skillPressed,
        ultPressed,
        codes: b
      };
    }

    acknowledgeAction(slotIdx, actionId) {
      const b = this.bindings[slotIdx];
      if (b && b[actionId]) {
        this.bufferedUntil.delete(b[actionId]);
      }
    }

    getDownCodes() {
      return Array.from(this.down);
    }

    describeCodeOwner(code) {
      for (let p = 0; p < 4; p++) {
        for (const act of ACTIONS) {
          if (this.bindings[p][act.id] === code) {
            return `P${p + 1}:${act.label}`;
          }
        }
      }
      return null;
    }
  }

  window.TBA.ACTIONS = ACTIONS;
  window.TBA.formatKeyCode = formatKeyCode;
  window.TBA.input = new InputManager();
})();
