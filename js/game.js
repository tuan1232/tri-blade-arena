/* ==========================================================
   js/game.js — Engine chính: Vòng lặp, Vật lý, PvP, Co-op Boss, UI
   ========================================================== */
(function () {
  window.TBA = window.TBA || {};

  const { audio, input, vfx, net, CLASSES, UPGRADES, BOSS_POOL, PLAYER_COLORS, ACTIONS, formatKeyCode } = window.TBA;

  const ARENA_W = 1280;
  const ARENA_H = 720;
  const WIN_CROWNS = 3;
  const ZONE_START_TIME = 50;
  const BEST_WAVE_KEY = "tba_best_wave_v1";
  const BEST_HARDCORE_KEY = "tba_best_hardcore_v1";

  // Chướng ngại vật (trụ năng lượng Neon)
  const PILLARS_PVP = [
    { x: 310, y: 200, r: 34 },
    { x: 970, y: 200, r: 34 },
    { x: 310, y: 520, r: 34 },
    { x: 970, y: 520, r: 34 }
  ];

  const PILLARS_COOP = [
    { x: 280, y: 360, r: 32 },
    { x: 1000, y: 360, r: 32 }
  ];

  class GameEngine {
    constructor() {
      this.canvas = document.getElementById("gameCanvas");
      this.ctx = this.canvas.getContext("2d");

      this.arena = { w: ARENA_W, h: ARENA_H };
      this.view = { scale: 1, offX: 0, offY: 0, dpr: 1, w: 1280, h: 720 };

      // Cấu hình sảnh (Offline 1–4 người • Online mỗi máy 1–3 người, tối đa 6 người/phòng)
      this.mode = "pvp"; // "pvp" | "coop" | "hardcore"
      this.playerCount = 3;
      this.lobbySlots = [
        { classId: "fire", state: "human" },
        { classId: "lightning", state: "human" },
        { classId: "ice", state: "human" },
        { classId: "gunner", state: "off" }
      ];
      this.onlineLocalSlots = [
        { classId: "fire" },
        { classId: "lightning" }
      ];
      this.onlineFillBots = false;
      this.netSnapTimer = 0;
      this.netSnapSeq = 0;
      this._sentEnemyMeta = new Set();
      this._clientEnemyMeta = new Map();
      this._lastClientInputSig = "";
      this.clientInputTimer = 0;
      this.clientEdgeMask = [0, 0, 0];
      this.clientProjTrails = new Map();
      this._nextProjNid = 1;

      // Trạng thái game
      this.state = "lobby"; // "lobby" | "playing" | "paused" | "roundOver" | "matchOver"
      this.round = 1;
      this.wave = 1;
      this.elapsed = 0;
      this.roundOverTimer = 0;
      this.waveClearTimer = 0;
      this.coreSpawnTimer = 8;
      this.zoneRadius = 900;

      // Entities
      this.fighters = [];
      this.enemies = [];
      this.projectiles = [];
      this.hazards = [];
      this.cores = [];
      this.pillars = PILLARS_PVP;

      // Co-op Endless queue & Upgrade state
      this.spawnQueue = [];
      this.bossQueue = [];
      this.spawnQueueTimer = 0;
      this.upgradeState = null;
      this.lastWaveScale = { hp: 1, dmg: 1, spd: 1, tier: 1 };
      this.bestWave = this._loadBestWave(BEST_WAVE_KEY);
      this.bestHardcoreWave = this._loadBestWave(BEST_HARDCORE_KEY);

      // Tiện ích: Hiển thị Hitbox, Combo Liên Trảm & Sự kiện Wave
      this.showHitboxes = false;
      this.comboCount = 0;
      this.comboTimer = 0;
      this.waveMutator = "";

      // Tri-Link Synergy (Co-op)
      this.synergyUsedAt = -999;
      this.synergyBeamTimer = 0;

      // FPS counter
      this.fpsFrames = 0;
      this.fpsAcc = 0;
      this.fpsDisplay = 60;

      // Timers UI
      this.announcerTimer = 0;
      this.cutinTimer = 0;
      this.matchTime = 0;
      this.lastTime = 0;
      this.hudTick = 0;
      this.bgPulse = 0;

      net.installEventHooks(vfx, audio);
      this._bindNetCallbacks();
      this._bindDOM();
      this._renderLobby();
      this._resize();
      window.addEventListener("resize", () => this._resize());
      window.addEventListener("keydown", (e) => {
        if (e.code === "Escape") {
          if (this.keybindModalOpen()) {
            this.closeKeybinds();
          } else if (this.state === "playing") {
            this.setPaused(true);
          } else if (this.state === "paused") {
            this.setPaused(false);
          }
        } else if (e.code === "KeyH" && !this.keybindModalOpen() && !input.captureCallback && this.state === "playing") {
          // Chỉ bật/tắt bằng phím H nếu H không đang được gán cho người chơi sống trên máy này
          const hBound = this.fighters.some(
            (f) => !f.isBot && !f.isRemote && f.alive && Object.values(input.bindings[f.slotIdx]).includes("KeyH")
          );
          if (!hBound) this.toggleHitboxes();
        }
      });

      this.lastTime = performance.now();
      requestAnimationFrame((t) => this._loop(t));
    }

    isCoop() {
      return this.mode === "coop" || this.mode === "hardcore";
    }

    isHardcore() {
      return this.mode === "hardcore";
    }

    toggleHitboxes() {
      this.showHitboxes = !this.showHitboxes;
      const btn = document.getElementById("btnToggleHitbox");
      if (btn) btn.classList.toggle("active", this.showHitboxes);
    }

    keybindModalOpen() {
      return !document.getElementById("keybindModal").classList.contains("hidden");
    }

    _bindDOM() {
      const switchMode = (newMode) => {
        audio.unlock();
        if (net.isClient()) return;
        this.mode = newMode;
        if (net.isHost()) {
          net.hostUpdateConfig(this.onlineLocalSlots, this.mode, this.onlineFillBots);
        } else {
          this._ensureMinimumSlots();
        }
        this._renderLobby();
      };

      // Mode buttons
      document.getElementById("modePvpBtn").addEventListener("click", () => switchMode("pvp"));
      document.getElementById("modeCoopBtn").addEventListener("click", () => switchMode("coop"));
      document.getElementById("modeHardcoreBtn").addEventListener("click", () => switchMode("hardcore"));
      document.getElementById("btnToggleHitbox").addEventListener("click", () => {
        this.toggleHitboxes();
      });

      // Online P2P Room buttons
      document.getElementById("btnCreateRoom").addEventListener("click", () => {
        audio.unlock();
        this._seedOnlineLocalFromOffline();
        net.createRoom(this.onlineLocalSlots, this.mode, this.onlineFillBots);
      });
      document.getElementById("btnJoinRoom").addEventListener("click", () => {
        audio.unlock();
        this._seedOnlineLocalFromOffline();
        const code = document.getElementById("inpRoomCode").value;
        net.joinRoom(code, this.onlineLocalSlots);
      });
      document.getElementById("inpRoomCode").addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          document.getElementById("btnJoinRoom").click();
        }
      });
      document.getElementById("btnCopyRoom").addEventListener("click", () => {
        if (!net.roomCode) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(net.roomCode).catch(() => {});
        }
        const btn = document.getElementById("btnCopyRoom");
        btn.textContent = "✓ Đã copy";
        setTimeout(() => {
          btn.textContent = "📋 Copy";
        }, 1200);
      });
      document.getElementById("btnLeaveRoom").addEventListener("click", () => {
        net.leaveRoom(false);
        this._renderLobby();
      });

      // Player count buttons (Offline 1..4 • Online 1..3 trên máy này)
      document.querySelectorAll("[data-pcount]").forEach((btn) => {
        btn.addEventListener("click", () => {
          audio.unlock();
          const n = Number(btn.getAttribute("data-pcount")) || 2;
          this.setPlayerCount(n);
        });
      });

      document.getElementById("btnFillBots").addEventListener("click", () => {
        audio.unlock();
        if (net.isClient()) return;
        if (net.isHost()) {
          this.onlineFillBots = !this.onlineFillBots;
          net.hostUpdateConfig(this.onlineLocalSlots, this.mode, this.onlineFillBots);
          this._renderLobby();
          return;
        }
        const hasOff = this.lobbySlots.some((s) => s.state === "off");
        if (hasOff) {
          this.lobbySlots.forEach((s) => {
            if (s.state === "off") s.state = "bot";
          });
        } else {
          this.lobbySlots.forEach((s, i) => {
            if (s.state === "bot" && i >= this.playerCount) s.state = "off";
          });
          this._ensureMinimumSlots();
        }
        this._renderLobby();
      });

      // Lobby buttons
      document.getElementById("btnStartGame").addEventListener("click", () => {
        audio.unlock();
        if (net.isClient()) return;
        this.startMatch();
      });
      document.getElementById("btnOpenKeybinds").addEventListener("click", () => this.openKeybinds());
      document.getElementById("btnPauseKeybinds").addEventListener("click", () => this.openKeybinds());
      document.getElementById("btnCloseKeybinds").addEventListener("click", () => this.closeKeybinds());
      document.getElementById("btnSaveCloseKeybinds").addEventListener("click", () => this.closeKeybinds());

      document.getElementById("btnPresetLaptop").addEventListener("click", () => {
        input.applyPreset("laptop");
        this._renderKeybindGrid();
        this._renderLobby();
        this._setKeybindStatus("Đã áp dụng Preset 1–3P Quen Tay (WASD / IJKL / ↑↓←→ / Numpad).", "swapped");
      });
      document.getElementById("btnPresetLaptop4p").addEventListener("click", () => {
        input.applyPreset("laptop4p");
        this._renderKeybindGrid();
        this._renderLobby();
        this._setKeybindStatus("Đã áp dụng Preset 4P Laptop Không Numpad (WASD / TFGH / IJKL / ↑↓←→).", "swapped");
      });
      document.getElementById("btnPresetFullsize").addEventListener("click", () => {
        input.applyPreset("fullsize");
        this._renderKeybindGrid();
        this._renderLobby();
        this._setKeybindStatus("Đã áp dụng Preset Fullsize Có Numpad.", "swapped");
      });
      document.getElementById("btnResetKeybinds").addEventListener("click", () => {
        input.applyPreset("laptop");
        this._renderKeybindGrid();
        this._renderLobby();
        this._setKeybindStatus("Đã khôi phục phím mặc định.", "");
      });

      // Mute buttons
      const syncMuteUI = () => {
        const m = audio.muted;
        document.getElementById("btnToggleMute").textContent = m ? "🔇" : "🔊";
        document.getElementById("btnLobbyMute").textContent = m ? "🔇 Âm thanh: TẮT" : "🔊 Âm thanh: BẬT";
      };
      document.getElementById("btnToggleMute").addEventListener("click", () => {
        audio.toggleMute();
        syncMuteUI();
      });
      document.getElementById("btnLobbyMute").addEventListener("click", () => {
        audio.unlock();
        audio.toggleMute();
        syncMuteUI();
      });

      // Pause & Result buttons
      document.getElementById("btnOpenPause").addEventListener("click", () => this.setPaused(true));
      document.getElementById("btnResume").addEventListener("click", () => this.setPaused(false));
      document.getElementById("btnRestartMatch").addEventListener("click", () => {
        if (net.isClient()) return;
        document.getElementById("pauseModal").classList.add("hidden");
        this.startMatch();
      });
      document.getElementById("btnBackToLobby").addEventListener("click", () => this.backToLobby(true));
      document.getElementById("btnPlayAgain").addEventListener("click", () => {
        if (net.isClient()) return;
        document.getElementById("resultModal").classList.add("hidden");
        this.startMatch();
      });
      document.getElementById("btnResultLobby").addEventListener("click", () => this.backToLobby(true));

      input.onAnyChange = () => this._updateGhostTest();
    }

    _loadBestWave(key = BEST_WAVE_KEY) {
      try {
        const v = parseInt(localStorage.getItem(key) || "0", 10);
        return Number.isFinite(v) && v > 0 ? v : 0;
      } catch (_) {
        return 0;
      }
    }

    _saveBestWave(w) {
      if (this.isHardcore()) {
        if (w > this.bestHardcoreWave) {
          this.bestHardcoreWave = w;
          try {
            localStorage.setItem(BEST_HARDCORE_KEY, String(w));
          } catch (_) {}
        }
      } else if (w > this.bestWave) {
        this.bestWave = w;
        try {
          localStorage.setItem(BEST_WAVE_KEY, String(w));
        } catch (_) {}
      }
    }

    _seedOnlineLocalFromOffline() {
      const humans = this.lobbySlots.filter((s) => s.state === "human").map((s) => ({ classId: s.classId }));
      if (humans.length > 0) {
        this.onlineLocalSlots = humans.slice(0, net.maxLocalOnline());
      } else if (!this.onlineLocalSlots || this.onlineLocalSlots.length === 0) {
        this.onlineLocalSlots = [{ classId: this.lobbySlots[0].classId || "fire" }];
      }
    }

    _bindNetCallbacks() {
      net.onStateChange = () => {
        this._syncOnlineBar();
        if (this.state === "lobby") {
          this._renderLobby();
        }
      };

      net.onLobbySync = (lobby) => {
        if (lobby && lobby.mode) {
          this.mode = lobby.mode;
        }
        if (net.isClient() && lobby && Array.isArray(lobby.entries) && net.myPeerId) {
          const mine = lobby.entries.filter((e) => !e.isBot && e.ownerPeer === net.myPeerId);
          if (mine.length > 0) {
            this.onlineLocalSlots = mine.map((e) => ({ classId: e.classId }));
          }
        }
        if (this.state === "lobby") {
          this._renderLobby();
        }
      };

      net.onMatchStart = (msg) => {
        this._startClientMatch(msg);
      };

      net.onSnapshot = (msg) => {
        this._applyClientSnapshot(msg);
      };

      net.onUpgradeSync = (msg) => {
        this._applyClientUpgradeSync(msg);
      };

      net.onUpgradeAction = (peerId, msg) => {
        this._handleHostRemoteUpgradeAction(peerId, msg);
      };

      net.onPauseSync = (paused) => {
        if (!net.isClient()) return;
        if (this.state !== "playing" && this.state !== "paused") return;
        this.state = paused ? "paused" : "playing";
        document.getElementById("pauseModal").classList.toggle("hidden", !paused);
        input.inMatch = !paused;
      };

      net.onResultSync = (msg) => {
        if (!net.isClient()) return;
        this._applyClientResult(msg);
      };

      net.onBackToLobby = () => {
        if (!net.isClient()) return;
        this.backToLobby(false);
      };

      net.onClientDisconnectedMidMatch = (peerId, label) => {
        if (!net.isHost()) return;
        let converted = 0;
        for (const f of this.fighters) {
          if (f.ownerPeer === peerId) {
            f.isRemote = false;
            f.isBot = true;
            f.ownerPeer = "bot";
            f.machineTag = "BOT AI";
            converted++;
          }
        }
        if (converted > 0) {
          this._buildHudPlayers();
          this.announce(`⚠️ ${label} RỜI TRẬN`, "BOT AI ĐÃ TIẾP QUẢN ĐỒNG ĐỘI!", 1.8);
          if (this.state === "upgrade" && this.upgradeState) {
            for (const slot of this.upgradeState.slots) {
              if (slot.f.isBot && !slot.locked) {
                slot.cursor = Math.floor(Math.random() * Math.max(1, slot.choices.length));
                slot.locked = true;
              }
            }
            this._renderUpgradeModal();
            this._broadcastUpgradeState(true);
            if (this.upgradeState.slots.every((s) => s.locked)) {
              setTimeout(() => this._finishUpgradeModal(), 300);
            }
          }
        }
      };

      net.onHostDisconnected = () => {
        if (this.state !== "lobby") {
          this.backToLobby(false);
        } else {
          this._renderLobby();
        }
      };
    }

    _syncOnlineBar() {
      const bar = document.getElementById("onlineBar");
      const badge = document.getElementById("onlineRoleBadge");
      const status = document.getElementById("onlineStatusText");
      const offCtrls = document.getElementById("onlineOfflineCtrls");
      const roomCtrls = document.getElementById("onlineRoomCtrls");
      const codeTxt = document.getElementById("roomCodeText");
      const pingTag = document.getElementById("lobbyPingTag");
      const btnP4 = document.getElementById("btnPcount4");
      const pLabel = document.getElementById("pcountLabel");
      const startBtn = document.getElementById("btnStartGame");
      const restartBtn = document.getElementById("btnRestartMatch");
      const againBtn = document.getElementById("btnPlayAgain");

      if (!bar) return;
      const online = net.isOnline();
      bar.classList.toggle("connected", online);
      offCtrls.classList.toggle("hidden", online);
      roomCtrls.classList.toggle("hidden", !online);
      status.textContent = net.statusText;

      if (!online) {
        badge.className = "online-badge";
        badge.textContent = "📴 OFFLINE 1 MÁY";
        if (btnP4) btnP4.classList.remove("hidden");
        if (pLabel) pLabel.textContent = "👥 CHẾ ĐỘ NGƯỜI CHƠI (1–4P):";
        if (startBtn) {
          startBtn.disabled = false;
          startBtn.textContent = "▶ VÀO TRẬN NGAY";
        }
        if (restartBtn) restartBtn.classList.remove("hidden");
        if (againBtn) {
          againBtn.disabled = false;
          againBtn.textContent = "⚔️ TÁI ĐẤU NGAY";
        }
      } else {
        codeTxt.textContent = net.roomCode || "-----";
        if (btnP4) btnP4.classList.add("hidden");
        if (pLabel) pLabel.textContent = "💻 SỐ NGƯỜI TRÊN MÁY NÀY (TỐI ĐA 3):";
        if (net.isHost()) {
          badge.className = "online-badge host";
          badge.textContent = "👑 CHỦ PHÒNG ONLINE";
          const modeTag = net.isDirectP2P() ? "⚡P2P" : "🌐Relay";
          pingTag.textContent =
            net.clients.size === 0
              ? "🟡 Chờ máy bạn..."
              : `🟢 ${1 + net.clients.size} máy (${modeTag}${net.pingMs > 0 ? " " + net.pingMs + "ms" : ""})`;
          if (startBtn) {
            startBtn.disabled = false;
            startBtn.textContent = "▶ BẮT ĐẦU PHÒNG ONLINE";
          }
          if (restartBtn) restartBtn.classList.remove("hidden");
          if (againBtn) {
            againBtn.disabled = false;
            againBtn.textContent = "⚔️ TÁI ĐẤU CẢ PHÒNG";
          }
        } else {
          badge.className = "online-badge client";
          badge.textContent = "🌐 KHÁCH ĐÃ GHÉP";
          const modeTag = net.isDirectP2P() ? "⚡P2P" : "🌐Relay";
          pingTag.textContent = net.pingMs > 0 ? `🟢 ${modeTag} ${net.pingMs}ms` : `🟢 Đã nối (${modeTag})`;
          if (startBtn) {
            startBtn.disabled = true;
            startBtn.textContent = "⏳ CHỜ CHỦ PHÒNG BẮT ĐẦU...";
          }
          if (restartBtn) restartBtn.classList.add("hidden");
          if (againBtn) {
            againBtn.disabled = true;
            againBtn.textContent = "⏳ CHỜ CHỦ PHÒNG TÁI ĐẤU...";
          }
        }
      }
    }

    setPlayerCount(n) {
      if (net.isOnline()) {
        const count = Math.max(1, Math.min(net.maxLocalOnline(), n));
        const defaults = ["fire", "lightning", "ice", "gunner", "wind", "morph"];
        while (this.onlineLocalSlots.length < count) {
          const nextCls = defaults[(this.onlineLocalSlots.length + (net.isClient() ? 3 : 0)) % defaults.length];
          this.onlineLocalSlots.push({ classId: nextCls });
        }
        if (this.onlineLocalSlots.length > count) {
          this.onlineLocalSlots = this.onlineLocalSlots.slice(0, count);
        }
        if (net.isHost()) {
          const res = net.hostUpdateConfig(this.onlineLocalSlots, this.mode, this.onlineFillBots);
          if (!res.ok) {
            this.onlineLocalSlots = this.onlineLocalSlots.slice(0, res.count);
            net.statusText = `ℹ️ Phòng tối đa 6 người — máy chủ giữ ${res.count} người!`;
          }
        } else {
          net.clientUpdateSlots(this.onlineLocalSlots);
        }
        this._renderLobby();
        return;
      }

      this.playerCount = Math.max(1, Math.min(4, n));
      for (let i = 0; i < 4; i++) {
        this.lobbySlots[i].state = i < this.playerCount ? "human" : "off";
      }
      this._ensureMinimumSlots();
      this._renderLobby();
    }

    _ensureMinimumSlots() {
      const minRequired = this.mode === "pvp" ? 2 : 1;
      let active = this.lobbySlots.filter((s) => s.state !== "off").length;
      for (let i = 0; i < 4 && active < minRequired; i++) {
        if (this.lobbySlots[i].state === "off") {
          this.lobbySlots[i].state = i === 0 ? "human" : "bot";
          active++;
        }
      }
    }

    _syncModeButtons() {
      this._syncOnlineBar();
      document.getElementById("modePvpBtn").classList.toggle("active", this.mode === "pvp");
      document.getElementById("modeCoopBtn").classList.toggle("active", this.mode === "coop");
      document.getElementById("modeHardcoreBtn").classList.toggle("active", this.mode === "hardcore");

      if (net.isOnline()) {
        const myCount = this.onlineLocalSlots.length;
        document.querySelectorAll("[data-pcount]").forEach((btn) => {
          const n = Number(btn.getAttribute("data-pcount"));
          btn.classList.toggle("active", n === myCount);
        });
        const fillBtn = document.getElementById("btnFillBots");
        if (fillBtn) {
          fillBtn.classList.toggle("hidden", net.isClient());
          fillBtn.textContent = this.onlineFillBots ? "🧹 Tắt lấp Bot phòng (6P)" : "🤖 Lấp Bot đủ 6 ghế";
        }
      } else {
        const humanCount = this.lobbySlots.filter((s) => s.state === "human").length;
        document.querySelectorAll("[data-pcount]").forEach((btn) => {
          const n = Number(btn.getAttribute("data-pcount"));
          btn.classList.toggle("active", n === (humanCount > 0 ? humanCount : this.playerCount));
        });
        const fillBtn = document.getElementById("btnFillBots");
        if (fillBtn) {
          fillBtn.classList.remove("hidden");
          const hasOff = this.lobbySlots.some((s) => s.state === "off");
          fillBtn.textContent = hasOff ? "🤖 Lấp Bot các ghế trống" : "🧹 Bỏ bớt Bot phụ";
        }
      }

      const badge = document.getElementById("coopBestBadge");
      if (badge) {
        badge.textContent = this.bestWave > 0 ? `Kỷ lục: Wave ${this.bestWave}` : "";
      }
      const hcBadge = document.getElementById("hardcoreBestBadge");
      if (hcBadge) {
        hcBadge.textContent = this.bestHardcoreWave > 0 ? `Kỷ lục HC: Wave ${this.bestHardcoreWave}` : "";
      }
    }

    _renderOnlineLobby() {
      const wrap = document.getElementById("playersSetup");
      wrap.innerHTML = "";
      const lobby = net.sharedLobby;
      if (!lobby || !Array.isArray(lobby.entries)) return;

      const entries = lobby.entries;
      const lobbyCols = entries.length >= 5 ? 3 : Math.max(2, entries.length);
      wrap.style.setProperty("--lobby-cols", String(lobbyCols));
      const classKeys = Object.keys(CLASSES);

      entries.forEach((entry) => {
        const gIdx = entry.globalSlot;
        const cls = CLASSES[entry.classId] || CLASSES.fire;
        const isMine =
          !entry.isBot &&
          ((net.isHost() && entry.ownerPeer === "host") || (net.isClient() && entry.ownerPeer === net.myPeerId));

        const card = document.createElement("div");
        card.className = "player-card" + (!isMine && !entry.isBot ? " is-remote" : "");
        card.style.setProperty("--accent", PLAYER_COLORS[gIdx % PLAYER_COLORS.length]);

        const classButtons = classKeys
          .map((ck) => {
            const c = CLASSES[ck];
            const sel = entry.classId === ck ? "selected" : "";
            return `
              <button class="class-btn ${sel}" ${isMine ? `data-local-slot="${entry.localSlot}" data-cls="${ck}"` : "disabled"} style="--cls-color:${c.color};${!isMine ? "opacity:0.72;cursor:default" : ""}">
                <div class="class-btn-name">${c.name}</div>
                <div class="class-btn-role">${c.role}</div>
              </button>
            `;
          })
          .join("");

        const ownerLabel = entry.isBot
          ? "🤖 BOT AI"
          : isMine
          ? `💻 MÁY BẠN (Phím #${entry.localSlot + 1})`
          : `🌐 ${entry.machineTag}`;

        let keysHtml = "";
        if (isMine) {
          const b = input.bindings[entry.localSlot] || input.bindings[0];
          keysHtml = `
            <span class="mini-k">${formatKeyCode(b.up)}${formatKeyCode(b.left)}${formatKeyCode(b.down)}${formatKeyCode(b.right)}</span>
            <span class="mini-k">Đánh: ${formatKeyCode(b.attack)}</span>
            <span class="mini-k">Lướt: ${formatKeyCode(b.dash)}</span>
            <span class="mini-k">Skill: ${formatKeyCode(b.skill)}</span>
            <span class="mini-k">Ult: ${formatKeyCode(b.ult)}</span>
          `;
        } else {
          keysHtml = `<span class="mini-k">${entry.isBot ? "AI điều khiển tự động" : `Điều khiển trực tiếp từ ${entry.machineTag}`}</span>`;
        }

        card.innerHTML = `
          <div class="pc-head">
            <div class="pc-label">P${gIdx + 1} • ${cls.name}</div>
            <span class="pc-owner-tag ${!isMine ? "remote" : ""}">${ownerLabel}</span>
          </div>
          <div class="class-grid">${classButtons}</div>
          <div class="pc-ult-info">
            <div><strong>Kỹ năng:</strong> ${cls.skillName}</div>
            <div><strong>Tuyệt kỹ:</strong> ${cls.ultName} — ${cls.ultDesc}</div>
          </div>
          <div class="pc-keys-mini">${keysHtml}</div>
        `;
        wrap.appendChild(card);
      });

      wrap.querySelectorAll("[data-local-slot]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const lSlot = Number(btn.getAttribute("data-local-slot"));
          const ck = btn.getAttribute("data-cls");
          if (!this.onlineLocalSlots[lSlot]) return;
          this.onlineLocalSlots[lSlot].classId = ck;
          if (net.isHost()) {
            net.hostUpdateConfig(this.onlineLocalSlots, this.mode, this.onlineFillBots);
          } else {
            net.clientUpdateSlots(this.onlineLocalSlots);
          }
          this._renderLobby();
        });
      });
    }

    _renderLobby() {
      if (net.isOnline()) {
        this._syncModeButtons();
        this._renderOnlineLobby();
        return;
      }
      this._ensureMinimumSlots();
      this._syncModeButtons();
      const wrap = document.getElementById("playersSetup");
      wrap.style.setProperty("--lobby-cols", "4");
      wrap.innerHTML = "";
      const classKeys = Object.keys(CLASSES);

      for (let i = 0; i < 4; i++) {
        const slot = this.lobbySlots[i];
        const cls = CLASSES[slot.classId];
        const b = input.bindings[i];
        const isOff = slot.state === "off";
        const isBot = slot.state === "bot";

        const card = document.createElement("div");
        card.className = "player-card" + (isOff ? " is-off" : "");
        card.style.setProperty("--accent", PLAYER_COLORS[i]);

        const classButtons = classKeys
          .map((ck) => {
            const c = CLASSES[ck];
            const sel = slot.classId === ck ? "selected" : "";
            return `
              <button class="class-btn ${sel}" data-player="${i}" data-cls="${ck}" style="--cls-color:${c.color}">
                <div class="class-btn-name">${c.name}</div>
                <div class="class-btn-role">${c.role}</div>
              </button>
            `;
          })
          .join("");

        const stateLabel = isOff ? "➖ TẮT" : isBot ? "🤖 BOT AI" : "👤 NGƯỜI";
        const stateCls = isOff ? "is-off" : isBot ? "is-bot" : "";

        card.innerHTML = `
          <div class="pc-head">
            <div class="pc-label">P${i + 1} • ${cls.name}</div>
            <button class="bot-toggle ${stateCls}" data-toggle-bot="${i}">
              ${stateLabel}
            </button>
          </div>
          <div class="class-grid">${classButtons}</div>
          <div class="pc-ult-info">
            <div><strong>Kỹ năng:</strong> ${cls.skillName}</div>
            <div><strong>Tuyệt kỹ:</strong> ${cls.ultName} — ${cls.ultDesc}</div>
          </div>
          <div class="pc-keys-mini">
            <span class="mini-k">${formatKeyCode(b.up)}${formatKeyCode(b.left)}${formatKeyCode(b.down)}${formatKeyCode(b.right)}</span>
            <span class="mini-k">Đánh: ${formatKeyCode(b.attack)}</span>
            <span class="mini-k">Lướt: ${formatKeyCode(b.dash)}</span>
            <span class="mini-k">Skill: ${formatKeyCode(b.skill)}</span>
            <span class="mini-k">Ult: ${formatKeyCode(b.ult)}</span>
          </div>
        `;
        wrap.appendChild(card);
      }

      wrap.querySelectorAll("[data-toggle-bot]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.getAttribute("data-toggle-bot"));
          const cur = this.lobbySlots[idx].state;
          const minRequired = this.mode === "pvp" ? 2 : 1;
          const activeCount = this.lobbySlots.filter((s) => s.state !== "off").length;

          if (cur === "human") {
            this.lobbySlots[idx].state = "bot";
          } else if (cur === "bot") {
            this.lobbySlots[idx].state = activeCount > minRequired ? "off" : "human";
          } else {
            this.lobbySlots[idx].state = "human";
          }
          const hCount = this.lobbySlots.filter((s) => s.state === "human").length;
          if (hCount > 0) this.playerCount = hCount;
          this._renderLobby();
        });
      });

      wrap.querySelectorAll(".class-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.getAttribute("data-player"));
          const ck = btn.getAttribute("data-cls");
          this.lobbySlots[idx].classId = ck;
          if (this.lobbySlots[idx].state === "off") {
            this.lobbySlots[idx].state = "human";
          }
          this._renderLobby();
        });
      });
    }

    openKeybinds() {
      input.testModalOpen = true;
      document.getElementById("keybindModal").classList.remove("hidden");
      this._renderKeybindGrid();
      this._updateGhostTest();
      this._setKeybindStatus("Click vào bất kỳ ô phím nào rồi bấm phím mới để gán. Nhấn ESC để hủy.", "");
    }

    closeKeybinds() {
      input.cancelCapture();
      input.testModalOpen = false;
      input.clearAllKeys();
      document.getElementById("keybindModal").classList.add("hidden");
      this._renderLobby();
      this._buildHudPlayers();
    }

    _setKeybindStatus(msg, cls = "") {
      const el = document.getElementById("keybindStatus");
      el.className = "keybind-status" + (cls ? " " + cls : "");
      el.textContent = msg;
    }

    _renderKeybindGrid() {
      const grid = document.getElementById("keybindGrid");
      grid.innerHTML = "";
      for (let p = 0; p < 4; p++) {
        const col = document.createElement("div");
        col.className = "kb-col";
        col.style.setProperty("--pcolor", PLAYER_COLORS[p]);
        const rows = ACTIONS.map(
          (a) => `
          <div class="kb-row">
            <span>${a.label}</span>
            <button class="kb-key-btn" data-p="${p}" data-act="${a.id}">
              ${formatKeyCode(input.bindings[p][a.id])}
            </button>
          </div>
        `
        ).join("");
        const slotTitle = net.isOnline()
          ? p < 3
            ? `Phím Máy Này #${p + 1}${this.onlineLocalSlots[p] ? ` (${CLASSES[this.onlineLocalSlots[p].classId].name})` : ""}`
            : `Phím #4 (Chỉ Offline)`
          : `P${p + 1} (${CLASSES[this.lobbySlots[p].classId].name})`;
        col.innerHTML = `<h3>${slotTitle}</h3>${rows}`;
        grid.appendChild(col);
      }

      grid.querySelectorAll(".kb-key-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const p = Number(btn.getAttribute("data-p"));
          const act = btn.getAttribute("data-act");
          grid.querySelectorAll(".kb-key-btn").forEach((b) => b.classList.remove("waiting"));
          btn.classList.add("waiting");
          btn.textContent = "Đợi phím...";
          const actObj = ACTIONS.find((x) => x.id === act);
          this._setKeybindStatus(`Đang gán phím cho P${p + 1} — ${actObj.label}... Bấm phím mới (ESC để hủy).`, "listening");

          input.startCapture((newCode) => {
            if (!newCode) {
              this._renderKeybindGrid();
              this._setKeybindStatus("Đã hủy gán phím.", "");
              return;
            }
            const res = input.assignKey(p, act, newCode);
            this._renderKeybindGrid();
            if (res.swappedWith) {
              this._setKeybindStatus(
                `Đã gán ${formatKeyCode(newCode)} cho P${p + 1} (${actObj.label}) & tự động hoán đổi với ${res.swappedWith}!`,
                "swapped"
              );
            } else {
              this._setKeybindStatus(`Đã gán ${formatKeyCode(newCode)} cho P${p + 1} (${actObj.label}).`, "swapped");
            }
          });
        });
      });
    }

    _updateGhostTest() {
      const codes = input.getDownCodes();
      document.getElementById("ghostCount").textContent = `Đang giữ: ${codes.length} phím`;
      const box = document.getElementById("ghostKeys");
      if (codes.length === 0) {
        box.innerHTML = `<span class="ghost-empty">Bấm giữ nhiều phím của P1..P4 cùng lúc để kiểm tra bàn phím...</span>`;
        return;
      }
      box.innerHTML = codes
        .map((c) => {
          const owner = input.describeCodeOwner(c);
          return `<span class="ghost-pill">${formatKeyCode(c)}${owner ? ` · ${owner}` : ""}</span>`;
        })
        .join("");
    }

    _resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
      this.canvas.style.width = w + "px";
      this.canvas.style.height = h + "px";
      this.view.dpr = dpr;
      this.view.w = w;
      this.view.h = h;

      // Giữ chỗ thoáng cho HUD top (~52px), bottom 3-player (~104px) & dải Ult phía dưới (~26px)
      const availH = Math.max(320, h - 176);
      const scale = Math.min((w - 24) / ARENA_W, availH / ARENA_H);
      this.view.scale = scale;
      this.view.offX = (w - ARENA_W * scale) * 0.5;
      this.view.offY = 52 + (availH - ARENA_H * scale) * 0.5;
    }

    /* ==================== START / RESET ==================== */
    _applyMatchHudGrid(cols) {
      const hudEl = document.getElementById("hudPlayers");
      hudEl.style.setProperty("--cols", String(cols));
      hudEl.classList.toggle("many-players", cols >= 5);
      const gridCols = cols >= 5 ? 3 : cols;
      document.getElementById("resultStats").style.setProperty("--cols", String(cols));
      document.getElementById("resultStats").style.setProperty("--grid-cols", String(gridCols));
      document.getElementById("upgradeGrid").style.setProperty("--cols", String(cols));
      document.getElementById("upgradeGrid").style.setProperty("--grid-cols", String(gridCols));
    }

    startMatch() {
      if (net.isClient()) return;
      if (!net.isOnline()) this._ensureMinimumSlots();
      vfx.reset();
      input.clearAllKeys();
      this.round = 1;
      this.wave = 1;
      this.waveClearTimer = 0;
      this.matchTime = 0;
      this.synergyUsedAt = -999;
      this.synergyBeamTimer = 0;
      this.comboCount = 0;
      this.comboTimer = 0;
      this.bossQueue.length = 0;
      this.waveMutator = "";
      this.netSnapTimer = 0;
      this.netSnapSeq = 0;
      this._sentEnemyMeta.clear();
      this.pillars = this.mode === "pvp" ? PILLARS_PVP : PILLARS_COOP;

      if (net.isHost() && net.sharedLobby) {
        const entries = net.sharedLobby.entries;
        this.fighters = entries.map((entry, fIdx) => {
          const sp = this._spawnPos(fIdx, entries.length);
          const isHostHuman = !entry.isBot && entry.ownerPeer === "host";
          const isRemote = !entry.isBot && entry.ownerPeer !== "host";
          const sIdx = entry.isBot ? 0 : Math.max(0, Math.min(3, entry.localSlot));
          return window.TBA.createFighter(fIdx, sIdx, entry.classId, entry.isBot, sp.x, sp.y, {
            globalSlot: entry.globalSlot,
            ownerPeer: entry.ownerPeer,
            isRemote,
            machineTag: isHostHuman ? "MÁY BẠN" : entry.machineTag
          });
        });

        net.capturingEvents = true;
        net.outEvents.length = 0;
        net.broadcast({
          t: "start",
          mode: this.mode,
          entries
        });
      } else {
        // Offline 1..4 chiến binh
        const activeEntries = [];
        this.lobbySlots.forEach((slot, slotIdx) => {
          if (slot.state !== "off") activeEntries.push({ slot, slotIdx });
        });

        this.fighters = activeEntries.map((entry, fIdx) => {
          const sp = this._spawnPos(fIdx, activeEntries.length);
          return window.TBA.createFighter(fIdx, entry.slotIdx, entry.slot.classId, entry.slot.state === "bot", sp.x, sp.y);
        });
      }

      const cols = Math.max(1, this.fighters.length);
      this._applyMatchHudGrid(cols);

      document.getElementById("lobbyScreen").classList.add("hidden");
      document.getElementById("resultModal").classList.add("hidden");
      document.getElementById("pauseModal").classList.add("hidden");
      document.getElementById("upgradeModal").classList.add("hidden");
      this.upgradeState = null;
      this.spawnQueue.length = 0;
      document.getElementById("hud").classList.remove("hidden");
      const netSuffix = net.isOnline() ? " 🌐" : "";
      document.getElementById("hudModeBadge").textContent =
        this.mode === "pvp"
          ? `⚔️ ĐẠI CHIẾN (${cols}P)${netSuffix}`
          : this.isHardcore()
          ? `☠️ HARDCORE (${cols}P)${netSuffix}`
          : `🛡️ LIÊN MINH (${cols}P)${netSuffix}`;

      input.inMatch = true;
      audio.startBgm();
      this._buildHudPlayers();

      if (this.mode === "pvp") {
        this._startRound();
      } else {
        this._startWave(1);
      }
      this.state = "playing";
      if (net.isHost()) {
        this._broadcastSnapshot();
      }
    }

    _startClientMatch(msg) {
      if (!net.isClient()) return;
      this.mode = msg.mode || "coop";
      vfx.reset();
      input.clearAllKeys();
      this.clientProjTrails.clear();
      this._clientEnemyMeta.clear();
      this._lastClientInputSig = "";
      this._lastClientSeq = 0;
      this.clientEdgeMask = [0, 0, 0];
      this.clientInputTimer = 0;
      this.round = 1;
      this.wave = 1;
      this.elapsed = 0;
      this.zoneRadius = 920;
      this.synergyBeamTimer = 0;
      this.comboCount = 0;
      this.enemies.length = 0;
      this.projectiles.length = 0;
      this.hazards.length = 0;
      this.cores.length = 0;
      this.spawnQueue.length = 0;
      this.bossQueue.length = 0;
      this.pillars = this.mode === "pvp" ? PILLARS_PVP : PILLARS_COOP;

      const entries = Array.isArray(msg.entries) ? msg.entries : [];
      this.fighters = entries.map((entry, fIdx) => {
        const sp = this._spawnPos(fIdx, entries.length);
        const isMine = !entry.isBot && entry.ownerPeer === net.myPeerId;
        const sIdx = isMine ? Math.max(0, Math.min(3, entry.localSlot)) : 0;
        const f = window.TBA.createFighter(fIdx, sIdx, entry.classId, entry.isBot, sp.x, sp.y, {
          globalSlot: entry.globalSlot,
          ownerPeer: entry.ownerPeer,
          isRemote: !isMine && !entry.isBot,
          machineTag: isMine ? "MÁY BẠN" : entry.machineTag
        });
        f._tx = f.x;
        f._ty = f.y;
        f._ta = f.angle;
        return f;
      });

      const cols = Math.max(1, this.fighters.length);
      this._applyMatchHudGrid(cols);
      this._syncOnlineBar();

      document.getElementById("lobbyScreen").classList.add("hidden");
      document.getElementById("resultModal").classList.add("hidden");
      document.getElementById("pauseModal").classList.add("hidden");
      document.getElementById("upgradeModal").classList.add("hidden");
      this.upgradeState = null;
      document.getElementById("hud").classList.remove("hidden");
      document.getElementById("hudModeBadge").textContent =
        this.mode === "pvp"
          ? `⚔️ ĐẠI CHIẾN (${cols}P) 🌐`
          : this.isHardcore()
          ? `☠️ HARDCORE (${cols}P) 🌐`
          : `🛡️ LIÊN MINH (${cols}P) 🌐`;

      input.inMatch = true;
      audio.unlock();
      audio.startBgm();
      this._buildHudPlayers();
      this.state = "playing";
    }

    _spawnPos(idx, total = this.fighters.length || 3) {
      if (this.mode === "pvp") {
        if (total <= 2) {
          return [
            { x: 220, y: 360 },
            { x: 1060, y: 360 }
          ][idx % 2];
        }
        if (total === 3) {
          return [
            { x: 240, y: 520 },
            { x: 1040, y: 520 },
            { x: 640, y: 150 }
          ][idx % 3];
        }
        if (total === 4) {
          return [
            { x: 200, y: 160 },
            { x: 1080, y: 160 },
            { x: 200, y: 560 },
            { x: 1080, y: 560 }
          ][idx % 4];
        }
        return [
          { x: 185, y: 155 },
          { x: 1095, y: 155 },
          { x: 185, y: 565 },
          { x: 1095, y: 565 },
          { x: 640, y: 125 },
          { x: 640, y: 595 }
        ][idx % 6];
      }
      if (total === 1) return { x: 640, y: 525 };
      if (total === 2) return [{ x: 500, y: 525 }, { x: 780, y: 525 }][idx % 2];
      if (total === 3) return [{ x: 450, y: 520 }, { x: 640, y: 540 }, { x: 830, y: 520 }][idx % 3];
      if (total === 4) {
        return [
          { x: 370, y: 515 },
          { x: 550, y: 535 },
          { x: 730, y: 535 },
          { x: 910, y: 515 }
        ][idx % 4];
      }
      return [
        { x: 280, y: 515 },
        { x: 424, y: 535 },
        { x: 568, y: 545 },
        { x: 712, y: 545 },
        { x: 856, y: 535 },
        { x: 1000, y: 515 }
      ][idx % 6];
    }

    _startRound() {
      this.elapsed = 0;
      this.zoneRadius = 920;
      this.coreSpawnTimer = 6.5;
      this.projectiles.length = 0;
      this.hazards.length = 0;
      this.cores.length = 0;
      this.enemies.length = 0;
      vfx.reset();

      this.fighters.forEach((f, i) => {
        const sp = this._spawnPos(i, this.fighters.length);
        f.x = sp.x;
        f.y = sp.y;
        f.vx = 0;
        f.vy = 0;
        f.wallSlamCd = 0;
        // Chế độ đối đầu PvP: tăng 65% máu tối đa để đánh lâu, đã tay hơn
        f.maxHp = Math.round(f.cls.hp * 1.65);
        f.hp = f.maxHp;
        f.shield = 0;
        f.shieldTimer = 0;
        f.fury = Math.min(30, f.fury * 0.4); // Giữ một phần nhỏ nộ qua hiệp
        f.alive = true;
        f.downed = false;
        f.reviveProgress = 0;
        f.comboStep = 0;
        f.attackCd = 0;
        f.dashCd = 0;
        f.dashTimer = 0;
        f.skillCd = 0;
        f.invuln = 0.6;
        f.invisible = 0;
        f.burnTimer = 0;
        f.slowTimer = 0;
        f.freezeTimer = 0;
        f.stunTimer = 0;
        f.powerBuffTimer = 0;
        f.ultState = null;
        f.morphForm = "melee";
        f.lastAttackerIdx = -1;
      });

      this.state = "playing";
      audio.playStart();
      this.announce(`HIỆP ${this.round}`, `ĐẠT ${WIN_CROWNS} VƯƠNG MIỆN ĐỂ VÔ ĐỊCH`, 1.45);
    }

    _waveScales(n) {
      const k = n - 1;
      const aliveForScale = this.isHardcore()
        ? Math.max(1, this.fighters.filter((f) => f.alive).length)
        : Math.max(1, this.fighters.length);
      const teamFactor = 0.62 + 0.16 * aliveForScale;
      const hcHp = this.isHardcore() ? 1.14 : 1;
      const hcDmg = this.isHardcore() ? 1.2 : 1;
      const hcSpd = this.isHardcore() ? 1.07 : 1;
      return {
        hp: (1.08 + 0.165 * k + 0.006 * k * k) * teamFactor * hcHp,
        dmg: Math.min(3.6, (1.05 + 0.075 * k) * hcDmg),
        spd: Math.min(1.42, (1 + 0.017 * k) * hcSpd),
        tier: Math.floor((n - 1) / 3) + 1
      };
    }

    _startWave(waveNum) {
      const prevWasBoss = waveNum > 1 && (waveNum - 1) % 3 === 0;
      this.wave = waveNum;
      this.elapsed = 0;
      this.zoneRadius = 980;
      this.coreSpawnTimer = 8;
      this.projectiles.length = 0;
      this.hazards.length = 0;
      this.enemies.length = 0;
      this.spawnQueue.length = 0;
      this.bossQueue.length = 0;
      this.spawnQueueTimer = 2.2;
      this.waveMutator = "";

      // Sự kiện đột biến đấu trường từ Wave 4+ (không vào đúng wave đại boss)
      if (waveNum >= 4 && waveNum % 3 !== 0 && Math.random() < 0.55) {
        const muts = ["coreRain", "frenzy", "furySurge"];
        this.waveMutator = muts[waveNum % muts.length];
        if (this.waveMutator === "coreRain") this.coreSpawnTimer = 3.2;
      }

      // Hồi phục giữa các Wave (Hardcore: người đã chết KHÔNG bao giờ hồi sinh!)
      this.fighters.forEach((f, i) => {
        f.guardianReady = !!f.mods.hasGuardian;
        if (this.isHardcore()) {
          if (!f.alive) return;
          const healPct = prevWasBoss ? 0.55 : 0.25;
          f.hp = Math.min(f.maxHp, f.hp + Math.round(f.maxHp * healPct));
        } else if (f.downed || !f.alive) {
          f.alive = true;
          f.downed = false;
          f.reviveProgress = 0;
          f.hp = prevWasBoss ? f.maxHp : Math.round(f.maxHp * 0.65);
        } else if (prevWasBoss) {
          f.hp = f.maxHp;
        } else {
          f.hp = Math.min(f.maxHp, f.hp + Math.round(f.maxHp * 0.35));
        }
        f.invuln = 0.85;
        if (waveNum === 1) {
          const sp = this._spawnPos(i, this.fighters.length);
          f.x = sp.x;
          f.y = sp.y;
          f.fury = 25;
        }
      });

      const sc = this._waveScales(waveNum);
      if (this.waveMutator === "frenzy") sc.spd = Math.min(1.52, sc.spd * 1.14);
      this.lastWaveScale = sc;

      const allMobs = ["drone", "bomber", "sniper", "berserker", "shielder", "splitter", "assassin", "suppressor", "healer", "trapper"];
      const queueWaveExtras = (count) => {
        for (let i = 0; i < count; i++) {
          this.spawnQueue.push(allMobs[(waveNum + i * 3) % allMobs.length]);
        }
      };

      // CỨ MỖI 3 WAVE (3, 6, 9, 12...) → ĐẺ RA NHIỀU ĐẠI BOSS CỰC KHỎE!
      if (waveNum % 3 === 0) {
        const bossStage = Math.floor(waveNum / 3);
        const totalBosses = Math.min(5, 2 + Math.floor((bossStage - 1) / 2) + (this.isHardcore() && bossStage >= 2 ? 1 : 0));
        // Khi đi chung đàn nhiều Boss, mỗi con có 78% máu chuẩn của Đại Trùm để nghẹt thở nhưng vẫn qua được!
        const bossHpAdj = sc.hp * (totalBosses >= 3 ? 0.76 : 0.84);
        const bossSpots = [
          { x: 360, y: 165 },
          { x: 920, y: 165 },
          { x: 640, y: 140 }
        ];
        const chosenNames = [];
        for (let b = 0; b < totalBosses; b++) {
          const bType = BOSS_POOL[(bossStage * 2 + b) % BOSS_POOL.length];
          if (b < 3) {
            const spot = bossSpots[b];
            const bossObj = window.TBA.createEnemy(bType, spot.x, spot.y, bossHpAdj, sc.dmg, sc.spd, sc.tier);
            this.enemies.push(bossObj);
            chosenNames.push(bossObj.name.split(" (")[0]);
          } else {
            this.bossQueue.push({ type: bType, hp: bossHpAdj, dmg: sc.dmg, spd: sc.spd, tier: sc.tier });
          }
        }
        // Kèm vài quái gây khó chịu hộ tống Boss!
        this._spawnEdge("healer", 1, sc);
        if (waveNum >= 6) this._spawnEdge("suppressor", 1, sc);
        if (waveNum >= 9) this._spawnEdge("assassin", 2, sc);

        this.announce(
          `WAVE ${waveNum} • ${totalBosses} ĐẠI BOSS!`,
          chosenNames.slice(0, 2).join(" & ") + (totalBosses > 2 ? ` (+${totalBosses - 2} TRÙM)` : ""),
          2.2
        );
      } else if (waveNum === 1) {
        this._spawnEdge("drone", 4, sc);
        this._spawnEdge("bomber", 2, sc);
        this._spawnEdge("trapper", 1, sc);
        this.announce("WAVE 1", this.isHardcore() ? "☠ HARDCORE: CHẾT LÀ KHÔNG HỒI SINH!" : "ĐỘI TIÊN PHONG & NHỆN LƯỚI ĐIỆN", 1.7);
      } else if (waveNum === 2) {
        this._spawnEdge("sniper", 2, sc);
        this._spawnEdge("berserker", 2, sc);
        this._spawnEdge("assassin", 2, sc);
        this._spawnEdge("healer", 1, sc);
        this.announce("WAVE 2", "ÁM ẢNH SÁT THỦ & VU SƯ HỒI PHỤC!", 1.6);
      } else if (waveNum % 4 === 0) {
        // Cổng hư không + quái khống chế
        this.enemies.push(window.TBA.createEnemy("portal", 260, 150, sc.hp, sc.dmg, sc.spd, sc.tier));
        this.enemies.push(window.TBA.createEnemy("portal", 640, 130, sc.hp, sc.dmg, sc.spd, sc.tier));
        if (waveNum >= 8) {
          this.enemies.push(window.TBA.createEnemy("portal", 1020, 150, sc.hp, sc.dmg, sc.spd, sc.tier));
        }
        this._spawnEdge("suppressor", 2, sc);
        this._spawnEdge("shielder", 2, sc);
        this._spawnEdge("healer", 1, sc);
        queueWaveExtras(Math.floor(waveNum * 0.65));
        this.announce(`WAVE ${waveNum}`, "CỔNG HƯ KHÔNG & TỪ TRƯỜNG KHỐNG CHẾ!", 1.8);
      } else {
        // Hỗn chiến quái tinh nhuệ & quái khó chịu
        this._spawnEdge("assassin", 2, sc);
        this._spawnEdge("trapper", 2, sc);
        this._spawnEdge("suppressor", 1, sc);
        this._spawnEdge("healer", 1, sc);
        this._spawnEdge("shielder", 2, sc);
        this._spawnEdge("splitter", 2, sc);
        queueWaveExtras(2 + Math.floor(waveNum * 0.75));
        const mutSub =
          this.waveMutator === "coreRain"
            ? "⚡ SỰ KIỆN: CƠN MƯA NGỌC CƯỜNG HÓA!"
            : this.waveMutator === "frenzy"
            ? "💨 SỰ KIỆN: BẦY QUÁI CUỒNG TỐC!"
            : this.waveMutator === "furySurge"
            ? "🔥 SỰ KIỆN: BÃO NỘ (+35% TÍCH NỘ)!"
            : "BẦY QUÁI TINH NHUỆ TỔNG TẤN CÔNG!";
        this.announce(`WAVE ${waveNum}`, mutSub, 1.7);
      }

      audio.playStart();
    }

    _spawnEdge(type, count, sc = { hp: 1, dmg: 1, spd: 1, tier: 1 }) {
      const hpS = typeof sc === "number" ? sc : sc.hp;
      const dmgS = typeof sc === "number" ? 1 : sc.dmg;
      const spdS = typeof sc === "number" ? 1 : sc.spd;
      const tier = typeof sc === "number" ? 1 : sc.tier;
      const maxReg = 15 + Math.max(0, this.fighters.length - 4) * 3;
      for (let i = 0; i < count; i++) {
        const regularCount = this.enemies.filter((e) => !e.isBoss).length;
        if (regularCount >= maxReg) {
          this.spawnQueue.push(type);
          continue;
        }
        const x = 110 + Math.random() * (ARENA_W - 220);
        const y = 70 + Math.random() * 165;
        this.enemies.push(window.TBA.createEnemy(type, x, y, hpS, dmgS, spdS, tier));
      }
    }

    /* ==================== UPGRADE MODAL (MỖI 2 WAVE + REROLL) ==================== */
    _rollUpgradeChoices(f) {
      const avail = UPGRADES.filter((u) => (f.mods.counts[u.id] || 0) < u.max);
      const pool = [...avail];
      const choices = [];
      for (let k = 0; k < 3 && pool.length > 0; k++) {
        const ri = Math.floor(Math.random() * pool.length);
        choices.push(pool.splice(ri, 1)[0]);
      }
      return choices;
    }

    _openUpgradeModal() {
      this.state = "upgrade";
      input.clearAllKeys();
      const slots = this.fighters.map((f) => {
        const deadPerm = this.isHardcore() && !f.alive;
        const choices = this._rollUpgradeChoices(f);
        if (deadPerm) {
          return { f, choices: [], cursor: 0, locked: true, dead: true, rerolls: 0 };
        }
        if (f.isBot) {
          const pick = Math.floor(Math.random() * choices.length);
          return { f, choices, cursor: pick, locked: true, dead: false, rerolls: 0 };
        }
        return { f, choices, cursor: 0, locked: false, dead: false, rerolls: 1 };
      });

      this.upgradeState = { slots };
      document.getElementById("upgradeKicker").textContent = `HOÀN TẤT WAVE ${this.wave} • CHUẨN BỊ WAVE ${this.wave + 1}${
        (this.wave + 1) % 3 === 0 ? " (⚠️ ĐẠI BOSS!)" : ""
      }`;
      document.getElementById("upgradeModal").classList.remove("hidden");
      this._renderUpgradeModal();
      audio.playSynergy();
      this._broadcastUpgradeState(true);

      if (slots.every((s) => s.locked)) {
        setTimeout(() => this._finishUpgradeModal(), 650);
      }
    }

    _broadcastUpgradeState(open = true) {
      if (!net.isHost()) return;
      if (!open || !this.upgradeState) {
        net.broadcast({ t: "upgState", open: false, wave: this.wave });
        return;
      }
      net.broadcast({
        t: "upgState",
        open: true,
        wave: this.wave,
        slots: this.upgradeState.slots.map((s) => ({
          fIdx: s.f.idx,
          choices: s.choices,
          cursor: s.cursor,
          locked: s.locked,
          dead: s.dead,
          rerolls: s.rerolls,
          counts: s.f.mods.counts
        }))
      });
    }

    _applyClientUpgradeSync(msg) {
      if (!net.isClient()) return;
      if (!msg.open) {
        this.upgradeState = null;
        document.getElementById("upgradeModal").classList.add("hidden");
        if (this.state === "upgrade") this.state = "playing";
        return;
      }
      const wasOpen = this.state === "upgrade";
      this.state = "upgrade";
      this.wave = msg.wave || this.wave;
      if (!wasOpen) {
        input.clearAllKeys();
        if (audio._playSynergy) audio._playSynergy();
      }
      const slots = (msg.slots || []).map((sd) => {
        const f = this.fighters[sd.fIdx] || this.fighters[0];
        if (sd.counts && f && f.mods) f.mods.counts = sd.counts;
        return {
          f,
          choices: sd.choices || [],
          cursor: sd.cursor || 0,
          locked: !!sd.locked,
          dead: !!sd.dead,
          rerolls: sd.rerolls || 0
        };
      });
      this.upgradeState = { slots };
      document.getElementById("upgradeKicker").textContent = `HOÀN TẤT WAVE ${this.wave} • CHUẨN BỊ WAVE ${this.wave + 1}${
        (this.wave + 1) % 3 === 0 ? " (⚠️ ĐẠI BOSS!)" : ""
      }`;
      document.getElementById("upgradeModal").classList.remove("hidden");
      this._renderUpgradeModal();
    }

    _handleHostRemoteUpgradeAction(peerId, msg) {
      if (!net.isHost() || !this.upgradeState) return;
      const si = Number(msg.si);
      const slot = this.upgradeState.slots[si];
      if (!slot || slot.locked || slot.dead || slot.f.ownerPeer !== peerId) return;

      if (msg.act === "move") {
        const len = Math.max(1, slot.choices.length);
        slot.cursor = (slot.cursor + (msg.dir < 0 ? len - 1 : 1)) % len;
      } else if (msg.act === "pick") {
        const oi = Number(msg.opt) || 0;
        if (oi >= 0 && oi < slot.choices.length) {
          slot.cursor = oi;
          slot.locked = true;
          audio.playPickup();
        }
      } else if (msg.act === "reroll" && slot.rerolls > 0) {
        slot.rerolls--;
        slot.choices = this._rollUpgradeChoices(slot.f);
        slot.cursor = 0;
        audio.playDash();
      } else if (msg.act === "lock") {
        slot.locked = true;
        audio.playPickup();
      }
      this._renderUpgradeModal();
      this._broadcastUpgradeState(true);
      if (this.upgradeState.slots.every((s) => s.locked)) {
        setTimeout(() => this._finishUpgradeModal(), 260);
      }
    }

    _renderUpgradeModal() {
      if (!this.upgradeState) return;
      const grid = document.getElementById("upgradeGrid");
      grid.innerHTML = "";
      this.upgradeState.slots.forEach((slot, si) => {
        const f = slot.f;
        const isLocalHuman = !f.isBot && !f.isRemote;
        const b = isLocalHuman ? input.bindings[f.slotIdx] : null;
        const col = document.createElement("div");
        col.className = "upg-col" + (slot.locked ? " done" : "");
        col.style.setProperty("--pcolor", f.accent);

        if (slot.dead) {
          col.innerHTML = `
            <div class="upg-col-head">
              <span>${f.tag} • ${f.cls.name}</span>
              <span class="upg-status">☠ TỬ TRẬN</span>
            </div>
            <div class="upg-keys">Hardcore: Đã hy sinh vinh quang!</div>
          `;
          grid.appendChild(col);
          return;
        }

        const optsHtml = slot.choices
          .map((u, oi) => {
            const cls =
              "upg-option" +
              (slot.locked && slot.cursor === oi ? " locked" : slot.cursor === oi ? " selected" : "");
            const lv = (f.mods && f.mods.counts && f.mods.counts[u.id]) || 0;
            return `
              <button class="${cls}" ${isLocalHuman ? `data-slot="${si}" data-opt="${oi}"` : "disabled"} style="${!isLocalHuman ? "cursor:default" : ""}">
                <div class="upg-opt-name">${u.icon || "⚡"} ${u.name}${lv > 0 ? ` (Lv.${lv})` : ""}</div>
                <div class="upg-opt-desc">${u.desc}</div>
              </button>
            `;
          })
          .join("");

        const rerollHtml = isLocalHuman
          ? `<button class="upg-reroll-btn" data-reroll="${si}" ${slot.locked || slot.rerolls <= 0 ? "disabled" : ""}>
               🎲 [${formatKeyCode(b.skill)}] Đổi 3 thẻ khác (${slot.rerolls})
             </button>`
          : "";

        col.innerHTML = `
          <div class="upg-col-head">
            <span>${f.tag} • ${f.cls.name}${f.isBot ? " [BOT]" : isLocalHuman && net.isOnline() ? " (BẠN)" : ""}</span>
            <span class="upg-status">${slot.locked ? "✓ ĐÃ CHỌN" : "ĐANG CHỌN"}</span>
          </div>
          ${optsHtml}
          ${rerollHtml}
          <div class="upg-keys">${
            f.isBot
              ? "Bot tự chọn thông minh"
              : isLocalHuman
              ? `[${formatKeyCode(b.left)}/${formatKeyCode(b.right)}] đổi • [${formatKeyCode(b.attack)}] chốt`
              : `Đồng đội (${f.machineTag || "Online"}) đang chọn...`
          }</div>
        `;
        grid.appendChild(col);
      });

      grid.querySelectorAll(".upg-option[data-slot]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (!this.upgradeState) return;
          const si = Number(btn.getAttribute("data-slot"));
          const oi = Number(btn.getAttribute("data-opt"));
          const slot = this.upgradeState.slots[si];
          if (!slot || slot.locked || slot.f.isRemote || slot.f.isBot) return;
          if (net.isClient()) {
            net.sendToHost({ t: "upgAct", si, act: "pick", opt: oi });
            return;
          }
          slot.cursor = oi;
          slot.locked = true;
          audio.playPickup();
          this._renderUpgradeModal();
          this._broadcastUpgradeState(true);
          if (this.upgradeState.slots.every((s) => s.locked)) {
            setTimeout(() => this._finishUpgradeModal(), 280);
          }
        });
      });

      grid.querySelectorAll("[data-reroll]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (!this.upgradeState) return;
          const si = Number(btn.getAttribute("data-reroll"));
          const slot = this.upgradeState.slots[si];
          if (!slot || slot.locked || slot.rerolls <= 0 || slot.f.isRemote || slot.f.isBot) return;
          if (net.isClient()) {
            net.sendToHost({ t: "upgAct", si, act: "reroll" });
            return;
          }
          slot.rerolls--;
          slot.choices = this._rollUpgradeChoices(slot.f);
          slot.cursor = 0;
          audio.playDash();
          this._renderUpgradeModal();
          this._broadcastUpgradeState(true);
        });
      });
    }

    _updateUpgradeInput() {
      if (!this.upgradeState) return;
      let changed = false;
      for (let si = 0; si < this.upgradeState.slots.length; si++) {
        const slot = this.upgradeState.slots[si];
        if (slot.locked || slot.f.isBot || slot.f.isRemote || slot.dead) continue;
        const b = input.bindings[slot.f.slotIdx];
        if (!b) continue;
        if (input.pressed.has(b.left) || input.pressed.has(b.up)) {
          if (net.isClient()) {
            net.sendToHost({ t: "upgAct", si, act: "move", dir: -1 });
          } else {
            slot.cursor = (slot.cursor + slot.choices.length - 1) % slot.choices.length;
            changed = true;
          }
        } else if (input.pressed.has(b.right) || input.pressed.has(b.down)) {
          if (net.isClient()) {
            net.sendToHost({ t: "upgAct", si, act: "move", dir: 1 });
          } else {
            slot.cursor = (slot.cursor + 1) % slot.choices.length;
            changed = true;
          }
        } else if (input.pressed.has(b.skill) && slot.rerolls > 0) {
          if (net.isClient()) {
            net.sendToHost({ t: "upgAct", si, act: "reroll" });
          } else {
            slot.rerolls--;
            slot.choices = this._rollUpgradeChoices(slot.f);
            slot.cursor = 0;
            audio.playDash();
            changed = true;
          }
        } else if (input.pressed.has(b.attack)) {
          if (net.isClient()) {
            net.sendToHost({ t: "upgAct", si, act: "lock" });
          } else {
            slot.locked = true;
            audio.playPickup();
            changed = true;
          }
        }
      }
      if (changed) {
        this._renderUpgradeModal();
        this._broadcastUpgradeState(true);
        if (this.upgradeState.slots.every((s) => s.locked)) {
          setTimeout(() => this._finishUpgradeModal(), 260);
        }
      }
    }

    _applyUpgradeMod(f, id) {
      f.mods.counts[id] = (f.mods.counts[id] || 0) + 1;
      if (id === "dmg") f.mods.dmgMul += 0.22;
      else if (id === "hp") {
        f.maxHp += 30;
        f.hp = Math.min(f.maxHp, f.hp + 30);
      } else if (id === "cd") {
        f.mods.cdMul = Math.max(0.4, f.mods.cdMul * 0.85);
      } else if (id === "spd") {
        f.mods.spdMul = Math.min(1.45, f.mods.spdMul + 0.14);
        f.mods.atkSpdMul = (f.mods.atkSpdMul || 1) + 0.1;
      } else if (id === "leech") {
        f.mods.leech += 0.045;
      } else if (id === "fury") {
        f.mods.furyMul += 0.3;
      } else if (id === "regen") {
        f.mods.regenShield += 14;
      } else if (id === "crit") {
        f.mods.critChance = Math.min(0.65, f.mods.critChance + 0.13);
      } else if (id === "chain") {
        f.mods.chainLv = (f.mods.chainLv || 0) + 1;
      } else if (id === "thorns") {
        f.mods.thornsLv = (f.mods.thornsLv || 0) + 1;
      } else if (id === "exec") {
        f.mods.execLv = (f.mods.execLv || 0) + 1;
      } else if (id === "nova") {
        f.mods.novaLv = (f.mods.novaLv || 0) + 1;
      } else if (id === "multishot") {
        f.mods.multishotLv = (f.mods.multishotLv || 0) + 1;
      } else if (id === "overdrive") {
        f.mods.overdriveLv = (f.mods.overdriveLv || 0) + 1;
      } else if (id === "magnet") {
        f.mods.magnetLv = (f.mods.magnetLv || 0) + 1;
      } else if (id === "guardian") {
        f.mods.hasGuardian = true;
        f.guardianReady = true;
      }
    }

    _finishUpgradeModal() {
      if (!this.upgradeState) return;
      for (const slot of this.upgradeState.slots) {
        if (slot.dead) continue;
        const chosen = slot.choices[slot.cursor];
        if (chosen) this._applyUpgradeMod(slot.f, chosen.id);
      }
      this.upgradeState = null;
      this._broadcastUpgradeState(false);
      document.getElementById("upgradeModal").classList.add("hidden");
      this.state = "playing";
      this._startWave(this.wave + 1);
    }

    setPaused(paused) {
      if (this.state !== "playing" && this.state !== "paused") return;
      if (net.isClient()) {
        // Trên máy Khách: mở bảng Tạm dừng cục bộ (game online vẫn chạy thời gian thực trừ khi Chủ phòng pause)
        document.getElementById("pauseModal").classList.toggle("hidden", !paused);
        input.inMatch = !paused;
        return;
      }
      this.state = paused ? "paused" : "playing";
      document.getElementById("pauseModal").classList.toggle("hidden", !paused);
      input.inMatch = !paused;
      if (net.isHost()) {
        net.broadcast({ t: "pause", paused });
      }
    }

    backToLobby(fromUserClick = false) {
      if (fromUserClick && net.isHost()) {
        net.capturingEvents = false;
        net.broadcast({ t: "backLobby" });
        net._rebuildAndBroadcastLobby();
      } else if (fromUserClick && net.isClient()) {
        net.leaveRoom(false);
      }
      net.capturingEvents = false;
      input.inMatch = false;
      audio.stopBgm();
      this.state = "lobby";
      document.getElementById("pauseModal").classList.add("hidden");
      document.getElementById("resultModal").classList.add("hidden");
      document.getElementById("upgradeModal").classList.add("hidden");
      document.getElementById("hud").classList.add("hidden");
      document.getElementById("lobbyScreen").classList.remove("hidden");
      this.upgradeState = null;
      this._renderLobby();
    }

    _announceLocal(main, sub = "", dur = 1.4) {
      const el = document.getElementById("announcer");
      document.getElementById("announcerMain").textContent = main;
      document.getElementById("announcerSub").textContent = sub;
      el.classList.remove("hidden");
      this.announcerTimer = dur;
    }

    announce(main, sub = "", dur = 1.4) {
      this._announceLocal(main, sub, dur);
      net.pushCustomEvent(["an", main, sub, dur]);
    }

    _showCutinLocal(tag, title, color) {
      const overlay = document.getElementById("cutinOverlay");
      const stripe = document.getElementById("cutinStripe");
      document.getElementById("cutinTag").textContent = tag;
      document.getElementById("cutinTitle").textContent = title;
      stripe.style.background = `linear-gradient(90deg, transparent, ${color}ee 15%, rgba(12, 16, 32, 0.96) 50%, ${color}ee 85%, transparent)`;
      overlay.classList.remove("hidden");
      // Trigger restart animation
      stripe.style.animation = "none";
      stripe.offsetHeight;
      stripe.style.animation = "";
      this.cutinTimer = 0.95;
    }

    showCutin(tag, title, color) {
      this._showCutinLocal(tag, title, color);
      net.pushCustomEvent(["ct", tag, title, color]);
    }

    /* ==================== MAIN LOOP ==================== */
    _loop(now) {
      const rawDt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;
      this.bgPulse += rawDt;

      // FPS & Network Ping tracker
      this.fpsFrames++;
      this.fpsAcc += rawDt;
      if (this.fpsAcc >= 0.45) {
        this.fpsDisplay = Math.round(this.fpsFrames / this.fpsAcc);
        this.fpsFrames = 0;
        this.fpsAcc = 0;
        document.getElementById("hudFps").textContent = `${this.fpsDisplay} FPS`;
        const pingEl = document.getElementById("hudNetPing");
        if (pingEl) {
          if (net.isOnline()) {
            pingEl.classList.remove("hidden");
            const modeTag = net.isDirectP2P() ? "⚡P2P" : "🌐Relay";
            pingEl.textContent = net.pingMs > 0 ? `${modeTag} ${net.pingMs}ms` : modeTag;
          } else {
            pingEl.classList.add("hidden");
          }
        }
      }

      if (this.announcerTimer > 0) {
        this.announcerTimer -= rawDt;
        if (this.announcerTimer <= 0) document.getElementById("announcer").classList.add("hidden");
      }
      if (this.cutinTimer > 0) {
        this.cutinTimer -= rawDt;
        if (this.cutinTimer <= 0) document.getElementById("cutinOverlay").classList.add("hidden");
      }

      if (net.isClient() && this.state !== "lobby") {
        // Máy Khách: gửi Input của 1–3 người chơi trên máy mình + nội suy 60FPS mượt mà
        if (this.state === "upgrade") {
          this._updateUpgradeInput();
        } else if (this.state === "playing" || this.state === "roundOver") {
          this._tickClientSendInput(rawDt);
          this._updateClientInterpolation(rawDt);
        }
        vfx.update(rawDt);
        this.hudTick += rawDt;
        if (this.hudTick >= 0.06) {
          this.hudTick = 0;
          this._updateHUD();
        }
        this._render();
        input.consumeFrame();
        requestAnimationFrame((t) => this._loop(t));
        return;
      }

      if (this.state === "upgrade") {
        this._updateUpgradeInput();
        vfx.update(rawDt);
      } else if (this.state === "playing" || this.state === "roundOver") {
        vfx.update(rawDt);
        const simDt = vfx.hitStop > 0 ? 0 : rawDt * vfx.slowMoScale;
        if (simDt > 0) {
          this._updateSimulation(simDt);
          if (net.isHost()) {
            net.consumeRemoteEdgeInputs();
          }
        }
        if (net.isHost()) {
          // Đẩy sự kiện chém/âm thanh qua kênh tin cậy ngay lập tức để không trễ cảm giác đánh
          const evNow = net.flushOutEvents();
          if (evNow) {
            net.broadcast({ t: "ev", ev: evNow });
          }
          this.netSnapTimer += rawDt;
          const snapInterval = net.isDirectP2P() ? 0.033 : 0.05;
          if (this.netSnapTimer >= snapInterval) {
            this.netSnapTimer = 0;
            this._broadcastSnapshot();
          }
        }
        this.hudTick += rawDt;
        if (this.hudTick >= 0.06) {
          this.hudTick = 0;
          this._updateHUD();
        }
      } else if (this.state === "lobby") {
        vfx.update(rawDt);
      }

      this._render();
      // Không xóa pressed khi đang khựng Hit-stop để người chơi không bao giờ bị mất nút bấm
      if (!(this.state === "playing" && vfx.hitStop > 0)) {
        input.consumeFrame();
      }
      requestAnimationFrame((t) => this._loop(t));
    }

    /* ==================== ONLINE P2P SYNC (CSP 0MS + DELTA SNAPSHOT + RAW UDP) ==================== */
    _tickClientSendInput(dt) {
      let hasNewEdge = false;
      const count = Math.min(net.maxLocalOnline(), this.onlineLocalSlots.length);
      const states = [];
      for (let i = 0; i < count; i++) {
        const st = input.getPlayerState(i);
        let mask = st.attackDown ? 1 : 0;
        if (st.attackPressed) {
          mask |= 2;
          input.acknowledgeAction(i, "attack");
          hasNewEdge = true;
        }
        if (st.dashPressed) {
          mask |= 4;
          input.acknowledgeAction(i, "dash");
          hasNewEdge = true;
          // Kích hoạt dự đoán lướt (Client-Side Dash Prediction) ngay lập tức trên máy Khách!
          const myF = this.fighters.find((f) => !f.isBot && !f.isRemote && f.slotIdx === i);
          if (myF && myF.alive && !myF.downed && myF.dashCd <= 0.05) {
            const dir = Math.hypot(st.moveX, st.moveY) > 0.1 ? Math.atan2(st.moveY, st.moveX) : myF.angle;
            myF.angle = dir;
            myF.dashCd = 0.45;
            if (myF.classId !== "gunner" && myF.classId !== "ice") {
              myF._predDashT = 0.15;
              myF._predDashVx = Math.cos(dir) * 820;
              myF._predDashVy = Math.sin(dir) * 820;
            }
          }
        }
        if (st.skillPressed) {
          mask |= 8;
          input.acknowledgeAction(i, "skill");
          hasNewEdge = true;
        }
        if (st.ultPressed) {
          mask |= 16;
          input.acknowledgeAction(i, "ult");
          hasNewEdge = true;
        }
        this.clientEdgeMask[i] = (this.clientEdgeMask[i] || 0) | (mask & ~1);
        states.push([
          Math.round(st.moveX * 100) / 100,
          Math.round(st.moveY * 100) / 100,
          (mask & 1) | this.clientEdgeMask[i]
        ]);
      }

      const sig = JSON.stringify(states);
      const changed = sig !== this._lastClientInputSig;
      this.clientInputTimer += dt;

      // Bấm nút kỹ năng/đánh -> gửi ngay qua kênh Tin Cậy (0% rớt nút)
      // Đổi hướng di chuyển -> gửi qua kênh Raw UDP (chống nghẽn hàng đợi TCP!)
      const minMoveDt = net.isDirectP2P() ? 0.022 : 0.036;
      if (hasNewEdge) {
        this.clientInputTimer = 0;
        this.clientEdgeMask = [0, 0, 0];
        this._lastClientInputSig = sig;
        net.sendToHost({ t: "in", d: states }, false);
      } else if ((changed && this.clientInputTimer >= minMoveDt) || this.clientInputTimer >= 0.16) {
        this.clientInputTimer = 0;
        this.clientEdgeMask = [0, 0, 0];
        this._lastClientInputSig = sig;
        net.sendToHost({ t: "in", d: states }, true);
      }
    }

    _broadcastSnapshot() {
      if (!net.isHost() || net.clients.size === 0) {
        net.outEvents.length = 0;
        return;
      }
      const ri = (v) => Math.round(v || 0);
      const r1 = (v) => Math.round((v || 0) * 10) / 10;
      const r2 = (v) => Math.round((v || 0) * 100) / 100;

      this.netSnapSeq++;
      const fullRefresh = this.netSnapSeq % 45 === 1;
      if (fullRefresh) this._sentEnemyMeta.clear();

      const evLeft = net.flushOutEvents();
      if (evLeft) {
        net.broadcast({ t: "ev", ev: evLeft });
      }

      const fData = this.fighters.map((f) => [
        ri(f.x),
        ri(f.y),
        ri(f.vx),
        ri(f.vy),
        r2(f.angle),
        ri(f.hp),
        f.maxHp,
        ri(f.shield),
        ri(f.fury),
        (f.alive ? 1 : 0) |
          (f.downed ? 2 : 0) |
          (f.morphForm === "ranged" ? 4 : 0) |
          (f.isBot ? 8 : 0) |
          (f.freezeTimer > 0 ? 16 : 0) |
          (f.invisible > 0 ? 32 : 0) |
          (f.dashTimer > 0 ? 64 : 0),
        r2(f.reviveProgress),
        f.wins,
        r1(f.dashCd),
        r1(f.skillCd),
        f.stats.kos
      ]);

      const eData = this.enemies.map((e) => {
        const flags =
          (e.hitFlash > 0 ? 1 : 0) |
          (e.freezeTimer > 0 ? 2 : 0) |
          (e.phase === 2 ? 4 : 0) |
          (e.stealthAlpha !== undefined && e.stealthAlpha < 0.95 ? 8 : 0);
        const row = [
          e.id,
          ri(e.x),
          ri(e.y),
          ri(e.vx),
          ri(e.vy),
          r2(e.angle),
          ri(e.hp),
          ri(e.shield || 0),
          flags,
          e.laserActive > 0 ? r2(e.laserAngle) : null,
          e.healTarget ? e.healTarget.id : null
        ];
        if (!this._sentEnemyMeta.has(e.id)) {
          this._sentEnemyMeta.add(e.id);
          row.push([e.type, e.isBoss ? 1 : 0, e.name || "", e.color, e.color2, ri(e.radius), e.maxHp]);
        }
        return row;
      });

      const pData = this.projectiles.map((pr) => {
        if (!pr._nid) pr._nid = this._nextProjNid++;
        return [pr._nid, ri(pr.x), ri(pr.y), ri(pr.vx), ri(pr.vy), r1(pr.radius), pr.color];
      });

      const hData = this.hazards.map((h) => [
        h.kind,
        ri(h.x),
        ri(h.y),
        ri(h.radius || 0),
        h.color || "",
        r2(h.timer || 0),
        r2(h.maxTimer || 1),
        r2(h.angle || 0),
        ri(h.length || 0),
        ri(h.width || 0)
      ]);

      const cData = this.cores.map((c) => [ri(c.x), ri(c.y), ri(c.radius), c.color, c.label, r1(c.pulse)]);

      net.broadcastFast({
        t: "snap",
        seq: this.netSnapSeq,
        st: this.state,
        rd: this.round,
        wv: this.wave,
        el: r1(this.elapsed),
        zr: ri(this.zoneRadius),
        sb: r2(this.synergyBeamTimer),
        cb: this.comboCount,
        qLeft: this.spawnQueue.length + this.bossQueue.length,
        bLeft: this.bossQueue.length,
        f: fData,
        e: eData,
        p: pData,
        h: hData,
        c: cData
      });
    }

    _applyClientSnapshot(msg) {
      if (!net.isClient()) return;
      // Bỏ qua các gói UDP cũ đến trễ thứ tự
      if (msg.seq && this._lastClientSeq && msg.seq < this._lastClientSeq && this._lastClientSeq - msg.seq < 300) {
        return;
      }
      if (msg.seq) this._lastClientSeq = msg.seq;

      if (msg.st === "playing" || msg.st === "roundOver") {
        if (this.state !== "paused") this.state = msg.st;
      }
      this.round = msg.rd || this.round;
      this.wave = msg.wv || this.wave;
      this.elapsed = msg.el || 0;
      this.zoneRadius = msg.zr || 920;
      this.synergyBeamTimer = msg.sb || 0;
      this.comboCount = msg.cb || 0;
      this._clientQueueLeft = msg.qLeft || 0;
      this._clientBossQueueLeft = msg.bLeft || 0;

      // Bù độ trễ một chiều (One-way latency lead) để đối chiếu vị trí chuẩn theo thời gian thực
      const oneWayLead = Math.min(0.18, ((net.pingMs || 30) * 0.5) / 1000);
      const remoteLead = Math.min(0.09, oneWayLead * 0.65);

      // Fighters
      if (Array.isArray(msg.f)) {
        for (let i = 0; i < msg.f.length && i < this.fighters.length; i++) {
          const d = msg.f[i];
          const f = this.fighters[i];
          const isMine = !f.isBot && !f.isRemote;
          const flags = d[9] || 0;

          f.hp = d[5];
          f.maxHp = d[6];
          f.shield = d[7];
          f.fury = d[8];
          f.alive = !!(flags & 1);
          f.downed = !!(flags & 2);
          f.morphForm = flags & 4 ? "ranged" : "melee";
          f.isBot = !!(flags & 8);
          f.freezeTimer = flags & 16 ? 0.25 : 0;
          f.invisible = flags & 32 ? 0.25 : 0;
          f.dashTimer = flags & 64 ? 0.12 : 0;
          f.reviveProgress = d[10];
          f.wins = d[11];
          f.dashCd = d[12];
          f.skillCd = d[13];
          f.stats.kos = d[14];

          if (isMine && f.alive && !f.downed && this.state === "playing") {
            // Nhân vật của chính máy Khách: bù trễ 1 chiều để không bao giờ bị giật lùi lại vị trí cũ!
            const projX = d[0] + d[2] * oneWayLead;
            const projY = d[1] + d[3] * oneWayLead;
            const drift = Math.hypot(projX - f.x, projY - f.y);
            if (drift > 165) {
              f.x = projX;
              f.y = projY;
            }
            f._tx = projX;
            f._ty = projY;
          } else {
            const projX = d[0] + d[2] * remoteLead;
            const projY = d[1] + d[3] * remoteLead;
            if (Math.hypot(projX - f.x, projY - f.y) > 175) {
              f.x = projX;
              f.y = projY;
            }
            f._tx = projX;
            f._ty = projY;
            f.vx = d[2];
            f.vy = d[3];
            f._ta = d[4];
          }
        }
      }

      // Enemies (giải nén từ cache metadata)
      if (Array.isArray(msg.e)) {
        const prevMap = new Map();
        for (const oldE of this.enemies) prevMap.set(oldE.id, oldE);
        const nextEnemies = [];
        for (let i = 0; i < msg.e.length; i++) {
          const d = msg.e[i];
          const eid = d[0];
          if (Array.isArray(d[11])) {
            const m = d[11];
            this._clientEnemyMeta.set(eid, {
              type: m[0],
              isBoss: !!m[1],
              name: m[2],
              color: m[3],
              color2: m[4],
              radius: m[5],
              maxHp: m[6]
            });
          }
          const meta = this._clientEnemyMeta.get(eid) || {
            type: "drone",
            isBoss: false,
            name: "QUÁI",
            color: "#ff3b5c",
            color2: "#fb923c",
            radius: 18,
            maxHp: Math.max(1, d[6])
          };

          const tx = d[1] + d[3] * remoteLead;
          const ty = d[2] + d[4] * remoteLead;
          const old = prevMap.get(eid);
          const eObj = old || { id: eid, x: tx, y: ty, angle: d[5] };
          if (Math.hypot(tx - eObj.x, ty - eObj.y) > 190) {
            eObj.x = tx;
            eObj.y = ty;
          }
          const flags = d[8] || 0;
          eObj.type = meta.type;
          eObj.isBoss = meta.isBoss;
          eObj.name = meta.name;
          eObj.color = meta.color;
          eObj.color2 = meta.color2;
          eObj.radius = meta.radius;
          eObj.maxHp = meta.maxHp;
          eObj._tx = tx;
          eObj._ty = ty;
          eObj.vx = d[3];
          eObj.vy = d[4];
          eObj._ta = d[5];
          eObj.hp = d[6];
          eObj.shield = d[7];
          eObj.hitFlash = flags & 1 ? 0.1 : 0;
          eObj.freezeTimer = flags & 2 ? 0.25 : 0;
          eObj.phase = flags & 4 ? 2 : 1;
          eObj.stealthAlpha = flags & 8 ? 0.25 : 1;
          eObj.laserActive = d[9] !== null && d[9] !== undefined ? 0.25 : 0;
          eObj.laserAngle = d[9] || 0;
          eObj._healTargetId = d[10] || "";
          nextEnemies.push(eObj);
        }
        const byId = new Map();
        for (const ne of nextEnemies) byId.set(ne.id, ne);
        for (const ne of nextEnemies) {
          ne.healTarget = ne._healTargetId ? byId.get(ne._healTargetId) || null : null;
        }
        this.enemies = nextEnemies;
      }

      // Projectiles + local trail continuity
      if (Array.isArray(msg.p)) {
        const activeIds = new Set();
        this.projectiles = msg.p.map((d) => {
          const nid = d[0];
          activeIds.add(nid);
          let trail = this.clientProjTrails.get(nid);
          if (!trail) {
            trail = [];
            this.clientProjTrails.set(nid, trail);
          }
          const px = d[1] + d[3] * remoteLead;
          const py = d[2] + d[4] * remoteLead;
          trail.push({ x: px, y: py });
          if (trail.length > 5) trail.shift();
          return {
            _nid: nid,
            x: px,
            y: py,
            vx: d[3],
            vy: d[4],
            radius: d[5],
            color: d[6],
            trail
          };
        });
        for (const k of this.clientProjTrails.keys()) {
          if (!activeIds.has(k)) this.clientProjTrails.delete(k);
        }
      }

      // Hazards & Cores
      if (Array.isArray(msg.h)) {
        this.hazards = msg.h.map((d) => ({
          kind: d[0],
          x: d[1],
          y: d[2],
          radius: d[3],
          color: d[4],
          timer: d[5],
          maxTimer: d[6],
          angle: d[7],
          length: d[8],
          width: d[9]
        }));
      }
      if (Array.isArray(msg.c)) {
        this.cores = msg.c.map((d) => ({
          x: d[0],
          y: d[1],
          radius: d[2],
          color: d[3],
          label: d[4],
          pulse: d[5]
        }));
      }

      if (msg.ev) {
        net.replayEvents(msg.ev, vfx, audio, this);
      }
    }

    _updateClientInterpolation(dt) {
      const alpha = Math.min(1, dt * 20);
      for (const f of this.fighters) {
        if (!f.alive) continue;
        const isMine = !f.isBot && !f.isRemote;

        if (isMine && !f.downed && this.state === "playing") {
          // CLIENT-SIDE PREDICTION (0ms phản hồi bàn phím cho nhân vật của chính máy Khách!)
          const st = input.getPlayerState(f.slotIdx);
          const mx = st.moveX;
          const my = st.moveY;
          const ml = Math.hypot(mx, my);
          if (ml > 0.05) {
            f.angle = Math.atan2(my, mx);
          }

          if (f._predDashT && f._predDashT > 0) {
            f._predDashT -= dt;
            f.vx = f._predDashVx || 0;
            f.vy = f._predDashVy || 0;
            vfx.addAfterimage(f.x, f.y, f.radius, f.angle, f.cls.color, 0.16);
          } else {
            const spd = f.cls.speed * (f.freezeTimer > 0 ? 0.32 : 1);
            const tvx = ml > 0.05 ? (mx / ml) * spd : 0;
            const tvy = ml > 0.05 ? (my / ml) * spd : 0;
            f.vx += (tvx - f.vx) * Math.min(1, dt * 18);
            f.vy += (tvy - f.vy) * Math.min(1, dt * 18);
          }

          f.x += f.vx * dt;
          f.y += f.vy * dt;
          this._resolveFighterBounds(f, false);

          // Kéo nhẹ mềm mại về vị trí chuẩn của Host để không bao giờ lệch map nhưng không giật cục
          if (typeof f._tx === "number") {
            f._tx += f.vx * dt * 0.35;
            f._ty += f.vy * dt * 0.35;
            const err = Math.hypot(f._tx - f.x, f._ty - f.y);
            const pull = err > 55 ? Math.min(1, dt * 14) : Math.min(1, dt * 6);
            f.x += (f._tx - f.x) * pull;
            f.y += (f._ty - f.y) * pull;
          }
          if (f.dashCd > 0) f.dashCd = Math.max(0, f.dashCd - dt);
          if (f.skillCd > 0) f.skillCd = Math.max(0, f.skillCd - dt);
        } else {
          if (typeof f._tx === "number") {
            f._tx += f.vx * dt * 0.6;
            f._ty += f.vy * dt * 0.6;
            f.x += (f._tx - f.x) * alpha;
            f.y += (f._ty - f.y) * alpha;
          }
          if (typeof f._ta === "number") {
            f.angle += this._angleDiff(f._ta, f.angle) * Math.min(1, dt * 24);
          }
          if (f.dashTimer > 0) {
            f.dashTimer = Math.max(0, f.dashTimer - dt);
            vfx.addAfterimage(f.x, f.y, f.radius, f.angle, f.cls.color, 0.16);
          }
        }
      }
      for (const e of this.enemies) {
        if (typeof e._tx === "number") {
          e._tx += e.vx * dt * 0.6;
          e._ty += e.vy * dt * 0.6;
          e.x += (e._tx - e.x) * alpha;
          e.y += (e._ty - e.y) * alpha;
        }
        if (typeof e._ta === "number") {
          e.angle += this._angleDiff(e._ta, e.angle) * Math.min(1, dt * 20);
        }
      }
      for (const pr of this.projectiles) {
        pr.x += pr.vx * dt;
        pr.y += pr.vy * dt;
      }
      for (const c of this.cores) {
        c.pulse += dt * 4;
      }
    }

    _updateSimulation(dt) {
      this.elapsed += dt;
      this.matchTime += dt;

      if (this.synergyBeamTimer > 0) {
        this.synergyBeamTimer = Math.max(0, this.synergyBeamTimer - dt);
      }
      if (this.comboTimer > 0) {
        this.comboTimer = Math.max(0, this.comboTimer - dt);
        if (this.comboTimer === 0) this.comboCount = 0;
      }

      if (this.state === "roundOver") {
        this.roundOverTimer -= dt;
        if (this.roundOverTimer <= 0) {
          const champ = this.fighters.find((f) => f.wins >= WIN_CROWNS);
          if (champ) {
            this._showResult(true, `${champ.tag} (${champ.cls.name}) VÔ ĐỊCH!`, `Chiến thắng áp đảo với ${WIN_CROWNS} Vương Miện!`);
          } else {
            this.round++;
            this._startRound();
          }
        }
        return;
      }

      // Arena Core Spawner (nhanh hơn nếu có sự kiện Cơn Mưa Ngọc)
      this.coreSpawnTimer -= dt;
      const maxCores = this.waveMutator === "coreRain" ? 4 : 2;
      if (this.coreSpawnTimer <= 0 && this.cores.length < maxCores) {
        this.coreSpawnTimer = this.waveMutator === "coreRain" ? 4.0 : 8.5;
        const kinds = ["fury", "power", "heal"];
        const kind = kinds[Math.floor(Math.random() * kinds.length)];
        const cx = 340 + Math.random() * (ARENA_W - 680);
        const cy = 180 + Math.random() * (ARENA_H - 360);
        this.cores.push(window.TBA.createCore(cx, cy, kind));
        vfx.addRing(cx, cy, 4, 48, "#ffffff", 3, 0.35);
      }

      // Vòng Bo Plasma trong PvP
      if (this.mode === "pvp" && this.elapsed > ZONE_START_TIME) {
        this.zoneRadius = Math.max(150, this.zoneRadius - 36 * dt);
      }

      // Update Fighters
      for (const f of this.fighters) {
        this._updateFighter(f, dt);
      }

      // Revive system chỉ có ở Co-op thường (Hardcore chết là không được cứu!)
      if (this.mode === "coop") {
        this._updateRevives(dt);
      }

      // Update Enemies ở cả Co-op lẫn Hardcore
      if (this.isCoop()) {
        this._updateEnemies(dt);
      }

      // Update Projectiles, Hazards, Cores
      this._updateProjectiles(dt);
      this._updateHazards(dt);
      this._updateCores(dt);

      // HITBOX VA CHẠM VẬT LÝ CỨNG giữa Người chơi ↔ Người chơi, Người chơi ↔ Quái & Quái ↔ Quái/Trụ
      this._resolveEntityHitboxes();

      // Kiểm tra kết thúc hiệp / Wave
      if (this.mode === "pvp") {
        const alive = this.fighters.filter((f) => f.alive);
        if (alive.length <= 1) {
          this.state = "roundOver";
          this.roundOverTimer = 1.9;
          vfx.triggerSlowMo(0.7, 0.25);
          if (alive.length === 1) {
            alive[0].wins++;
            this.announce(`${alive[0].tag} THẮNG HIỆP ${this.round}!`, `${alive[0].cls.name} • ${"👑".repeat(alive[0].wins)}`, 1.8);
          } else {
            this.announce("HÒA HIỆP!", "CÙNG NGÃ XUỐNG", 1.6);
          }
        }
      } else {
        // Thả tiếp Đại Boss dự bị nếu trên sân còn dưới 3 Boss
        if (this.bossQueue.length > 0 && this.enemies.filter((e) => e.isBoss).length < 3) {
          const bInfo = this.bossQueue.shift();
          const bx = 320 + Math.random() * (ARENA_W - 640);
          const bossObj = window.TBA.createEnemy(bInfo.type, bx, 150, bInfo.hp, bInfo.dmg, bInfo.spd, bInfo.tier);
          this.enemies.push(bossObj);
          audio.playUltimate();
          vfx.addRing(bx, 150, 14, 150, "#ff2e63", 10, 0.5);
          vfx.addText(bx, 120, `⚠️ ${bossObj.name} THAM CHIẾN!`, "#fde047", 20, 1.1);
        }

        // Spawn queue cho các wave đông (tối đa 15 quái thường cùng lúc)
        if (this.spawnQueue.length > 0) {
          this.spawnQueueTimer -= dt;
          if (this.spawnQueueTimer <= 0) {
            this.spawnQueueTimer = 2.2;
            let spawned = 0;
            const maxReg = 15 + Math.max(0, this.fighters.length - 4) * 3;
            while (this.spawnQueue.length > 0 && spawned < 3) {
              const regularCount = this.enemies.filter((e) => !e.isBoss).length;
              if (regularCount >= maxReg) break;
              const t = this.spawnQueue.shift();
              const sc = this.lastWaveScale;
              const x = 110 + Math.random() * (ARENA_W - 220);
              const y = 70 + Math.random() * 150;
              this.enemies.push(window.TBA.createEnemy(t, x, y, sc.hp, sc.dmg, sc.spd, sc.tier));
              vfx.addRing(x, y, 8, 42, "#a855f7", 3, 0.3);
              spawned++;
            }
          }
        }

        const activePlayers = this.fighters.filter((f) => f.alive && !f.downed);
        if (activePlayers.length === 0) {
          this._saveBestWave(this.wave);
          const best = this.isHardcore() ? this.bestHardcoreWave : this.bestWave;
          const failTitle = this.isHardcore() ? "☠ HARDCORE THẤT THỦ!" : "LIÊN MINH THẤT BẠI";
          this._showResult(false, failTitle, `Đạt Wave ${this.wave} • Kỷ lục: Wave ${best}`);
          return;
        }
        if (this.enemies.length === 0 && this.spawnQueue.length === 0 && this.bossQueue.length === 0) {
          this._saveBestWave(this.wave);
          this.waveClearTimer += dt;
          const isUpgradeWave = this.wave % 2 === 0;
          const waitDur = isUpgradeWave ? 2.0 : 1.45;
          if (this.waveClearTimer === dt) {
            this.announce(
              `HOÀN TẤT WAVE ${this.wave}!`,
              isUpgradeWave ? "⚡ MỞ BẢNG NÂNG CẤP SAU 2 GIÂY..." : "CHUẨN BỊ ĐỢT TIẾP THEO...",
              isUpgradeWave ? 1.9 : 1.35
            );
          }
          if (this.waveClearTimer >= waitDur) {
            this.waveClearTimer = 0;
            // MỖI 2 WAVE SẼ ĐƯỢC 1 NÂNG CẤP ĐỒNG MINH (SAU 2 GIÂY CHỜ)
            if (isUpgradeWave) {
              this._openUpgradeModal();
            } else {
              this._startWave(this.wave + 1);
            }
          }
        }
      }
    }

    _resolveEntityHitboxes() {
      // 1. Người chơi ↔ Người chơi (va chạm tròn theo khối lượng)
      for (let i = 0; i < this.fighters.length; i++) {
        for (let j = i + 1; j < this.fighters.length; j++) {
          const a = this.fighters[i];
          const b = this.fighters[j];
          if (!a.alive || !b.alive) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.01;
          const minD = a.radius + b.radius;
          if (dist < minD) {
            const overlap = minD - dist;
            const nx = dx / dist;
            const ny = dy / dist;
            const totM = (a.mass || 1) + (b.mass || 1);
            const rA = (b.mass || 1) / totM;
            const rB = (a.mass || 1) / totM;
            a.x -= nx * overlap * rA;
            a.y -= ny * overlap * rA;
            b.x += nx * overlap * rB;
            b.y += ny * overlap * rB;
            this._resolveFighterBounds(a, false);
            this._resolveFighterBounds(b, false);
          }
        }
      }

      if (!this.isCoop()) return;

      // 2. Người chơi ↔ Quái & Boss (hitbox va chạm cứng, chỉ xuyên qua khi đang Lướt Dash có i-frame)
      for (const f of this.fighters) {
        if (!f.alive || f.downed) continue;
        const phasing = f.dashTimer > 0 || (f.ultState && f.ultState.kind === "fire");
        if (phasing) continue;

        for (const e of this.enemies) {
          const dx = e.x - f.x;
          const dy = e.y - f.y;
          const dist = Math.hypot(dx, dy) || 0.01;
          const minD = f.radius + e.radius;
          if (dist < minD) {
            const overlap = minD - dist;
            const nx = dx / dist;
            const ny = dy / dist;
            const fM = f.mass || 1.35;
            const eM = e.mass || 1.0;
            const totM = fM + eM;
            const pushF = e.type === "portal" ? 1 : eM / totM;
            const pushE = e.type === "portal" ? 0 : fM / totM;
            f.x -= nx * overlap * pushF;
            f.y -= ny * overlap * pushF;
            e.x += nx * overlap * pushE;
            e.y += ny * overlap * pushE;
            this._resolveFighterBounds(f, false);
          }
        }
      }

      // 3. Quái ↔ Quái & Quái ↔ Trụ Năng Lượng
      for (let i = 0; i < this.enemies.length; i++) {
        const a = this.enemies[i];
        for (let j = i + 1; j < this.enemies.length; j++) {
          const b = this.enemies[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.01;
          const minD = a.radius + b.radius;
          if (dist < minD) {
            const overlap = minD - dist;
            const nx = dx / dist;
            const ny = dy / dist;
            const aM = a.mass || 1;
            const bM = b.mass || 1;
            const totM = aM + bM;
            const rA = a.type === "portal" ? 0 : bM / totM;
            const rB = b.type === "portal" ? 0 : aM / totM;
            a.x -= nx * overlap * rA;
            a.y -= ny * overlap * rA;
            b.x += nx * overlap * rB;
            b.y += ny * overlap * rB;
          }
        }

        // Quái va chạm với Trụ năng lượng & Tường sân
        for (const p of this.pillars) {
          if (a.type === "portal") continue;
          const dx = a.x - p.x;
          const dy = a.y - p.y;
          const dist = Math.hypot(dx, dy) || 0.01;
          const minD = a.radius + p.r;
          if (dist < minD) {
            a.x = p.x + (dx / dist) * minD;
            a.y = p.y + (dy / dist) * minD;
          }
        }
        a.x = Math.max(32 + a.radius, Math.min(ARENA_W - 32 - a.radius, a.x));
        a.y = Math.max(32 + a.radius, Math.min(ARENA_H - 32 - a.radius, a.y));
      }
    }

    _updateFighter(f, dt) {
      if (!f.alive) return;

      // Cooldowns & timers
      f.attackCd = Math.max(0, f.attackCd - dt);
      f.attackActiveTimer = Math.max(0, f.attackActiveTimer - dt);
      f.dashCd = Math.max(0, f.dashCd - dt);
      f.skillCd = Math.max(0, f.skillCd - dt);
      f.invuln = Math.max(0, f.invuln - dt);
      f.invisible = Math.max(0, f.invisible - dt);
      f.slowTimer = Math.max(0, f.slowTimer - dt);
      f.freezeTimer = Math.max(0, f.freezeTimer - dt);
      f.stunTimer = Math.max(0, f.stunTimer - dt);
      f.powerBuffTimer = Math.max(0, f.powerBuffTimer - dt);
      f.overdriveTimer = Math.max(0, (f.overdriveTimer || 0) - dt);
      f.voidFrenzyTimer = Math.max(0, (f.voidFrenzyTimer || 0) - dt);
      f.thornsCd = Math.max(0, (f.thornsCd || 0) - dt);
      f.wallSlamCd = Math.max(0, (f.wallSlamCd || 0) - dt);
      f.comboResetTimer = Math.max(0, f.comboResetTimer - dt);
      if (f.comboResetTimer === 0) f.comboStep = 0;

      if (f.shieldTimer > 0) {
        f.shieldTimer -= dt;
        if (f.shieldTimer <= 0) f.shield = 0;
      }

      // Passive fury nhẹ + Giáp tái tạo + Hào quang bùng nổ (Nova upgrade)
      if (!f.downed) {
        const surgeBonus = this.waveMutator === "furySurge" ? 1.35 : 1;
        f.fury = Math.min(f.maxFury, f.fury + 1.8 * f.mods.furyMul * surgeBonus * dt);
        if (f.mods.regenShield > 0) {
          f.regenTimer -= dt;
          if (f.regenTimer <= 0) {
            f.regenTimer = 5.5;
            f.shield = Math.max(f.shield, f.mods.regenShield);
            f.shieldTimer = Math.max(f.shieldTimer, 5.5);
            vfx.addGlow(f.x, f.y, 44, "#7dd3fc", 0.35);
          }
        }
        if (f.mods.novaLv > 0) {
          f.novaTimer = (f.novaTimer || 4.5) - dt;
          if (f.novaTimer <= 0) {
            f.novaTimer = 4.5;
            const novaDmg = (20 + 12 * f.mods.novaLv) * f.mods.dmgMul;
            audio.playWind();
            vfx.addRing(f.x, f.y, 14, 142, "#fde047", 6, 0.34, 0.16);
            for (const tg of this._getTargets(f)) {
              const d = Math.hypot(tg.x - f.x, tg.y - f.y);
              if (d < 142 + tg.radius) {
                this._applyHit(f, tg, novaDmg, ((tg.x - f.x) / (d || 1)) * 280, ((tg.y - f.y) / (d || 1)) * 280, false);
              }
            }
            // Xóa đạn quái gần thân
            for (let i = this.projectiles.length - 1; i >= 0; i--) {
              const pr = this.projectiles[i];
              if (pr.ownerType === "enemy" && Math.hypot(pr.x - f.x, pr.y - f.y) < 142) {
                this.projectiles.splice(i, 1);
              }
            }
          }
        }
      }

      // Burn DOT (tăng mạnh cho Hỏa Kiếm)
      if (f.burnTimer > 0 && !f.downed) {
        f.burnTimer -= dt;
        f.burnTick -= dt;
        if (f.burnTick <= 0) {
          f.burnTick = 0.4;
          vfx.burst(f.x, f.y, 4, "#ff7722", 30, 90, 2, 4, 0.25);
          const src = f.burnSource >= 0 ? this.fighters[f.burnSource] : null;
          this._damageFighter(f, 9, 0, 0, src, false, "fire");
        }
      }

      // Plasma Zone DOT (PvP)
      if (this.mode === "pvp" && !f.downed) {
        const dCenter = Math.hypot(f.x - ARENA_W * 0.5, f.y - ARENA_H * 0.5);
        if (dCenter > this.zoneRadius) {
          f.hp -= 12 * dt;
          if (Math.random() < 0.25) vfx.burst(f.x, f.y, 2, "#ff3b5c", 20, 80, 2, 4, 0.2);
          if (f.hp <= 0) {
            f.hp = 0;
            this._killFighter(f, f.lastAttackerIdx >= 0 ? this.fighters[f.lastAttackerIdx] : null);
          }
        }
      }

      // Downed (Co-op)
      if (f.downed) {
        f.vx *= Math.pow(0.05, dt);
        f.vy *= Math.pow(0.05, dt);
        return;
      }

      // Update Ultimate đang chạy
      if (f.ultState) {
        this._updateUltimate(f, dt);
      }

      // Input (Bot AI / Người chơi máy từ xa qua WebRTC / Người chơi trên máy này)
      const ctrl = f.isBot
        ? window.TBA.computeBotInput(f, this, dt)
        : f.isRemote
        ? net.getRemoteInput(f.ownerPeer, f.slotIdx)
        : input.getPlayerState(f.slotIdx);
      const locked = f.stunTimer > 0;
      const rootedUlt =
        f.ultState &&
        (f.ultState.kind === "fire" ||
          f.ultState.kind === "ice" ||
          f.ultState.kind === "void" ||
          f.ultState.kind === "morph");

      if (!locked && !rootedUlt) {
        const mx = ctrl.moveX;
        const my = ctrl.moveY;
        const ml = Math.hypot(mx, my);
        if (ml > 0.05) {
          f.angle = Math.atan2(my, mx);
        }

        if (f.dashTimer > 0) {
          f.dashTimer -= dt;
          f.vx = f.dashVx;
          f.vy = f.dashVy;
          vfx.addAfterimage(f.x, f.y, f.radius, f.angle, f.cls.color, 0.18);
          if (f.classId === "fire" && Math.random() < 0.55) {
            this.hazards.push({
              kind: "firePatch",
              ownerType: "player",
              ownerIdx: f.idx,
              x: f.x,
              y: f.y,
              radius: 28,
              timer: 1.6,
              tick: 0,
              color: "#ff5522"
            });
          }
        } else {
          const odSpd = f.overdriveTimer > 0 ? 1 + 0.18 * Math.min(2, f.mods.overdriveLv || 1) : 1;
          const speedMul = (f.freezeTimer > 0 ? 0.32 : f.slowTimer > 0 ? 0.52 : 1) * f.mods.spdMul * odSpd;
          const speed = f.cls.speed * speedMul;
          const targetVx = ml > 0.05 ? (mx / ml) * speed : 0;
          const targetVy = ml > 0.05 ? (my / ml) * speed : 0;
          f.vx += (targetVx - f.vx) * Math.min(1, dt * 18);
          f.vy += (targetVy - f.vy) * Math.min(1, dt * 18);

          // Kìm trần vận tốc ngoài lúc Dash để không bao giờ bị văng mất kiểm soát
          const curSpd = Math.hypot(f.vx, f.vy);
          if (curSpd > 780) {
            f.vx = (f.vx / curSpd) * 780;
            f.vy = (f.vy / curSpd) * 780;
          }
        }

        // Actions (chỉ mở khi chưa đang chạy Ult)
        if (!f.ultState) {
          if (ctrl.ultPressed && f.fury >= f.maxFury) {
            if (!f.isBot && !f.isRemote) input.acknowledgeAction(f.slotIdx, "ult");
            this._castUltimate(f);
          } else {
            if (ctrl.dashPressed && f.dashCd <= 0) {
              if (!f.isBot && !f.isRemote) input.acknowledgeAction(f.slotIdx, "dash");
              this._castDash(f, mx, my);
            }
            if (ctrl.skillPressed && f.skillCd <= 0) {
              if (!f.isBot && !f.isRemote) input.acknowledgeAction(f.slotIdx, "skill");
              this._castSkill(f);
            }
            if ((ctrl.attackPressed || ctrl.attackDown) && f.attackCd <= 0 && f.dashTimer <= 0) {
              if (!f.isBot && !f.isRemote) input.acknowledgeAction(f.slotIdx, "attack");
              this._castAttack(f);
            }
          }
        }
      } else {
        // Phanh mượt cả khi choáng lẫn khi tung Ult đứng tại chỗ (chống trượt băng vào tường!)
        const damp = Math.pow(0.004, dt);
        f.vx *= damp;
        f.vy *= damp;
      }

      // Di chuyển & va chạm tường/trụ ổn định
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      this._resolveFighterBounds(f, true);
    }

    _resolveFighterBounds(f, allowWallSlam = false) {
      const pad = 28 + f.radius;
      const slamSpeed = 430;
      if (f.x < pad) {
        if (allowWallSlam && f.vx < -slamSpeed) this._triggerWallSlam(f, pad, f.y);
        f.x = pad;
        f.vx = allowWallSlam ? Math.abs(f.vx) * 0.2 : 0;
      } else if (f.x > ARENA_W - pad) {
        if (allowWallSlam && f.vx > slamSpeed) this._triggerWallSlam(f, ARENA_W - pad, f.y);
        f.x = ARENA_W - pad;
        f.vx = allowWallSlam ? -Math.abs(f.vx) * 0.2 : 0;
      }
      if (f.y < pad) {
        if (allowWallSlam && f.vy < -slamSpeed) this._triggerWallSlam(f, f.x, pad);
        f.y = pad;
        f.vy = allowWallSlam ? Math.abs(f.vy) * 0.2 : 0;
      } else if (f.y > ARENA_H - pad) {
        if (allowWallSlam && f.vy > slamSpeed) this._triggerWallSlam(f, f.x, ARENA_H - pad);
        f.y = ARENA_H - pad;
        f.vy = allowWallSlam ? -Math.abs(f.vy) * 0.2 : 0;
      }

      // Va chạm trụ năng lượng
      for (const p of this.pillars) {
        const dx = f.x - p.x;
        const dy = f.y - p.y;
        const dist = Math.hypot(dx, dy) || 0.001;
        const minD = f.radius + p.r;
        if (dist < minD) {
          const nx = dx / dist;
          const ny = dy / dist;
          const impact = f.vx * -nx + f.vy * -ny;
          f.x = p.x + nx * minD;
          f.y = p.y + ny * minD;
          if (allowWallSlam && impact > slamSpeed) {
            this._triggerWallSlam(f, p.x + nx * p.r, p.y + ny * p.r);
          }
          // Triệt tiêu thành phần vận tốc đâm vào trụ thay vì giật cục
          if (impact > 0) {
            f.vx += nx * impact * 1.15;
            f.vy += ny * impact * 1.15;
          }
        }
      }
    }

    _triggerWallSlam(f, wx, wy) {
      if (f.wallSlamCd > 0 || f.stunTimer > 0.1 || f.invuln > 0) return;
      f.wallSlamCd = 0.85;
      f.stunTimer = 0.36;
      audio.playWallSlam();
      vfx.addRing(wx, wy, 6, 64, "#fbbf24", 5, 0.28);
      vfx.burst(wx, wy, 14, "#fbbf24", 120, 340, 3, 6, 0.32, "spark");
      vfx.addText(f.x, f.y - 26, "ĐẬP TƯỜNG!", "#fbbf24", 20, 0.8);
      vfx.addShake(11);
      vfx.triggerHitStop(0.045);
      const src = f.lastAttackerIdx >= 0 ? this.fighters[f.lastAttackerIdx] : null;
      this._damageFighter(f, 14, 0, 0, src, true, "slam");
    }

    /* ==================== SOFT AIM-ASSIST ==================== */
    _softAim(f, maxAngle = 0.35, range = 620) {
      const targets = this._getTargets(f);
      let best = null;
      let bestAbs = maxAngle;
      let bestDist = Infinity;
      let bestDiff = 0;

      for (const t of targets) {
        if (t.invisible > 0) continue;
        const dx = t.x - f.x;
        const dy = t.y - f.y;
        const dist = Math.hypot(dx, dy);
        if (dist > range) continue;
        const diff = this._angleDiff(Math.atan2(dy, dx), f.angle);
        const ad = Math.abs(diff);
        if (ad <= maxAngle) {
          if (ad < bestAbs - 0.02 || (Math.abs(ad - bestAbs) <= 0.02 && dist < bestDist)) {
            best = t;
            bestAbs = ad;
            bestDist = dist;
            bestDiff = diff;
          }
        }
      }
      if (!best) return { angle: f.angle, target: null };
      return { angle: f.angle + bestDiff * 0.7, target: best };
    }

    /* ==================== COMBAT ABILITIES ==================== */
    _castAttack(f) {
      const cls = f.cls;
      f.comboStep = (f.comboStep % 3) + 1;
      f.comboResetTimer = 0.95;
      const odAtk = f.overdriveTimer > 0 ? 1 + 0.24 * Math.min(2, f.mods.overdriveLv || 1) : 1;
      const voidFrenzy = f.voidFrenzyTimer > 0 ? 1.3 : 1;
      const atkSpd = (f.mods.atkSpdMul || 1) * odAtk * voidFrenzy;
      f.attackCd = (cls.attackCd / atkSpd) * (f.comboStep === 3 ? 1.22 : 1);
      f.attackActiveTimer = 0.16;

      const baseDmg = cls.dmg[f.comboStep - 1] * (f.powerBuffTimer > 0 ? 1.35 : 1) * f.mods.dmgMul;
      const extraShots = f.mods.multishotLv || 0;

      // Xạ thủ TINH XẠ & Hỗ trợ THÁNH QUANG (đánh tầm xa có aim nhẹ)
      if (f.classId === "gunner") {
        const aim = this._softAim(f, 0.35, 640);
        const angles = f.comboStep === 3 ? [aim.angle - 0.11, aim.angle, aim.angle + 0.11] : [aim.angle];
        for (let m = 1; m <= extraShots; m++) {
          angles.push(aim.angle + (m % 2 === 1 ? 0.075 : -0.075) * Math.ceil(m / 2));
        }
        audio.playShot();
        angles.forEach((a, idx) => {
          this.projectiles.push({
            kind: "bullet",
            ownerType: "player",
            ownerIdx: f.idx,
            pierce: false,
            x: f.x + Math.cos(a) * 24,
            y: f.y + Math.sin(a) * 24,
            vx: Math.cos(a) * 960,
            vy: Math.sin(a) * 960,
            radius: 7.5,
            life: 0.92,
            dmg: idx >= (f.comboStep === 3 ? 3 : 1) ? baseDmg * 0.6 : baseDmg,
            color: f.comboStep === 3 ? "#22d3ee" : "#facc15",
            trail: []
          });
        });
        vfx.addGlow(f.x + Math.cos(aim.angle) * 26, f.y + Math.sin(aim.angle) * 26, 28, "#facc15", 0.12);
        return;
      }

      if (f.classId === "holy") {
        const aim = this._softAim(f, 0.35, 560);
        const angles = [aim.angle];
        for (let m = 1; m <= extraShots; m++) angles.push(aim.angle + (m === 1 ? 0.1 : -0.1));
        audio.playShot();
        angles.forEach((a, idx) => {
          this.projectiles.push({
            kind: "holyOrb",
            ownerType: "player",
            ownerIdx: f.idx,
            pierce: false,
            x: f.x + Math.cos(a) * 24,
            y: f.y + Math.sin(a) * 24,
            vx: Math.cos(a) * 640,
            vy: Math.sin(a) * 640,
            radius: 11,
            life: 1.0,
            dmg: idx > 0 ? baseDmg * 0.6 : baseDmg,
            color: "#fde68a",
            trail: []
          });
        });
        vfx.addGlow(f.x + Math.cos(aim.angle) * 24, f.y + Math.sin(aim.angle) * 24, 34, "#f472b6", 0.16);
        return;
      }

      // SONG HÌNH ở dạng Tầm Xa: bắn siêu nhanh có aim nhẹ (đòn 3 bắn đôi)
      if (f.classId === "morph" && f.morphForm === "ranged") {
        f.attackCd = (0.145 / atkSpd) * (f.comboStep === 3 ? 1.15 : 1);
        const aim = this._softAim(f, 0.35, 620);
        const rangedDmg = [14, 15, 22][f.comboStep - 1] * (f.powerBuffTimer > 0 ? 1.35 : 1) * f.mods.dmgMul;
        const offsets = f.comboStep === 3 ? [-9, 9] : [0];
        if (extraShots > 0) offsets.push(0);
        const px = -Math.sin(aim.angle);
        const py = Math.cos(aim.angle);
        audio.playShot();
        for (const off of offsets) {
          this.projectiles.push({
            kind: "bullet",
            ownerType: "player",
            ownerIdx: f.idx,
            pierce: false,
            x: f.x + Math.cos(aim.angle) * 24 + px * off,
            y: f.y + Math.sin(aim.angle) * 24 + py * off,
            vx: Math.cos(aim.angle) * 920,
            vy: Math.sin(aim.angle) * 920,
            radius: 7.5,
            life: 0.9,
            dmg: f.comboStep === 3 ? rangedDmg * 0.72 : rangedDmg,
            color: "#2dd4bf",
            trail: []
          });
        }
        vfx.addGlow(f.x + Math.cos(aim.angle) * 26, f.y + Math.sin(aim.angle) * 26, 28, "#2dd4bf", 0.13);
        return;
      }

      // Nâng cấp Song Ảnh Công Kích cho tướng cận chiến: phóng kiếm khí ở đòn 3 (hoặc cả đòn 2 khi Lv.2)
      if (extraShots > 0 && (f.comboStep === 3 || (extraShots >= 2 && f.comboStep === 2))) {
        this.projectiles.push({
          kind: "morphBolt",
          ownerType: "player",
          ownerIdx: f.idx,
          pierce: true,
          x: f.x + Math.cos(f.angle) * 26,
          y: f.y + Math.sin(f.angle) * 26,
          vx: Math.cos(f.angle) * 720,
          vy: Math.sin(f.angle) * 720,
          radius: 14,
          life: 0.52,
          dmg: baseDmg * 0.58,
          color: cls.color,
          hitIds: new Set(),
          trail: []
        });
      }

      // Nhích nhẹ tới trước cho cảm giác chém có lực
      f.vx += Math.cos(f.angle) * (f.comboStep === 3 ? 210 : 120);
      f.vy += Math.sin(f.angle) * (f.comboStep === 3 ? 210 : 120);

      const range = cls.attackRange + (f.comboStep === 3 ? 18 : 0);
      const arc = cls.attackArc + (f.comboStep === 3 ? 0.35 : 0);

      audio.playSlash(f.comboStep, f.classId);
      vfx.addSlash(f.x, f.y, f.angle, range * 0.85, arc, cls.color, cls.core, f.comboStep === 3 ? 24 : 16, 0.16);

      // Kiểm tra Sword CLASH trong PvP
      if (this.mode === "pvp") {
        for (const other of this.fighters) {
          if (other === f || !other.alive || other.attackActiveTimer <= 0) continue;
          const d = Math.hypot(other.x - f.x, other.y - f.y);
          if (d < range + other.cls.attackRange * 0.65) {
            const mx = (f.x + other.x) * 0.5;
            const my = (f.y + other.y) * 0.5;
            const nx = (f.x - other.x) / (d || 1);
            const ny = (f.y - other.y) / (d || 1);
            f.vx = nx * 420;
            f.vy = ny * 420;
            other.vx = -nx * 420;
            other.vy = -ny * 420;
            f.attackActiveTimer = 0;
            other.attackActiveTimer = 0;
            f.fury = Math.min(f.maxFury, f.fury + 20 * f.mods.furyMul);
            other.fury = Math.min(other.maxFury, other.fury + 20 * other.mods.furyMul);
            f.stats.clashes++;
            other.stats.clashes++;
            audio.playClash();
            vfx.addRing(mx, my, 8, 92, "#fde047", 7, 0.32);
            vfx.addStarFlare(mx, my, 46, "#fef08a", 0.14);
            vfx.burst(mx, my, 24, "#fef08a", 160, 440, 3, 6, 0.35, "spark");
            vfx.addText(mx, my - 22, "ĐỌ KIẾM! CLASH!", "#fde047", 24, 0.9);
            vfx.triggerHitStop(0.06);
            vfx.addShake(12);
            return;
          }
        }
      }

      // Gây sát thương mục tiêu trong quạt chém
      const targets = this._getTargets(f);
      let hitAny = false;
      for (const t of targets) {
        const dx = t.x - f.x;
        const dy = t.y - f.y;
        const dist = Math.hypot(dx, dy);
        if (dist > range + t.radius) continue;
        const diff = Math.abs(this._angleDiff(Math.atan2(dy, dx), f.angle));
        if (diff > arc * 0.58 && dist > f.radius + t.radius + 10) continue;

        const kb = f.classId === "wind" && f.comboStep === 3 ? 620 : f.comboStep === 3 ? 460 : 210;
        const nx = dx / (dist || 1);
        const ny = dy / (dist || 1);
        this._applyHit(f, t, baseDmg, nx * kb, ny * kb, f.comboStep === 3);
        hitAny = true;

        // Hiệu ứng hệ riêng biệt (đã buff mạnh Hỏa Kiếm, Lôi Ảnh, Hư Không)
        if (f.classId === "fire" && f.comboStep >= 2) {
          t.burnTimer = 2.8;
          t.burnSource = f.idx;
        } else if (f.classId === "ice") {
          t.slowTimer = 1.5;
        } else if (f.classId === "void") {
          // Hư Không: hút máu cân bằng (8% đòn 1-2, 16% đòn 3)
          const ratio = f.comboStep === 3 ? 0.16 : 0.08;
          const heal = Math.max(1, Math.round(baseDmg * ratio));
          f.hp = Math.min(f.maxHp, f.hp + heal);
          if (f.comboStep === 3) vfx.addText(f.x, f.y - 24, `+${heal}`, "#10b981", 14, 0.45);
        } else if (f.classId === "lightning" && f.comboStep === 3) {
          this._chainLightning(f, t, 18 * f.mods.dmgMul, 3);
        } else if (f.classId === "morph") {
          // Song Hình dạng Cận Chiến: hút máu vừa phải (7% đòn 1-2, 14% đòn 3)
          const ratio = f.comboStep === 3 ? 0.14 : 0.07;
          const heal = Math.max(1, Math.round(baseDmg * ratio));
          f.hp = Math.min(f.maxHp, f.hp + heal);
          if (f.comboStep === 3) vfx.addText(f.x, f.y - 24, `+${heal}`, "#fb7185", 14, 0.45);
        }
      }

      if (hitAny) {
        f.fury = Math.min(f.maxFury, f.fury + (f.comboStep === 3 ? 11 : 6) * f.mods.furyMul);
      }
    }

    _castDash(f, mx, my) {
      const cls = f.cls;
      f.dashCd = cls.dashCd * f.mods.cdMul;
      const dir = Math.hypot(mx, my) > 0.1 ? Math.atan2(my, mx) : f.angle;

      // Xạ thủ TINH XẠ: lùi phản lực + đặt mìn sát thương cao
      if (f.classId === "gunner") {
        audio.playDash();
        this.hazards.push({
          kind: "mine",
          ownerType: "player",
          ownerIdx: f.idx,
          x: f.x,
          y: f.y,
          radius: 78,
          timer: 3.2,
          dmg: 26 * f.mods.dmgMul,
          color: "#facc15"
        });
        const back = f.angle + Math.PI;
        f.dashTimer = 0.16;
        f.invuln = 0.22;
        f.dashVx = Math.cos(back) * 760;
        f.dashVy = Math.sin(back) * 760;
        vfx.burst(f.x, f.y, 12, "#facc15", 80, 240, 2, 5, 0.26);
        return;
      }

      f.angle = dir;
      audio.playDash();

      if (f.classId === "lightning") {
        // Blink tức thời + giật sét điểm đến
        const ox = f.x;
        const oy = f.y;
        f.x = Math.max(48, Math.min(ARENA_W - 48, f.x + Math.cos(dir) * 195));
        f.y = Math.max(48, Math.min(ARENA_H - 48, f.y + Math.sin(dir) * 195));
        this._resolveFighterBounds(f, false);
        f.invuln = 0.26;
        vfx.addLightning(ox, oy, f.x, f.y, "#00f0ff", 0.28, 7, 6);
        vfx.addRing(f.x, f.y, 10, 82, "#fef08a", 5, 0.28);
        audio.playLightning();
        for (const t of this._getTargets(f)) {
          if (Math.hypot(t.x - f.x, t.y - f.y) < 96 + t.radius) {
            this._applyHit(f, t, 20 * f.mods.dmgMul, 0, 0, false);
            t.stunTimer = Math.max(t.stunTimer, 0.45);
          }
        }
        return;
      }

      if (f.classId === "wind") {
        // Phong Độn: lướt dài 230 kèm cuốn địch sang ngang
        audio.playWind();
        const ox = f.x;
        const oy = f.y;
        f.x = Math.max(48, Math.min(ARENA_W - 48, f.x + Math.cos(dir) * 230));
        f.y = Math.max(48, Math.min(ARENA_H - 48, f.y + Math.sin(dir) * 230));
        this._resolveFighterBounds(f, false);
        f.invuln = 0.25;
        for (let k = 0; k < 4; k++) {
          const t = k / 4;
          vfx.addAfterimage(ox + (f.x - ox) * t, oy + (f.y - oy) * t, f.radius, dir, "#34d399", 0.24);
        }
        let dashHit = false;
        for (const tg of this._getTargets(f)) {
          if (this._pointToRayDist(tg.x, tg.y, ox, oy, dir, 230) < tg.radius + 54) {
            const perp = dir + Math.PI * 0.5;
            this._applyHit(f, tg, 28 * f.mods.dmgMul, Math.cos(perp) * 320, Math.sin(perp) * 320, false);
            dashHit = true;
          }
        }
        if (dashHit) {
          f.fury = Math.min(f.maxFury, f.fury + 7 * f.mods.furyMul);
        }
        vfx.addRing(f.x, f.y, 10, 75, "#34d399", 5, 0.3);
        return;
      }

      f.dashTimer = 0.18;
      f.invuln = 0.24;
      f.dashVx = Math.cos(dir) * 760;
      f.dashVy = Math.sin(dir) * 760;

      if (f.classId === "holy") {
        f.hp = Math.min(f.maxHp, f.hp + 8);
        audio.playHeal();
        vfx.addGlow(f.x, f.y, 50, "#fde68a", 0.35);
        vfx.addText(f.x, f.y - 24, "+8 HP", "#fde68a", 14, 0.55);
      } else if (f.classId === "morph") {
        if (f.morphForm === "ranged") {
          // Dạng Tầm Xa: lướt né + bắn 1 phát phản công có aim nhẹ
          const aim = this._softAim(f, Math.PI, 640);
          audio.playShot();
          this.projectiles.push({
            kind: "bullet",
            ownerType: "player",
            ownerIdx: f.idx,
            pierce: false,
            x: f.x + Math.cos(aim.angle) * 22,
            y: f.y + Math.sin(aim.angle) * 22,
            vx: Math.cos(aim.angle) * 920,
            vy: Math.sin(aim.angle) * 920,
            radius: 8,
            life: 0.9,
            dmg: 18 * f.mods.dmgMul,
            color: "#2dd4bf",
            trail: []
          });
        } else {
          // Dạng Cận Chiến: lướt chém gây sát thương & hồi máu khi trúng
          vfx.addSlash(f.x, f.y, dir, 82, 2.2, "#fb7185", "#fff1f2", 18, 0.18);
          let hitDash = false;
          for (const t of this._getTargets(f)) {
            if (Math.hypot(t.x - f.x, t.y - f.y) < 102 + t.radius) {
              this._applyHit(f, t, 18 * f.mods.dmgMul, Math.cos(dir) * 220, Math.sin(dir) * 220, false);
              hitDash = true;
            }
          }
          if (hitDash) {
            f.hp = Math.min(f.maxHp, f.hp + 5);
            vfx.addText(f.x, f.y - 24, "+5 HP", "#fb7185", 13, 0.45);
          }
        }
      } else if (f.classId === "ice") {
        // Tạo Khiên Băng dày (Co-op cấp cả cho đồng đội gần!)
        f.shield = Math.max(f.shield, 65);
        f.shieldTimer = 5.0;
        vfx.addRing(f.x, f.y, 12, 105, "#38bdf8", 6, 0.35);
        audio.playIce();
        if (this.isCoop()) {
          for (const ally of this.fighters) {
            if (ally !== f && ally.alive && !ally.downed && Math.hypot(ally.x - f.x, ally.y - f.y) < 240) {
              ally.shield = Math.max(ally.shield, 45);
              ally.shieldTimer = 5.0;
              vfx.addText(ally.x, ally.y - 24, "+GIÁP BĂNG", "#7dd3fc", 15, 0.7);
            }
          }
        }
      } else if (f.classId === "void") {
        f.invisible = 0.75;
        this.hazards.push({
          kind: "voidClone",
          ownerType: "player",
          ownerIdx: f.idx,
          x: f.x,
          y: f.y,
          radius: 90,
          timer: 0.65,
          dmg: 32 * f.mods.dmgMul,
          color: "#a855f7"
        });
        vfx.burst(f.x, f.y, 14, "#a855f7", 60, 220, 3, 6, 0.35, "diamond");
      } else {
        vfx.burst(f.x, f.y, 10, cls.color, 60, 200, 2, 5, 0.28);
      }
    }

    _castSkill(f) {
      const cls = f.cls;
      f.skillCd = cls.skillCd * f.mods.cdMul;
      const dmgMul = (f.powerBuffTimer > 0 ? 1.35 : 1) * f.mods.dmgMul;

      if (f.classId === "fire") {
        audio.playSlash(3, "fire");
        this.projectiles.push({
          kind: "fireWave",
          ownerType: "player",
          ownerIdx: f.idx,
          pierce: true,
          x: f.x + Math.cos(f.angle) * 24,
          y: f.y + Math.sin(f.angle) * 24,
          vx: Math.cos(f.angle) * 610,
          vy: Math.sin(f.angle) * 610,
          radius: 30,
          life: 0.9,
          dmg: 38 * dmgMul,
          color: "#ff5522",
          hitIds: new Set(),
          trail: []
        });
      } else if (f.classId === "lightning") {
        audio.playLightning();
        this.hazards.push({
          kind: "empOrb",
          ownerType: "player",
          ownerIdx: f.idx,
          x: Math.max(60, Math.min(ARENA_W - 60, f.x + Math.cos(f.angle) * 175)),
          y: Math.max(60, Math.min(ARENA_H - 60, f.y + Math.sin(f.angle) * 175)),
          radius: 132,
          timer: 0.92,
          dmg: 35 * dmgMul,
          color: "#00f0ff"
        });
      } else if (f.classId === "ice") {
        audio.playIce();
        f.shield = Math.min(100, f.shield + 35);
        f.shieldTimer = Math.max(f.shieldTimer, 4.5);
        f.hp = Math.min(f.maxHp, f.hp + 12);
        vfx.addText(f.x, f.y - 26, "+GIÁP & 12 HP", "#7dd3fc", 14, 0.65);
        vfx.addRing(f.x, f.y, 16, 155, "#38bdf8", 8, 0.42, 0.22);
        vfx.burst(f.x, f.y, 26, "#bae6fd", 110, 320, 3, 7, 0.42, "diamond");
        for (const t of this._getTargets(f)) {
          if (Math.hypot(t.x - f.x, t.y - f.y) <= 155 + t.radius) {
            this._applyHit(f, t, 22 * dmgMul, 0, 0, true);
            t.freezeTimer = 0.55;
            vfx.addText(t.x, t.y - 26, "ĐÓNG BĂNG!", "#7dd3fc", 16, 0.8);
          }
        }
        vfx.addShake(8);
      } else if (f.classId === "void") {
        // Hố Đen Cuồng Tốc: Hút mạnh kẻ địch xung quanh lại gần + Tăng +30% tốc đánh 3.5s + Hồi 6 HP
        audio.playVoid();
        f.voidFrenzyTimer = 3.5;
        f.hp = Math.min(f.maxHp, f.hp + 6);
        vfx.addGlow(f.x, f.y, 70, "#10b981", 0.4);
        vfx.addRing(f.x, f.y, 210, 26, "#a855f7", 7, 0.36, 0.16);
        vfx.addText(f.x, f.y - 28, "⚡ HÚT & TĂNG TỐC ĐÁNH!", "#c084fc", 16, 0.85);
        const pullX = Math.max(60, Math.min(ARENA_W - 60, f.x + Math.cos(f.angle) * 70));
        const pullY = Math.max(60, Math.min(ARENA_H - 60, f.y + Math.sin(f.angle) * 70));
        for (const t of this._getTargets(f)) {
          const d = Math.hypot(t.x - f.x, t.y - f.y);
          if (d < 240 + t.radius) {
            const pullStrength = t.isBoss ? 0.35 : 0.72;
            t.x += (pullX - t.x) * pullStrength;
            t.y += (pullY - t.y) * pullStrength;
            vfx.addLightning(f.x, f.y, t.x, t.y, "#a855f7", 0.18, 4, 3);
          }
        }
        this.hazards.push({
          kind: "blackHole",
          ownerType: "player",
          ownerIdx: f.idx,
          x: pullX,
          y: pullY,
          radius: 150,
          timer: 0.9,
          dmg: 24 * dmgMul,
          color: "#a855f7"
        });
      } else if (f.classId === "gunner") {
        const aim = this._softAim(f, 0.4, 940);
        audio.playLightning();
        vfx.addShake(9);
        this.hazards.push({
          kind: "pierceBeam",
          ownerType: "player",
          ownerIdx: f.idx,
          x: f.x,
          y: f.y,
          angle: aim.angle,
          length: 940,
          width: 30,
          timer: 0.3,
          hitDone: false,
          dmg: 42 * dmgMul,
          color: "#22d3ee"
        });
      } else if (f.classId === "wind") {
        audio.playWind();
        this.hazards.push({
          kind: "tornado",
          ownerType: "player",
          ownerIdx: f.idx,
          x: f.x + Math.cos(f.angle) * 32,
          y: f.y + Math.sin(f.angle) * 32,
          vx: Math.cos(f.angle) * 300,
          vy: Math.sin(f.angle) * 300,
          radius: 96,
          timer: 1.55,
          tick: 0,
          dmg: 18 * dmgMul,
          color: "#34d399"
        });
      } else if (f.classId === "holy") {
        audio.playHeal();
        this.hazards.push({
          kind: "holyZone",
          ownerType: "player",
          ownerIdx: f.idx,
          x: f.x,
          y: f.y,
          radius: 150,
          timer: 3.0,
          tick: 0,
          color: "#fde68a"
        });
      } else if (f.classId === "morph") {
        // Chuyển đổi qua lại giữa Cận Chiến & Tầm Xa
        if (f.morphForm === "melee") {
          f.morphForm = "ranged";
          audio.playWind();
          vfx.addRing(f.x, f.y, 10, 120, "#2dd4bf", 7, 0.34, 0.22);
          vfx.addText(f.x, f.y - 28, "◎ DẠNG TẦM XA!", "#2dd4bf", 16, 0.8);
          for (const t of this._getTargets(f)) {
            const d = Math.hypot(t.x - f.x, t.y - f.y);
            if (d < 120 + t.radius) {
              this._applyHit(f, t, 22 * dmgMul, ((t.x - f.x) / (d || 1)) * 380, ((t.y - f.y) / (d || 1)) * 380, false);
            }
          }
          // Giật lùi nhẹ để giữ khoảng cách bắn
          f.vx -= Math.cos(f.angle) * 320;
          f.vy -= Math.sin(f.angle) * 320;
        } else {
          f.morphForm = "melee";
          audio.playSlash(3, "fire");
          f.x = Math.max(48, Math.min(ARENA_W - 48, f.x + Math.cos(f.angle) * 125));
          f.y = Math.max(48, Math.min(ARENA_H - 48, f.y + Math.sin(f.angle) * 125));
          this._resolveFighterBounds(f, false);
          f.hp = Math.min(f.maxHp, f.hp + 9);
          f.shield = Math.max(f.shield, 35);
          f.shieldTimer = Math.max(f.shieldTimer, 3.0);
          vfx.addRing(f.x, f.y, 12, 138, "#fb7185", 8, 0.34, 0.24);
          vfx.addSlash(f.x, f.y, f.angle, 115, Math.PI * 1.8, "#fb7185", "#fff1f2", 22, 0.22);
          vfx.addText(f.x, f.y - 28, "⚔ CẬN CHIẾN (+9 HP)!", "#fb7185", 16, 0.85);
          for (const t of this._getTargets(f)) {
            const d = Math.hypot(t.x - f.x, t.y - f.y);
            if (d < 155 + t.radius) {
              // Hút nhẹ kẻ địch lại sát tầm chém
              const pull = t.isBoss ? 0.2 : 0.45;
              t.x += (f.x - t.x) * pull;
              t.y += (f.y - t.y) * pull;
              this._applyHit(f, t, 28 * dmgMul, 0, 0, true);
            }
          }
        }
      }
      const baseSkillFury = f.classId === "wind" ? 5 : 12;
      f.fury = Math.min(f.maxFury, f.fury + baseSkillFury * f.mods.furyMul);
    }

    _castUltimate(f) {
      f.fury = 0;
      f.stats.ults++;
      f.lastUltCastAt = this.matchTime;
      if (f.mods.overdriveLv > 0) {
        f.overdriveTimer = 5.5;
        vfx.addText(f.x, f.y - 30, "🚀 HUYẾT NỘ!", "#fde047", 15, 0.7);
      }
      audio.playUltimate();
      vfx.flash(f.cls.color, 0.28);
      vfx.triggerVignette(f.cls.color, 0.65);
      vfx.addShake(14);
      this.showCutin(`${f.tag} // ${f.cls.name}`, f.cls.ultName, f.cls.color);

      // Co-op & Hardcore: Kiểm tra Hợp Kích Liên Kết
      if (this.isCoop() && this.matchTime - this.synergyUsedAt > 5.0) {
        const recent = this.fighters.filter(
          (al) => al.alive && !al.downed && this.matchTime - al.lastUltCastAt <= 3.5
        );
        if (recent.length >= 2) {
          this.synergyUsedAt = this.matchTime;
          this.synergyBeamTimer = 1.6;
          audio.playSynergy();
          vfx.flash("#fde047", 0.35);
          vfx.addShake(18);
          const synName =
            recent.length >= 4 ? "TỨ PHƯƠNG HỢP KÍCH!" : recent.length === 3 ? "TAM GIÁC HỢP KÍCH!" : "SONG KIẾM HỢP KÍCH!";
          this.announce(synName, "SÓNG NĂNG LƯỢNG ĐỒNG MINH + HỒI 25% HP!", 1.8);
          for (const al of this.fighters) {
            if (al.alive && !al.downed) {
              al.hp = Math.min(al.maxHp, al.hp + Math.round(al.maxHp * 0.25));
            }
          }
          for (const e of [...this.enemies]) {
            this._damageEnemy(e, e.isBoss ? 220 : 999, f);
            vfx.addRing(e.x, e.y, 10, 90, "#fde047", 5, 0.38);
          }
        }
      }

      if (f.classId === "fire") {
        f.invuln = 1.35;
        f.ultState = { kind: "fire", ticks: 8, timer: 0.08, x: f.x, y: f.y };
      } else if (f.classId === "lightning") {
        f.invuln = 1.7;
        f.ultState = { kind: "lightning", ticks: 14, timer: 0.06 };
      } else if (f.classId === "ice") {
        f.invuln = 0.9;
        f.shield = Math.max(f.shield, 85);
        f.shieldTimer = 6.0;
        if (this.isCoop()) {
          for (const ally of this.fighters) {
            if (ally !== f && ally.alive && !ally.downed) {
              ally.shield = Math.max(ally.shield, 45);
              ally.shieldTimer = Math.max(ally.shieldTimer, 5.0);
              vfx.addText(ally.x, ally.y - 24, "+45 GIÁP", "#7dd3fc", 14, 0.7);
            }
          }
        }
        f.ultState = { kind: "ice", timer: 0.85, x: f.x, y: f.y };
        vfx.addRing(f.x, f.y, 20, 240, "#38bdf8", 12, 0.85, 0.2);
        for (const t of this._getTargets(f)) {
          if (Math.hypot(t.x - f.x, t.y - f.y) <= 240 + t.radius) {
            t.freezeTimer = 0.45;
          }
        }
      } else if (f.classId === "void") {
        f.invuln = 0.85;
        f.ultState = { kind: "void", timer: 0.16, angle: f.angle, phase: 0 };
      } else if (f.classId === "gunner") {
        f.invuln = 0.55;
        f.ultState = { kind: "gunner", timer: 2.1, shotTick: 0, starTick: 0.22 };
      } else if (f.classId === "wind") {
        f.invuln = 0.6;
        audio.playWind();
        f.ultState = { kind: "wind", timer: 2.2, tick: 0, angle: 0 };
        vfx.addText(f.x, f.y - 34, "🛡️ -90% DAME!", "#34d399", 15, 1.1);
      } else if (f.classId === "morph") {
        f.invuln = 0.7;
        const dmgMul = (f.powerBuffTimer > 0 ? 1.35 : 1) * f.mods.dmgMul;
        const aim = this._softAim(f, 0.6, 650);
        audio.playSlash(3, "fire");
        vfx.addRing(f.x, f.y, 14, 175, "#fb7185", 11, 0.4, 0.28);
        vfx.addSlash(f.x, f.y, aim.angle, 145, Math.PI * 1.9, "#fb7185", "#fff1f2", 26, 0.26);
        for (const t of this._getTargets(f)) {
          const d = Math.hypot(t.x - f.x, t.y - f.y);
          if (d < 180 + t.radius) {
            this._applyHit(f, t, 44 * dmgMul, ((t.x - f.x) / (d || 1)) * 420, ((t.y - f.y) / (d || 1)) * 420, true);
          }
        }
        f.ultState = { kind: "morph", timer: 0.26, angle: aim.angle };
      } else if (f.classId === "holy") {
        f.invuln = 0.85;
        audio.playHeal();
        const dmgMul = (f.powerBuffTimer > 0 ? 1.35 : 1) * f.mods.dmgMul;
        if (this.isHardcore()) {
          // HARDCORE: Thánh Quang KHÔNG hồi sinh mà hồi 65% HP + 60 Giáp & x2 sát thương Thiên Quang!
          for (const al of this.fighters) {
            if (al.alive) {
              const healAmt = Math.round(al.maxHp * 0.65);
              al.hp = Math.min(al.maxHp, al.hp + healAmt);
              al.shield = Math.max(al.shield, 60);
              al.shieldTimer = Math.max(al.shieldTimer, 6.0);
              vfx.addGlow(al.x, al.y, 82, "#fde68a", 0.65);
              vfx.addText(al.x, al.y - 28, `+${healAmt} HP & +60 GIÁP!`, "#fde68a", 16, 0.9);
            }
          }
          for (const e of [...this.enemies]) {
            vfx.addLightning(e.x, Math.max(0, e.y - 320), e.x, e.y, "#fde68a", 0.36, 4, 15);
            vfx.addRing(e.x, e.y, 12, 115, "#f472b6", 8, 0.45);
            e.burnTimer = 2.8;
            e.burnSource = f.idx;
            this._damageEnemy(e, (e.isBoss ? 210 : 85) * dmgMul, f, true);
          }
        } else if (this.mode === "coop") {
          for (const al of this.fighters) {
            if (al.alive && !al.downed) {
              al.hp = Math.min(al.maxHp, al.hp + Math.round(al.maxHp * 0.4));
              vfx.addGlow(al.x, al.y, 70, "#fde68a", 0.55);
            }
          }
          let downed = null;
          let bestD = Infinity;
          for (const al of this.fighters) {
            if (al.downed) {
              const d = Math.hypot(al.x - f.x, al.y - f.y);
              if (d < bestD) {
                bestD = d;
                downed = al;
              }
            }
          }
          if (downed) {
            downed.downed = false;
            downed.reviveProgress = 0;
            downed.hp = Math.round(downed.maxHp * 0.65);
            downed.invuln = 1.2;
            f.stats.revives++;
            audio.playRevive();
            vfx.addRing(downed.x, downed.y, 12, 160, "#fde68a", 9, 0.5);
            vfx.addText(downed.x, downed.y - 32, "THÁNH QUANG HỒI SINH!", "#fde68a", 20, 1.0);
          }
          for (const e of [...this.enemies]) {
            vfx.addLightning(e.x, Math.max(0, e.y - 300), e.x, e.y, "#fde68a", 0.32, 3, 12);
            vfx.addRing(e.x, e.y, 10, 95, "#f472b6", 6, 0.4);
            this._damageEnemy(e, (e.isBoss ? 90 : 40) * dmgMul, f, true);
          }
        } else {
          const targets = this._getTargets(f);
          for (let k = 0; k < 5; k++) {
            const tg = targets.length > 0 ? targets[k % targets.length] : null;
            if (!tg) break;
            vfx.addLightning(tg.x, Math.max(0, tg.y - 280), tg.x, tg.y, "#fde68a", 0.28, 3, 10);
            vfx.addRing(tg.x, tg.y, 10, 82, "#f472b6", 5, 0.35);
            this._applyHit(f, tg, 22 * dmgMul, 0, 0, true);
          }
        }
      }
    }

    _updateUltimate(f, dt) {
      const u = f.ultState;
      const dmgMul = f.powerBuffTimer > 0 ? 1.35 : 1;

      if (u.kind === "fire") {
        u.timer -= dt;
        if (u.timer <= 0) {
          u.timer = 0.11;
          const targets = this._getTargets(f);
          if (u.ticks > 0) {
            u.ticks--;
            const t = targets.length > 0 ? targets[u.ticks % targets.length] : null;
            const tx = t ? t.x : f.x + (Math.random() - 0.5) * 180;
            const ty = t ? t.y : f.y + (Math.random() - 0.5) * 180;
            f.x = Math.max(48, Math.min(ARENA_W - 48, tx + (Math.random() - 0.5) * 30));
            f.y = Math.max(48, Math.min(ARENA_H - 48, ty + (Math.random() - 0.5) * 30));
            this._resolveFighterBounds(f, false);
            const a = Math.random() * Math.PI * 2;
            vfx.addSlash(f.x, f.y, a, 120, 2.7, "#ff5522", "#fff0b3", 22, 0.22);
            vfx.addSlash(f.x, f.y, a + Math.PI * 0.5, 110, 2.5, "#ffaa00", "#ffffff", 14, 0.2);
            audio.playSlash(3, "fire");
            for (const tg of targets) {
              if (Math.hypot(tg.x - f.x, tg.y - f.y) < 125 + tg.radius) {
                this._applyHit(f, tg, 17 * dmgMul * f.mods.dmgMul, 0, 0, false);
                tg.burnTimer = 2.8;
                tg.burnSource = f.idx;
              }
            }
          } else {
            // Nổ cột lửa kết thúc (đã buff mạnh Hỏa Kiếm)
            audio.playExplosion();
            vfx.addRing(f.x, f.y, 12, 235, "#ff5522", 15, 0.5, 0.3);
            vfx.burst(f.x, f.y, 40, "#ffaa00", 120, 480, 4, 8, 0.55);
            vfx.addShake(18);
            for (const tg of targets) {
              const d = Math.hypot(tg.x - f.x, tg.y - f.y);
              if (d < 235 + tg.radius) {
                const nx = (tg.x - f.x) / (d || 1);
                const ny = (tg.y - f.y) / (d || 1);
                this._applyHit(f, tg, 46 * dmgMul * f.mods.dmgMul, nx * 560, ny * 560, true);
              }
            }
            f.ultState = null;
          }
        }
      } else if (u.kind === "lightning") {
        u.timer -= dt;
        if (u.timer <= 0) {
          u.timer = 0.11;
          u.ticks--;
          const targets = this._getTargets(f);
          const pick = targets.length > 0 ? targets[Math.floor(Math.random() * targets.length)] : null;
          const sx = pick ? pick.x + (Math.random() - 0.5) * 36 : f.x + (Math.random() - 0.5) * 300;
          const sy = pick ? pick.y + (Math.random() - 0.5) * 36 : f.y + (Math.random() - 0.5) * 260;
          vfx.addLightning(sx, Math.max(0, sy - 260), sx, sy, "#00f0ff", 0.22, 8, 7);
          vfx.addRing(sx, sy, 8, 92, "#fef08a", 5, 0.26);
          audio.playLightning();
          for (const tg of targets) {
            if (Math.hypot(tg.x - sx, tg.y - sy) < 94 + tg.radius) {
              this._applyHit(f, tg, 16 * dmgMul * f.mods.dmgMul, 0, 0, false);
            }
          }
          if (u.ticks <= 0) f.ultState = null;
        }
      } else if (u.kind === "ice") {
        u.timer -= dt;
        for (const tg of this._getTargets(f)) {
          const dx = u.x - tg.x;
          const dy = u.y - tg.y;
          const d = Math.hypot(dx, dy) || 1;
          if (d < 250) {
            tg.x += (dx / d) * 110 * dt;
            tg.y += (dy / d) * 110 * dt;
          }
        }
        if (u.timer <= 0) {
          audio.playExplosion();
          audio.playIce();
          vfx.addRing(u.x, u.y, 20, 255, "#e0f2fe", 16, 0.55, 0.35);
          vfx.burst(u.x, u.y, 44, "#7dd3fc", 150, 520, 4, 9, 0.6, "diamond");
          vfx.addShake(18);
          for (const tg of this._getTargets(f)) {
            const d = Math.hypot(tg.x - u.x, tg.y - u.y);
            if (d < 250 + tg.radius) {
              const nx = (tg.x - u.x) / (d || 1);
              const ny = (tg.y - u.y) / (d || 1);
              this._applyHit(f, tg, 40 * dmgMul, nx * 420, ny * 420, true);
              tg.freezeTimer = 0.25;
            }
          }
          f.ultState = null;
        }
      } else if (u.kind === "void") {
        // HƯ KHÔNG NGUYỆT TRẢM: Chém đại vòng cung xuyên mọi loại giáp (kể cả Giáp Băng & Khiên Quái) + hút máu!
        u.timer -= dt;
        if (u.timer <= 0) {
          const ultDmgMul = (f.powerBuffTimer > 0 ? 1.35 : 1) * f.mods.dmgMul;
          const arcRange = 265;
          const arcSpan = 2.85;
          if (u.phase === 0) {
            u.phase = 1;
            u.timer = 0.22;
            audio.playVoid();
            audio.playSlash(3, "void");
            vfx.addShake(18);
            vfx.flash("#a855f7", 0.28);
            vfx.addSlash(f.x, f.y, u.angle, arcRange, arcSpan, "#a855f7", "#ffffff", 40, 0.32);
            vfx.addSlash(f.x, f.y, u.angle, arcRange * 0.78, arcSpan * 0.92, "#10b981", "#f3e8ff", 22, 0.28);
            vfx.addRing(f.x, f.y, 24, arcRange, "#c084fc", 8, 0.34, 0.14);
            let totalHealed = 0;
            for (const tg of this._getTargets(f)) {
              const dx = tg.x - f.x;
              const dy = tg.y - f.y;
              const d = Math.hypot(dx, dy);
              if (d > arcRange + tg.radius) continue;
              const diff = Math.abs(this._angleDiff(Math.atan2(dy, dx), u.angle));
              if (diff > arcSpan * 0.56 && d > f.radius + tg.radius + 14) continue;
              const hitDmg = 68 * ultDmgMul;
              this._applyHit(f, tg, hitDmg, (dx / (d || 1)) * 420, (dy / (d || 1)) * 420, true, false, true);
              totalHealed += Math.round(hitDmg * 0.1);
            }
            if (totalHealed > 0) {
              const capped = Math.min(Math.round(f.maxHp * 0.2), totalHealed);
              f.hp = Math.min(f.maxHp, f.hp + capped);
              vfx.addText(f.x, f.y - 30, `+${capped} HP!`, "#10b981", 18, 0.8);
            }
          } else {
            // Dư chấn vòng cung lần 2 (xuyên giáp)
            audio.playExplosion();
            vfx.addSlash(f.x, f.y, u.angle, arcRange * 1.04, arcSpan, "#e879f9", "#ffffff", 28, 0.26);
            for (const tg of this._getTargets(f)) {
              const dx = tg.x - f.x;
              const dy = tg.y - f.y;
              const d = Math.hypot(dx, dy);
              if (d > arcRange + 15 + tg.radius) continue;
              const diff = Math.abs(this._angleDiff(Math.atan2(dy, dx), u.angle));
              if (diff > arcSpan * 0.56 && d > f.radius + tg.radius + 14) continue;
              this._applyHit(f, tg, 26 * ultDmgMul, (dx / (d || 1)) * 260, (dy / (d || 1)) * 260, true, false, true);
            }
            f.ultState = null;
          }
        }
      } else if (u.kind === "gunner") {
        u.timer -= dt;
        u.shotTick -= dt;
        u.starTick -= dt;
        const ultDmgMul = (f.powerBuffTimer > 0 ? 1.35 : 1) * f.mods.dmgMul;
        if (u.shotTick <= 0) {
          u.shotTick = 0.095;
          const aim = this._softAim(f, Math.PI, 800);
          audio.playShot();
          this.projectiles.push({
            kind: "bullet",
            ownerType: "player",
            ownerIdx: f.idx,
            pierce: false,
            x: f.x + Math.cos(aim.angle) * 24,
            y: f.y + Math.sin(aim.angle) * 24,
            vx: Math.cos(aim.angle) * 980,
            vy: Math.sin(aim.angle) * 980,
            radius: 7.5,
            life: 0.92,
            dmg: 13 * ultDmgMul,
            color: "#facc15",
            trail: []
          });
        }
        if (u.starTick <= 0) {
          u.starTick = 0.48;
          const targets = this._getTargets(f);
          const pick = targets.length > 0 ? targets[Math.floor(Math.random() * targets.length)] : null;
          const sx = pick ? pick.x : f.x + (Math.random() - 0.5) * 320;
          const sy = pick ? pick.y : f.y + (Math.random() - 0.5) * 240;
          audio.playExplosion();
          vfx.addRing(sx, sy, 10, 96, "#22d3ee", 7, 0.36, 0.24);
          vfx.addStarFlare(sx, sy, 42, "#fef08a", 0.12);
          vfx.burst(sx, sy, 18, "#facc15", 90, 320, 3, 6, 0.38);
          for (const tg of targets) {
            if (Math.hypot(tg.x - sx, tg.y - sy) < 96 + tg.radius) {
              this._applyHit(f, tg, 28 * ultDmgMul, 0, 0, true);
            }
          }
        }
        if (u.timer <= 0) f.ultState = null;
      } else if (u.kind === "wind") {
        u.timer -= dt;
        u.angle += 3.8 * dt;
        u.tick -= dt;
        const ultDmgMul = (f.powerBuffTimer > 0 ? 1.35 : 1) * f.mods.dmgMul;
        if (u.tick <= 0) {
          u.tick = 0.2;
          const targets = this._getTargets(f);
          for (let k = 0; k < 3; k++) {
            const a = u.angle + (Math.PI * 2 * k) / 3;
            const tx = f.x + Math.cos(a) * 140;
            const ty = f.y + Math.sin(a) * 140;
            vfx.addRing(tx, ty, 14, 72, "#34d399", 4, 0.22);
            for (const tg of targets) {
              const d = Math.hypot(tg.x - tx, tg.y - ty);
              if (d < 95 + tg.radius) {
                const pullX = ((tx - tg.x) / (d || 1)) * 180;
                const pullY = ((ty - tg.y) / (d || 1)) * 180;
                this._applyHit(f, tg, 21 * ultDmgMul, pullX, pullY, false);
              }
            }
          }
        }
        if (u.timer <= 0) {
          audio.playExplosion();
          vfx.addRing(f.x, f.y, 12, 200, "#34d399", 10, 0.45, 0.25);
          for (const tg of this._getTargets(f)) {
            const d = Math.hypot(tg.x - f.x, tg.y - f.y);
            if (d < 200 + tg.radius) {
              const nx = (tg.x - f.x) / (d || 1);
              const ny = (tg.y - f.y) / (d || 1);
              this._applyHit(f, tg, 52 * ultDmgMul, nx * 480, ny * 480, true);
            }
          }
          f.ultState = null;
        }
      } else if (u.kind === "morph") {
        u.timer -= dt;
        if (u.timer <= 0) {
          const ultDmgMul = (f.powerBuffTimer > 0 ? 1.35 : 1) * f.mods.dmgMul;
          // Giật lùi & bắn 5 tia năng lượng hình quạt
          f.vx -= Math.cos(u.angle) * 380;
          f.vy -= Math.sin(u.angle) * 380;
          audio.playLightning();
          vfx.addRing(f.x, f.y, 10, 110, "#2dd4bf", 8, 0.35);
          for (let k = -2; k <= 2; k++) {
            const a = u.angle + k * 0.22;
            this.projectiles.push({
              kind: "morphBolt",
              ownerType: "player",
              ownerIdx: f.idx,
              pierce: true,
              x: f.x + Math.cos(a) * 26,
              y: f.y + Math.sin(a) * 26,
              vx: Math.cos(a) * 780,
              vy: Math.sin(a) * 780,
              radius: 13,
              life: 0.78,
              dmg: 30 * ultDmgMul,
              color: "#2dd4bf",
              hitIds: new Set(),
              trail: []
            });
          }
          f.ultState = null;
        }
      }
    }

    _chainLightning(owner, firstTarget, dmg, jumps) {
      let curr = firstTarget;
      const hit = new Set([firstTarget]);
      const targets = this._getTargets(owner);
      for (let k = 0; k < jumps; k++) {
        let next = null;
        let best = 255;
        for (const t of targets) {
          if (hit.has(t)) continue;
          const d = Math.hypot(t.x - curr.x, t.y - curr.y);
          if (d < best) {
            best = d;
            next = t;
          }
        }
        if (!next) break;
        hit.add(next);
        vfx.addLightning(curr.x, curr.y, next.x, next.y, "#00f0ff", 0.2, 6, 4);
        this._applyHit(owner, next, dmg, 0, 0, false, true);
        curr = next;
      }
    }

    _getTargets(f) {
      if (this.mode === "pvp") {
        return this.fighters.filter((o) => o !== f && o.alive && !o.downed);
      }
      return this.enemies;
    }

    _applyHit(attacker, target, dmg, kbX, kbY, heavy = false, isSecondary = false, pierceArmor = false) {
      let isCrit = false;
      let finalDmg = dmg;
      // Nâng cấp Tử Thần Đoạt Mệnh (+35%/cấp lên mục tiêu <40% HP)
      if (attacker && attacker.mods && attacker.mods.execLv > 0 && target.maxHp && target.hp / target.maxHp < 0.4) {
        finalDmg *= 1 + 0.35 * attacker.mods.execLv;
      }
      if (attacker && attacker.mods && attacker.mods.critChance > 0 && Math.random() < attacker.mods.critChance) {
        finalDmg *= 2;
        isCrit = true;
      }
      if (this.mode === "pvp") {
        this._damageFighter(target, finalDmg, kbX, kbY, attacker, heavy || isCrit, attacker.classId, isCrit, pierceArmor);
      } else {
        target.vx += kbX * (target.isBoss ? 0.14 : 0.6);
        target.vy += kbY * (target.isBoss ? 0.14 : 0.6);
        this._damageEnemy(target, finalDmg, attacker, heavy || isCrit, isCrit, pierceArmor);
      }
      if (attacker && attacker.mods && attacker.mods.leech > 0 && attacker.alive && !attacker.downed) {
        const heal = Math.round(finalDmg * attacker.mods.leech);
        if (heal > 0) attacker.hp = Math.min(attacker.maxHp, attacker.hp + heal);
      }
      // Nâng cấp Lôi Ấn Cộng Hưởng (30% giật sét lan sang 2 kẻ địch gần)
      if (!isSecondary && attacker && attacker.mods && attacker.mods.chainLv > 0 && Math.random() < 0.3) {
        this._chainLightning(attacker, target, (13 + 7 * attacker.mods.chainLv) * attacker.mods.dmgMul, 2);
      }
    }

    _damageFighter(target, dmg, kbX, kbY, attacker, heavy = false, tag = "", isCrit = false, pierceArmor = false) {
      if (!target.alive || target.downed) return;
      if (target.invuln > 0 && tag !== "slam") return;
      if (tag === "enemy_cont") {
        target.invuln = Math.max(target.invuln, 0.32);
      }

      // Chế độ đối đầu PvP: giảm 32% sát thương để giao tranh cân não và lâu hơn
      if (this.mode === "pvp") {
        dmg *= 0.68;
      }

      // Phong Thần khi kích hoạt Tuyệt Kỹ: giảm 90% sát thương nhận vào & kháng đẩy lùi
      if (target.ultState && target.ultState.kind === "wind") {
        dmg *= 0.1;
        kbX *= 0.2;
        kbY *= 0.2;
      }

      // Nội tại Tank của Băng Vệ: bị Xuyên Giáp (pierceArmor) bỏ qua hoàn toàn!
      if (target.classId === "ice" && !pierceArmor) {
        dmg *= 0.8;
        kbX *= 0.55;
        kbY *= 0.55;
      }
      // Nâng cấp Giáp Gai Phản Chấn
      if (target.mods && target.mods.thornsLv > 0) {
        if (!pierceArmor) dmg *= Math.max(0.68, 1 - 0.1 * target.mods.thornsLv);
        if (!target.thornsCd || target.thornsCd <= 0) {
          target.thornsCd = 0.4;
          const thDmg = (22 + 12 * target.mods.thornsLv) * target.mods.dmgMul;
          vfx.addRing(target.x, target.y, 12, 118, "#fb7185", 6, 0.28);
          for (const tg of this._getTargets(target)) {
            const d = Math.hypot(tg.x - target.x, tg.y - target.y);
            if (d < 118 + tg.radius) {
              this._applyHit(target, tg, thDmg, ((tg.x - target.x) / (d || 1)) * 260, ((tg.y - target.y) / (d || 1)) * 260, false, true);
            }
          }
        }
      }

      let left = Math.round(dmg);
      // Xuyên mọi loại giáp (kể cả Giáp Băng!) đi thẳng vào máu
      if (target.shield > 0 && !pierceArmor) {
        const absorb = Math.min(target.shield, left);
        target.shield -= absorb;
        left -= absorb;
      }
      target.hp = Math.max(0, target.hp - left);
      target.vx += kbX;
      target.vy += kbY;
      target.fury = Math.min(target.maxFury, target.fury + 5 * target.mods.furyMul);

      if (attacker) {
        target.lastAttackerIdx = attacker.idx;
        attacker.stats.damage += Math.round(dmg);
      }

      audio.playHit(heavy);
      if (heavy || isCrit || pierceArmor) {
        vfx.addStarFlare(target.x, target.y, pierceArmor ? 36 : isCrit ? 34 : 26, pierceArmor ? "#e879f9" : isCrit ? "#fb923c" : "#fef08a", 0.09);
      }
      vfx.burst(target.x, target.y, heavy ? 12 : 6, pierceArmor ? "#e879f9" : heavy ? "#fef08a" : "#ff6b6b", 80, 260, 2, 5, 0.28, "spark");
      vfx.addText(
        target.x,
        target.y - 22,
        pierceArmor ? `-${Math.round(dmg)} XUYÊN GIÁP!` : isCrit ? `-${Math.round(dmg)}!` : `-${Math.round(dmg)}`,
        pierceArmor ? "#e879f9" : isCrit ? "#fb923c" : heavy ? "#fde047" : "#ffffff",
        pierceArmor ? 22 : isCrit ? 24 : heavy ? 22 : 16,
        0.72
      );
      if (heavy) {
        vfx.triggerHitStop(0.036);
        vfx.addShake(8);
      }

      if (target.hp <= 0) {
        // Nâng cấp Khiên Sinh Tử: cứu mạng 1 lần mỗi Wave trước đòn chí tử!
        if (this.isCoop() && target.guardianReady) {
          target.guardianReady = false;
          target.hp = Math.max(15, Math.round(target.maxHp * 0.25));
          target.shield = Math.max(target.shield, 75);
          target.shieldTimer = 5.5;
          target.invuln = 1.05;
          audio.playRevive();
          vfx.addRing(target.x, target.y, 12, 165, "#fde047", 9, 0.45, 0.25);
          vfx.addText(target.x, target.y - 32, "👼 KHIÊN SINH TỬ!", "#fde047", 20, 1.0);
          return;
        }
        this._killFighter(target, attacker);
      }
    }

    _killFighter(target, attacker) {
      if (this.mode === "coop") {
        // Co-op thường: gục chờ đồng đội cứu
        target.downed = true;
        target.reviveProgress = 0;
        vfx.addRing(target.x, target.y, 12, 85, "#10b981", 4, 0.45);
        vfx.addText(target.x, target.y - 30, "CẦN CỨU HỘ!", "#34d399", 20, 1.1);
        audio.playKO();
      } else {
        // PvP & HARDCORE: chết thật (Hardcore không bao giờ được hồi sinh!)
        target.alive = false;
        target.downed = false;
        if (attacker && attacker !== target) {
          attacker.stats.kos++;
        }
        vfx.burst(target.x, target.y, 38, target.cls.color, 100, 440, 3, 8, 0.65);
        vfx.addRing(target.x, target.y, 10, 138, target.cls.color, 9, 0.45);
        vfx.addText(target.x, target.y - 28, this.isHardcore() ? "☠ TỬ TRẬN!" : "K.O.!", "#ff3b5c", 28, 1.1);
        vfx.addShake(15);
        audio.playKO();
      }
    }

    _damageEnemy(e, dmg, attacker, heavy = false, isCrit = false, pierceArmor = false) {
      if (!this.enemies.includes(e)) return;
      let mult = 1;
      let blocked = false;
      // Khiên Vệ Giáp Sắt bị Xuyên Giáp (pierceArmor) bỏ qua hoàn toàn!
      if (e.type === "shielder" && attacker && !pierceArmor) {
        const angToAtt = Math.atan2(attacker.y - e.y, attacker.x - e.x);
        if (Math.abs(this._angleDiff(e.angle, angToAtt)) < 1.0) {
          mult = 0.3;
          blocked = true;
        }
      }
      let val = Math.max(1, Math.round(dmg * mult));
      if (e.shield && e.shield > 0 && !pierceArmor) {
        const abs = Math.min(e.shield, val);
        e.shield -= abs;
        val -= abs;
      }
      e.hp -= val;
      e.hitFlash = 0.12;
      if (attacker) attacker.stats.damage += val;
      audio.playHit(heavy);
      if (heavy || isCrit || pierceArmor) {
        vfx.addStarFlare(e.x, e.y, pierceArmor ? 34 : isCrit ? 32 : 24, pierceArmor ? "#e879f9" : isCrit ? "#fb923c" : "#fef08a", 0.09);
      }
      vfx.burst(e.x, e.y, heavy ? 10 : 5, pierceArmor ? "#e879f9" : blocked ? "#7dd3fc" : e.color2, 70, 230, 2, 5, 0.25, "spark");
      vfx.addText(
        e.x,
        e.y - e.radius - 8,
        pierceArmor ? `${val} XUYÊN GIÁP!` : blocked ? `${val} (CHẮN)` : isCrit ? `${val}!` : `${val}`,
        pierceArmor ? "#e879f9" : blocked ? "#7dd3fc" : isCrit ? "#fb923c" : heavy ? "#fde047" : "#ffffff",
        pierceArmor ? 22 : isCrit ? 23 : heavy ? 20 : 15,
        0.65
      );
      if (heavy) {
        vfx.triggerHitStop(0.03);
        vfx.addShake(6);
      }

      if (e.hp <= 0) {
        const idx = this.enemies.indexOf(e);
        if (idx >= 0) this.enemies.splice(idx, 1);

        // Chuỗi Combo Liên Trảm!
        this.comboCount++;
        this.comboTimer = 4.8;
        const comboFuryMul = 1 + Math.min(0.4, this.comboCount * 0.01);

        if (attacker) {
          attacker.stats.kos++;
          attacker.fury = Math.min(
            attacker.maxFury,
            attacker.fury + (e.isBoss ? 42 : 10) * attacker.mods.furyMul * comboFuryMul
          );
        }

        // Thưởng ngọc mỗi mốc 20 Combo
        if (this.comboCount > 0 && this.comboCount % 20 === 0) {
          const kinds = ["fury", "power", "heal"];
          this.cores.push(window.TBA.createCore(e.x, e.y, kinds[(this.comboCount / 20) % 3]));
          vfx.addText(e.x, e.y - 34, `🔥 COMBO x${this.comboCount}!`, "#fde047", 19, 0.9);
        }

        // Hạ Vu Sư Hồi Phục: thưởng màn sương hồi +12 HP cho người chơi đứng gần!
        if (e.type === "healer") {
          vfx.addRing(e.x, e.y, 10, 140, "#10b981", 6, 0.4, 0.2);
          for (const f of this.fighters) {
            if (f.alive && !f.downed && Math.hypot(f.x - e.x, f.y - e.y) < 155) {
              f.hp = Math.min(f.maxHp, f.hp + 12);
              vfx.addText(f.x, f.y - 24, "+12 HP", "#10b981", 15, 0.6);
            }
          }
        }

        // Splitter chết tách 2 Cyber-Drone nhỏ
        if (e.type === "splitter") {
          const sc = this.lastWaveScale;
          for (const off of [-24, 24]) {
            const mini = window.TBA.createEnemy("drone", Math.max(50, Math.min(ARENA_W - 50, e.x + off)), e.y, sc.hp * 0.55, sc.dmg, sc.spd, sc.tier);
            mini.radius = 12;
            this.enemies.push(mini);
          }
        }

        // Hạ Đại Boss rớt ngay LÕI ĐẠI TRÙM (Boss Core)!
        if (e.isBoss) {
          this.cores.push(window.TBA.createCore(e.x, e.y, "boss"));
        }

        vfx.burst(e.x, e.y, e.isBoss ? 60 : 20, e.color, 100, 420, 3, 8, 0.6);
        vfx.addRing(e.x, e.y, 10, e.isBoss ? 220 : 85, e.color2, e.isBoss ? 12 : 6, 0.42);
        if (e.isBoss) {
          audio.playExplosion();
          vfx.addShake(20);
        } else {
          audio.playHit(true);
        }
      }
    }

    /* ==================== CO-OP: REVIVE & ENEMIES ==================== */
    _updateRevives(dt) {
      for (const f of this.fighters) {
        if (!f.downed) continue;
        let someoneNear = false;
        for (const ally of this.fighters) {
          if (ally === f || !ally.alive || ally.downed) continue;
          if (Math.hypot(ally.x - f.x, ally.y - f.y) < 76) {
            someoneNear = true;
            f.reviveProgress += dt / 1.9;
            if (f.reviveProgress >= 1) {
              f.downed = false;
              f.reviveProgress = 0;
              f.hp = Math.round(f.maxHp * 0.5);
              f.invuln = 1.1;
              ally.stats.revives++;
              audio.playRevive();
              vfx.addRing(f.x, f.y, 12, 160, "#10b981", 8, 0.45, 0.25);
              vfx.addText(f.x, f.y - 30, "HỒI SINH!", "#34d399", 22, 0.9);
              for (const e of this.enemies) {
                const dx = e.x - f.x;
                const dy = e.y - f.y;
                const d = Math.hypot(dx, dy) || 1;
                if (d < 165) {
                  e.vx += (dx / d) * 380;
                  e.vy += (dy / d) * 380;
                }
              }
            }
          }
        }
        if (!someoneNear) {
          f.reviveProgress = Math.max(0, f.reviveProgress - dt * 0.35);
        }
      }
    }

    _updateEnemies(dt) {
      const alivePlayers = this.fighters.filter((f) => f.alive && !f.downed);
      if (alivePlayers.length === 0) return;

      for (const e of [...this.enemies]) {
        e.hitFlash = Math.max(0, e.hitFlash - dt);
        e.slowTimer = Math.max(0, e.slowTimer - dt);
        e.freezeTimer = Math.max(0, e.freezeTimer - dt);
        e.stunTimer = Math.max(0, e.stunTimer - dt);
        if (e.burnTimer > 0) {
          e.burnTimer -= dt;
          e.burnTick -= dt;
          if (e.burnTick <= 0) {
            e.burnTick = 0.4;
            this._damageEnemy(e, 9, e.burnSource >= 0 ? this.fighters[e.burnSource] : null, false);
            if (!this.enemies.includes(e)) continue;
          }
        }

        e.healTarget = null;
        e.stealthAlpha = 1;

        if (e.stunTimer > 0) {
          e.vx *= Math.pow(0.08, dt);
          e.vy *= Math.pow(0.08, dt);
          continue;
        }

        // Tìm mục tiêu (Ám Ảnh Sát Thủ ưu tiên săn người chơi thấp máu nhất!)
        let target = alivePlayers[0];
        let bestD = Infinity;
        for (const p of alivePlayers) {
          if (p.invisible > 0) continue;
          const score = e.type === "assassin" ? p.hp * 2.2 + Math.hypot(p.x - e.x, p.y - e.y) * 0.35 : Math.hypot(p.x - e.x, p.y - e.y);
          if (score < bestD) {
            bestD = score;
            target = p;
          }
        }

        const dx = target.x - e.x;
        const dy = target.y - e.y;
        const dist = Math.hypot(dx, dy) || 1;
        const nx = dx / dist;
        const ny = dy / dist;
        e.angle = Math.atan2(dy, dx);
        const speedMul = e.freezeTimer > 0 ? 0.3 : e.slowTimer > 0 ? 0.55 : 1;

        const dm = e.dmgMul || 1;
        if (e.type === "drone" || e.type === "berserker" || e.type === "shielder" || e.type === "splitter") {
          e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 6.5);
          e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 6.5);
          e.attackTimer -= dt;
          if (dist < e.radius + target.radius + 15 && e.attackTimer <= 0) {
            e.attackTimer = e.type === "berserker" ? 0.78 : e.type === "shielder" ? 1.1 : 0.98;
            const base = e.type === "berserker" ? 19 : e.type === "shielder" ? 16 : 12;
            this._damageFighter(target, base * dm, nx * 250, ny * 250, null, false, "enemy");
          }
        } else if (e.type === "bomber") {
          e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 7.5);
          e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 7.5);
          if (dist < 52) {
            audio.playExplosion();
            vfx.addRing(e.x, e.y, 10, 112, "#fb923c", 8, 0.36, 0.25);
            vfx.burst(e.x, e.y, 20, "#fde047", 90, 320, 3, 6, 0.4);
            for (const p of alivePlayers) {
              const pd = Math.hypot(p.x - e.x, p.y - e.y);
              if (pd < 112 + p.radius) {
                this._damageFighter(p, 25 * dm, ((p.x - e.x) / (pd || 1)) * 390, ((p.y - e.y) / (pd || 1)) * 390, null, true, "enemy");
              }
            }
            const idx = this.enemies.indexOf(e);
            if (idx >= 0) this.enemies.splice(idx, 1);
            continue;
          }
        } else if (e.type === "sniper") {
          if (dist < 285) {
            e.vx += (-nx * e.speed - e.vx) * Math.min(1, dt * 5);
            e.vy += (-ny * e.speed - e.vy) * Math.min(1, dt * 5);
          } else {
            e.vx *= 0.88;
            e.vy *= 0.88;
          }
          e.attackTimer -= dt;
          if (e.attackTimer <= 0) {
            e.attackTimer = 2.15;
            this.projectiles.push({
              kind: "enemyBolt",
              ownerType: "enemy",
              x: e.x + nx * 22,
              y: e.y + ny * 22,
              vx: nx * 580,
              vy: ny * 580,
              radius: 8.5,
              life: 2.2,
              dmg: 17 * dm,
              color: "#ff3b5c",
              trail: []
            });
          }
        } else if (e.type === "assassin") {
          // ÁM ẢNH SÁT THỦ: Tàng hình mờ khi lượn xa + Blink ra sau lưng người chơi yếu máu!
          e.stealthAlpha = dist > 130 ? 0.28 : 0.85;
          e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 7);
          e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 7);
          e.auxTimer -= dt;
          e.attackTimer -= dt;
          if (e.auxTimer <= 0 && dist > 120 && dist < 460) {
            e.auxTimer = 3.1;
            const behindA = target.angle + Math.PI;
            e.x = Math.max(48, Math.min(ARENA_W - 48, target.x + Math.cos(behindA) * 44));
            e.y = Math.max(48, Math.min(ARENA_H - 48, target.y + Math.sin(behindA) * 44));
            audio.playDash();
            vfx.addSlash(e.x, e.y, target.angle, 56, 2.2, "#c084fc", "#22d3ee", 14, 0.18);
            this._damageFighter(target, 15 * dm, Math.cos(target.angle) * 200, Math.sin(target.angle) * 200, null, false, "enemy");
            target.slowTimer = Math.max(target.slowTimer, 1.15);
          } else if (dist < e.radius + target.radius + 14 && e.attackTimer <= 0) {
            e.attackTimer = 0.82;
            this._damageFighter(target, 13 * dm, nx * 180, ny * 180, null, false, "enemy");
          }
        } else if (e.type === "suppressor") {
          // TỪ TRƯỜNG KHỐNG CHẾ: Thả vòng xung EMP khóa Lướt/Skill & hút Nộ người chơi!
          if (dist > 185) {
            e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 5);
            e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 5);
          } else {
            e.vx *= 0.88;
            e.vy *= 0.88;
          }
          e.attackTimer -= dt;
          if (e.attackTimer <= 0 && dist < 340) {
            e.attackTimer = 3.2;
            this.hazards.push({
              kind: "empPulse",
              ownerType: "enemy",
              x: target.x,
              y: target.y,
              radius: 138,
              timer: 0.85,
              maxTimer: 0.85,
              dmg: 14 * dm,
              color: "#eab308"
            });
          }
        } else if (e.type === "healer") {
          // VU SƯ HỒI PHỤC: Giữ khoảng cách an toàn & nối tia hồi máu + giáp cho Boss/Quái bị thương!
          let allyToHeal = null;
          let lowestRatio = 1.01;
          for (const other of this.enemies) {
            if (other === e || other.type === "portal") continue;
            const d = Math.hypot(other.x - e.x, other.y - e.y);
            if (d < 420) {
              const r = other.hp / other.maxHp - (other.isBoss ? 0.15 : 0);
              if (r < lowestRatio) {
                lowestRatio = r;
                allyToHeal = other;
              }
            }
          }
          if (allyToHeal) {
            e.healTarget = allyToHeal;
            const hdx = allyToHeal.x - e.x;
            const hdy = allyToHeal.y - e.y;
            const hd = Math.hypot(hdx, hdy) || 1;
            if (hd > 180) {
              e.vx += ((hdx / hd) * e.speed - e.vx) * Math.min(1, dt * 4.5);
              e.vy += ((hdy / hd) * e.speed - e.vy) * Math.min(1, dt * 4.5);
            } else if (dist < 220) {
              e.vx += (-nx * e.speed - e.vx) * Math.min(1, dt * 5);
              e.vy += (-ny * e.speed - e.vy) * Math.min(1, dt * 5);
            } else {
              e.vx *= 0.9;
              e.vy *= 0.9;
            }
            e.attackTimer -= dt;
            if (e.attackTimer <= 0) {
              e.attackTimer = 0.85;
              const healVal = Math.round((allyToHeal.isBoss ? 26 : 18) * (this.lastWaveScale.hp || 1) * 0.45);
              allyToHeal.hp = Math.min(allyToHeal.maxHp, allyToHeal.hp + healVal);
              allyToHeal.shield = Math.min(60, (allyToHeal.shield || 0) + 12);
              vfx.addText(allyToHeal.x, allyToHeal.y - allyToHeal.radius - 10, `+${healVal}`, "#10b981", 14, 0.5);
            }
          } else {
            e.vx += (-nx * e.speed * 0.7 - e.vx) * Math.min(1, dt * 4);
            e.vy += (-ny * e.speed * 0.7 - e.vy) * Math.min(1, dt * 4);
          }
        } else if (e.type === "trapper") {
          // NHỆN LƯỚI ĐIỆN: Rải bẫy lưới làm chậm 60% & giật máu
          if (dist < 230) {
            e.vx += (-nx * e.speed * 0.8 - e.vx) * Math.min(1, dt * 5);
            e.vy += (-ny * e.speed * 0.8 - e.vy) * Math.min(1, dt * 5);
          } else {
            e.vx += (nx * e.speed * 0.7 - e.vx) * Math.min(1, dt * 4);
            e.vy += (ny * e.speed * 0.7 - e.vy) * Math.min(1, dt * 4);
          }
          e.attackTimer -= dt;
          if (e.attackTimer <= 0) {
            e.attackTimer = 2.9;
            this.hazards.push({
              kind: "webTrap",
              ownerType: "enemy",
              x: Math.max(75, Math.min(ARENA_W - 75, target.x + target.vx * 0.2)),
              y: Math.max(75, Math.min(ARENA_H - 75, target.y + target.vy * 0.2)),
              radius: 74,
              timer: 5.0,
              tick: 0,
              dmg: 6 * dm,
              color: "#14b8a6"
            });
          }
        } else if (e.type === "portal") {
          e.attackTimer -= dt;
          if (e.attackTimer <= 0 && this.enemies.filter((x) => !x.isBoss).length < 14) {
            e.attackTimer = 4.1;
            const sc = this.lastWaveScale;
            const pool = ["drone", "bomber", "assassin", "trapper"];
            const pickT = pool[Math.floor(Math.random() * pool.length)];
            this.enemies.push(window.TBA.createEnemy(pickT, e.x, e.y + 38, sc.hp, sc.dmg, sc.spd, sc.tier));
            vfx.addRing(e.x, e.y, 16, 65, "#a855f7", 4, 0.35);
          }
        } else if (e.type === "titan") {
          e.attackTimer -= dt;
          if (e.state === "charge") {
            e.stateTimer -= dt;
            e.vx = e.chargeDx * 570;
            e.vy = e.chargeDy * 570;
            if (Math.random() < 0.4) vfx.addAfterimage(e.x, e.y, e.radius, e.angle, "#f97316", 0.2);
            for (const p of alivePlayers) {
              if (Math.hypot(p.x - e.x, p.y - e.y) < e.radius + p.radius + 6) {
                this._damageFighter(p, 25 * dm, e.chargeDx * 440, e.chargeDy * 440, null, true, "enemy_cont");
              }
            }
            if (e.stateTimer <= 0) e.state = "chase";
          } else {
            e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 4);
            e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 4);
            if (e.attackTimer <= 0) {
              if (Math.random() < 0.58) {
                e.state = "charge";
                e.stateTimer = 0.62;
                e.chargeDx = nx;
                e.chargeDy = ny;
                e.attackTimer = e.hp < e.maxHp * 0.5 ? 2.2 : 2.8;
                vfx.addText(e.x, e.y - 54, "HÚC XUNG KÍCH!", "#fde047", 18, 0.7);
              } else {
                e.attackTimer = 2.4;
                audio.playExplosion();
                vfx.addRing(e.x, e.y, 24, 225, "#f97316", 11, 0.5, 0.18);
                for (const p of alivePlayers) {
                  const pd = Math.hypot(p.x - e.x, p.y - e.y);
                  if (pd < 225 + p.radius) {
                    this._damageFighter(p, 22 * dm, ((p.x - e.x) / (pd || 1)) * 430, ((p.y - e.y) / (pd || 1)) * 430, null, true, "enemy");
                  }
                }
              }
            }
          }
        } else if (e.type === "valkyrie") {
          // BOSS MỚI 1: LÔI VŨ NỮ VƯƠNG — Lao chớp điện theo vạch cảnh báo + Tán vũ phi tiêu sét
          e.attackTimer -= dt;
          if (e.state === "dash") {
            e.stateTimer -= dt;
            e.vx = e.chargeDx * 780;
            e.vy = e.chargeDy * 780;
            vfx.addAfterimage(e.x, e.y, e.radius * 0.9, e.angle, "#00f0ff", 0.18);
            for (const p of alivePlayers) {
              if (Math.hypot(p.x - e.x, p.y - e.y) < e.radius + p.radius + 10) {
                this._damageFighter(p, 24 * dm, e.chargeDx * 360, e.chargeDy * 360, null, true, "enemy_cont");
              }
            }
            if (e.stateTimer <= 0) e.state = "chase";
          } else {
            e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 5.5);
            e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 5.5);
            if (e.attackTimer <= 0) {
              if (Math.random() < 0.55) {
                e.attackTimer = 2.3;
                const dashA = Math.atan2(dy, dx);
                this.hazards.push({
                  kind: "valkyrieLine",
                  ownerType: "enemy",
                  bossRef: e,
                  x: e.x,
                  y: e.y,
                  angle: dashA,
                  length: 520,
                  width: 48,
                  timer: 0.62,
                  color: "#00f0ff"
                });
                audio.playLightning();
              } else {
                e.attackTimer = 2.4;
                audio.playLightning();
                for (let k = 0; k < 10; k++) {
                  const a = (Math.PI * 2 * k) / 10 + this.elapsed * 0.7;
                  this.projectiles.push({
                    kind: "enemyBolt",
                    ownerType: "enemy",
                    x: e.x + Math.cos(a) * 38,
                    y: e.y + Math.sin(a) * 38,
                    vx: Math.cos(a) * 420,
                    vy: Math.sin(a) * 420,
                    radius: 8,
                    life: 2.6,
                    dmg: 15 * dm,
                    color: "#00f0ff",
                    trail: []
                  });
                }
              }
            }
          }
        } else if (e.type === "cryolord") {
          // BOSS MỚI 2: BĂNG HÀ ĐẾ VƯƠNG — Triệu hồi Cột Tinh Thể Băng nổ 8 mảnh + Bão Tuyết Hàn Băng
          e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 3.8);
          e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 3.8);
          e.attackTimer -= dt;
          if (e.attackTimer <= 0) {
            if (Math.random() < 0.58) {
              e.attackTimer = 2.5;
              audio.playIce();
              for (let k = 0; k < Math.min(3, alivePlayers.length + 1); k++) {
                const p = alivePlayers[k % alivePlayers.length];
                this.hazards.push({
                  kind: "icePillar",
                  ownerType: "enemy",
                  x: Math.max(90, Math.min(ARENA_W - 90, p.x + (Math.random() - 0.5) * 90)),
                  y: Math.max(90, Math.min(ARENA_H - 90, p.y + (Math.random() - 0.5) * 90)),
                  radius: 84,
                  timer: 0.95,
                  maxTimer: 0.95,
                  dmg: 22 * dm,
                  boltDmg: 14 * dm,
                  color: "#38bdf8"
                });
              }
            } else {
              e.attackTimer = 2.6;
              audio.playIce();
              vfx.addRing(e.x, e.y, 20, 235, "#7dd3fc", 12, 0.48, 0.2);
              for (const p of alivePlayers) {
                const pd = Math.hypot(p.x - e.x, p.y - e.y);
                if (pd < 235 + p.radius) {
                  this._damageFighter(p, 19 * dm, ((p.x - e.x) / (pd || 1)) * 320, ((p.y - e.y) / (pd || 1)) * 320, null, true, "enemy");
                  p.freezeTimer = Math.max(p.freezeTimer, 0.5);
                }
              }
            }
          }
        } else if (e.type === "necro") {
          // BOSS MỚI 3: LÃNH CHÚA HẮC ÁM — Dịch chuyển mở Xoáy Hư Không hút người chơi + Triệu hồi hộ vệ
          e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 4);
          e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 4);
          e.attackTimer -= dt;
          if (e.attackTimer <= 0) {
            const roll = Math.random();
            if (roll < 0.48) {
              e.attackTimer = 2.7;
              audio.playVoid();
              this.hazards.push({
                kind: "darkVortex",
                ownerType: "enemy",
                x: Math.max(120, Math.min(ARENA_W - 120, target.x + (Math.random() - 0.5) * 90)),
                y: Math.max(120, Math.min(ARENA_H - 120, target.y + (Math.random() - 0.5) * 90)),
                radius: 155,
                timer: 1.15,
                maxTimer: 1.15,
                dmg: 24 * dm,
                color: "#a855f7"
              });
            } else {
              e.attackTimer = 2.9;
              // Dịch chuyển sang vị trí mới + triệu hồi 1 hộ vệ & bắn 5 đạn tà ảnh
              e.x = 180 + Math.random() * (ARENA_W - 360);
              e.y = 110 + Math.random() * 240;
              vfx.addRing(e.x, e.y, 12, 110, "#9333ea", 7, 0.36);
              if (this.enemies.filter((x) => !x.isBoss).length < 12) {
                const sc = this.lastWaveScale;
                const subT = Math.random() < 0.45 ? "healer" : "assassin";
                this.enemies.push(window.TBA.createEnemy(subT, e.x + 48, e.y + 30, sc.hp * 0.85, sc.dmg, sc.spd, sc.tier));
              }
              const aimA = Math.atan2(target.y - e.y, target.x - e.x);
              for (let k = -2; k <= 2; k++) {
                const a = aimA + k * 0.22;
                this.projectiles.push({
                  kind: "enemyBolt",
                  ownerType: "enemy",
                  x: e.x + Math.cos(a) * 40,
                  y: e.y + Math.sin(a) * 40,
                  vx: Math.cos(a) * 390,
                  vy: Math.sin(a) * 390,
                  radius: 9.5,
                  life: 2.9,
                  dmg: 15 * dm,
                  color: "#c084fc",
                  trail: []
                });
              }
            }
          }
        } else if (e.type === "leviathan") {
          // BOSS MỚI 4: PHÁO ĐÀI LEVIATHAN — Đạn Plasma dội tường 1 lần + Rải pháo cối liên hoàn
          e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 3.4);
          e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 3.4);
          e.attackTimer -= dt;
          if (e.attackTimer <= 0) {
            if (Math.random() < 0.55) {
              e.attackTimer = 2.4;
              audio.playShot();
              for (let k = -3; k <= 3; k++) {
                const a = e.angle + k * 0.2;
                this.projectiles.push({
                  kind: "enemyBolt",
                  ownerType: "enemy",
                  bounces: 1,
                  x: e.x + Math.cos(a) * 48,
                  y: e.y + Math.sin(a) * 48,
                  vx: Math.cos(a) * 380,
                  vy: Math.sin(a) * 380,
                  radius: 10.5,
                  life: 3.8,
                  dmg: 16 * dm,
                  color: "#facc15",
                  trail: []
                });
              }
            } else {
              e.attackTimer = 2.7;
              for (let k = 0; k < 5; k++) {
                const p = alivePlayers[k % alivePlayers.length];
                this.hazards.push({
                  kind: "meteor",
                  ownerType: "enemy",
                  x: Math.max(85, Math.min(ARENA_W - 85, p.x + (Math.random() - 0.5) * 150)),
                  y: Math.max(85, Math.min(ARENA_H - 85, p.y + (Math.random() - 0.5) * 150)),
                  radius: 76,
                  timer: 0.95 + k * 0.1,
                  maxTimer: 0.95 + k * 0.1,
                  dmg: 25 * dm,
                  color: "#ef4444"
                });
              }
            }
          }
        } else if (e.type === "overlord") {
          // Chuyển giai đoạn 2 ở 45% máu (Laser xoay KÉP đối xứng ở Phase 2!)
          if (e.phase === 1 && e.hp <= e.maxHp * 0.45) {
            e.phase = 2;
            e.speed = Math.round(e.speed * 1.28);
            audio.playUltimate();
            vfx.flash("#ff2e63", 0.35);
            this.announce("GIAI ĐOẠN 2: CUỒNG NỘ!", "OMEGA OVERLORD BẬT SONG LASER & MƯA THIÊN THẠCH!", 1.8);
          }

          e.vx += (nx * e.speed * speedMul - e.vx) * Math.min(1, dt * 3.5);
          e.vy += (ny * e.speed * speedMul - e.vy) * Math.min(1, dt * 3.5);
          e.attackTimer -= dt;

          if (e.laserActive > 0) {
            e.laserActive -= dt;
            e.laserAngle += (e.phase === 2 ? 1.55 : 1.1) * dt;
            const beams = e.phase === 2 ? [e.laserAngle, e.laserAngle + Math.PI] : [e.laserAngle];
            for (const p of alivePlayers) {
              for (const bAng of beams) {
                if (this._pointToRayDist(p.x, p.y, e.x, e.y, bAng, 820) < p.radius + 16) {
                  this._damageFighter(p, 18 * dm, Math.cos(bAng) * 190, Math.sin(bAng) * 190, null, false, "enemy_cont");
                }
              }
            }
          }

          if (e.attackTimer <= 0) {
            e.attackTimer = e.phase === 2 ? 2.0 : 2.75;
            const roll = Math.random();
            if (roll < 0.38) {
              const n = e.phase === 2 ? 16 : 12;
              for (let k = 0; k < n; k++) {
                const a = (Math.PI * 2 * k) / n + this.elapsed;
                this.projectiles.push({
                  kind: "enemyBolt",
                  ownerType: "enemy",
                  x: e.x + Math.cos(a) * 46,
                  y: e.y + Math.sin(a) * 46,
                  vx: Math.cos(a) * 310,
                  vy: Math.sin(a) * 310,
                  radius: 10,
                  life: 3.4,
                  dmg: 16 * dm,
                  color: "#f43f5e",
                  trail: []
                });
              }
            } else if (roll < 0.72) {
              const count = e.phase === 2 ? 5 : 3;
              for (let k = 0; k < count; k++) {
                const pick = alivePlayers[k % alivePlayers.length];
                this.hazards.push({
                  kind: "meteor",
                  ownerType: "enemy",
                  x: Math.max(90, Math.min(ARENA_W - 90, pick.x + (Math.random() - 0.5) * 110)),
                  y: Math.max(90, Math.min(ARENA_H - 90, pick.y + (Math.random() - 0.5) * 110)),
                  radius: 78,
                  timer: 1.0,
                  maxTimer: 1.0,
                  dmg: 27 * dm,
                  color: "#ff3b5c"
                });
              }
            } else {
              e.laserAngle = e.angle;
              e.laserActive = e.phase === 2 ? 2.6 : 1.9;
              audio.playVoid();
            }
          }
        }

        e.x = Math.max(36 + e.radius, Math.min(ARENA_W - 36 - e.radius, e.x + e.vx * dt));
        e.y = Math.max(36 + e.radius, Math.min(ARENA_H - 36 - e.radius, e.y + e.vy * dt));
      }
    }

    _updateProjectiles(dt) {
      for (let i = this.projectiles.length - 1; i >= 0; i--) {
        const pr = this.projectiles[i];
        pr.life -= dt;
        if (!pr.trail) pr.trail = [];
        pr.trail.push({ x: pr.x, y: pr.y });
        if (pr.trail.length > 5) pr.trail.shift();
        pr.x += pr.vx * dt;
        pr.y += pr.vy * dt;

        if (pr.bounces && pr.bounces > 0) {
          if (pr.x < 28 || pr.x > ARENA_W - 28) {
            pr.vx = -pr.vx;
            pr.x = Math.max(28, Math.min(ARENA_W - 28, pr.x));
            pr.bounces--;
          }
          if (pr.y < 28 || pr.y > ARENA_H - 28) {
            pr.vy = -pr.vy;
            pr.y = Math.max(28, Math.min(ARENA_H - 28, pr.y));
            pr.bounces--;
          }
        }

        let remove = pr.life <= 0 || pr.x < 10 || pr.x > ARENA_W - 10 || pr.y < 10 || pr.y > ARENA_H - 10;

        if (!remove) {
          if (pr.ownerType === "player") {
            const owner = this.fighters[pr.ownerIdx];
            for (const t of this._getTargets(owner)) {
              if (pr.hitIds && pr.hitIds.has(t)) continue;
              if (Math.hypot(t.x - pr.x, t.y - pr.y) < pr.radius + t.radius) {
                if (pr.hitIds) pr.hitIds.add(t);
                const d = Math.hypot(pr.vx, pr.vy) || 1;
                this._applyHit(owner, t, pr.dmg, (pr.vx / d) * (pr.kind === "bullet" ? 90 : 280), (pr.vy / d) * (pr.kind === "bullet" ? 90 : 280), pr.kind === "fireWave");
                if (pr.kind === "fireWave") {
                  t.burnTimer = 2.4;
                  t.burnSource = pr.ownerIdx;
                }
                owner.fury = Math.min(owner.maxFury, owner.fury + (pr.kind === "bullet" ? 2.5 : 5) * owner.mods.furyMul);
                if (pr.pierce === false) {
                  remove = true;
                  break;
                }
              }
            }
          } else {
            for (const f of this.fighters) {
              if (!f.alive || f.downed) continue;
              if (Math.hypot(f.x - pr.x, f.y - pr.y) < pr.radius + f.radius) {
                const d = Math.hypot(pr.vx, pr.vy) || 1;
                this._damageFighter(f, pr.dmg, (pr.vx / d) * 200, (pr.vy / d) * 200, null, false, "enemy");
                remove = true;
                break;
              }
            }
          }
        }

        if (remove) {
          if (pr.kind === "fireWave") {
            audio.playExplosion();
            vfx.addRing(pr.x, pr.y, 10, 80, "#ff5522", 6, 0.3, 0.2);
          } else if (pr.kind === "holyOrb") {
            vfx.addRing(pr.x, pr.y, 8, 46, "#fde68a", 4, 0.24, 0.2);
            vfx.addGlow(pr.x, pr.y, 48, "#f472b6", 0.25);
            const owner = this.fighters[pr.ownerIdx];
            for (const t of this._getTargets(owner)) {
              if (Math.hypot(t.x - pr.x, t.y - pr.y) < 46 + t.radius) {
                this._applyHit(owner, t, pr.dmg * 0.45, 0, 0, false);
              }
            }
          }
          this.projectiles.splice(i, 1);
        }
      }
    }

    _updateHazards(dt) {
      for (let i = this.hazards.length - 1; i >= 0; i--) {
        const h = this.hazards[i];
        h.timer -= dt;

        if (h.kind === "firePatch") {
          h.tick -= dt;
          if (h.tick <= 0) {
            h.tick = 0.3;
            const owner = this.fighters[h.ownerIdx];
            for (const t of this._getTargets(owner)) {
              if (Math.hypot(t.x - h.x, t.y - h.y) < h.radius + t.radius) {
                this._applyHit(owner, t, 8 * owner.mods.dmgMul, 0, 0, false);
              }
            }
          }
        } else if (h.kind === "blackHole" || h.kind === "empOrb") {
          const owner = this.fighters[h.ownerIdx];
          for (const t of this._getTargets(owner)) {
            const dx = h.x - t.x;
            const dy = h.y - t.y;
            const d = Math.hypot(dx, dy) || 1;
            if (d < h.radius + 20) {
              const pull = h.kind === "blackHole" ? 300 : 145;
              t.x += (dx / d) * pull * dt;
              t.y += (dy / d) * pull * dt;
            }
          }
          if (h.timer <= 0) {
            audio.playExplosion();
            vfx.addRing(h.x, h.y, 10, h.radius, h.color, 9, 0.38, 0.28);
            vfx.burst(h.x, h.y, 24, h.color, 100, 360, 3, 6, 0.42);
            for (const t of this._getTargets(owner)) {
              const d = Math.hypot(t.x - h.x, t.y - h.y);
              if (d < h.radius + t.radius) {
                this._applyHit(owner, t, h.dmg, ((t.x - h.x) / (d || 1)) * 340, ((t.y - h.y) / (d || 1)) * 340, true);
                if (h.kind === "empOrb") t.stunTimer = Math.max(t.stunTimer, 0.3);
              }
            }
          }
        } else if (h.kind === "voidClone" && h.timer <= 0) {
          const owner = this.fighters[h.ownerIdx];
          audio.playVoid();
          vfx.addRing(h.x, h.y, 8, h.radius, "#a855f7", 7, 0.32, 0.25);
          for (const t of this._getTargets(owner)) {
            if (Math.hypot(t.x - h.x, t.y - h.y) < h.radius + t.radius) {
              this._applyHit(owner, t, h.dmg || 32, 0, 0, true);
            }
          }
        } else if (h.kind === "voidBeam") {
          const owner = this.fighters[h.ownerIdx];
          if (!h.hitDone) {
            h.hitDone = true;
            for (const t of this._getTargets(owner)) {
              if (this._pointToRayDist(t.x, t.y, h.x, h.y, h.angle, h.length) < t.radius + h.width * 0.5) {
                this._applyHit(owner, t, h.dmg, Math.cos(h.angle) * 480, Math.sin(h.angle) * 480, true);
              }
            }
          } else if (!h.secondBoomDone && h.timer < 0.25) {
            h.secondBoomDone = true;
            audio.playExplosion();
            for (const t of this._getTargets(owner)) {
              if (this._pointToRayDist(t.x, t.y, h.x, h.y, h.angle, h.length) < t.radius + h.width * 0.6) {
                this._applyHit(owner, t, h.dmg * 0.55, 0, 0, true);
              }
            }
          }
        } else if (h.kind === "mine") {
          const owner = this.fighters[h.ownerIdx];
          let triggered = h.timer <= 0;
          if (!triggered) {
            for (const t of this._getTargets(owner)) {
              if (Math.hypot(t.x - h.x, t.y - h.y) < 34 + t.radius) {
                triggered = true;
                break;
              }
            }
          }
          if (triggered) {
            h.timer = 0;
            audio.playExplosion();
            vfx.addRing(h.x, h.y, 8, h.radius, "#facc15", 7, 0.32, 0.25);
            vfx.burst(h.x, h.y, 16, "#facc15", 90, 290, 3, 6, 0.36);
            for (const t of this._getTargets(owner)) {
              if (Math.hypot(t.x - h.x, t.y - h.y) < h.radius + t.radius) {
                this._applyHit(owner, t, h.dmg, 0, 0, true);
              }
            }
          }
        } else if (h.kind === "pierceBeam") {
          const owner = this.fighters[h.ownerIdx];
          if (!h.hitDone) {
            h.hitDone = true;
            for (const t of this._getTargets(owner)) {
              if (this._pointToRayDist(t.x, t.y, h.x, h.y, h.angle, h.length) < t.radius + h.width * 0.5) {
                this._applyHit(owner, t, h.dmg, Math.cos(h.angle) * 280, Math.sin(h.angle) * 280, true);
              }
            }
          }
        } else if (h.kind === "tornado") {
          h.x += h.vx * dt;
          h.y += h.vy * dt;
          h.tick -= dt;
          const owner = this.fighters[h.ownerIdx];
          for (const t of this._getTargets(owner)) {
            const dx = h.x - t.x;
            const dy = h.y - t.y;
            const d = Math.hypot(dx, dy) || 1;
            if (d < h.radius + 40) {
              const pullSpd = t.isBoss ? 110 : 215;
              t.x += (dx / d) * pullSpd * dt;
              t.y += (dy / d) * pullSpd * dt;
            }
          }
          if (h.tick <= 0) {
            h.tick = 0.2;
            let hitAny = false;
            for (const t of this._getTargets(owner)) {
              if (Math.hypot(t.x - h.x, t.y - h.y) < h.radius + t.radius) {
                this._applyHit(owner, t, h.dmg, 0, 0, false);
                t.slowTimer = Math.max(t.slowTimer || 0, 0.45);
                hitAny = true;
              }
            }
            // Lốc Xoáy trúng địch tích thêm Nộ cho Phong Thần!
            if (hitAny && owner && owner.alive && !owner.downed) {
              owner.fury = Math.min(owner.maxFury, owner.fury + 5 * owner.mods.furyMul);
            }
          }
        } else if (h.kind === "holyZone") {
          h.tick -= dt;
          const owner = this.fighters[h.ownerIdx];
          if (h.tick <= 0) {
            h.tick = 0.5;
            if (this.isHardcore()) {
              // Hardcore: Thánh Địa hồi máu mạnh hơn (+11 HP, +12 Giáp) & đốt quái trong vòng!
              for (const al of this.fighters) {
                if (al.alive && Math.hypot(al.x - h.x, al.y - h.y) < h.radius) {
                  al.hp = Math.min(al.maxHp, al.hp + 11);
                  al.shield = Math.max(al.shield, 12);
                  al.shieldTimer = Math.max(al.shieldTimer, 2.0);
                  vfx.addText(al.x, al.y - 24, "+11", "#fde68a", 15, 0.5);
                }
              }
              for (const t of this._getTargets(owner)) {
                if (Math.hypot(t.x - h.x, t.y - h.y) < h.radius + t.radius) {
                  this._applyHit(owner, t, 12 * owner.mods.dmgMul, 0, 0, false, true);
                }
              }
            } else if (this.mode === "coop") {
              for (const al of this.fighters) {
                if (al.alive && !al.downed && Math.hypot(al.x - h.x, al.y - h.y) < h.radius) {
                  al.hp = Math.min(al.maxHp, al.hp + 7);
                  vfx.addText(al.x, al.y - 24, "+7", "#fde68a", 14, 0.5);
                }
              }
            } else {
              if (owner.alive && Math.hypot(owner.x - h.x, owner.y - h.y) < h.radius) {
                owner.hp = Math.min(owner.maxHp, owner.hp + 7);
                vfx.addText(owner.x, owner.y - 24, "+7", "#fde68a", 14, 0.5);
              }
              for (const t of this._getTargets(owner)) {
                if (Math.hypot(t.x - h.x, t.y - h.y) < h.radius + t.radius) {
                  t.slowTimer = Math.max(t.slowTimer, 0.7);
                }
              }
            }
          }
        } else if (h.kind === "empPulse" && h.timer <= 0) {
          audio.playLightning();
          vfx.addRing(h.x, h.y, 10, h.radius, "#eab308", 8, 0.35, 0.22);
          for (const f of this.fighters) {
            if (!f.alive || f.downed) continue;
            if (Math.hypot(f.x - h.x, f.y - h.y) < h.radius + f.radius) {
              this._damageFighter(f, h.dmg, 0, 0, null, false, "enemy");
              f.dashCd = Math.max(f.dashCd, 1.5);
              f.skillCd = f.skillCd + 1.6;
              f.fury = Math.max(0, f.fury - 14);
              vfx.addText(f.x, f.y - 28, "⚡ KHÓA CHIÊU!", "#fde047", 16, 0.85);
            }
          }
        } else if (h.kind === "webTrap") {
          h.tick -= dt;
          for (const f of this.fighters) {
            if (!f.alive || f.downed) continue;
            if (Math.hypot(f.x - h.x, f.y - h.y) < h.radius + f.radius * 0.6) {
              f.slowTimer = Math.max(f.slowTimer, 0.35);
              if (h.tick <= 0) {
                this._damageFighter(f, h.dmg, 0, 0, null, false, "enemy");
              }
            }
          }
          if (h.tick <= 0) h.tick = 0.65;
        } else if (h.kind === "icePillar" && h.timer <= 0) {
          audio.playIce();
          vfx.addRing(h.x, h.y, 10, h.radius, "#38bdf8", 8, 0.38, 0.25);
          for (const f of this.fighters) {
            if (!f.alive || f.downed) continue;
            if (Math.hypot(f.x - h.x, f.y - h.y) < h.radius + f.radius) {
              this._damageFighter(f, h.dmg, 0, 0, null, true, "enemy");
              f.freezeTimer = Math.max(f.freezeTimer, 0.45);
            }
          }
          for (let k = 0; k < 8; k++) {
            const a = (Math.PI * 2 * k) / 8;
            this.projectiles.push({
              kind: "enemyBolt",
              ownerType: "enemy",
              x: h.x,
              y: h.y,
              vx: Math.cos(a) * 330,
              vy: Math.sin(a) * 330,
              radius: 7.5,
              life: 2.1,
              dmg: h.boltDmg || 14,
              color: "#7dd3fc",
              trail: []
            });
          }
        } else if (h.kind === "darkVortex") {
          for (const f of this.fighters) {
            if (!f.alive || f.downed || f.dashTimer > 0) continue;
            const dx = h.x - f.x;
            const dy = h.y - f.y;
            const d = Math.hypot(dx, dy) || 1;
            if (d < h.radius + 35) {
              f.x += (dx / d) * 165 * dt;
              f.y += (dy / d) * 165 * dt;
              this._resolveFighterBounds(f, false);
            }
          }
          if (h.timer <= 0) {
            audio.playVoid();
            vfx.addRing(h.x, h.y, 12, h.radius, "#a855f7", 10, 0.4, 0.28);
            for (const f of this.fighters) {
              if (!f.alive || f.downed) continue;
              const d = Math.hypot(f.x - h.x, f.y - h.y);
              if (d < h.radius + f.radius) {
                this._damageFighter(f, h.dmg, ((f.x - h.x) / (d || 1)) * 340, ((f.y - h.y) / (d || 1)) * 340, null, true, "enemy");
              }
            }
          }
        } else if (h.kind === "valkyrieLine" && h.timer <= 0) {
          if (h.bossRef && this.enemies.includes(h.bossRef)) {
            h.bossRef.state = "dash";
            h.bossRef.stateTimer = 0.44;
            h.bossRef.chargeDx = Math.cos(h.angle);
            h.bossRef.chargeDy = Math.sin(h.angle);
            audio.playLightning();
          }
        } else if (h.kind === "meteor" && h.timer <= 0) {
          audio.playExplosion();
          vfx.addRing(h.x, h.y, 8, h.radius, "#ff3b5c", 9, 0.38, 0.28);
          vfx.burst(h.x, h.y, 20, "#fb923c", 90, 320, 3, 6, 0.4);
          for (const f of this.fighters) {
            if (!f.alive || f.downed) continue;
            const d = Math.hypot(f.x - h.x, f.y - h.y);
            if (d < h.radius + f.radius) {
              this._damageFighter(f, h.dmg, ((f.x - h.x) / (d || 1)) * 340, ((f.y - h.y) / (d || 1)) * 340, null, true, "enemy");
            }
          }
        }

        if (h.timer <= 0) {
          this.hazards.splice(i, 1);
        }
      }
    }

    _updateCores(dt) {
      for (let i = this.cores.length - 1; i >= 0; i--) {
        const c = this.cores[i];
        c.life -= dt;
        c.pulse += dt * 4;

        // Nâng cấp Lõi Từ Trường tự hút Ngọc về người chơi!
        for (const f of this.fighters) {
          if (!f.alive || f.downed || !f.mods.magnetLv) continue;
          const d = Math.hypot(f.x - c.x, f.y - c.y) || 1;
          if (d < 190 + 90 * f.mods.magnetLv) {
            c.x += ((f.x - c.x) / d) * 260 * dt;
            c.y += ((f.y - c.y) / d) * 260 * dt;
          }
        }

        let picked = false;
        for (const f of this.fighters) {
          if (!f.alive || f.downed) continue;
          if (Math.hypot(f.x - c.x, f.y - c.y) < c.radius + f.radius + 6) {
            picked = true;
            const magMul = 1 + 0.45 * (f.mods.magnetLv || 0);
            audio.playPickup();
            vfx.addRing(c.x, c.y, 8, 72, c.color, 5, 0.32);
            if (c.kind === "boss") {
              const hpGain = Math.round(45 * magMul);
              const furyGain = Math.round(55 * magMul);
              f.hp = Math.min(f.maxHp, f.hp + hpGain);
              f.fury = Math.min(f.maxFury, f.fury + furyGain);
              f.powerBuffTimer = Math.max(f.powerBuffTimer, 6.5);
              vfx.addText(f.x, f.y - 28, `★ LÕI TRÙM +${hpGain}HP!`, "#e879f9", 19, 0.95);
            } else if (c.kind === "fury") {
              const fg = Math.round(45 * magMul);
              f.fury = Math.min(f.maxFury, f.fury + fg);
              vfx.addText(f.x, f.y - 26, `+${fg} NỘ!`, "#fbbf24", 18, 0.8);
            } else if (c.kind === "power") {
              f.powerBuffTimer = 7.0 * (1 + 0.2 * (f.mods.magnetLv || 0));
              vfx.addText(f.x, f.y - 26, "CUỒNG NỘ +35%!", "#ff3b5c", 18, 0.85);
            } else {
              const hg = Math.round(38 * magMul);
              f.hp = Math.min(f.maxHp, f.hp + hg);
              vfx.addText(f.x, f.y - 26, `+${hg} HP!`, "#10b981", 18, 0.8);
            }
            break;
          }
        }
        if (picked || c.life <= 0) {
          this.cores.splice(i, 1);
        }
      }
    }

    _pointToRayDist(px, py, ox, oy, angle, maxLen) {
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      const proj = Math.max(0, Math.min(maxLen, (px - ox) * dx + (py - oy) * dy));
      const cx = ox + dx * proj;
      const cy = oy + dy * proj;
      return Math.hypot(px - cx, py - cy);
    }

    _angleDiff(a, b) {
      let d = a - b;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      return d;
    }

    /* ==================== HUD & RESULT ==================== */
    _buildHudPlayers() {
      const wrap = document.getElementById("hudPlayers");
      wrap.innerHTML = "";
      this.fighters.forEach((f) => {
        const isLocalHuman = !f.isBot && !f.isRemote;
        const b = isLocalHuman ? input.bindings[f.slotIdx] : null;
        const card = document.createElement("div");
        card.className = "hud-pcard";
        card.id = `hudP${f.idx}`;
        card.style.setProperty("--pcolor", f.accent);
        const ownerSuffix = f.isBot ? " [BOT]" : net.isOnline() && isLocalHuman ? " ★" : "";
        card.innerHTML = `
          <div class="hpcard-top">
            <div class="hpcard-name">${f.tag} • ${f.cls.name}${ownerSuffix}</div>
            <div class="hpcard-wins" id="hudWins${f.idx}"></div>
          </div>
          <div class="bar-row">
            <div class="bar-fill-hp" id="hudHp${f.idx}" style="width:100%"></div>
            <div class="bar-fill-shield" id="hudSh${f.idx}" style="width:0%"></div>
            <div class="bar-text" id="hudHpTxt${f.idx}">${f.hp}/${f.maxHp}</div>
          </div>
          <div class="bar-row fury">
            <div class="bar-fill-fury" id="hudFury${f.idx}" style="width:0%"></div>
          </div>
          <div class="hpcard-cds">
            <div class="cd-pill ready" id="hudDash${f.idx}">${b ? `[${formatKeyCode(b.dash)}] ` : ""}Lướt</div>
            <div class="cd-pill ready" id="hudSkill${f.idx}">${b ? `[${formatKeyCode(b.skill)}] ` : ""}Skill</div>
            <div class="cd-pill cooling" id="hudUlt${f.idx}">${b ? `[${formatKeyCode(b.ult)}] ` : ""}Nộ</div>
          </div>
        `;
        wrap.appendChild(card);
      });
    }

    _updateHUD() {
      // Combo pill
      const comboEl = document.getElementById("hudComboBadge");
      if (this.isCoop() && this.comboCount >= 3) {
        comboEl.classList.remove("hidden");
        const bonus = Math.min(40, this.comboCount);
        comboEl.textContent = `🔥 COMBO x${this.comboCount} • +${bonus}% NỘ`;
      } else {
        comboEl.classList.add("hidden");
      }

      // Top center info
      const roundEl = document.getElementById("hudRoundInfo");
      const timerEl = document.getElementById("hudTimer");
      if (this.mode === "pvp") {
        roundEl.textContent = `HIỆP ${this.round} • CHẠM ${WIN_CROWNS} 👑`;
        const sec = Math.max(0, Math.floor(ZONE_START_TIME - this.elapsed));
        timerEl.textContent = sec > 0 ? `Bo sau: ${sec}s` : "VÒNG BO!";
        timerEl.classList.toggle("danger", sec <= 5);
        document.getElementById("bossBarWrap").classList.add("hidden");
      } else {
        const extraLeft = net.isClient() ? this._clientQueueLeft || 0 : this.spawnQueue.length + this.bossQueue.length;
        const bossExtra = net.isClient() ? this._clientBossQueueLeft || 0 : this.bossQueue.length;
        roundEl.textContent = `${this.isHardcore() ? "☠ HARDCORE • " : ""}WAVE ${this.wave}`;
        timerEl.textContent = `Quái: ${this.enemies.length + extraLeft}`;
        timerEl.classList.remove("danger");
        const bosses = this.enemies.filter((e) => e.isBoss);
        const bw = document.getElementById("bossBarWrap");
        if (bosses.length > 0) {
          bw.classList.remove("hidden");
          const totHp = bosses.reduce((s, b) => s + Math.max(0, b.hp), 0);
          const totMax = bosses.reduce((s, b) => s + b.maxHp, 0);
          if (bosses.length === 1) {
            const boss = bosses[0];
            document.getElementById("bossName").textContent = boss.name + (boss.phase === 2 ? " [CUỒNG NỘ]" : "");
            document.getElementById("bossPhaseMark").style.display = boss.type === "overlord" ? "block" : "none";
          } else {
            const names = bosses.map((b) => b.name.split(" — ")[0]).slice(0, 2).join(" • ");
            document.getElementById("bossName").textContent = `⚠️ QUÂN ĐOÀN ${bosses.length + bossExtra} ĐẠI BOSS: ${names}`;
            document.getElementById("bossPhaseMark").style.display = "none";
          }
          document.getElementById("bossHpFill").style.width = `${Math.max(0, (totHp / (totMax || 1)) * 100)}%`;
          document.getElementById("bossHpText").textContent = `${Math.round(totHp)} / ${totMax}`;
        } else {
          bw.classList.add("hidden");
        }
      }

      // Player cards
      this.fighters.forEach((f) => {
        const isLocalHuman = !f.isBot && !f.isRemote;
        const b = isLocalHuman ? input.bindings[f.slotIdx] : null;
        const card = document.getElementById(`hudP${f.idx}`);
        if (!card) return;
        card.classList.toggle("ko", !f.alive || f.downed);

        const hpPct = Math.max(0, (f.hp / f.maxHp) * 100);
        const hpEl = document.getElementById(`hudHp${f.idx}`);
        hpEl.style.width = `${hpPct}%`;
        hpEl.className = "bar-fill-hp" + (hpPct < 30 ? " low" : hpPct < 60 ? " mid" : "");
        document.getElementById(`hudSh${f.idx}`).style.width = `${Math.min(100, (f.shield / f.maxHp) * 100)}%`;
        document.getElementById(`hudHpTxt${f.idx}`).textContent = f.downed
          ? `GỤC (${Math.round(f.reviveProgress * 100)}%)`
          : !f.alive
          ? "K.O."
          : `${Math.round(f.hp)}/${f.maxHp}`;

        const furyPct = Math.min(100, (f.fury / f.maxFury) * 100);
        const furyEl = document.getElementById(`hudFury${f.idx}`);
        furyEl.style.width = `${furyPct}%`;
        furyEl.className = "bar-fill-fury" + (f.fury >= f.maxFury ? " full" : "");

        const winsEl = document.getElementById(`hudWins${f.idx}`);
        winsEl.textContent =
          this.mode === "pvp" ? "👑".repeat(f.wins) + "·".repeat(Math.max(0, WIN_CROWNS - f.wins)) : `K.O: ${f.stats.kos}`;

        const dashEl = document.getElementById(`hudDash${f.idx}`);
        dashEl.textContent = f.dashCd > 0 ? `${f.dashCd.toFixed(1)}s` : `${b ? `[${formatKeyCode(b.dash)}] ` : ""}Lướt`;
        dashEl.className = "cd-pill " + (f.dashCd > 0 ? "cooling" : "ready");

        const skillEl = document.getElementById(`hudSkill${f.idx}`);
        skillEl.textContent = f.skillCd > 0 ? `${f.skillCd.toFixed(1)}s` : `${b ? `[${formatKeyCode(b.skill)}] ` : ""}Skill`;
        skillEl.className = "cd-pill " + (f.skillCd > 0 ? "cooling" : "ready");

        const ultEl = document.getElementById(`hudUlt${f.idx}`);
        if (f.fury >= f.maxFury) {
          ultEl.textContent = `${b ? `[${formatKeyCode(b.ult)}] ` : ""}SẴN SÀNG!`;
          ultEl.className = "cd-pill ult-ready";
        } else {
          ultEl.textContent = `Nộ ${Math.floor(furyPct)}%`;
          ultEl.className = "cd-pill cooling";
        }
      });
    }

    _showResult(victory, title, sub) {
      if (net.isHost()) {
        net.capturingEvents = false;
        net.broadcast({
          t: "result",
          victory,
          title,
          sub,
          stats: this.fighters.map((f) => ({
            wins: f.wins,
            stats: f.stats
          }))
        });
      }
      this._renderResultModal(victory, title, sub);
    }

    _applyClientResult(msg) {
      if (Array.isArray(msg.stats)) {
        for (let i = 0; i < msg.stats.length && i < this.fighters.length; i++) {
          this.fighters[i].wins = msg.stats[i].wins || 0;
          this.fighters[i].stats = msg.stats[i].stats || this.fighters[i].stats;
        }
      }
      if (this.isCoop()) {
        this._saveBestWave(this.wave);
      }
      this._renderResultModal(!!msg.victory, msg.title || "KẾT THÚC", msg.sub || "");
    }

    _renderResultModal(victory, title, sub) {
      this.state = "matchOver";
      input.inMatch = false;
      audio.stopBgm();
      if (victory) {
        if (audio._playSynergy) audio._playSynergy();
        else audio.playSynergy();
      } else {
        if (audio._playKO) audio._playKO();
        else audio.playKO();
      }

      this._syncOnlineBar();
      document.getElementById("resultKicker").textContent =
        this.mode === "pvp"
          ? "TỔNG KẾT ĐẠI CHIẾN ĐẤU TRƯỜNG"
          : this.isHardcore()
          ? "TỔNG KẾT ENDLESS HARDCORE"
          : "TỔNG KẾT LIÊN MINH ENDLESS";
      document.getElementById("resultTitle").textContent = title;
      document.getElementById("resultSub").textContent = sub;

      // Tìm MVP
      let mvp = this.fighters[0];
      for (const f of this.fighters) {
        if (f.stats.damage + f.wins * 180 > mvp.stats.damage + mvp.wins * 180) {
          mvp = f;
        }
      }

      const wrap = document.getElementById("resultStats");
      wrap.innerHTML = this.fighters
        .map(
          (f) => `
        <div class="rstat-card ${f === mvp ? "mvp" : ""}" style="--pcolor:${f.accent}">
          <div class="rstat-name">${f.tag} • ${f.cls.name}</div>
          ${f === mvp ? `<div class="rstat-mvp-tag">★ MVP</div>` : ""}
          <div class="rstat-lines">
            <div>⚔️ Sát thương: <strong>${f.stats.damage}</strong></div>
            <div>💀 Hạ gục (K.O): <strong>${f.stats.kos}</strong></div>
            <div>🔥 Tuyệt kỹ: <strong>${f.stats.ults}</strong></div>
            ${
              this.mode === "pvp"
                ? `<div>✨ Đọ kiếm: <strong>${f.stats.clashes}</strong> • 👑 <strong>${f.wins}</strong></div>`
                : `<div>💚 Cứu đồng đội: <strong>${f.stats.revives}</strong></div>`
            }
          </div>
        </div>
      `
        )
        .join("");

      document.getElementById("resultModal").classList.remove("hidden");
    }

    /* ==================== RENDERING ==================== */
    _render() {
      const ctx = this.ctx;
      const { dpr, w, h, scale, offX, offY } = this.view;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Nền ngoài đấu trường
      ctx.fillStyle = "#060912";
      ctx.fillRect(0, 0, w, h);

      // Transform vào hệ tọa độ đấu trường + screen shake
      ctx.translate(offX + vfx.shakeX * scale, offY + vfx.shakeY * scale);
      ctx.scale(scale, scale);

      this._drawArena(ctx);
      vfx.drawUnder(ctx);
      this._drawHazards(ctx);
      this._drawCores(ctx);

      if (this.synergyBeamTimer > 0) {
        this._drawSynergyLinks(ctx);
      }

      // Enemies
      for (const e of this.enemies) {
        this._drawEnemy(ctx, e);
      }

      // Fighters
      for (const f of this.fighters) {
        this._drawFighter(ctx, f);
      }

      // Projectiles
      this._drawProjectiles(ctx);

      // VFX over layer
      vfx.drawOver(ctx);

      // Vòng Hitbox chuẩn xác khi bật chế độ xem Hitbox (◎ / Phím H)
      if (this.showHitboxes) {
        this._drawHitboxOverlay(ctx);
      }

      // Vòng bo Plasma (PvP)
      if (this.mode === "pvp" && this.zoneRadius < 900) {
        ctx.save();
        ctx.strokeStyle = "#ff3b5c";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(ARENA_W * 0.5, ARENA_H * 0.5, this.zoneRadius, 0, Math.PI * 2);
        ctx.stroke();

        ctx.globalAlpha = 0.14;
        ctx.fillStyle = "#ff2e63";
        ctx.beginPath();
        ctx.rect(0, 0, ARENA_W, ARENA_H);
        ctx.arc(ARENA_W * 0.5, ARENA_H * 0.5, this.zoneRadius, 0, Math.PI * 2, true);
        ctx.fill("evenodd");
        ctx.restore();
      }

      ctx.restore();

      // Flash toàn màn hình
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      vfx.drawScreenFlash(ctx, w, h);
      ctx.restore();
    }

    _drawArena(ctx) {
      // Nền sàn Cyberpunk
      const grad = ctx.createRadialGradient(ARENA_W * 0.5, ARENA_H * 0.5, 80, ARENA_W * 0.5, ARENA_H * 0.5, 760);
      grad.addColorStop(0, "#121d38");
      grad.addColorStop(0.65, "#0b1224");
      grad.addColorStop(1, "#070b18");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, ARENA_W, ARENA_H);

      // Lưới sàn nhẹ
      ctx.strokeStyle = "rgba(0, 220, 255, 0.065)";
      ctx.lineWidth = 1;
      for (let x = 64; x < ARENA_W; x += 64) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, ARENA_H);
        ctx.stroke();
      }
      for (let y = 64; y < ARENA_H; y += 64) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(ARENA_W, y);
        ctx.stroke();
      }

      // Vòng tròn trung tâm đấu trường
      ctx.save();
      ctx.strokeStyle = this.mode === "pvp" ? "rgba(255, 90, 54, 0.28)" : "rgba(0, 240, 255, 0.28)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(ARENA_W * 0.5, ARENA_H * 0.5, 130 + Math.sin(this.bgPulse * 2) * 4, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ARENA_W * 0.5, ARENA_H * 0.5, 260, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Viền tường năng lượng
      ctx.strokeStyle = this.mode === "pvp" ? "#ff5a36" : "#00f0ff";
      ctx.lineWidth = 6;
      ctx.strokeRect(20, 20, ARENA_W - 40, ARENA_H - 40);
      ctx.strokeStyle = "rgba(255,255,255,0.4)";
      ctx.lineWidth = 2;
      ctx.strokeRect(24, 24, ARENA_W - 48, ARENA_H - 48);

      // Trụ năng lượng
      for (const p of this.pillars) {
        ctx.save();
        ctx.fillStyle = "#141f3a";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = this.mode === "pvp" ? "#ff7b4a" : "#38bdf8";
        ctx.stroke();
        ctx.fillStyle = "rgba(255,255,255,0.15)";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 0.45, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    _drawSynergyLinks(ctx) {
      const alive = this.fighters.filter((f) => f.alive && !f.downed);
      if (alive.length < 2) return;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.strokeStyle = "#fde047";
      ctx.lineWidth = 8 * (this.synergyBeamTimer / 1.6);
      ctx.beginPath();
      for (let i = 0; i < alive.length; i++) {
        const a = alive[i];
        const b = alive[(i + 1) % alive.length];
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    _drawFighter(ctx, f) {
      if (!f.alive) return;
      ctx.save();

      // Vòng cứu hộ khi gục (Co-op)
      if (f.downed) {
        ctx.strokeStyle = "#10b981";
        ctx.lineWidth = 4;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(f.x, f.y, 70, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        if (f.reviveProgress > 0) {
          ctx.strokeStyle = "#34d399";
          ctx.lineWidth = 7;
          ctx.beginPath();
          ctx.arc(f.x, f.y, 58, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * f.reviveProgress);
          ctx.stroke();
        }
        ctx.globalAlpha = 0.55;
      } else if (f.invisible > 0) {
        ctx.globalAlpha = 0.35;
      }

      const isMorphRanged = f.classId === "morph" && f.morphForm === "ranged";
      const bodyColor = isMorphRanged ? "#2dd4bf" : f.cls.color;
      const weapColor = isMorphRanged ? "#fb7185" : f.cls.color2;

      // Quầng sáng radial dưới chân (cached sprite)
      vfx.drawGlowAt(ctx, f.x, f.y, f.radius * 2.1, bodyColor, 0.32);

      // Vạch ngắm mờ cho tướng tầm xa có aim nhẹ
      if ((f.cls.ranged || isMorphRanged) && !f.downed) {
        const aim = this._softAim(f, 0.35, 620);
        ctx.save();
        ctx.globalAlpha = aim.target ? 0.55 : 0.25;
        ctx.strokeStyle = aim.target ? "#facc15" : weapColor;
        ctx.lineWidth = aim.target ? 2.5 : 1.5;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(f.x, f.y);
        ctx.lineTo(f.x + Math.cos(aim.angle) * 140, f.y + Math.sin(aim.angle) * 140);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // Bóng dưới chân & Vòng biên Hitbox chân thực
      ctx.fillStyle = "rgba(0,0,0,0.4)";
      ctx.beginPath();
      ctx.ellipse(f.x, f.y + f.radius * 0.8, f.radius * 0.9, f.radius * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "rgba(255,255,255,0.2)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
      ctx.stroke();

      // Vòng sáng báo đầy 100% Nộ
      if (f.fury >= f.maxFury && !f.downed) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = "#fde047";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.radius + 9 + Math.sin(this.bgPulse * 10) * 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Khiên Băng
      if (f.shield > 0) {
        ctx.strokeStyle = "#7dd3fc";
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.radius + 6, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Thân chiến binh
      ctx.translate(f.x, f.y);
      ctx.rotate(f.angle);

      // Vũ khí đặc trưng
      ctx.fillStyle = weapColor;
      ctx.beginPath();
      ctx.moveTo(f.radius * 0.3, -4);
      ctx.lineTo(f.radius + (isMorphRanged ? 16 : 22), 0);
      ctx.lineTo(f.radius * 0.3, 4);
      ctx.closePath();
      ctx.fill();

      // Giáp / áo choàng tam giác Cyberpunk
      ctx.fillStyle = f.freezeTimer > 0 ? "#bae6fd" : bodyColor;
      ctx.beginPath();
      ctx.moveTo(f.radius + 5, 0);
      ctx.lineTo(-f.radius * 0.85, -f.radius * 0.88);
      ctx.lineTo(-f.radius * 0.45, 0);
      ctx.lineTo(-f.radius * 0.85, f.radius * 0.88);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();

      // Lõi sáng
      ctx.fillStyle = f.cls.core;
      ctx.beginPath();
      ctx.arc(2, 0, 6.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      // Nhãn P1/P2/P3 & thanh máu nhỏ trên đầu
      ctx.save();
      ctx.textAlign = "center";
      ctx.font = '800 11px "Segoe UI", sans-serif';
      ctx.fillStyle = f.accent;
      const tagTxt = f.classId === "morph" ? `${f.tag} ${isMorphRanged ? "◎" : "⚔"}` : f.tag;
      ctx.fillText(tagTxt, f.x, f.y - f.radius - 14);

      const bw = 42;
      ctx.fillStyle = "rgba(0,0,0,0.65)";
      ctx.fillRect(f.x - bw * 0.5, f.y - f.radius - 10, bw, 5);
      ctx.fillStyle = f.hp / f.maxHp < 0.3 ? "#ef4444" : f.accent;
      ctx.fillRect(f.x - bw * 0.5, f.y - f.radius - 10, bw * Math.max(0, f.hp / f.maxHp), 5);
      ctx.restore();
    }

    _drawEnemy(ctx, e) {
      ctx.save();

      // Tia nối hồi máu của Vu Sư Hồi Phục
      if (e.healTarget && this.enemies.includes(e.healTarget)) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = "#10b981";
        ctx.lineWidth = 3.5;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(e.x, e.y);
        ctx.lineTo(e.healTarget.x, e.healTarget.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // Laser xoay của Boss Omega Overlord (Phase 2 có 2 tia đối xứng!)
      if (e.laserActive > 0) {
        const beams = e.phase === 2 ? [e.laserAngle, e.laserAngle + Math.PI] : [e.laserAngle];
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        for (const bAng of beams) {
          ctx.strokeStyle = "#ff2e63";
          ctx.lineWidth = 28;
          ctx.beginPath();
          ctx.moveTo(e.x, e.y);
          ctx.lineTo(e.x + Math.cos(bAng) * 820, e.y + Math.sin(bAng) * 820);
          ctx.stroke();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 9;
          ctx.stroke();
        }
        ctx.restore();
      }

      if (e.stealthAlpha && e.stealthAlpha < 1) {
        ctx.globalAlpha = e.stealthAlpha;
      }

      // Vòng biên Hitbox mờ dưới chân quái/Boss
      ctx.strokeStyle = e.isBoss ? "rgba(255, 70, 110, 0.35)" : "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = e.isBoss ? 2 : 1;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.radius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.translate(e.x, e.y);
      ctx.rotate(e.angle);

      const fill = e.hitFlash > 0 ? "#ffffff" : e.freezeTimer > 0 ? "#bae6fd" : e.color;
      ctx.fillStyle = fill;
      ctx.strokeStyle = e.color2;
      ctx.lineWidth = e.isBoss ? 5 : 2.5;

      if (e.type === "portal") {
        ctx.rotate(this.bgPulse * 2);
        ctx.beginPath();
        ctx.arc(0, 0, e.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "rgba(168,85,247,0.35)";
        ctx.fill();
      } else if (e.isBoss) {
        ctx.beginPath();
        const sides = e.type === "overlord" ? 8 : e.type === "cryolord" ? 10 : e.type === "valkyrie" ? 4 : 6;
        for (let i = 0; i < sides; i++) {
          const a = (Math.PI * 2 * i) / sides;
          const r = i % 2 === 0 ? e.radius : e.radius * (e.type === "valkyrie" ? 0.55 : 0.78);
          if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
          else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(e.radius * 0.35, 0, 9, 0, Math.PI * 2);
        ctx.fill();
      } else if (e.type === "splitter" || e.type === "suppressor") {
        ctx.beginPath();
        ctx.moveTo(e.radius, 0);
        ctx.lineTo(0, -e.radius);
        ctx.lineTo(-e.radius, 0);
        ctx.lineTo(0, e.radius);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (e.type === "healer") {
        ctx.beginPath();
        ctx.arc(0, 0, e.radius * 0.9, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-7, 0);
        ctx.lineTo(7, 0);
        ctx.moveTo(0, -7);
        ctx.lineTo(0, 7);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(e.radius, 0);
        ctx.lineTo(-e.radius * 0.8, -e.radius * 0.8);
        ctx.lineTo(-e.radius * 0.8, e.radius * 0.8);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        if (e.type === "shielder") {
          ctx.strokeStyle = "#e0f2fe";
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.arc(0, 0, e.radius + 5, -0.95, 0.95);
          ctx.stroke();
        }
      }
      ctx.restore();

      // Thanh máu trên đầu cho tất cả quái & từng con Boss (rất tiện khi đánh 3 Boss cùng lúc!)
      const bw = e.isBoss ? 78 : 34;
      const bh = e.isBoss ? 6 : 4;
      ctx.fillStyle = "rgba(0,0,0,0.72)";
      ctx.fillRect(e.x - bw * 0.5, e.y - e.radius - 12, bw, bh);
      ctx.fillStyle = e.color;
      ctx.fillRect(e.x - bw * 0.5, e.y - e.radius - 12, bw * Math.max(0, e.hp / e.maxHp), bh);
      if (e.shield && e.shield > 0) {
        ctx.fillStyle = "#7dd3fc";
        ctx.fillRect(e.x - bw * 0.5, e.y - e.radius - 15, bw * Math.min(1, e.shield / 60), 2.5);
      }
    }

    _drawProjectiles(ctx) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (const pr of this.projectiles) {
        if (pr.trail && pr.trail.length > 1) {
          for (let k = 1; k < pr.trail.length; k++) {
            const p0 = pr.trail[k - 1];
            const p1 = pr.trail[k];
            ctx.globalAlpha = (k / pr.trail.length) * 0.55;
            ctx.strokeStyle = pr.color;
            ctx.lineWidth = pr.radius * 1.4 * (k / pr.trail.length);
            ctx.lineCap = "round";
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }
        vfx.drawGlowAt(ctx, pr.x, pr.y, pr.radius * 2.4, pr.color, 0.5);
        ctx.fillStyle = pr.color;
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, pr.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, pr.radius * 0.45, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    _drawHazards(ctx) {
      ctx.save();
      for (const h of this.hazards) {
        if (h.kind === "firePatch") {
          ctx.globalAlpha = Math.min(0.45, h.timer * 0.35);
          ctx.fillStyle = "#ff5522";
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
          ctx.fill();
        } else if (h.kind === "blackHole" || h.kind === "empOrb") {
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = 0.22;
          ctx.fillStyle = h.color;
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = h.color;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(h.x, h.y, 18 + Math.sin(this.bgPulse * 14) * 6, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalCompositeOperation = "source-over";
        } else if (h.kind === "voidClone") {
          ctx.globalAlpha = 0.7;
          ctx.strokeStyle = "#a855f7";
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(h.x, h.y, 20, 0, Math.PI * 2);
          ctx.stroke();
        } else if (h.kind === "voidBeam") {
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = Math.min(1, h.timer * 2.2);
          ctx.strokeStyle = "#a855f7";
          ctx.lineWidth = h.width;
          ctx.beginPath();
          ctx.moveTo(h.x, h.y);
          ctx.lineTo(h.x + Math.cos(h.angle) * h.length, h.y + Math.sin(h.angle) * h.length);
          ctx.stroke();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = h.width * 0.34;
          ctx.stroke();
          ctx.globalCompositeOperation = "source-over";
        } else if (h.kind === "mine") {
          ctx.globalAlpha = 0.9;
          ctx.fillStyle = "#facc15";
          ctx.beginPath();
          ctx.arc(h.x, h.y, 10 + Math.sin(this.bgPulse * 18) * 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "rgba(250,204,21,0.45)";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius * 0.45, 0, Math.PI * 2);
          ctx.stroke();
        } else if (h.kind === "pierceBeam") {
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = Math.min(1, h.timer * 3.8);
          ctx.strokeStyle = h.color;
          ctx.lineWidth = h.width;
          ctx.beginPath();
          ctx.moveTo(h.x, h.y);
          ctx.lineTo(h.x + Math.cos(h.angle) * h.length, h.y + Math.sin(h.angle) * h.length);
          ctx.stroke();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = h.width * 0.35;
          ctx.stroke();
          ctx.globalCompositeOperation = "source-over";
        } else if (h.kind === "tornado") {
          ctx.globalCompositeOperation = "lighter";
          ctx.strokeStyle = "#34d399";
          ctx.lineWidth = 4;
          const rot = this.bgPulse * 12;
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius * 0.72, rot, rot + Math.PI * 1.4);
          ctx.stroke();
          ctx.strokeStyle = "#e0f2fe";
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius * 0.42, -rot, -rot + Math.PI * 1.4);
          ctx.stroke();
          ctx.globalCompositeOperation = "source-over";
        } else if (h.kind === "holyZone") {
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = 0.16;
          ctx.fillStyle = "#fde68a";
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.75;
          ctx.strokeStyle = "#f472b6";
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalCompositeOperation = "source-over";
        } else if (h.kind === "empPulse" || h.kind === "icePillar" || h.kind === "darkVortex") {
          const pct = 1 - h.timer / (h.maxTimer || 1);
          ctx.strokeStyle = h.color;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 0.24;
          ctx.fillStyle = h.color;
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius * pct, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        } else if (h.kind === "webTrap") {
          ctx.globalAlpha = Math.min(0.65, h.timer * 0.3);
          ctx.strokeStyle = "#14b8a6";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
          ctx.arc(h.x, h.y, h.radius * 0.55, 0, Math.PI * 2);
          for (let k = 0; k < 4; k++) {
            const a = (Math.PI * k) / 4;
            ctx.moveTo(h.x - Math.cos(a) * h.radius, h.y - Math.sin(a) * h.radius);
            ctx.lineTo(h.x + Math.cos(a) * h.radius, h.y + Math.sin(a) * h.radius);
          }
          ctx.stroke();
          ctx.globalAlpha = 1;
        } else if (h.kind === "valkyrieLine") {
          ctx.save();
          ctx.globalAlpha = 0.7;
          ctx.strokeStyle = "#00f0ff";
          ctx.lineWidth = h.width;
          ctx.setLineDash([12, 8]);
          ctx.beginPath();
          ctx.moveTo(h.x, h.y);
          ctx.lineTo(h.x + Math.cos(h.angle) * h.length, h.y + Math.sin(h.angle) * h.length);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        } else if (h.kind === "meteor") {
          const pct = 1 - h.timer / (h.maxTimer || 1);
          ctx.strokeStyle = h.color || "#ff3b5c";
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 0.25;
          ctx.fillStyle = h.color || "#ff3b5c";
          ctx.beginPath();
          ctx.arc(h.x, h.y, h.radius * pct, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }
      ctx.restore();
    }

    _drawCores(ctx) {
      for (const c of this.cores) {
        const s = 1 + Math.sin(c.pulse) * 0.14;
        vfx.drawGlowAt(ctx, c.x, c.y, c.radius * 2.5 * s, c.color, 0.52);
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = c.color;
        ctx.beginPath();
        ctx.arc(c.x, c.y, c.radius * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(c.x, c.y, c.radius * 0.42, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.textAlign = "center";
        ctx.font = '800 10px "Segoe UI", sans-serif';
        ctx.fillStyle = c.color;
        ctx.fillText(c.label, c.x, c.y - c.radius - 7);
        ctx.restore();
      }
    }

    _drawHitboxOverlay(ctx) {
      ctx.save();
      // Trụ năng lượng
      ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
      ctx.lineWidth = 2;
      for (const p of this.pillars) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Người chơi + Quạt tầm đánh cận chiến
      for (const f of this.fighters) {
        if (!f.alive) continue;
        ctx.strokeStyle = "#22c55e";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#22c55e";
        ctx.beginPath();
        ctx.arc(f.x, f.y, 3, 0, Math.PI * 2);
        ctx.fill();

        const isRanged = f.cls.ranged || (f.classId === "morph" && f.morphForm === "ranged");
        if (!isRanged && !f.downed) {
          ctx.strokeStyle = "rgba(34, 197, 94, 0.35)";
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(f.x, f.y);
          ctx.arc(f.x, f.y, f.cls.attackRange, f.angle - f.cls.attackArc * 0.5, f.angle + f.cls.attackArc * 0.5);
          ctx.closePath();
          ctx.stroke();
        }
      }

      // Quái & Boss
      for (const e of this.enemies) {
        ctx.strokeStyle = e.isBoss ? "#ff2e63" : "#fb7185";
        ctx.lineWidth = e.isBoss ? 2.6 : 1.8;
        ctx.beginPath();
        ctx.arc(e.x, e.y, e.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#ff2e63";
        ctx.beginPath();
        ctx.arc(e.x, e.y, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      // Đạn
      ctx.strokeStyle = "#fde047";
      ctx.lineWidth = 1.4;
      for (const pr of this.projectiles) {
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, pr.radius, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  window.addEventListener("DOMContentLoaded", () => {
    window.TBA.game = new GameEngine();
  });
})();
