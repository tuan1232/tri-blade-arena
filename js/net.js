/* ==========================================================
   js/net.js — Mạng Hybrid v3: Dual-Channel WebRTC P2P (Raw UDP + Reliable) + WSS Relay
   - Hàng đợi ICE (Pending Candidates) + Sid chống rớt kết nối P2P 100%
   - Tách kênh UDP không trễ (unordered, maxRetransmits:0) cho vị trí & di chuyển
   ========================================================== */
(function () {
  window.TBA = window.TBA || {};

  const TOPIC_ROOT = "tba-neon6p-v3";
  const MAX_ROOM_PLAYERS = 6;
  const MAX_LOCAL_ONLINE = 3;

  const WSS_BROKERS = [
    "wss://broker.emqx.io:8084/mqtt",
    "wss://mqtt-dashboard.com:8884/mqtt",
    "wss://broker-cn.emqx.io:8084/mqtt"
  ];

  // STUN tốc độ cao + pre-pool 4 ICE candidates sẵn sàng ngay khi tạo PC
  const RTC_CONFIG = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:stun2.l.google.com:19302" },
      { urls: "stun:stun.cloudflare.com:3478" }
    ],
    iceCandidatePoolSize: 4
  };

  function r1(n) {
    return Math.round((Number(n) || 0) * 10) / 10;
  }
  function r2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }
  function randId(len = 8) {
    return Math.random().toString(36).slice(2, 2 + len);
  }

  class NetworkManager {
    constructor() {
      this.role = "offline"; // "offline" | "host" | "client"
      this.roomCode = "";
      this.statusText = "Ghép 2 máy khác mạng (mỗi máy 1–3 người, tổng tối đa 6 người)";
      this.busy = false;
      this.pingMs = 0;
      this.transportMode = "relay"; // "relay" | "p2p"

      this.myPeerId = "p-" + randId(8);
      this.mqtt = null;
      this.brokerIdx = 0;

      // Client WebRTC state (có hàng đợi ICE chống lỗi đến trước Offer!)
      this.hostAliveAt = 0;
      this.hostPc = null;
      this.hostDcRel = null;
      this.hostDcFast = null;
      this.hostDcOpen = false;
      this.hostDcFastOpen = false;
      this.clientRtcSid = "";
      this.clientRemoteDescSet = false;
      this.clientPendingIce = [];
      this._joinRetryTimer = null;

      // Host state: peerId -> client record
      this.clients = new Map();
      this.nextGuestNum = 2;

      this.sharedLobby = null;

      // Hàng đợi sự kiện VFX/Audio/UI trên Host
      this.capturingEvents = false;
      this.outEvents = [];
      this._hooksInstalled = false;

      // Callbacks cho GameEngine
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

      this._pingInterval = setInterval(() => this._tickHeartbeat(), 1200);
      window.addEventListener("beforeunload", () => {
        if (this.isOnline()) this.leaveRoom(true);
      });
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

    isDirectP2P() {
      if (this.isClient()) return this.hostDcOpen;
      if (this.isHost()) {
        if (this.clients.size === 0) return false;
        for (const cl of this.clients.values()) {
          if (!cl.dcOpen) return false;
        }
        return true;
      }
      return false;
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

    ensureMqttLibrary() {
      if (window.mqtt && typeof window.mqtt.connect === "function") return Promise.resolve();
      return new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://unpkg.com/mqtt@5.10.3/dist/mqtt.min.js";
        const timer = setTimeout(() => {
          reject(new Error("Quá thời gian tải thư viện mạng. Kiểm tra kết nối Internet!"));
        }, 8000);
        script.onload = () => {
          clearTimeout(timer);
          if (window.mqtt && typeof window.mqtt.connect === "function") resolve();
          else reject(new Error("Không khởi tạo được thư viện kết nối phòng."));
        };
        script.onerror = () => {
          clearTimeout(timer);
          reject(new Error("Không thể tải thư viện mạng — hãy bật kết nối Internet!"));
        };
        document.head.appendChild(script);
      });
    }

    _genRoomCodeForBroker(bIdx) {
      const tail = String(Math.floor(1000 + Math.random() * 9000));
      const head = bIdx === 1 ? "8" : bIdx === 2 ? "9" : String(1 + Math.floor(Math.random() * 7));
      return head + tail;
    }

    _brokerIdxFromCode(code) {
      const first = code.charAt(0);
      if (first === "8") return 1;
      if (first === "9") return 2;
      return 0;
    }

    _topicC2H(code) {
      return `${TOPIC_ROOT}/${code}/c2h`;
    }

    _topicH2C(code, clientId) {
      return `${TOPIC_ROOT}/${code}/h2c/${clientId}`;
    }

    _connectBroker(bIdx, timeoutMs = 5500) {
      return new Promise((resolve, reject) => {
        const url = WSS_BROKERS[bIdx] || WSS_BROKERS[0];
        const client = window.mqtt.connect(url, {
          clientId: "tba_" + this.myPeerId + "_" + randId(4),
          clean: true,
          connectTimeout: timeoutMs,
          reconnectPeriod: 2000,
          keepalive: 25
        });

        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try {
              client.end(true);
            } catch (_) {}
            reject(new Error("Timeout kết nối trạm " + bIdx));
          }
        }, timeoutMs);

        client.once("connect", () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(client);
        });

        client.once("error", (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            client.end(true);
          } catch (_) {}
          reject(err || new Error("Lỗi kết nối WSS"));
        });
      });
    }

    /* ==================== TẠO PHÒNG (HOST) ==================== */
    async createRoom(initialLocalSlots, mode = "coop", fillBots = false) {
      if (this.busy) return;
      this.leaveRoom(true);
      this.busy = true;
      this.myPeerId = "host-" + randId(6);
      this.statusText = "Đang mở phòng Online xuyên mạng...";
      this._notifyUI();

      try {
        await this.ensureMqttLibrary();
      } catch (err) {
        this.busy = false;
        this.statusText = "⚠️ " + (err && err.message ? err.message : "Lỗi tải mạng");
        this._notifyUI();
        return;
      }

      let connectedClient = null;
      let chosenIdx = 0;
      for (let b = 0; b < WSS_BROKERS.length; b++) {
        try {
          this.statusText = b === 0 ? "Đang kết nối máy chủ ghép phòng..." : `Đang chuyển sang trạm dự phòng #${b + 1}...`;
          this._notifyUI();
          connectedClient = await this._connectBroker(b, 5500);
          chosenIdx = b;
          break;
        } catch (_) {}
      }

      if (!connectedClient) {
        this.busy = false;
        this.statusText = "⚠️ Không thể kết nối máy chủ ghép phòng — kiểm tra mạng hoặc tường lửa!";
        this._notifyUI();
        return;
      }

      const code = this._genRoomCodeForBroker(chosenIdx);
      const c2hTopic = this._topicC2H(code);

      connectedClient.subscribe(c2hTopic, { qos: 0 }, (err) => {
        if (err) {
          try {
            connectedClient.end(true);
          } catch (_) {}
          this.busy = false;
          this.statusText = "⚠️ Lỗi đăng ký kênh phòng Online.";
          this._notifyUI();
          return;
        }

        this.mqtt = connectedClient;
        this.brokerIdx = chosenIdx;
        this.role = "host";
        this.roomCode = code;
        this.busy = false;
        this.nextGuestNum = 2;
        this.clients.clear();
        this.hostLocalSlots = initialLocalSlots.slice(0, MAX_LOCAL_ONLINE);
        this.hostMode = mode;
        this.hostFillBots = !!fillBots;
        this.statusText = `Phòng ${code} đã mở! Gửi mã 5 số này cho bạn (tối đa 6 người).`;

        connectedClient.on("message", (topic, payload) => {
          if (topic !== c2hTopic) return;
          let msg = null;
          try {
            msg = JSON.parse(payload.toString());
          } catch (_) {
            return;
          }
          if (msg && msg.cid) {
            this._onHostReceiveMessage(msg.cid, msg);
          }
        });

        this._rebuildAndBroadcastLobby();
        this._notifyUI();
      });
    }

    /* ==================== VÀO PHÒNG (CLIENT) ==================== */
    async joinRoom(rawCode, initialLocalSlots) {
      const code = String(rawCode || "")
        .trim()
        .replace(/[^0-9]/g, "");
      if (!code || code.length !== 5) {
        this.statusText = "⚠️ Hãy nhập đúng mã phòng gồm 5 chữ số của Chủ phòng!";
        this._notifyUI();
        return;
      }
      if (this.busy) return;
      this.leaveRoom(true);
      this.busy = true;
      this.myPeerId = "cl-" + randId(7);
      this.statusText = `Đang kết nối vào phòng ${code}...`;
      this._notifyUI();

      try {
        await this.ensureMqttLibrary();
      } catch (err) {
        this.busy = false;
        this.statusText = "⚠️ " + (err && err.message ? err.message : "Lỗi mạng");
        this._notifyUI();
        return;
      }

      const bIdx = this._brokerIdxFromCode(code);
      let connectedClient = null;
      try {
        connectedClient = await this._connectBroker(bIdx, 6500);
      } catch (_) {
        this.busy = false;
        this.statusText = "⚠️ Không nối được trạm ghép phòng — hãy thử bấm Vào Phòng lại!";
        this._notifyUI();
        return;
      }

      const myTopic = this._topicH2C(code, this.myPeerId);
      const c2hTopic = this._topicC2H(code);

      connectedClient.subscribe(myTopic, { qos: 0 }, (err) => {
        if (err) {
          try {
            connectedClient.end(true);
          } catch (_) {}
          this.busy = false;
          this.statusText = "⚠️ Không đăng ký được kênh nhận dữ liệu phòng.";
          this._notifyUI();
          return;
        }

        this.mqtt = connectedClient;
        this.brokerIdx = bIdx;
        this.roomCode = code;
        this.clientLocalSlots = initialLocalSlots.slice(0, MAX_LOCAL_ONLINE);
        let joinedDone = false;

        connectedClient.on("message", (topic, payload) => {
          if (topic !== myTopic) return;
          let msg = null;
          try {
            msg = JSON.parse(payload.toString());
          } catch (_) {
            return;
          }
          if (!msg) return;
          if (!joinedDone && (msg.t === "joined" || msg.t === "reject")) {
            joinedDone = true;
            if (this._joinRetryTimer) {
              clearInterval(this._joinRetryTimer);
              this._joinRetryTimer = null;
            }
          }
          this._handleMessageFromHost(msg);
        });

        const sendJoinReq = () => {
          if (!this.mqtt || joinedDone) return;
          this.mqtt.publish(
            c2hTopic,
            JSON.stringify({
              t: "join",
              cid: this.myPeerId,
              slots: this.clientLocalSlots
            }),
            { qos: 0 }
          );
        };

        sendJoinReq();
        let tries = 1;
        this._joinRetryTimer = setInterval(() => {
          if (joinedDone) {
            clearInterval(this._joinRetryTimer);
            this._joinRetryTimer = null;
            return;
          }
          tries++;
          if (tries > 5) {
            clearInterval(this._joinRetryTimer);
            this._joinRetryTimer = null;
            this.leaveRoom(true);
            this.statusText = `⚠️ Không tìm thấy phòng ${code} (kiểm tra Chủ phòng đã Ctrl+F5 lên bản mới chưa nhé)!`;
            this._notifyUI();
            return;
          }
          this.statusText = `Đang tìm Chủ phòng ${code} (lần thử ${tries}/5)...`;
          this._notifyUI();
          sendJoinReq();
        }, 1400);
      });
    }

    leaveRoom(silent = false) {
      this.busy = false;
      this.capturingEvents = false;
      this.outEvents.length = 0;
      if (this._joinRetryTimer) {
        clearInterval(this._joinRetryTimer);
        this._joinRetryTimer = null;
      }

      if (this.mqtt && this.roomCode) {
        try {
          if (this.role === "client") {
            this.mqtt.publish(this._topicC2H(this.roomCode), JSON.stringify({ t: "bye", cid: this.myPeerId }), { qos: 0 });
          } else if (this.role === "host") {
            for (const pid of this.clients.keys()) {
              this.mqtt.publish(this._topicH2C(this.roomCode, pid), JSON.stringify({ t: "hostClose" }), { qos: 0 });
            }
          }
        } catch (_) {}
      }

      this._closeClientP2P();
      for (const cl of this.clients.values()) {
        this._closeHostPeerP2P(cl);
      }
      this.clients.clear();

      if (this.mqtt) {
        try {
          this.mqtt.end(true);
        } catch (_) {}
        this.mqtt = null;
      }

      this.role = "offline";
      this.roomCode = "";
      this.pingMs = 0;
      this.transportMode = "relay";
      this.sharedLobby = null;
      if (!silent) {
        this.statusText = "Đã rời phòng Online • Chế độ Offline 1–4P trên 1 máy.";
        this._notifyUI();
      }
    }

    /* ==================== DUAL-CHANNEL WEBRTC P2P (CÓ HÀNG ĐỢI ICE CHUẨN) ==================== */
    _closeClientP2P() {
      this.hostDcOpen = false;
      this.hostDcFastOpen = false;
      this.clientRemoteDescSet = false;
      this.clientPendingIce = [];
      if (this.hostDcFast) {
        try {
          this.hostDcFast.close();
        } catch (_) {}
        this.hostDcFast = null;
      }
      if (this.hostDcRel) {
        try {
          this.hostDcRel.close();
        } catch (_) {}
        this.hostDcRel = null;
      }
      if (this.hostPc) {
        try {
          this.hostPc.close();
        } catch (_) {}
        this.hostPc = null;
      }
    }

    _closeHostPeerP2P(cl) {
      if (!cl) return;
      cl.dcOpen = false;
      cl.dcFastOpen = false;
      cl.remoteDescSet = false;
      cl.pendingIce = [];
      if (cl.retryTimer) {
        clearTimeout(cl.retryTimer);
        cl.retryTimer = null;
      }
      if (cl.dcFast) {
        try {
          cl.dcFast.close();
        } catch (_) {}
        cl.dcFast = null;
      }
      if (cl.dcRel) {
        try {
          cl.dcRel.close();
        } catch (_) {}
        cl.dcRel = null;
      }
      if (cl.pc) {
        try {
          cl.pc.close();
        } catch (_) {}
        cl.pc = null;
      }
    }

    _startHostWebRtcUpgrade(cl, attempt = 1) {
      if (typeof window.RTCPeerConnection !== "function" || !this.isHost()) return;
      this._closeHostPeerP2P(cl);

      const sid = randId(6);
      cl.rtcSid = sid;
      cl.remoteDescSet = false;
      cl.pendingIce = [];

      try {
        const pc = new window.RTCPeerConnection(RTC_CONFIG);
        cl.pc = pc;

        // Kênh 1: Tin cậy (Lobby, Sự kiện chém/âm thanh, Nâng cấp, Kết quả)
        const dcRel = pc.createDataChannel("tba-rel", { ordered: true });
        cl.dcRel = dcRel;
        dcRel.onopen = () => {
          cl.dcOpen = true;
          // Đo ping ngay lập tức trên kênh P2P mới để thấy ping giảm về 15-30ms!
          this._sendToClient(cl, { t: "ping", ts: performance.now() });
          this._notifyUI();
        };
        dcRel.onclose = () => {
          cl.dcOpen = false;
          this._notifyUI();
        };
        dcRel.onerror = () => {
          cl.dcOpen = false;
        };
        dcRel.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg) this._onHostReceiveMessage(cl.peerId, msg);
          } catch (_) {}
        };

        // Kênh 2: Raw UDP tốc độ tối đa (Không nghẽn hàng đợi TCP Head-of-Line cho vị trí & di chuyển!)
        const dcFast = pc.createDataChannel("tba-fast", { ordered: false, maxRetransmits: 0 });
        cl.dcFast = dcFast;
        dcFast.onopen = () => {
          cl.dcFastOpen = true;
        };
        dcFast.onclose = () => {
          cl.dcFastOpen = false;
        };
        dcFast.onerror = () => {
          cl.dcFastOpen = false;
        };
        dcFast.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg) this._onHostReceiveMessage(cl.peerId, msg);
          } catch (_) {}
        };

        pc.onicecandidate = (ev) => {
          if (ev.candidate && cl.rtcSid === sid) {
            const candObj = ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate;
            this._sendViaRelayToClient(cl.peerId, { t: "rtcIce", sid, cand: candObj });
          }
        };

        // Cũng gửi lại Offer hoàn chỉnh khi gom xong ICE (dự phòng trường hợp gói Trickle ICE đến lệch thứ tự trên MQTT)
        let fullSent = false;
        pc.onicegatheringstatechange = () => {
          if (!fullSent && pc.iceGatheringState === "complete" && pc.localDescription && !cl.dcOpen && cl.rtcSid === sid) {
            fullSent = true;
            this._sendViaRelayToClient(cl.peerId, { t: "rtcOfferFull", sid, sdp: pc.localDescription });
          }
        };

        pc.createOffer()
          .then((offer) => pc.setLocalDescription(offer))
          .then(() => {
            if (cl.rtcSid === sid) {
              this._sendViaRelayToClient(cl.peerId, { t: "rtcOffer", sid, sdp: pc.localDescription });
            }
          })
          .catch(() => {});

        // Tự thử lại 1 lần nếu mạng giật lúc bắt tay đầu
        if (attempt < 2) {
          cl.retryTimer = setTimeout(() => {
            if (this.isHost() && this.clients.get(cl.peerId) === cl && !cl.dcOpen) {
              this._startHostWebRtcUpgrade(cl, attempt + 1);
            }
          }, 5000);
        }
      } catch (_) {}
    }

    _handleClientWebRtcSignal(msg) {
      if (typeof window.RTCPeerConnection !== "function") return;
      const sid = msg.sid || "";

      // Nếu ICE candidate tới TRƯỚC cả rtcOffer trên đường MQTT -> cất vào hàng đợi thay vì làm rơi!
      if (msg.t === "rtcIce" && msg.cand) {
        if (sid && this.clientRtcSid && sid !== this.clientRtcSid) return;
        if (!this.hostPc || !this.clientRemoteDescSet) {
          this.clientPendingIce.push({ sid, cand: msg.cand });
        } else {
          this.hostPc.addIceCandidate(new window.RTCIceCandidate(msg.cand)).catch(() => {});
        }
        return;
      }

      if (msg.t === "rtcOfferFull" && msg.sdp) {
        // Chỉ dùng bản Full SDP dự phòng nếu chưa mở được P2P từ bản Offer đầu
        if (this.hostDcOpen || (this.hostPc && this.clientRtcSid === sid && this.clientRemoteDescSet)) {
          return;
        }
        msg.t = "rtcOffer";
      }

      if (msg.t === "rtcOffer" && msg.sdp) {
        const savedIce = this.clientPendingIce.filter((x) => !x.sid || x.sid === sid).map((x) => x.cand);
        this._closeClientP2P();
        this.clientRtcSid = sid;
        this.clientPendingIce = savedIce.map((cand) => ({ sid, cand }));

        try {
          const pc = new window.RTCPeerConnection(RTC_CONFIG);
          this.hostPc = pc;

          pc.ondatachannel = (ev) => {
            const dc = ev.channel;
            if (dc.label === "tba-fast") {
              this.hostDcFast = dc;
              dc.onopen = () => {
                this.hostDcFastOpen = true;
              };
              dc.onclose = () => {
                this.hostDcFastOpen = false;
              };
              dc.onerror = () => {
                this.hostDcFastOpen = false;
              };
              dc.onmessage = (e) => {
                try {
                  const data = JSON.parse(e.data);
                  if (data) this._handleMessageFromHost(data);
                } catch (_) {}
              };
            } else {
              this.hostDcRel = dc;
              dc.onopen = () => {
                this.hostDcOpen = true;
                this.transportMode = "p2p";
                this.sendToHost({ t: "ping", ts: performance.now() });
                this._notifyUI();
              };
              dc.onclose = () => {
                this.hostDcOpen = false;
                this.transportMode = "relay";
                this._notifyUI();
              };
              dc.onerror = () => {
                this.hostDcOpen = false;
                this.transportMode = "relay";
              };
              dc.onmessage = (e) => {
                try {
                  const data = JSON.parse(e.data);
                  if (data) this._handleMessageFromHost(data);
                } catch (_) {}
              };
            }
          };

          pc.onicecandidate = (ev) => {
            if (ev.candidate && this.clientRtcSid === sid) {
              const candObj = ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate;
              this._sendViaRelayToHost({ t: "rtcIce", sid, cand: candObj });
            }
          };

          pc.setRemoteDescription(new window.RTCSessionDescription(msg.sdp))
            .then(() => {
              this.clientRemoteDescSet = true;
              while (this.clientPendingIce.length > 0) {
                const item = this.clientPendingIce.shift();
                if (!item.sid || item.sid === sid) {
                  pc.addIceCandidate(new window.RTCIceCandidate(item.cand)).catch(() => {});
                }
              }
              return pc.createAnswer();
            })
            .then((ans) => pc.setLocalDescription(ans))
            .then(() => {
              if (this.clientRtcSid === sid) {
                this._sendViaRelayToHost({ t: "rtcAns", sid, sdp: pc.localDescription });
              }
            })
            .catch(() => {});
        } catch (_) {}
      }
    }

    /* ==================== GỬI / NHẬN TIN NHẮN HYBRID (FAST UDP + RELIABLE) ==================== */
    _sendViaRelayToClient(pid, payload) {
      if (!this.mqtt || !this.roomCode) return;
      try {
        this.mqtt.publish(this._topicH2C(this.roomCode, pid), JSON.stringify(payload), { qos: 0 });
      } catch (_) {}
    }

    _sendViaRelayToHost(payload) {
      if (!this.mqtt || !this.roomCode) return;
      payload.cid = this.myPeerId;
      try {
        this.mqtt.publish(this._topicC2H(this.roomCode), JSON.stringify(payload), { qos: 0 });
      } catch (_) {}
    }

    _sendToClient(cl, payload, preSerialized = null, preferFastUdp = false) {
      if (!cl) return;
      const str = preSerialized || JSON.stringify(payload);
      if (preferFastUdp && cl.dcFastOpen && cl.dcFast && cl.dcFast.readyState === "open") {
        try {
          // Bỏ qua nếu bộ đệm đang nghẽn để luôn gửi tọa độ mới nhất 0ms delay
          if (cl.dcFast.bufferedAmount < 32768) {
            cl.dcFast.send(str);
          }
          return;
        } catch (_) {
          cl.dcFastOpen = false;
        }
      }
      if (cl.dcOpen && cl.dcRel && cl.dcRel.readyState === "open") {
        try {
          cl.dcRel.send(str);
          return;
        } catch (_) {
          cl.dcOpen = false;
        }
      }
      if (this.mqtt && this.roomCode) {
        try {
          this.mqtt.publish(this._topicH2C(this.roomCode, cl.peerId), str, { qos: 0 });
        } catch (_) {}
      }
    }

    broadcast(payload) {
      if (!this.isHost() || this.clients.size === 0) return;
      const str = JSON.stringify(payload);
      for (const cl of this.clients.values()) {
        this._sendToClient(cl, payload, str, false);
      }
    }

    broadcastFast(payload) {
      if (!this.isHost() || this.clients.size === 0) return;
      const str = JSON.stringify(payload);
      for (const cl of this.clients.values()) {
        this._sendToClient(cl, payload, str, true);
      }
    }

    sendToHost(payload, preferFastUdp = false) {
      if (!this.isClient()) return;
      payload.cid = this.myPeerId;
      if (preferFastUdp && this.hostDcFastOpen && this.hostDcFast && this.hostDcFast.readyState === "open") {
        try {
          if (this.hostDcFast.bufferedAmount < 16384) {
            this.hostDcFast.send(JSON.stringify(payload));
          }
          return;
        } catch (_) {
          this.hostDcFastOpen = false;
        }
      }
      if (this.hostDcOpen && this.hostDcRel && this.hostDcRel.readyState === "open") {
        try {
          this.hostDcRel.send(JSON.stringify(payload));
          return;
        } catch (_) {
          this.hostDcOpen = false;
        }
      }
      this._sendViaRelayToHost(payload);
    }

    /* ==================== LOGIC XỬ LÝ PHÒNG TRÊN HOST ==================== */
    _totalHumanCountOnHost(excludePeerId = null) {
      let total = this.hostLocalSlots ? this.hostLocalSlots.length : 1;
      for (const [pid, cl] of this.clients.entries()) {
        if (pid === excludePeerId) continue;
        total += cl.slots.length;
      }
      return total;
    }

    _onHostReceiveMessage(pid, msg) {
      if (!this.isHost() || !msg || typeof msg !== "object") return;

      if (msg.t === "join") {
        if (this.clients.has(pid)) {
          const existing = this.clients.get(pid);
          existing.lastSeenAt = performance.now();
          this._sendToClient(existing, {
            t: "joined",
            yourPeerId: pid,
            acceptedCount: existing.slots.length
          });
          if (this.sharedLobby) {
            this._sendToClient(existing, { t: "lobby", lobby: this.sharedLobby });
          }
          return;
        }

        const game = window.TBA.game;
        if (game && game.state !== "lobby") {
          this._sendViaRelayToClient(pid, { t: "reject", reason: "Phòng đang trong trận đấu, chờ hết ván nhé!" });
          return;
        }

        const reqSlots = Array.isArray(msg.slots) ? msg.slots.slice(0, MAX_LOCAL_ONLINE) : [{ classId: "gunner" }];
        if (reqSlots.length < 1) reqSlots.push({ classId: "gunner" });

        const curHumans = this._totalHumanCountOnHost(pid);
        const avail = MAX_ROOM_PLAYERS - curHumans;
        if (avail <= 0) {
          this._sendViaRelayToClient(pid, { t: "reject", reason: "Phòng đã đủ tối đa 6 người chơi!" });
          return;
        }

        const acceptedSlots = reqSlots.slice(0, avail);
        const guestLabel = `MÁY ${this.nextGuestNum++}`;
        const cl = {
          peerId: pid,
          label: guestLabel,
          slots: acceptedSlots,
          inputs: [this._emptyRemoteCtrl(), this._emptyRemoteCtrl(), this._emptyRemoteCtrl()],
          pingMs: 35,
          lastSeenAt: performance.now(),
          rtcSid: "",
          remoteDescSet: false,
          pendingIce: [],
          retryTimer: null,
          pc: null,
          dcRel: null,
          dcFast: null,
          dcOpen: false,
          dcFastOpen: false
        };

        this.clients.set(pid, cl);

        this._sendViaRelayToClient(pid, {
          t: "joined",
          yourPeerId: pid,
          acceptedCount: acceptedSlots.length
        });

        this._updateHostStatusSummary();
        this._rebuildAndBroadcastLobby();
        this._notifyUI();

        setTimeout(() => {
          if (this.isHost() && this.clients.get(pid) === cl) {
            this._startHostWebRtcUpgrade(cl, 1);
          }
        }, 150);
        return;
      }

      const cl = this.clients.get(pid);
      if (!cl) return;
      cl.lastSeenAt = performance.now();

      if (msg.t === "bye") {
        this._dropClientOnHost(pid);
        return;
      } else if (msg.t === "rtcAns" && msg.sdp && cl.pc) {
        if (msg.sid && cl.rtcSid && msg.sid !== cl.rtcSid) return;
        cl.pc
          .setRemoteDescription(new window.RTCSessionDescription(msg.sdp))
          .then(() => {
            cl.remoteDescSet = true;
            while (cl.pendingIce.length > 0) {
              const cand = cl.pendingIce.shift();
              cl.pc.addIceCandidate(new window.RTCIceCandidate(cand)).catch(() => {});
            }
          })
          .catch(() => {});
      } else if (msg.t === "rtcIce" && msg.cand && cl.pc) {
        if (msg.sid && cl.rtcSid && msg.sid !== cl.rtcSid) return;
        if (!cl.remoteDescSet) {
          cl.pendingIce.push(msg.cand);
        } else {
          cl.pc.addIceCandidate(new window.RTCIceCandidate(msg.cand)).catch(() => {});
        }
      } else if (msg.t === "updateSlots") {
        const game = window.TBA.game;
        if (game && game.state !== "lobby") return;
        const req = Array.isArray(msg.slots) ? msg.slots.slice(0, MAX_LOCAL_ONLINE) : cl.slots;
        if (req.length < 1) return;
        const others = this._totalHumanCountOnHost(pid);
        const maxAllow = Math.max(1, Math.min(MAX_LOCAL_ONLINE, MAX_ROOM_PLAYERS - others));
        cl.slots = req.slice(0, maxAllow);
        if (req.length > maxAllow) {
          this._sendToClient(cl, {
            t: "notice",
            text: `Phòng tối đa 6 người — máy bạn hiện giữ ${maxAllow} slot!`
          });
        }
        this._updateHostStatusSummary();
        this._rebuildAndBroadcastLobby();
        this._notifyUI();
      } else if (msg.t === "in") {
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
        this._sendToClient(cl, { t: "pong", ts: msg.ts });
      } else if (msg.t === "pong") {
        cl.pingMs = Math.max(1, Math.round(performance.now() - (Number(msg.ts) || 0)));
        this._recomputeHostPing();
        this._notifyUI();
      }
    }

    _dropClientOnHost(pid) {
      const cl = this.clients.get(pid);
      if (!cl) return;
      this._closeHostPeerP2P(cl);
      this.clients.delete(pid);
      this._recomputeHostPing();
      this._updateHostStatusSummary();

      const game = window.TBA.game;
      if (game && game.state !== "lobby") {
        if (typeof this.onClientDisconnectedMidMatch === "function") {
          this.onClientDisconnectedMidMatch(pid, cl.label || "Máy khách");
        }
      } else {
        this._rebuildAndBroadcastLobby();
      }
      this._notifyUI();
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
      for (const cl of this.clients.values()) sum += cl.pingMs || 25;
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
      this.sendToHost({
        t: "updateSlots",
        slots: this.clientLocalSlots
      });
    }

    _rebuildAndBroadcastLobby() {
      if (!this.isHost()) return;
      const entries = [];
      let g = 0;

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

    /* ==================== CLIENT MESSAGE HANDLER ==================== */
    _handleMessageFromHost(msg) {
      if (!msg || typeof msg !== "object") return;
      this.hostAliveAt = performance.now();

      if (msg.t === "reject") {
        const reason = msg.reason || "Không thể vào phòng.";
        this.leaveRoom(true);
        this.statusText = "⚠️ " + reason;
        this._notifyUI();
        return;
      }

      if (msg.t === "joined") {
        this.role = "client";
        this.busy = false;
        this.myPeerId = msg.yourPeerId || this.myPeerId;
        if (typeof msg.acceptedCount === "number" && this.clientLocalSlots && this.clientLocalSlots.length > msg.acceptedCount) {
          this.clientLocalSlots = this.clientLocalSlots.slice(0, msg.acceptedCount);
        }
        this.statusText = `Đã vào phòng ${this.roomCode} thành công!`;
        this._notifyUI();
        return;
      }

      if (this.role !== "client") return;

      if (msg.t === "hostClose") {
        this.leaveRoom(true);
        this.statusText = "⚠️ Chủ phòng đã đóng phòng.";
        if (typeof this.onHostDisconnected === "function") {
          this.onHostDisconnected();
        }
        this._notifyUI();
      } else if (msg.t === "rtcOffer" || msg.t === "rtcOfferFull" || msg.t === "rtcIce") {
        this._handleClientWebRtcSignal(msg);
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
      } else if (msg.t === "ev") {
        const game = window.TBA.game;
        if (msg.ev && game) {
          this.replayEvents(msg.ev, window.TBA.vfx, window.TBA.audio, game);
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

    _tickHeartbeat() {
      const now = performance.now();
      if (this.isClient()) {
        this.sendToHost({ t: "ping", ts: now });
        if (this.hostAliveAt > 0 && now - this.hostAliveAt > 12000) {
          this.leaveRoom(true);
          this.statusText = "⚠️ Mất kết nối với Chủ phòng.";
          if (typeof this.onHostDisconnected === "function") {
            this.onHostDisconnected();
          }
          this._notifyUI();
        }
      } else if (this.isHost()) {
        for (const [pid, cl] of Array.from(this.clients.entries())) {
          if (cl.lastSeenAt > 0 && now - cl.lastSeenAt > 12000) {
            this._dropClientOnHost(pid);
            continue;
          }
          this._sendToClient(cl, { t: "ping", ts: now });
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
        return important ? self.outEvents.length < 75 : self.outEvents.length < 30;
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
      wrapVfx("burst", "bs", false, (a) => [r1(a[0]), r1(a[1]), Math.min(14, a[2] || 6), a[3], r1(a[4] || 80), r1(a[5] || 300), r1(a[6] || 2.5), r1(a[7] || 5.5), r2(a[8] || 0.38), a[9] || "circle"]);
      wrapVfx("sparks", "sp", false, (a) => [r1(a[0]), r1(a[1]), r2(a[2]), Math.min(10, a[3] || 6), a[4], r2(a[5] || 0.7), r1(a[6] || 360)]);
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
