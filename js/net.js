/* ==========================================================
   js/net.js — Mạng P2P WebRTC (PeerJS): Phòng 2+ Máy • Tối đa 6 Người
   Kiến trúc Host-Authoritative 30Hz Snapshot + 60FPS Lerp + VFX/Audio Sync
   ========================================================== */
(function () {
  window.TBA = window.TBA || {};

  const ROOM_PREFIX = "tba-neon6p-";
  const MAX_ROOM_PLAYERS = 6;
  const MAX_LOCAL_ONLINE = 3;

  // Cấu hình STUN (Google + Cloudflare) kèm TURN dự phòng miễn phí xuyên NAT/4G
  const RTC_CONFIG = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:stun.cloudflare.com:3478" },
      { urls: "stun:openrelay.metered.ca:80" },
      {
        urls: "turn:openrelay.metered.ca:80",
        username: "openrelayproject",
        credential: "openrelayproject"
      },
      {
        urls: "turn:openrelay.metered.ca:443",
        username: "openrelayproject",
        credential: "openrelayproject"
      },
      {
        urls: "turn:openrelay.metered.ca:443?transport=tcp",
        username: "openrelayproject",
        credential: "openrelayproject"
      }
    ]
  };

  function r1(n) {
    return Math.round((Number(n) || 0) * 10) / 10;
  }
  function r2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  class NetworkManager {
    constructor() {
      this.role = "offline"; // "offline" | "host" | "client"
      this.roomCode = "";
      this.statusText = "Ghép 2 máy khác mạng (mỗi máy 1–3 người, tổng tối đa 6 người)";
      this.busy = false;
      this.pingMs = 0;

      this.peer = null;
      this.hostConn = null; // dùng khi role === "client"
      this.clients = new Map(); // peerId -> { conn, label, slots: [{classId}], inputs: [], pingMs: 0, lastPingSent: 0 }
      this.nextGuestNum = 2;

      // Dữ liệu sảnh đồng bộ từ Host
      this.sharedLobby = null; // { mode, fillBots, entries: [{ globalSlot, ownerPeer, localSlot, machineTag, classId, isBot }] }

      // Hàng đợi sự kiện VFX/Audio/UI trên Host để đẩy xuống Client
      this.capturingEvents = false;
      this.outEvents = [];
      this._hooksInstalled = false;

      // Callbacks cho GameEngine gắn vào
      this.onStateChange = null;
      this.onLobbySync = null;
      this.onMatchStart = null;
      this.onSnapshot = null;
      this.onUpgradeSync = null;
      this.onUpgradeAction = null;
      this.onPauseSync = null;
      this.onResultSync = null;
      this.onBackToLobby = null;
      this.onClientDisconnectedMidMatch = null;
      this.onHostDisconnected = null;

      this._pingInterval = setInterval(() => this._tickPing(), 1500);
    }

    isOnline() {
      return this.role === "host" || this.role === "client";
    }

    isHost() {
      return this.role === "host";
    }

    isClient() {
      return this.role === "client";
    }

    maxRoomPlayers() {
      return MAX_ROOM_PLAYERS;
    }

    maxLocalOnline() {
      return MAX_LOCAL_ONLINE;
    }

    _notifyUI() {
      if (typeof this.onStateChange === "function") {
        this.onStateChange();
      }
    }

    ensurePeerLibrary() {
      if (typeof window.Peer === "function") return Promise.resolve();
      return new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js";
        const timer = setTimeout(() => {
          reject(new Error("Quá thời gian tải thư viện mạng PeerJS. Kiểm tra kết nối Internet!"));
        }, 8500);
        script.onload = () => {
          clearTimeout(timer);
          if (typeof window.Peer === "function") resolve();
          else reject(new Error("Không khởi tạo được PeerJS."));
        };
        script.onerror = () => {
          clearTimeout(timer);
          reject(new Error("Không thể tải PeerJS — hãy bật kết nối Internet để chơi Online!"));
        };
        document.head.appendChild(script);
      });
    }

    _genRoomCode() {
      // 5 chữ số dễ đọc, không bắt đầu bằng 0
      return String(Math.floor(10000 + Math.random() * 90000));
    }

    async createRoom(initialLocalSlots, mode = "coop", fillBots = false) {
      if (this.busy) return;
      this.leaveRoom(true);
      this.busy = true;
      this.statusText = "Đang khởi tạo phòng Online...";
      this._notifyUI();

      try {
        await this.ensurePeerLibrary();
      } catch (err) {
        this.busy = false;
        this.statusText = "⚠️ " + (err && err.message ? err.message : "Lỗi mạng");
        this._notifyUI();
        return;
      }

      const tryOpenWithCode = (attempt = 0) => {
        const code = this._genRoomCode();
        const peerId = ROOM_PREFIX + code;
        let peer;
        try {
          peer = new window.Peer(peerId, { config: RTC_CONFIG, debug: 0 });
        } catch (e) {
          this.busy = false;
          this.statusText = "⚠️ Trình duyệt không hỗ trợ WebRTC: " + e.message;
          this._notifyUI();
          return;
        }

        let opened = false;
        peer.on("open", () => {
          opened = true;
          this.peer = peer;
          this.role = "host";
          this.roomCode = code;
          this.busy = false;
          this.nextGuestNum = 2;
          this.clients.clear();
          this.hostLocalSlots = initialLocalSlots.slice(0, MAX_LOCAL_ONLINE);
          this.hostMode = mode;
          this.hostFillBots = !!fillBots;
          this.statusText = `Phòng đã mở! Gửi mã ${code} cho máy bạn để ghép vào (tối đa 6 người).`;
          this._rebuildAndBroadcastLobby();
          this._notifyUI();
        });

        peer.on("connection", (conn) => this._handleIncomingClient(conn));

        peer.on("error", (err) => {
          if (!opened && err && err.type === "unavailable-id" && attempt < 5) {
            try {
              peer.destroy();
            } catch (_) {}
            tryOpenWithCode(attempt + 1);
            return;
          }
          this.busy = false;
          this.statusText = "⚠️ Lỗi mạng P2P: " + (err && err.type ? err.type : "Không xác định");
          this._notifyUI();
        });
      };

      tryOpenWithCode(0);
    }

    async joinRoom(rawCode, initialLocalSlots) {
      const code = String(rawCode || "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");
      if (!code || code.length < 4) {
        this.statusText = "⚠️ Nhập đúng mã phòng 5 số của chủ phòng nhé!";
        this._notifyUI();
        return;
      }
      if (this.busy) return;
      this.leaveRoom(true);
      this.busy = true;
      this.statusText = `Đang kết nối tới phòng ${code}...`;
      this._notifyUI();

      try {
        await this.ensurePeerLibrary();
      } catch (err) {
        this.busy = false;
        this.statusText = "⚠️ " + (err && err.message ? err.message : "Lỗi mạng");
        this._notifyUI();
        return;
      }

      let peer;
      try {
        peer = new window.Peer({ config: RTC_CONFIG, debug: 0 });
      } catch (e) {
        this.busy = false;
        this.statusText = "⚠️ Không mở được WebRTC: " + e.message;
        this._notifyUI();
        return;
      }

      let connected = false;
      const connectTimeout = setTimeout(() => {
        if (!connected) {
          this.leaveRoom(true);
          this.statusText = `⚠️ Không tìm thấy phòng ${code} hoặc mạng bị chặn kết nối!`;
          this._notifyUI();
        }
      }, 11000);

      peer.on("open", () => {
        this.peer = peer;
        const conn = peer.connect(ROOM_PREFIX + code, { reliable: true, serialization: "json" });
        this.hostConn = conn;

        conn.on("open", () => {
          connected = true;
          clearTimeout(connectTimeout);
          this.role = "client";
          this.roomCode = code;
          this.busy = false;
          this.clientLocalSlots = initialLocalSlots.slice(0, MAX_LOCAL_ONLINE);
          this.statusText = `Đã nối với phòng ${code}! Đang đồng bộ sảnh...`;
          conn.send({
            t: "join",
            slots: this.clientLocalSlots
          });
          this._notifyUI();
        });

        conn.on("data", (msg) => this._handleMessageFromHost(msg));

        conn.on("close", () => {
          clearTimeout(connectTimeout);
          const wasClient = this.role === "client";
          this.leaveRoom(true);
          if (wasClient) {
            this.statusText = "⚠️ Chủ phòng đã đóng phòng hoặc mất kết nối.";
            if (typeof this.onHostDisconnected === "function") {
              this.onHostDisconnected();
            }
            this._notifyUI();
          }
        });

        conn.on("error", () => {
          clearTimeout(connectTimeout);
          this.leaveRoom(true);
          this.statusText = `⚠️ Lỗi đường truyền tới phòng ${code}.`;
          this._notifyUI();
        });
      });

      peer.on("error", (err) => {
        clearTimeout(connectTimeout);
        const notFound = err && err.type === "peer-unavailable";
        this.leaveRoom(true);
        this.statusText = notFound
          ? `⚠️ Không tồn tại phòng mã ${code}! Kiểm tra lại mã nhé.`
          : `⚠️ Lỗi kết nối (${err && err.type ? err.type : "network"}).`;
        this._notifyUI();
      });
    }

    leaveRoom(silent = false) {
      this.busy = false;
      this.capturingEvents = false;
      this.outEvents.length = 0;
      if (this.hostConn) {
        try {
          this.hostConn.close();
        } catch (_) {}
        this.hostConn = null;
      }
      for (const c of this.clients.values()) {
        try {
          c.conn.close();
        } catch (_) {}
      }
      this.clients.clear();
      if (this.peer) {
        try {
          this.peer.destroy();
        } catch (_) {}
        this.peer = null;
      }
      this.role = "offline";
      this.roomCode = "";
      this.pingMs = 0;
      this.sharedLobby = null;
      if (!silent) {
        this.statusText = "Đã rời phòng Online • Chế độ Offline 1–4P trên 1 máy.";
        this._notifyUI();
      }
    }

    /* ==================== HOST CONNECTION & LOBBY ==================== */
    _totalHumanCountOnHost(excludePeerId = null) {
      let total = (this.hostLocalSlots ? this.hostLocalSlots.length : 1);
      for (const [pid, cl] of this.clients.entries()) {
        if (pid === excludePeerId) continue;
        total += cl.slots.length;
      }
      return total;
    }

    _handleIncomingClient(conn) {
      conn.on("data", (msg) => {
        if (!msg || typeof msg !== "object") return;
        const pid = conn.peer;

        if (msg.t === "join") {
          const game = window.TBA.game;
          if (game && game.state !== "lobby") {
            conn.send({ t: "reject", reason: "Phòng đang trong trận đấu, chờ hết ván nhé!" });
            setTimeout(() => {
              try {
                conn.close();
              } catch (_) {}
            }, 250);
            return;
          }

          const reqSlots = Array.isArray(msg.slots) ? msg.slots.slice(0, MAX_LOCAL_ONLINE) : [{ classId: "gunner" }];
          if (reqSlots.length < 1) reqSlots.push({ classId: "gunner" });

          const curHumans = this._totalHumanCountOnHost(pid);
          const avail = MAX_ROOM_PLAYERS - curHumans;
          if (avail <= 0) {
            conn.send({ t: "reject", reason: "Phòng đã đủ tối đa 6 người chơi!" });
            setTimeout(() => {
              try {
                conn.close();
              } catch (_) {}
            }, 250);
            return;
          }

          const acceptedSlots = reqSlots.slice(0, avail);
          const guestLabel = `MÁY ${this.nextGuestNum++}`;
          const inputs = [
            this._emptyRemoteCtrl(),
            this._emptyRemoteCtrl(),
            this._emptyRemoteCtrl()
          ];

          this.clients.set(pid, {
            peerId: pid,
            conn,
            label: guestLabel,
            slots: acceptedSlots,
            inputs,
            pingMs: 20,
            lastPingSent: 0
          });

          conn.send({
            t: "joined",
            yourPeerId: pid,
            acceptedCount: acceptedSlots.length
          });

          this._updateHostStatusSummary();
          this._rebuildAndBroadcastLobby();
          this._notifyUI();
          return;
        }

        const cl = this.clients.get(pid);
        if (!cl) return;

        if (msg.t === "updateSlots") {
          const game = window.TBA.game;
          if (game && game.state !== "lobby") return;
          const req = Array.isArray(msg.slots) ? msg.slots.slice(0, MAX_LOCAL_ONLINE) : cl.slots;
          if (req.length < 1) return;
          const others = this._totalHumanCountOnHost(pid);
          const maxAllow = Math.max(1, Math.min(MAX_LOCAL_ONLINE, MAX_ROOM_PLAYERS - others));
          cl.slots = req.slice(0, maxAllow);
          if (req.length > maxAllow) {
            conn.send({
              t: "notice",
              text: `Phòng tối đa 6 người — máy bạn hiện giữ ${maxAllow} slot!`
            });
          }
          this._updateHostStatusSummary();
          this._rebuildAndBroadcastLobby();
          this._notifyUI();
        } else if (msg.t === "in") {
          // Nhận Input từ các người chơi trên máy Client
          const arr = msg.d;
          if (Array.isArray(arr)) {
            for (let i = 0; i < arr.length && i < MAX_LOCAL_ONLINE; i++) {
              const src = arr[i];
              if (!src) continue;
              const dst = cl.inputs[i];
              dst.moveX = Number(src[0]) || 0;
              dst.moveY = Number(src[1]) || 0;
              const mask = Number(src[2]) || 0;
              dst.attackDown = !!(mask & 1);
              if (mask & 2) dst.attackPressed = true;
              if (mask & 4) dst.dashPressed = true;
              if (mask & 8) dst.skillPressed = true;
              if (mask & 16) dst.ultPressed = true;
            }
          }
        } else if (msg.t === "upgAct") {
          if (typeof this.onUpgradeAction === "function") {
            this.onUpgradeAction(pid, msg);
          }
        } else if (msg.t === "ping") {
          conn.send({ t: "pong", ts: msg.ts });
        } else if (msg.t === "pong") {
          cl.pingMs = Math.max(1, Math.round(performance.now() - (Number(msg.ts) || 0)));
          this._recomputeHostPing();
        }
      });

      const onDrop = () => {
        const pid = conn.peer;
        if (!this.clients.has(pid)) return;
        const cl = this.clients.get(pid);
        this.clients.delete(pid);
        this._recomputeHostPing();
        this._updateHostStatusSummary();

        const game = window.TBA.game;
        if (game && game.state !== "lobby") {
          if (typeof this.onClientDisconnectedMidMatch === "function") {
            this.onClientDisconnectedMidMatch(pid, cl ? cl.label : "Máy khách");
          }
        } else {
          this._rebuildAndBroadcastLobby();
        }
        this._notifyUI();
      };

      conn.on("close", onDrop);
      conn.on("error", onDrop);
    }

    _emptyRemoteCtrl() {
      return {
        moveX: 0,
        moveY: 0,
        attackDown: false,
        attackPressed: false,
        dashPressed: false,
        skillPressed: false,
        ultPressed: false
      };
    }

    getRemoteInput(peerId, localSlot) {
      const cl = this.clients.get(peerId);
      if (!cl || !cl.inputs[localSlot]) return this._emptyRemoteCtrl();
      return cl.inputs[localSlot];
    }

    consumeRemoteEdgeInputs() {
      for (const cl of this.clients.values()) {
        for (let i = 0; i < cl.inputs.length; i++) {
          const inp = cl.inputs[i];
          inp.attackPressed = false;
          inp.dashPressed = false;
          inp.skillPressed = false;
          inp.ultPressed = false;
        }
      }
    }

    _updateHostStatusSummary() {
      if (!this.isHost()) return;
      const machines = 1 + this.clients.size;
      const humans = this._totalHumanCountOnHost();
      if (this.clients.size === 0) {
        this.statusText = `Đang chờ máy bạn nhập mã ${this.roomCode}... (${humans}/6 người)`;
      } else {
        this.statusText = `Đã ghép ${machines} máy • Tổng ${humans}/6 người chơi sẵn sàng!`;
      }
    }

    _recomputeHostPing() {
      if (this.clients.size === 0) {
        this.pingMs = 0;
        return;
      }
      let sum = 0;
      for (const cl of this.clients.values()) sum += cl.pingMs || 15;
      this.pingMs = Math.round(sum / this.clients.size);
    }

    hostUpdateConfig(localSlots, mode, fillBots) {
      if (!this.isHost()) return { ok: true, count: localSlots.length };
      const others = this._totalHumanCountOnHost("__none__") - (this.hostLocalSlots ? this.hostLocalSlots.length : 0);
      const maxAllow = Math.max(1, Math.min(MAX_LOCAL_ONLINE, MAX_ROOM_PLAYERS - others));
      this.hostLocalSlots = localSlots.slice(0, maxAllow);
      this.hostMode = mode;
      this.hostFillBots = !!fillBots;
      this._updateHostStatusSummary();
      this._rebuildAndBroadcastLobby();
      return { ok: localSlots.length <= maxAllow, count: this.hostLocalSlots.length, maxAllow };
    }

    clientUpdateSlots(localSlots) {
      if (!this.isClient()) return;
      this.clientLocalSlots = localSlots.slice(0, MAX_LOCAL_ONLINE);
      if (this.hostConn && this.hostConn.open) {
        this.hostConn.send({
          t: "updateSlots",
          slots: this.clientLocalSlots
        });
      }
    }

    _rebuildAndBroadcastLobby() {
      if (!this.isHost()) return;
      const entries = [];
      let g = 0;

      // 1. Các slot của máy Chủ Phòng
      const hSlots = this.hostLocalSlots || [{ classId: "fire" }];
      for (let i = 0; i < hSlots.length && g < MAX_ROOM_PLAYERS; i++) {
        entries.push({
          globalSlot: g++,
          ownerPeer: "host",
          localSlot: i,
          machineTag: "MÁY CHỦ",
          classId: hSlots[i].classId || "fire",
          isBot: false
        });
      }

      // 2. Các slot của các máy Khách đã ghép
      for (const [pid, cl] of this.clients.entries()) {
        for (let i = 0; i < cl.slots.length && g < MAX_ROOM_PLAYERS; i++) {
          entries.push({
            globalSlot: g++,
            ownerPeer: pid,
            localSlot: i,
            machineTag: cl.label,
            classId: cl.slots[i].classId || "lightning",
            isBot: false
          });
        }
      }

      // 3. Bot bổ sung nếu bật Lấp Bot (hoặc PvP mới chỉ có 1 người duy nhất)
      const botClasses = ["ice", "gunner", "wind", "holy", "morph", "void"];
      const minNeeded = this.hostMode === "pvp" ? 2 : 1;
      const targetCount = this.hostFillBots ? MAX_ROOM_PLAYERS : Math.max(entries.length, minNeeded);
      let bIdx = 0;
      while (entries.length < targetCount && g < MAX_ROOM_PLAYERS) {
        entries.push({
          globalSlot: g++,
          ownerPeer: "bot",
          localSlot: -1,
          machineTag: "BOT AI",
          classId: botClasses[bIdx++ % botClasses.length],
          isBot: true
        });
      }

      this.sharedLobby = {
        roomCode: this.roomCode,
        mode: this.hostMode,
        fillBots: this.hostFillBots,
        machineCount: 1 + this.clients.size,
        entries
      };

      this.broadcast({
        t: "lobby",
        lobby: this.sharedLobby
      });

      if (typeof this.onLobbySync === "function") {
        this.onLobbySync(this.sharedLobby);
      }
    }

    broadcast(payload) {
      if (!this.isHost()) return;
      for (const cl of this.clients.values()) {
        if (cl.conn && cl.conn.open) {
          try {
            cl.conn.send(payload);
          } catch (_) {}
        }
      }
    }

    sendToHost(payload) {
      if (this.isClient() && this.hostConn && this.hostConn.open) {
        try {
          this.hostConn.send(payload);
        } catch (_) {}
      }
    }

    /* ==================== CLIENT MESSAGE HANDLER ==================== */
    _handleMessageFromHost(msg) {
      if (!msg || typeof msg !== "object") return;
      if (msg.t === "reject") {
        const reason = msg.reason || "Không thể vào phòng.";
        this.leaveRoom(true);
        this.statusText = "⚠️ " + reason;
        this._notifyUI();
      } else if (msg.t === "joined") {
        this.myPeerId = msg.yourPeerId;
        if (typeof msg.acceptedCount === "number" && this.clientLocalSlots && this.clientLocalSlots.length > msg.acceptedCount) {
          this.clientLocalSlots = this.clientLocalSlots.slice(0, msg.acceptedCount);
        }
        this._notifyUI();
      } else if (msg.t === "notice") {
        this.statusText = "ℹ️ " + (msg.text || "");
        this._notifyUI();
      } else if (msg.t === "lobby") {
        this.sharedLobby = msg.lobby;
        if (this.sharedLobby) {
          const humans = this.sharedLobby.entries.filter((e) => !e.isBot).length;
          this.statusText = `Đã ghép ${this.sharedLobby.machineCount} máy • Tổng ${humans}/6 người chơi trong phòng`;
        }
        if (typeof this.onLobbySync === "function") {
          this.onLobbySync(this.sharedLobby);
        }
        this._notifyUI();
      } else if (msg.t === "start") {
        if (typeof this.onMatchStart === "function") {
          this.onMatchStart(msg);
        }
      } else if (msg.t === "snap") {
        if (typeof this.onSnapshot === "function") {
          this.onSnapshot(msg);
        }
      } else if (msg.t === "upgState") {
        if (typeof this.onUpgradeSync === "function") {
          this.onUpgradeSync(msg);
        }
      } else if (msg.t === "pause") {
        if (typeof this.onPauseSync === "function") {
          this.onPauseSync(!!msg.paused);
        }
      } else if (msg.t === "result") {
        if (typeof this.onResultSync === "function") {
          this.onResultSync(msg);
        }
      } else if (msg.t === "backLobby") {
        if (typeof this.onBackToLobby === "function") {
          this.onBackToLobby();
        }
      } else if (msg.t === "ping") {
        this.sendToHost({ t: "pong", ts: msg.ts });
      } else if (msg.t === "pong") {
        this.pingMs = Math.max(1, Math.round(performance.now() - (Number(msg.ts) || 0)));
        this._notifyUI();
      }
    }

    _tickPing() {
      const now = performance.now();
      if (this.isClient() && this.hostConn && this.hostConn.open) {
        this.sendToHost({ t: "ping", ts: now });
      } else if (this.isHost()) {
        for (const cl of this.clients.values()) {
          if (cl.conn && cl.conn.open) {
            try {
              cl.conn.send({ t: "ping", ts: now });
            } catch (_) {}
          }
        }
      }
    }

    /* ==================== VFX & AUDIO REPLICATION HOOKS ==================== */
    pushCustomEvent(ev) {
      if (this.role === "host" && this.capturingEvents && this.clients.size > 0) {
        if (this.outEvents.length < 90) {
          this.outEvents.push(ev);
        }
      }
    }

    flushOutEvents() {
      if (this.outEvents.length === 0) return null;
      const copy = this.outEvents.slice();
      this.outEvents.length = 0;
      return copy;
    }

    installEventHooks(vfx, audio) {
      if (this._hooksInstalled) return;
      this._hooksInstalled = true;
      const self = this;
      const shouldCap = (important = true) => {
        if (self.role !== "host" || !self.capturingEvents || self.clients.size === 0) return false;
        return important ? self.outEvents.length < 85 : self.outEvents.length < 44;
      };

      const wrapVfx = (method, code, important, mapper) => {
        const orig = vfx[method].bind(vfx);
        vfx["_" + method] = orig;
        vfx[method] = function (...args) {
          if (shouldCap(important)) {
            self.outEvents.push([code, ...mapper(args)]);
          }
          return orig(...args);
        };
      };

      wrapVfx("addSlash", "sl", true, (a) => [r1(a[0]), r1(a[1]), r2(a[2]), r1(a[3]), r2(a[4]), a[5], a[6], r1(a[7]), r2(a[8])]);
      wrapVfx("addRing", "rg", true, (a) => [r1(a[0]), r1(a[1]), r1(a[2]), r1(a[3]), a[4], r1(a[5]), r2(a[6]), r2(a[7] || 0)]);
      wrapVfx("addLightning", "lt", true, (a) => [r1(a[0]), r1(a[1]), r1(a[2]), r1(a[3]), a[4], r2(a[5]), a[6] || 6, r1(a[7] || 4)]);
      wrapVfx("addText", "tx", true, (a) => [r1(a[0]), r1(a[1]), String(a[2] || ""), a[3] || "#fff", a[4] || 18, r2(a[5] || 0.7)]);
      wrapVfx("addStarFlare", "sf", false, (a) => [r1(a[0]), r1(a[1]), r1(a[2] || 28), a[3] || "#fef08a", r2(a[4] || 0.09)]);
      wrapVfx("addGlow", "gl", false, (a) => [r1(a[0]), r1(a[1]), r1(a[2]), a[3], r2(a[4] || 0.35)]);
      wrapVfx("burst", "bs", false, (a) => [r1(a[0]), r1(a[1]), Math.min(18, a[2] || 6), a[3], r1(a[4] || 80), r1(a[5] || 300), r1(a[6] || 2.5), r1(a[7] || 5.5), r2(a[8] || 0.38), a[9] || "circle"]);
      wrapVfx("sparks", "sp", false, (a) => [r1(a[0]), r1(a[1]), r2(a[2]), Math.min(14, a[3] || 6), a[4], r2(a[5] || 0.7), r1(a[6] || 360)]);
      wrapVfx("flash", "fl", true, (a) => [a[0] || "#ffffff", r2(a[1] || 0.25)]);
      wrapVfx("addShake", "sh", false, (a) => [r1(a[0])]);
      wrapVfx("triggerSlowMo", "sm", true, (a) => [r2(a[0]), r2(a[1] || 0.28)]);
      wrapVfx("triggerVignette", "vg", true, (a) => [a[0] || "#000000", r2(a[1] || 0.6)]);

      const soundMethods = [
        "playSlash",
        "playHit",
        "playClash",
        "playDash",
        "playLightning",
        "playIce",
        "playVoid",
        "playExplosion",
        "playUltimate",
        "playSynergy",
        "playPickup",
        "playRevive",
        "playWallSlam",
        "playKO",
        "playStart",
        "playShot",
        "playWind",
        "playHeal"
      ];
      soundMethods.forEach((m, idx) => {
        if (typeof audio[m] !== "function") return;
        const orig = audio[m].bind(audio);
        audio["_" + m] = orig;
        audio[m] = function (...args) {
          if (shouldCap(true)) {
            self.outEvents.push(["au", idx, ...args]);
          }
          return orig(...args);
        };
      });
      this._soundMethods = soundMethods;
    }

    replayEvents(events, vfx, audio, game) {
      if (!Array.isArray(events)) return;
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (!Array.isArray(ev) || ev.length === 0) continue;
        const code = ev[0];
        if (code === "sl" && vfx._addSlash) vfx._addSlash(ev[1], ev[2], ev[3], ev[4], ev[5], ev[6], ev[7], ev[8], ev[9]);
        else if (code === "rg" && vfx._addRing) vfx._addRing(ev[1], ev[2], ev[3], ev[4], ev[5], ev[6], ev[7], ev[8]);
        else if (code === "lt" && vfx._addLightning) vfx._addLightning(ev[1], ev[2], ev[3], ev[4], ev[5], ev[6], ev[7], ev[8]);
        else if (code === "tx" && vfx._addText) vfx._addText(ev[1], ev[2], ev[3], ev[4], ev[5], ev[6]);
        else if (code === "sf" && vfx._addStarFlare) vfx._addStarFlare(ev[1], ev[2], ev[3], ev[4], ev[5]);
        else if (code === "gl" && vfx._addGlow) vfx._addGlow(ev[1], ev[2], ev[3], ev[4], ev[5]);
        else if (code === "bs" && vfx._burst) vfx._burst(ev[1], ev[2], ev[3], ev[4], ev[5], ev[6], ev[7], ev[8], ev[9], ev[10]);
        else if (code === "sp" && vfx._sparks) vfx._sparks(ev[1], ev[2], ev[3], ev[4], ev[5], ev[6], ev[7]);
        else if (code === "fl" && vfx._flash) vfx._flash(ev[1], ev[2]);
        else if (code === "sh" && vfx._addShake) vfx._addShake(ev[1]);
        else if (code === "sm" && vfx._triggerSlowMo) vfx._triggerSlowMo(ev[1], ev[2]);
        else if (code === "vg" && vfx._triggerVignette) vfx._triggerVignette(ev[1], ev[2]);
        else if (code === "au" && this._soundMethods) {
          const m = this._soundMethods[ev[1]];
          if (m && audio["_" + m]) audio["_" + m](ev[2], ev[3]);
        } else if (code === "an" && game) {
          game._announceLocal(ev[1], ev[2], ev[3]);
        } else if (code === "ct" && game) {
          game._showCutinLocal(ev[1], ev[2], ev[3]);
        }
      }
    }
  }

  window.TBA.net = new NetworkManager();
})();
