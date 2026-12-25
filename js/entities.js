/* ==========================================================
   js/entities.js — 8 Hệ Chiến Binh, 16 Nâng Cấp, Quái Dị, 6 Đại Boss & Bot AI
   ========================================================== */
(function () {
  window.TBA = window.TBA || {};

  const CLASSES = {
    fire: {
      id: "fire",
      name: "HỎA KIẾM",
      en: "Inferno Ronin",
      role: "Bùng nổ • Thiêu đốt mạnh",
      color: "#ff5522",
      color2: "#ffaa00",
      core: "#fff0b3",
      hp: 170,
      speed: 278,
      attackCd: 0.24,
      attackRange: 94,
      attackArc: 2.2,
      dmg: [19, 24, 36],
      dashCd: 1.85,
      skillCd: 4.2,
      ranged: false,
      skillName: "Viêm Long Phá",
      ultName: "NHẬT THỰC TRẢM",
      ultDesc: "Bất tử chém 8 nhát chữ X rực cháy rồi kích nổ đại trụ lửa."
    },
    lightning: {
      id: "lightning",
      name: "LÔI ẢNH",
      en: "Storm Assassin",
      role: "Siêu tốc • Sét giật 3 mục tiêu",
      color: "#00f0ff",
      color2: "#fef08a",
      core: "#e0ffff",
      hp: 155,
      speed: 322,
      attackCd: 0.175,
      attackRange: 82,
      attackArc: 1.95,
      dmg: [16, 19, 28],
      dashCd: 1.55,
      skillCd: 4.2,
      ranged: false,
      skillName: "Trường Điện Từ",
      ultName: "THIÊN LÔI VẠN KÍCH",
      ultDesc: "Hóa cầu sét tốc độ cao, giáng 14 cột thiên lôi sấm chớp quanh sân."
    },
    ice: {
      id: "ice",
      name: "BĂNG VỆ",
      en: "Frost Vanguard",
      role: "Tank • Giáp • Chống chịu",
      color: "#38bdf8",
      color2: "#c084fc",
      core: "#e0f2fe",
      hp: 260,
      speed: 245,
      attackCd: 0.31,
      attackRange: 96,
      attackArc: 2.5,
      dmg: [14, 17, 24],
      dashCd: 2.0,
      skillCd: 5.0,
      ranged: false,
      skillName: "Băng Tinh Trận",
      ultName: "TUYỆT ĐỐI KHÔNG ĐỘ",
      ultDesc: "Bật giáp băng lớn, gom & làm chậm địch rồi nổ tinh thể băng."
    },
    void: {
      id: "void",
      name: "HƯ KHÔNG",
      en: "Void Reaper",
      role: "Siêu tốc • Hút máu • Xuyên giáp",
      color: "#a855f7",
      color2: "#10b981",
      core: "#f3e8ff",
      hp: 165,
      speed: 256,
      attackCd: 0.185,
      attackRange: 102,
      attackArc: 2.3,
      dmg: [13, 16, 24],
      dashCd: 1.9,
      skillCd: 4.5,
      ranged: false,
      skillName: "Hố Đen Cuồng Tốc",
      ultName: "HƯ KHÔNG NGUYỆT TRẢM",
      ultDesc: "Chém đại vòng cung xuyên mọi loại giáp (kể cả Giáp Băng & Khiên) + hút máu."
    },
    gunner: {
      id: "gunner",
      name: "TINH XẠ",
      en: "Astral Gunner",
      role: "Tốc bắn cao • Aim nhẹ",
      color: "#facc15",
      color2: "#22d3ee",
      core: "#fef9c3",
      hp: 135,
      speed: 288,
      attackCd: 0.13,
      attackRange: 580,
      attackArc: 0.8,
      dmg: [13, 13, 21],
      dashCd: 1.85,
      skillCd: 3.5,
      ranged: true,
      skillName: "Đạn Xuyên Tinh Tú",
      ultName: "MƯA SAO BĂNG THẦN XẠ",
      ultDesc: "Xả mưa đạn tốc độ cao tự tìm địch + gọi sao băng nổ liên hoàn."
    },
    wind: {
      id: "wind",
      name: "PHONG THẦN",
      en: "Tempest Monk",
      role: "Siêu tốc • Lốc liên hoàn",
      color: "#34d399",
      color2: "#e0f2fe",
      core: "#ecfdf5",
      hp: 165,
      speed: 345,
      attackCd: 0.18,
      attackRange: 86,
      attackArc: 2.05,
      dmg: [21, 26, 40],
      dashCd: 0.7,
      skillCd: 0.75,
      ranged: false,
      skillName: "Lốc Xoáy",
      ultName: "CUỒNG PHONG THIÊN HẠ",
      ultDesc: "Triệu hồi 3 lốc xoáy hút & xé nát địch, giảm 90% sát thương nhận vào khi kích hoạt."
    },
    holy: {
      id: "holy",
      name: "THÁNH QUANG",
      en: "Radiant Cleric",
      role: "Hỗ trợ • Thánh phạt",
      color: "#fde68a",
      color2: "#f472b6",
      core: "#ffffff",
      hp: 165,
      speed: 262,
      attackCd: 0.28,
      attackRange: 490,
      attackArc: 0.9,
      dmg: [13, 13, 19],
      dashCd: 2.1,
      skillCd: 5.8,
      ranged: true,
      skillName: "Thánh Địa",
      ultName: "PHÁN XÉT THIÊN QUANG",
      ultDesc: "Thường: Hồi 40% HP & cứu bồ • Hardcore: Hồi 65% HP, +60 Giáp & x2 sát thương!"
    },
    morph: {
      id: "morph",
      name: "SONG HÌNH",
      en: "Dual Shifter",
      role: "Gần: Hút máu • Xa: Bắn nhanh",
      color: "#fb7185",
      color2: "#2dd4bf",
      core: "#fff1f2",
      hp: 170,
      speed: 288,
      attackCd: 0.21,
      attackRange: 92,
      attackArc: 2.15,
      dmg: [17, 21, 31],
      dashCd: 1.7,
      skillCd: 2.5,
      ranged: false,
      skillName: "Chuyển Dạng (Gần ↔ Xa)",
      ultName: "SONG HÌNH HỢP NHẤT",
      ultDesc: "Chém bão kiếm cận chiến rồi giật lùi bắn 5 tia năng lượng hình quạt."
    }
  };

  // 16 Nâng cấp Đồng Minh (8 cơ bản + 8 nâng cấp đột biến mới)
  const UPGRADES = [
    { id: "dmg", icon: "⚔️", name: "Cường Hóa Công Kích", desc: "+22% sát thương gây ra", max: 99 },
    { id: "hp", icon: "❤️", name: "Sinh Lực Bất Tận", desc: "+30 HP tối đa & hồi ngay 30 HP", max: 99 },
    { id: "cd", icon: "⏱️", name: "Tốc Biến Kỹ Năng", desc: "−15% hồi chiêu Skill & Lướt", max: 4 },
    { id: "spd", icon: "💨", name: "Thần Phong Bộ", desc: "+14% tốc chạy & +10% tốc đánh", max: 3 },
    { id: "leech", icon: "🩸", name: "Huyết Ấn Hấp Thụ", desc: "+4.5% hút máu theo sát thương", max: 5 },
    { id: "fury", icon: "🔥", name: "Lò Phản Ứng Nộ", desc: "+30% tốc độ tích Nộ", max: 5 },
    { id: "regen", icon: "🛡️", name: "Giáp Tái Tạo", desc: "+14 Giáp băng tự hồi mỗi 5.5 giây", max: 5 },
    { id: "crit", icon: "💥", name: "Đòn Chí Mạng", desc: "+13% tỉ lệ chí mạng x2 sát thương", max: 5 },
    { id: "chain", icon: "⚡", name: "Lôi Ấn Cộng Hưởng", desc: "Đòn đánh có 30% giật sét lan sang 2 địch gần", max: 4 },
    { id: "thorns", icon: "🌵", name: "Giáp Gai Phản Chấn", desc: "Giảm 10% sát thương nhận & nổ phản đòn xung quanh", max: 3 },
    { id: "exec", icon: "💀", name: "Tử Thần Đoạt Mệnh", desc: "+35% sát thương lên quái & Boss dưới 40% máu", max: 3 },
    { id: "nova", icon: "🌟", name: "Hào Quang Bùng Nổ", desc: "Mỗi 4.5s tự phát xung năng lượng đẩy lùi & đốt quái", max: 4 },
    { id: "multishot", icon: "🏹", name: "Song Ảnh Công Kích", desc: "Tầm xa thêm +1 đạn phụ • Cận chiến phóng thêm kiếm khí!", max: 2 },
    { id: "overdrive", icon: "🚀", name: "Huyết Nộ Cuồng Chiến", desc: "Sau khi tung Ult: +32% tốc đánh & tốc chạy trong 5.5s", max: 3 },
    { id: "magnet", icon: "🧲", name: "Lõi Từ Trường", desc: "Tự hút Ngọc từ xa & +45% hiệu quả hồi phục/Nộ từ Ngọc", max: 3 },
    { id: "guardian", icon: "👼", name: "Khiên Sinh Tử", desc: "1 lần mỗi Wave: chặn đòn chí tử, bật 1s bất tử & +75 Giáp", max: 1 }
  ];

  const BOSS_POOL = ["titan", "valkyrie", "cryolord", "necro", "leviathan", "overlord"];

  const PLAYER_COLORS = ["#ff6b4a", "#00e5ff", "#c084fc", "#4ade80", "#facc15", "#f472b6"];

  function createFighter(idx, slotIdx, classId, isBot, x, y, meta = null) {
    const cls = CLASSES[classId] || CLASSES.fire;
    const sIdx = typeof slotIdx === "number" ? slotIdx : idx;
    const gIdx = meta && typeof meta.globalSlot === "number" ? meta.globalSlot : sIdx;
    const angles = [0, Math.PI, Math.PI * 0.5, -Math.PI * 0.5, Math.PI * 0.25, -Math.PI * 0.75];
    return {
      idx,
      slotIdx: sIdx,
      globalSlot: gIdx,
      ownerPeer: meta && meta.ownerPeer ? meta.ownerPeer : "local",
      isRemote: !!(meta && meta.isRemote),
      machineTag: meta && meta.machineTag ? meta.machineTag : "",
      tag: `P${gIdx + 1}`,
      accent: PLAYER_COLORS[gIdx % PLAYER_COLORS.length] || "#00e5ff",
      classId: cls.id,
      cls,
      isBot: !!isBot,
      x,
      y,
      vx: 0,
      vy: 0,
      radius: 20,
      mass: cls.id === "ice" ? 2.4 : 1.35,
      angle: angles[gIdx % angles.length],
      hp: cls.hp,
      maxHp: cls.hp,
      shield: 0,
      shieldTimer: 0,
      fury: 0,
      maxFury: 100,
      alive: true,
      downed: false,
      reviveProgress: 0,

      // Cooldowns & Combat
      comboStep: 0,
      comboResetTimer: 0,
      attackCd: 0,
      attackActiveTimer: 0,
      dashCd: 0,
      dashTimer: 0,
      dashVx: 0,
      dashVy: 0,
      skillCd: 0,
      invuln: 0,
      invisible: 0,
      wallSlamCd: 0,
      lastAttackerIdx: -1,

      // Trạng thái hiệu ứng
      burnTimer: 0,
      burnTick: 0,
      burnSource: -1,
      slowTimer: 0,
      freezeTimer: 0,
      stunTimer: 0,
      powerBuffTimer: 0,
      overdriveTimer: 0,
      voidFrenzyTimer: 0,

      // Ultimate state
      ultState: null,
      lastUltCastAt: -999,
      regenTimer: 5.5,
      novaTimer: 4.5,
      guardianReady: false,
      morphForm: "melee",

      // Nâng cấp Co-op Endless (cộng dồn)
      mods: {
        dmgMul: 1,
        cdMul: 1,
        spdMul: 1,
        atkSpdMul: 1,
        leech: 0,
        furyMul: 1,
        regenShield: 0,
        critChance: 0,
        chainLv: 0,
        thornsLv: 0,
        execLv: 0,
        novaLv: 0,
        multishotLv: 0,
        overdriveLv: 0,
        magnetLv: 0,
        hasGuardian: false,
        counts: {}
      },

      // Thống kê trận đấu
      wins: 0,
      stats: {
        damage: 0,
        kos: 0,
        clashes: 0,
        ults: 0,
        revives: 0
      },

      // AI state
      aiStrafeDir: idx % 2 === 0 ? 1 : -1,
      aiTimer: 0.4 + Math.random() * 0.6
    };
  }

  function createEnemy(type, x, y, hpScale = 1, dmgScale = 1, speedScale = 1, bossTier = 0) {
    const base = {
      id: Math.random().toString(36).slice(2),
      type,
      x,
      y,
      vx: 0,
      vy: 0,
      angle: 0,
      radius: 18,
      mass: 1.0,
      hp: 65,
      maxHp: 65,
      speed: 145,
      dmgMul: dmgScale,
      color: "#ff3b5c",
      color2: "#fb923c",
      attackTimer: 1.0,
      auxTimer: 2.2 + Math.random(),
      state: "chase",
      stateTimer: 0,
      chargeDx: 0,
      chargeDy: 0,
      burnTimer: 0,
      burnTick: 0,
      burnSource: -1,
      slowTimer: 0,
      freezeTimer: 0,
      stunTimer: 0,
      hitFlash: 0,
      shield: 0,
      stealthAlpha: 1,
      healLinkId: null,
      isBoss: false,
      phase: 1,
      name: "Drone",
      laserAngle: 0,
      laserActive: 0,
      laserTelegraph: 0
    };

    const suffix = bossTier > 1 ? ` +${bossTier}` : "";

    // === QUÁI THƯỜNG & QUÁI GÂY KHÓ CHỊU (ĐÃ TĂNG SỨC MẠNH) ===
    if (type === "drone") {
      base.radius = 16;
      base.mass = 0.85;
      base.hp = Math.round(64 * hpScale);
      base.speed = Math.round(182 * speedScale);
      base.color = "#ff4d6d";
      base.color2 = "#ff99ac";
      base.name = "Cyber-Drone";
    } else if (type === "bomber") {
      base.radius = 17;
      base.mass = 0.9;
      base.hp = Math.round(54 * hpScale);
      base.speed = Math.round(222 * speedScale);
      base.color = "#fb923c";
      base.color2 = "#fde047";
      base.name = "Cảm Tử Quân";
    } else if (type === "sniper") {
      base.radius = 19;
      base.mass = 1.1;
      base.hp = Math.round(86 * hpScale);
      base.speed = Math.round(102 * speedScale);
      base.color = "#f43f5e";
      base.color2 = "#fef08a";
      base.attackTimer = 1.4;
      base.name = "Pháo Đài Laser";
    } else if (type === "berserker") {
      base.radius = 22;
      base.mass = 1.8;
      base.hp = Math.round(155 * hpScale);
      base.speed = Math.round(168 * speedScale);
      base.color = "#e11d48";
      base.color2 = "#c084fc";
      base.name = "Cuồng Chiến Binh";
    } else if (type === "shielder") {
      base.radius = 24;
      base.mass = 2.6;
      base.hp = Math.round(215 * hpScale);
      base.speed = Math.round(108 * speedScale);
      base.color = "#38bdf8";
      base.color2 = "#e0f2fe";
      base.name = "Khiên Vệ Giáp Sắt";
    } else if (type === "splitter") {
      base.radius = 21;
      base.mass = 1.3;
      base.hp = Math.round(115 * hpScale);
      base.speed = Math.round(150 * speedScale);
      base.color = "#a3e635";
      base.color2 = "#fef08a";
      base.name = "Phân Thân Bào";
    } else if (type === "assassin") {
      // QUÁI KHÓ CHỊU 1: Tàng hình mờ + Blink móc lốp người chơi yếu máu
      base.radius = 17;
      base.mass = 1.0;
      base.hp = Math.round(92 * hpScale);
      base.speed = Math.round(210 * speedScale);
      base.color = "#c084fc";
      base.color2 = "#22d3ee";
      base.auxTimer = 2.4;
      base.name = "Ám Ảnh Sát Thủ";
    } else if (type === "suppressor") {
      // QUÁI KHÓ CHỊU 2: Phát xung EMP khóa Lướt / cộng hồi chiêu Skill & hút Nộ
      base.radius = 21;
      base.mass = 1.5;
      base.hp = Math.round(135 * hpScale);
      base.speed = Math.round(128 * speedScale);
      base.color = "#eab308";
      base.color2 = "#00f0ff";
      base.attackTimer = 2.5;
      base.name = "Từ Trường Khống Chế";
    } else if (type === "healer") {
      // QUÁI KHÓ CHỊU 3: Đứng sau nối tia hồi máu & tạo giáp cho Boss/Quái khác
      base.radius = 19;
      base.mass = 1.0;
      base.hp = Math.round(105 * hpScale);
      base.speed = Math.round(115 * speedScale);
      base.color = "#10b981";
      base.color2 = "#a7f3d0";
      base.attackTimer = 0.8;
      base.name = "Vu Sư Hồi Phục";
    } else if (type === "trapper") {
      // QUÁI KHÓ CHỊU 4: Quăng bẫy lưới điện trói chậm 60% & đốt máu trên sàn
      base.radius = 20;
      base.mass = 1.25;
      base.hp = Math.round(118 * hpScale);
      base.speed = Math.round(122 * speedScale);
      base.color = "#14b8a6";
      base.color2 = "#facc15";
      base.attackTimer = 2.2;
      base.name = "Nhện Lưới Điện";
    } else if (type === "portal") {
      base.radius = 30;
      base.mass = 99;
      base.hp = Math.round(330 * hpScale);
      base.speed = 0;
      base.color = "#a855f7";
      base.color2 = "#00f0ff";
      base.attackTimer = 2.9;
      base.name = "Cổng Hư Không";
    }
    // === 6 ĐẠI BOSS CỰC KHỎE (XUẤT HIỆN THEO ĐÀN MỖI 3 WAVE) ===
    else if (type === "titan") {
      base.radius = 42;
      base.mass = 6.5;
      base.hp = Math.round(1180 * hpScale);
      base.speed = Math.round(118 * speedScale);
      base.color = "#f97316";
      base.color2 = "#fef08a";
      base.attackTimer = 1.9;
      base.isBoss = true;
      base.name = "THIẾT GIÁP HỘ VỆ" + suffix;
    } else if (type === "valkyrie") {
      base.radius = 36;
      base.mass = 5.0;
      base.hp = Math.round(1050 * hpScale);
      base.speed = Math.round(158 * speedScale);
      base.color = "#00f0ff";
      base.color2 = "#fde047";
      base.attackTimer = 1.7;
      base.isBoss = true;
      base.name = "LÔI VŨ NỮ VƯƠNG" + suffix;
    } else if (type === "cryolord") {
      base.radius = 45;
      base.mass = 7.0;
      base.hp = Math.round(1320 * hpScale);
      base.speed = Math.round(102 * speedScale);
      base.color = "#38bdf8";
      base.color2 = "#e0f2fe";
      base.attackTimer = 2.0;
      base.isBoss = true;
      base.name = "BĂNG HÀ ĐẾ VƯƠNG" + suffix;
    } else if (type === "necro") {
      base.radius = 39;
      base.mass = 5.2;
      base.hp = Math.round(1120 * hpScale);
      base.speed = Math.round(112 * speedScale);
      base.color = "#9333ea";
      base.color2 = "#34d399";
      base.attackTimer = 2.1;
      base.isBoss = true;
      base.name = "LÃNH CHÚA HẮC ÁM" + suffix;
    } else if (type === "leviathan") {
      base.radius = 46;
      base.mass = 7.5;
      base.hp = Math.round(1380 * hpScale);
      base.speed = Math.round(94 * speedScale);
      base.color = "#ef4444";
      base.color2 = "#facc15";
      base.attackTimer = 1.85;
      base.isBoss = true;
      base.name = "PHÁO ĐÀI LEVIATHAN" + suffix;
    } else if (type === "overlord") {
      base.radius = 50;
      base.mass = 8.0;
      base.hp = Math.round(1680 * hpScale);
      base.speed = Math.round(108 * speedScale);
      base.color = "#c026d3";
      base.color2 = "#00f0ff";
      base.attackTimer = 1.75;
      base.isBoss = true;
      base.name = "BẠO CHÚA OMEGA OVERLORD" + suffix;
    }

    base.maxHp = base.hp;
    return base;
  }

  function createCore(x, y, kind) {
    const map = {
      fury: { color: "#fbbf24", label: "NỘ +45", r: 16 },
      power: { color: "#ff3b5c", label: "CUỒNG NỘ", r: 16 },
      heal: { color: "#10b981", label: "SINH LỰC", r: 16 },
      boss: { color: "#e879f9", label: "★ LÕI ĐẠI TRÙM", r: 21 }
    };
    const info = map[kind] || map.fury;
    return {
      x,
      y,
      kind,
      color: info.color,
      label: info.label,
      radius: info.r,
      life: kind === "boss" ? 24 : 16,
      pulse: Math.random() * Math.PI * 2
    };
  }

  // Bot AI thông minh cho PvP, Co-op & Hardcore
  function computeBotInput(bot, game, dt) {
    const out = {
      moveX: 0,
      moveY: 0,
      attackDown: false,
      attackPressed: false,
      dashPressed: false,
      skillPressed: false,
      ultPressed: false
    };
    if (!bot.alive || bot.downed) return out;

    const isCoopMode = game.mode === "coop" || game.mode === "hardcore";

    bot.aiTimer -= dt;
    if (bot.aiTimer <= 0) {
      bot.aiTimer = 0.65 + Math.random() * 0.85;
      bot.aiStrafeDir = Math.random() < 0.5 ? -1 : 1;
    }

    // Ưu tiên cứu đồng đội trong Co-op thường
    if (game.mode === "coop") {
      let downedAlly = null;
      let bestDist = Infinity;
      for (const f of game.fighters) {
        if (f !== bot && f.downed) {
          const d = Math.hypot(f.x - bot.x, f.y - bot.y);
          if (d < bestDist) {
            bestDist = d;
            downedAlly = f;
          }
        }
      }
      if (downedAlly && bestDist < 540) {
        const dx = downedAlly.x - bot.x;
        const dy = downedAlly.y - bot.y;
        const dist = Math.hypot(dx, dy) || 1;
        out.moveX = dx / dist;
        out.moveY = dy / dist;
        if (dist > 140 && bot.dashCd <= 0) out.dashPressed = true;
        return out;
      }
    }

    // Né vòng bo Plasma
    const centerX = game.arena.w * 0.5;
    const centerY = game.arena.h * 0.5;
    const distFromCenter = Math.hypot(bot.x - centerX, bot.y - centerY);
    if (game.zoneRadius < game.arena.w * 0.58 && distFromCenter > game.zoneRadius - 80) {
      const dx = centerX - bot.x;
      const dy = centerY - bot.y;
      const d = Math.hypot(dx, dy) || 1;
      out.moveX = dx / d;
      out.moveY = dy / d;
      if (bot.dashCd <= 0 && distFromCenter > game.zoneRadius - 30) out.dashPressed = true;
      return out;
    }

    // Tìm mục tiêu thông minh (ưu tiên Vu Sư Hồi Phục & Từ Trường Khống Chế gần!)
    let target = null;
    let bestScore = Infinity;
    if (game.mode === "pvp") {
      for (const f of game.fighters) {
        if (f !== bot && f.alive && !f.downed && f.invisible <= 0) {
          const d = Math.hypot(f.x - bot.x, f.y - bot.y);
          if (d < bestScore) {
            bestScore = d;
            target = f;
          }
        }
      }
    } else {
      for (const e of game.enemies) {
        const d = Math.hypot(e.x - bot.x, e.y - bot.y);
        const prio = e.type === "healer" ? -130 : e.type === "suppressor" ? -90 : 0;
        if (d + prio < bestScore) {
          bestScore = d + prio;
          target = e;
        }
      }
    }

    const targetDist = target ? Math.hypot(target.x - bot.x, target.y - bot.y) : Infinity;

    // Nhặt ngọc (đặc biệt là Lõi Đại Trùm)
    if (game.cores.length > 0 && (targetDist > 110 || game.cores.some((c) => c.kind === "boss"))) {
      for (const c of game.cores) {
        const cd = Math.hypot(c.x - bot.x, c.y - bot.y);
        if (cd < (c.kind === "boss" ? 360 : 220) && (c.kind !== "heal" || bot.hp < bot.maxHp * 0.85)) {
          const dx = c.x - bot.x;
          const dy = c.y - bot.y;
          const d = Math.hypot(dx, dy) || 1;
          out.moveX = dx / d;
          out.moveY = dy / d;
          return out;
        }
      }
    }

    if (!target) {
      const dx = centerX - bot.x;
      const dy = centerY - bot.y;
      const d = Math.hypot(dx, dy);
      if (d > 60) {
        out.moveX = dx / d;
        out.moveY = dy / d;
      }
      return out;
    }

    const dx = target.x - bot.x;
    const dy = target.y - bot.y;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = dx / dist;
    const ny = dy / dist;

    // Né vùng đỏ / EMP / Lưới điện
    let dodgeX = 0;
    let dodgeY = 0;
    for (const h of game.hazards) {
      if (h.ownerType === "enemy" && (h.kind === "meteor" || h.kind === "empPulse" || h.kind === "webTrap" || h.kind === "icePillar")) {
        const hd = Math.hypot(bot.x - h.x, bot.y - h.y);
        if (hd < h.radius + 28) {
          const d = hd || 1;
          dodgeX += (bot.x - h.x) / d;
          dodgeY += (bot.y - h.y) / d;
          if (bot.dashCd <= 0 && h.kind !== "webTrap" && h.timer < 0.45) out.dashPressed = true;
        }
      }
    }

    const botIsRanged = bot.cls.ranged || (bot.classId === "morph" && bot.morphForm === "ranged");

    if (dodgeX !== 0 || dodgeY !== 0) {
      const dd = Math.hypot(dodgeX, dodgeY) || 1;
      out.moveX = dodgeX / dd;
      out.moveY = dodgeY / dd;
    } else if (botIsRanged) {
      if (dist < 225) {
        out.moveX = -nx * 0.85 - ny * 0.35 * bot.aiStrafeDir;
        out.moveY = -ny * 0.85 + nx * 0.35 * bot.aiStrafeDir;
      } else if (dist > 390) {
        out.moveX = nx * 0.82 - ny * 0.32 * bot.aiStrafeDir;
        out.moveY = ny * 0.82 + nx * 0.32 * bot.aiStrafeDir;
      } else {
        out.moveX = -ny * 0.8 * bot.aiStrafeDir;
        out.moveY = nx * 0.8 * bot.aiStrafeDir;
      }
    } else if (dist > bot.cls.attackRange * 0.84) {
      out.moveX = nx * 0.86 - ny * 0.35 * bot.aiStrafeDir;
      out.moveY = ny * 0.86 + nx * 0.35 * bot.aiStrafeDir;
    } else {
      out.moveX = -ny * 0.72 * bot.aiStrafeDir - nx * 0.18;
      out.moveY = nx * 0.72 * bot.aiStrafeDir - ny * 0.18;
    }

    const ml = Math.hypot(out.moveX, out.moveY);
    if (ml > 1) {
      out.moveX /= ml;
      out.moveY /= ml;
    }

    // Ra chiêu
    if (botIsRanged) {
      if (dist <= 580) {
        bot.angle = Math.atan2(dy, dx);
        out.attackDown = true;
        out.attackPressed = true;
      }
      if (bot.classId === "holy" && isCoopMode && bot.skillCd <= 0) {
        const hurtAlly = game.fighters.find(
          (al) => al.alive && !al.downed && al.hp < al.maxHp * 0.72 && Math.hypot(al.x - bot.x, al.y - bot.y) < 280
        );
        if (hurtAlly) out.skillPressed = true;
      }
    } else if (dist <= bot.cls.attackRange + (target.radius || 20) + 14) {
      out.attackDown = true;
      out.attackPressed = true;
    }

    if (bot.classId === "morph" && bot.skillCd <= 0) {
      if ((bot.morphForm === "melee" && dist > 260) || (bot.morphForm === "ranged" && dist < 135)) {
        out.skillPressed = true;
      }
    } else if (bot.skillCd <= 0 && dist < 350 && dist > 55 && bot.classId !== "holy") {
      out.skillPressed = Math.random() < 0.22;
    }

    if (bot.dashCd <= 0 && dist > 240 && dist < 450) {
      out.dashPressed = Math.random() < 0.09;
    }

    if (bot.fury >= bot.maxFury && !bot.ultState) {
      if (bot.classId === "holy" && isCoopMode) {
        const needUlt = game.fighters.some((al) => al.downed || (al.alive && al.hp < al.maxHp * 0.55));
        if (needUlt || dist < 380) out.ultPressed = Math.random() < 0.35;
      } else if (dist < 480) {
        out.ultPressed = Math.random() < 0.3;
      }
    }

    return out;
  }

  window.TBA.CLASSES = CLASSES;
  window.TBA.UPGRADES = UPGRADES;
  window.TBA.BOSS_POOL = BOSS_POOL;
  window.TBA.PLAYER_COLORS = PLAYER_COLORS;
  window.TBA.createFighter = createFighter;
  window.TBA.createEnemy = createEnemy;
  window.TBA.createCore = createCore;
  window.TBA.computeBotInput = computeBotInput;
})();
