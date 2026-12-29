(() => {
  'use strict';

  // Logical vault dimensions (scaled cleanly to any viewport)
  const WORLD_W = 1280;
  const WORLD_H = 720;
  const VAULT_MARGIN = 64;
  const STORAGE_KEY = 'cryogenic_storage_vaults_best_v1';

  const CONFIG = {
    cycleDuration: 24, // seconds per cycle
    droneRadius: 19,
    droneAccel: 1450,
    droneDrag: 4.8,
    droneMaxSpeed: 360,
    beamRange: 255,
    beamHalfAngle: 0.34, // radians
    beamCoolantDrain: 27, // per second
    coolantRegen: 13, // passive per second
    padCoolantRegen: 58, // while hovering on LN2 pad
    pulseCooldown: 7.0,
    pulseRadius: 235,
    pulseCost: 16,
    podRadius: 34,
    baseTempC: -196,
    thawTempC: 0,
    criticalThreshold: 0.72,
    ambientDriftBase: 0.008, // gentle ambient warming
    breachHeatRange: 300,
    maxBreachesBase: 3,
  };

  // Clamp helper
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const distSq = (ax, ay, bx, by) => {
    const dx = ax - bx;
    const dy = ay - by;
    return dx * dx + dy * dy;
  };
  const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
  const angleDiff = (a, b) => {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  };

  // ---------------------------------------------------------------------------
  // Procedural Web Audio Synthesizer
  // ---------------------------------------------------------------------------
  class CryoAudio {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.beamGain = null;
      this.beamFilter = null;
      this.beamActive = false;
      this.lastAlertTime = 0;
    }

    unlock() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this._setupBeamLoop();
    }

    _setupBeamLoop() {
      if (!this.ctx) return;
      const sampleRate = this.ctx.sampleRate;
      const length = sampleRate * 2;
      const buffer = this.ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;
      noise.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1850;
      filter.Q.value = 1.6;

      const gain = this.ctx.createGain();
      gain.gain.value = 0;

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      noise.start();

      this.beamFilter = filter;
      this.beamGain = gain;
    }

    setMuted(muted) {
      this.muted = muted;
      if (this.muted && this.beamGain && this.ctx) {
        this.beamGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
      }
    }

    updateBeam(active) {
      if (!this.ctx || !this.beamGain) return;
      const now = this.ctx.currentTime;
      const target = !this.muted && active ? 0.055 : 0;
      this.beamGain.gain.setTargetAtTime(target, now, 0.045);
      if (active) {
        this.beamFilter.frequency.setTargetAtTime(1650 + Math.random() * 550, now, 0.08);
      }
      this.beamActive = active;
    }

    playTone({ freq = 440, endFreq = null, duration = 0.18, type = 'sine', volume = 0.08 }) {
      if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
      }

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(volume, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    playSeal() {
      this.playTone({ freq: 587, endFreq: 880, duration: 0.16, type: 'triangle', volume: 0.09 });
      setTimeout(() => {
        this.playTone({ freq: 880, endFreq: 1318, duration: 0.2, type: 'sine', volume: 0.07 });
      }, 65);
    }

    playWispKill() {
      this.playTone({ freq: 920, endFreq: 310, duration: 0.14, type: 'sine', volume: 0.06 });
    }

    playPulse() {
      this.playTone({ freq: 260, endFreq: 55, duration: 0.45, type: 'sawtooth', volume: 0.08 });
      this.playTone({ freq: 740, endFreq: 180, duration: 0.42, type: 'triangle', volume: 0.06 });
    }

    playPickup() {
      this.playTone({ freq: 523, endFreq: 784, duration: 0.12, type: 'sine', volume: 0.08 });
      setTimeout(() => {
        this.playTone({ freq: 784, endFreq: 1046, duration: 0.16, type: 'triangle', volume: 0.07 });
      }, 70);
    }

    playCycleUp() {
      [440, 554, 659, 880].forEach((f, idx) => {
        setTimeout(() => {
          this.playTone({ freq: f, duration: 0.18, type: 'triangle', volume: 0.065 });
        }, idx * 75);
      });
    }

    playPodCritical() {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      if (now - this.lastAlertTime < 1.3) return;
      this.lastAlertTime = now;
      this.playTone({ freq: 640, endFreq: 520, duration: 0.18, type: 'square', volume: 0.032 });
    }

    playPodLost() {
      this.playTone({ freq: 220, endFreq: 58, duration: 0.6, type: 'sawtooth', volume: 0.11 });
      this.playTone({ freq: 140, endFreq: 42, duration: 0.65, type: 'square', volume: 0.06 });
    }
  }

  // ---------------------------------------------------------------------------
  // DOM References
  // ---------------------------------------------------------------------------
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');

  const ui = {
    hud: document.getElementById('hud'),
    hudCycle: document.getElementById('hudCycle'),
    hudScore: document.getElementById('hudScore'),
    hudPods: document.getElementById('hudPods'),
    hudCoolantText: document.getElementById('hudCoolantText'),
    hudCoolantBar: document.getElementById('hudCoolantBar'),
    hudTempText: document.getElementById('hudTempText'),
    hudTempBar: document.getElementById('hudTempBar'),
    hudPulseStatus: document.getElementById('hudPulseStatus'),
    btnMute: document.getElementById('btnMute'),
    muteIcon: document.getElementById('muteIcon'),
    btnPause: document.getElementById('btnPause'),
    titleOverlay: document.getElementById('titleOverlay'),
    titleBestScore: document.getElementById('titleBestScore'),
    pauseOverlay: document.getElementById('pauseOverlay'),
    gameOverOverlay: document.getElementById('gameOverOverlay'),
    btnStart: document.getElementById('btnStart'),
    btnResume: document.getElementById('btnResume'),
    btnRestartPause: document.getElementById('btnRestartPause'),
    btnRestart: document.getElementById('btnRestart'),
    statScore: document.getElementById('statScore'),
    statBest: document.getElementById('statBest'),
    statCycle: document.getElementById('statCycle'),
    statSealed: document.getElementById('statSealed'),
    cycleBanner: document.getElementById('cycleBanner'),
    cycleBannerText: document.getElementById('cycleBannerText'),
  };

  // ---------------------------------------------------------------------------
  // Game State
  // ---------------------------------------------------------------------------
  const audio = new CryoAudio();

  const view = {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: 1,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  };

  const input = {
    keys: new Set(),
    mouseX: WORLD_W * 0.5,
    mouseY: WORLD_H * 0.5,
    mouseDown: false,
    useMouseAim: false,
    lastMouseMove: 0,
  };

  let bestScore = Number(localStorage.getItem(STORAGE_KEY) || 0);
  ui.titleBestScore.textContent = String(bestScore).padStart(5, '0');

  let state = 'title'; // 'title' | 'playing' | 'paused' | 'gameover'
  let elapsed = 0;
  let cycle = 1;
  let cycleTimer = 0;
  let score = 0;
  let sealedCount = 0;
  let breachSpawnTimer = 0;
  let wispSpawnTimer = 0;
  let cellSpawnTimer = 0;
  let shakeTime = 0;
  let shakeMag = 0;
  let bannerTimer = 0;
  let lastHudSync = 0;
  let floorPatternCanvas = null;

  const drone = {
    x: WORLD_W * 0.5,
    y: WORLD_H * 0.5,
    vx: 0,
    vy: 0,
    angle: 0,
    coolant: 100,
    maxCoolant: 100,
    firing: false,
    pulseCooldown: 0,
    onPad: false,
    thrusterPhase: 0,
  };

  let pods = [];
  let refillPads = [];
  let breaches = [];
  let wisps = [];
  let cryoCells = [];
  let particles = [];
  let shockwaves = [];
  let floatingTexts = [];
  let frostMotes = [];

  // ---------------------------------------------------------------------------
  // Floor Texture Pre-render (Crisp Brushed Vault Deck)
  // ---------------------------------------------------------------------------
  function buildFloorCache() {
    const off = document.createElement('canvas');
    off.width = WORLD_W;
    off.height = WORLD_H;
    const g = off.getContext('2d');

    // Deep industrial steel base
    const baseGrad = g.createRadialGradient(
      WORLD_W * 0.5, WORLD_H * 0.5, 80,
      WORLD_W * 0.5, WORLD_H * 0.5, WORLD_W * 0.65
    );
    baseGrad.addColorStop(0, '#0f2033');
    baseGrad.addColorStop(0.58, '#0a1624');
    baseGrad.addColorStop(1, '#060d17');
    g.fillStyle = baseGrad;
    g.fillRect(0, 0, WORLD_W, WORLD_H);

    // Inner vault floor recessed plate
    const x0 = VAULT_MARGIN;
    const y0 = VAULT_MARGIN;
    const vw = WORLD_W - VAULT_MARGIN * 2;
    const vh = WORLD_H - VAULT_MARGIN * 2;

    g.fillStyle = 'rgba(13, 29, 46, 0.85)';
    roundRect(g, x0, y0, vw, vh, 18);
    g.fill();

    // Floor grid tiles
    const tile = 64;
    g.save();
    roundRect(g, x0, y0, vw, vh, 18);
    g.clip();

    for (let y = y0; y < y0 + vh; y += tile) {
      for (let x = x0; x < x0 + vw; x += tile) {
        const checker = (((x - x0) / tile) + ((y - y0) / tile)) % 2 === 0;
        g.fillStyle = checker ? 'rgba(22, 46, 70, 0.25)' : 'rgba(8, 20, 34, 0.22)';
        g.fillRect(x, y, tile, tile);

        g.strokeStyle = 'rgba(92, 195, 235, 0.08)';
        g.lineWidth = 1;
        g.strokeRect(x + 0.5, y + 0.5, tile - 1, tile - 1);

        // Subtle corner rivets
        g.fillStyle = 'rgba(130, 220, 255, 0.14)';
        g.fillRect(x + 5, y + 5, 2, 2);
        g.fillRect(x + tile - 7, y + 5, 2, 2);
        g.fillRect(x + 5, y + tile - 7, 2, 2);
        g.fillRect(x + tile - 7, y + tile - 7, 2, 2);
      }
    }

    // Center maintenance corridor markings
    g.fillStyle = 'rgba(84, 232, 255, 0.035)';
    g.fillRect(WORLD_W * 0.5 - 92, y0, 184, vh);

    g.strokeStyle = 'rgba(84, 232, 255, 0.16)';
    g.setLineDash([12, 10]);
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(WORLD_W * 0.5, y0 + 20);
    g.lineTo(WORLD_W * 0.5, y0 + vh - 20);
    g.stroke();
    g.setLineDash([]);

    // Floor cryo-pipe conduits feeding pod banks
    g.strokeStyle = 'rgba(40, 140, 178, 0.25)';
    g.lineWidth = 8;
    [265, 1015].forEach((cx) => {
      g.beginPath();
      g.moveTo(cx, y0 + 48);
      g.lineTo(cx, y0 + vh - 48);
      g.stroke();
    });
    g.strokeStyle = 'rgba(84, 232, 255, 0.14)';
    g.lineWidth = 2;
    [265, 1015].forEach((cx) => {
      g.beginPath();
      g.moveTo(cx, y0 + 48);
      g.lineTo(cx, y0 + vh - 48);
      g.stroke();
    });

    // Subtle hazard chevrons along top/bottom bulkheads
    g.fillStyle = 'rgba(255, 165, 65, 0.08)';
    for (let x = x0; x < x0 + vw; x += 48) {
      g.beginPath();
      g.moveTo(x, y0);
      g.lineTo(x + 18, y0);
      g.lineTo(x + 8, y0 + 10);
      g.lineTo(x - 10, y0 + 10);
      g.closePath();
      g.fill();

      g.beginPath();
      g.moveTo(x, y0 + vh);
      g.lineTo(x + 18, y0 + vh);
      g.lineTo(x + 8, y0 + vh - 10);
      g.lineTo(x - 10, y0 + vh - 10);
      g.closePath();
      g.fill();
    }

    // Stenciled sector label
    g.fillStyle = 'rgba(130, 215, 255, 0.1)';
    g.font = '700 18px "Cascadia Code", Consolas, monospace';
    g.textAlign = 'center';
    g.fillText('VAULT BAY // SEC-07', WORLD_W * 0.5, y0 + vh - 24);

    // Subtle corner frost decals
    const frostSpots = [
      [x0 + 24, y0 + 24, 150],
      [x0 + vw - 24, y0 + 24, 140],
      [x0 + 24, y0 + vh - 24, 140],
      [x0 + vw - 24, y0 + vh - 24, 155],
    ];
    for (const [fx, fy, fr] of frostSpots) {
      const fg = g.createRadialGradient(fx, fy, 4, fx, fy, fr);
      fg.addColorStop(0, 'rgba(170, 240, 255, 0.12)');
      fg.addColorStop(1, 'rgba(170, 240, 255, 0)');
      g.fillStyle = fg;
      g.beginPath();
      g.arc(fx, fy, fr, 0, Math.PI * 2);
      g.fill();
    }

    g.restore();

    // Thick metallic vault bulkhead frame
    g.strokeStyle = 'rgba(96, 224, 255, 0.36)';
    g.lineWidth = 3;
    roundRect(g, x0, y0, vw, vh, 18);
    g.stroke();

    g.strokeStyle = 'rgba(20, 50, 74, 0.9)';
    g.lineWidth = 10;
    roundRect(g, x0 - 7, y0 - 7, vw + 14, vh + 14, 23);
    g.stroke();

    // Bulkhead light nodes
    const lights = [
      [x0 + 180, y0 - 7],
      [WORLD_W * 0.5, y0 - 7],
      [x0 + vw - 180, y0 - 7],
      [x0 + 180, y0 + vh + 7],
      [WORLD_W * 0.5, y0 + vh + 7],
      [x0 + vw - 180, y0 + vh + 7],
    ];
    for (const [lx, ly] of lights) {
      g.fillStyle = '#54e8ff';
      g.beginPath();
      g.roundRect(lx - 18, ly - 3, 36, 6, 3);
      g.fill();
    }

    floorPatternCanvas = off;
  }

  function roundRect(context, x, y, w, h, r) {
    context.beginPath();
    context.roundRect(x, y, w, h, r);
  }

  // ---------------------------------------------------------------------------
  // Entity Initialization
  // ---------------------------------------------------------------------------
  function initFrostMotes() {
    frostMotes = [];
    for (let i = 0; i < 65; i++) {
      frostMotes.push({
        x: Math.random() * WORLD_W,
        y: Math.random() * WORLD_H,
        r: 1 + Math.random() * 2.2,
        vx: -12 + Math.random() * 24,
        vy: 10 + Math.random() * 22,
        alpha: 0.14 + Math.random() * 0.36,
        twinkle: Math.random() * Math.PI * 2,
      });
    }
  }

  function setupVaultEntities() {
    // Two symmetrical banks of cryo-pods
    const leftX = 265;
    const rightX = 1015;
    const rows = [195, 360, 525];
    pods = [];
    let id = 1;
    for (const y of rows) {
      pods.push(createPod(`A-${id}`, leftX, y));
      pods.push(createPod(`B-${id}`, rightX, y));
      id++;
    }

    // LN2 refill docking pads inside the central corridor
    refillPads = [
      { x: WORLD_W * 0.5, y: 155, r: 44, phase: 0 },
      { x: WORLD_W * 0.5, y: 565, r: 44, phase: Math.PI },
    ];

    breaches = [];
    wisps = [];
    cryoCells = [];
    particles = [];
    shockwaves = [];
    floatingTexts = [];
  }

  function createPod(label, x, y) {
    return {
      label,
      x,
      y,
      r: CONFIG.podRadius,
      heat: 0.08 + Math.random() * 0.05, // 0 = -196C, 1 = 0C (thawed)
      lost: false,
      frostGlow: 0,
      pulsePhase: Math.random() * Math.PI * 2,
      critAlerted: false,
    };
  }

  function resetGame() {
    elapsed = 0;
    cycle = 1;
    cycleTimer = 0;
    score = 0;
    sealedCount = 0;
    breachSpawnTimer = 1.4;
    wispSpawnTimer = 11;
    cellSpawnTimer = 12;
    shakeTime = 0;
    shakeMag = 0;

    drone.x = WORLD_W * 0.5;
    drone.y = WORLD_H * 0.5;
    drone.vx = 0;
    drone.vy = 0;
    drone.angle = -Math.PI * 0.5;
    drone.coolant = drone.maxCoolant;
    drone.firing = false;
    drone.pulseCooldown = 0;
    drone.onPad = false;

    setupVaultEntities();
    // Start with one mild thermal breach so action is immediately clear
    spawnBreach(WORLD_W * 0.5 + (Math.random() < 0.5 ? -160 : 160), WORLD_H * 0.5);
    showCycleBanner(`CYCLE ${String(cycle).padStart(2, '0')}`);
    syncHud(true);
  }

  function showCycleBanner(text) {
    ui.cycleBannerText.textContent = text;
    ui.cycleBanner.classList.add('show');
    bannerTimer = 2.1;
  }

  function triggerShake(magnitude, duration) {
    shakeMag = Math.max(shakeMag, magnitude);
    shakeTime = Math.max(shakeTime, duration);
  }

  // ---------------------------------------------------------------------------
  // Spawners
  // ---------------------------------------------------------------------------
  function findSafeSpawn(minDistPod = 95, minDistDrone = 115, minDistBreach = 95) {
    const padX = VAULT_MARGIN + 70;
    const padY = VAULT_MARGIN + 70;
    for (let attempt = 0; attempt < 36; attempt++) {
      const x = padX + Math.random() * (WORLD_W - padX * 2);
      const y = padY + Math.random() * (WORLD_H - padY * 2);

      let ok = dist(x, y, drone.x, drone.y) >= minDistDrone;
      if (!ok) continue;

      for (const p of pods) {
        if (dist(x, y, p.x, p.y) < minDistPod) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      for (const rp of refillPads) {
        if (dist(x, y, rp.x, rp.y) < rp.r + 48) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      for (const b of breaches) {
        if (dist(x, y, b.x, b.y) < minDistBreach) {
          ok = false;
          break;
        }
      }
      if (ok) return { x, y };
    }
    return { x: WORLD_W * 0.5 + (Math.random() - 0.5) * 260, y: WORLD_H * 0.5 + (Math.random() - 0.5) * 180 };
  }

  function spawnBreach(forcedX = null, forcedY = null) {
    const pos = forcedX !== null ? { x: forcedX, y: forcedY } : findSafeSpawn();
    const maxStability = 1 + (cycle - 1) * 0.18;
    breaches.push({
      x: pos.x,
      y: pos.y,
      r: 26,
      stability: maxStability, // drops to 0 when cooled/sealed
      maxStability,
      heatOutput: 0.048 + (cycle - 1) * 0.008,
      phase: Math.random() * Math.PI * 2,
      sparkTimer: 0,
      wispCooldown: 7 + Math.random() * 5,
      hitFlash: 0,
    });

    // Steam burst on breach opening
    spawnBurst(pos.x, pos.y, 16, '#ff8e3c', 110, 0.55, 4);
    triggerShake(4, 0.14);
  }

  function spawnWisp(sourceBreach = null) {
    const activePods = pods.filter((p) => !p.lost);
    if (activePods.length === 0) return;

    const origin = sourceBreach || findSafeSpawn(100, 140, 20);
    const targetPod = activePods[Math.floor(Math.random() * activePods.length)];
    wisps.push({
      x: origin.x,
      y: origin.y,
      r: 13,
      vx: 0,
      vy: 0,
      hp: 0.55 + cycle * 0.06,
      maxHp: 0.55 + cycle * 0.06,
      speed: 68 + Math.min(85, cycle * 9),
      targetLabel: targetPod.label,
      phase: Math.random() * Math.PI * 2,
      hitFlash: 0,
    });
  }

  function spawnCryoCell() {
    if (cryoCells.length >= 2) return;
    const pos = findSafeSpawn(80, 100, 75);
    cryoCells.push({
      x: pos.x,
      y: pos.y,
      r: 14,
      life: 16,
      phase: Math.random() * Math.PI * 2,
    });
  }

  // ---------------------------------------------------------------------------
  // Particles, Shockwaves & Floating Callouts
  // ---------------------------------------------------------------------------
  function spawnBurst(x, y, count, color, speed = 130, life = 0.5, size = 3.2) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = speed * (0.3 + Math.random() * 0.8);
      particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: life * (0.6 + Math.random() * 0.6),
        maxLife: life,
        size: size * (0.55 + Math.random() * 0.75),
        color,
        drag: 3.1,
      });
    }
  }

  function addFloatingText(x, y, text, color = '#9ef4ff') {
    floatingTexts.push({
      x,
      y,
      text,
      color,
      life: 1.05,
      maxLife: 1.05,
    });
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  function activateCryoPulse() {
    if (state !== 'playing') return;
    if (drone.pulseCooldown > 0 || drone.coolant < CONFIG.pulseCost) return;

    drone.pulseCooldown = CONFIG.pulseCooldown;
    drone.coolant = Math.max(0, drone.coolant - CONFIG.pulseCost);
    audio.playPulse();
    triggerShake(9, 0.28);

    shockwaves.push({
      x: drone.x,
      y: drone.y,
      r: 18,
      maxR: CONFIG.pulseRadius,
      life: 0.48,
      maxLife: 0.48,
    });

    spawnBurst(drone.x, drone.y, 34, '#7bf0ff', 280, 0.55, 4.2);
    addFloatingText(drone.x, drone.y - 28, 'CRYO-PULSE', '#7bf0ff');

    // Cool nearby pods
    for (const pod of pods) {
      if (pod.lost) continue;
      if (dist(drone.x, drone.y, pod.x, pod.y) <= CONFIG.pulseRadius + pod.r) {
        pod.heat = Math.max(0, pod.heat - 0.36);
        pod.frostGlow = 1;
        spawnBurst(pod.x, pod.y, 12, '#a8f8ff', 90, 0.45, 3);
      }
    }

    // Heavily suppress nearby breaches
    for (let i = breaches.length - 1; i >= 0; i--) {
      const b = breaches[i];
      if (dist(drone.x, drone.y, b.x, b.y) <= CONFIG.pulseRadius + b.r) {
        b.stability -= 1.05;
        b.hitFlash = 1;
        if (b.stability <= 0) {
          sealBreach(i);
        }
      }
    }

    // Shatter nearby heat wisps
    for (let i = wisps.length - 1; i >= 0; i--) {
      const w = wisps[i];
      if (dist(drone.x, drone.y, w.x, w.y) <= CONFIG.pulseRadius + w.r) {
        spawnBurst(w.x, w.y, 14, '#8ff5ff', 160, 0.42, 3.2);
        addFloatingText(w.x, w.y - 12, '+80', '#9ef4ff');
        score += 80;
        wisps.splice(i, 1);
      }
    }
  }

  function sealBreach(index) {
    const b = breaches[index];
    if (!b) return;
    sealedCount += 1;
    const pts = 150 + (cycle - 1) * 25;
    score += pts;
    drone.coolant = Math.min(drone.maxCoolant, drone.coolant + 14);
    audio.playSeal();
    spawnBurst(b.x, b.y, 24, '#6cf0ff', 175, 0.6, 3.8);
    spawnBurst(b.x, b.y, 10, '#ffffff', 95, 0.42, 2.5);
    addFloatingText(b.x, b.y - 18, `SEALED +${pts}`, '#7bf0ff');
    breaches.splice(index, 1);
  }

  // ---------------------------------------------------------------------------
  // State Transitions
  // ---------------------------------------------------------------------------
  function setOverlayVisibility() {
    ui.titleOverlay.classList.toggle('overlay-visible', state === 'title');
    ui.pauseOverlay.classList.toggle('overlay-visible', state === 'paused');
    ui.gameOverOverlay.classList.toggle('overlay-visible', state === 'gameover');
    ui.hud.classList.toggle('hidden', state === 'title');
  }

  function startGame() {
    audio.unlock();
    resetGame();
    state = 'playing';
    setOverlayVisibility();
  }

  function togglePause() {
    if (state === 'playing') {
      state = 'paused';
      audio.updateBeam(false);
      setOverlayVisibility();
    } else if (state === 'paused') {
      state = 'playing';
      setOverlayVisibility();
    }
  }

  function triggerGameOver() {
    state = 'gameover';
    drone.firing = false;
    audio.updateBeam(false);
    if (score > bestScore) {
      bestScore = score;
      localStorage.setItem(STORAGE_KEY, String(bestScore));
    }
    ui.titleBestScore.textContent = String(bestScore).padStart(5, '0');
    ui.statScore.textContent = String(score);
    ui.statBest.textContent = String(bestScore);
    ui.statCycle.textContent = String(cycle);
    ui.statSealed.textContent = String(sealedCount);
    setOverlayVisibility();
  }

  function toggleMute() {
    audio.unlock();
    audio.setMuted(!audio.muted);
    ui.muteIcon.textContent = audio.muted ? 'SFX OFF' : 'SFX ON';
  }

  // ---------------------------------------------------------------------------
  // Update Loop
  // ---------------------------------------------------------------------------
  function updateAmbientTitle(dt) {
    elapsed += dt;
    // Gentle autonomous figure-eight drone patrol behind the title panel
    const targetX = WORLD_W * 0.5 + Math.cos(elapsed * 0.55) * 260;
    const targetY = WORLD_H * 0.5 + Math.sin(elapsed * 1.1) * 140;
    const dx = targetX - drone.x;
    const dy = targetY - drone.y;
    drone.x += dx * dt * 2.2;
    drone.y += dy * dt * 2.2;
    drone.angle = Math.atan2(dy, dx);
    drone.thrusterPhase += dt * 10;

    for (const p of pods) {
      p.pulsePhase += dt * 2.2;
    }
    for (const rp of refillPads) {
      rp.phase += dt * 1.8;
    }
    updateFrostMotes(dt);
  }

  function updateFrostMotes(dt) {
    for (const m of frostMotes) {
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.twinkle += dt * 2.5;
      if (m.y > WORLD_H + 10) {
        m.y = -10;
        m.x = Math.random() * WORLD_W;
      }
      if (m.x < -10) m.x = WORLD_W + 10;
      if (m.x > WORLD_W + 10) m.x = -10;
    }
  }

  function update(dt) {
    if (state === 'title') {
      updateAmbientTitle(dt);
      return;
    }
    if (state !== 'playing') return;

    elapsed += dt;
    cycleTimer += dt;
    drone.thrusterPhase += dt * 14;

    if (bannerTimer > 0) {
      bannerTimer -= dt;
      if (bannerTimer <= 0) {
        ui.cycleBanner.classList.remove('show');
      }
    }

    if (shakeTime > 0) {
      shakeTime = Math.max(0, shakeTime - dt);
      if (shakeTime === 0) shakeMag = 0;
    }

    // Cycle progression
    if (cycleTimer >= CONFIG.cycleDuration) {
      cycleTimer -= CONFIG.cycleDuration;
      cycle += 1;
      const aliveCount = pods.filter((p) => !p.lost).length;
      const bonus = aliveCount * 100;
      score += bonus;
      drone.coolant = drone.maxCoolant;
      audio.playCycleUp();
      showCycleBanner(`CYCLE ${String(cycle).padStart(2, '0')}  +${bonus}`);
    }

    // Drone movement
    let mx = 0;
    let my = 0;
    if (input.keys.has('KeyW') || input.keys.has('ArrowUp')) my -= 1;
    if (input.keys.has('KeyS') || input.keys.has('ArrowDown')) my += 1;
    if (input.keys.has('KeyA') || input.keys.has('ArrowLeft')) mx -= 1;
    if (input.keys.has('KeyD') || input.keys.has('ArrowRight')) mx += 1;
    const mag = Math.hypot(mx, my);
    if (mag > 0) {
      mx /= mag;
      my /= mag;
      drone.vx += mx * CONFIG.droneAccel * dt;
      drone.vy += my * CONFIG.droneAccel * dt;
    }

    // Apply icy inertial damping
    const dragFactor = Math.exp(-CONFIG.droneDrag * dt);
    drone.vx *= dragFactor;
    drone.vy *= dragFactor;

    const spd = Math.hypot(drone.vx, drone.vy);
    if (spd > CONFIG.droneMaxSpeed) {
      const s = CONFIG.droneMaxSpeed / spd;
      drone.vx *= s;
      drone.vy *= s;
    }

    drone.x += drone.vx * dt;
    drone.y += drone.vy * dt;

    // Keep drone inside vault walls
    const minX = VAULT_MARGIN + CONFIG.droneRadius + 6;
    const maxX = WORLD_W - VAULT_MARGIN - CONFIG.droneRadius - 6;
    const minY = VAULT_MARGIN + CONFIG.droneRadius + 6;
    const maxY = WORLD_H - VAULT_MARGIN - CONFIG.droneRadius - 6;
    if (drone.x < minX) { drone.x = minX; drone.vx *= -0.3; }
    if (drone.x > maxX) { drone.x = maxX; drone.vx = Math.min(0, drone.vx * -0.3); }
    if (drone.y < minY) { drone.y = minY; drone.vy *= -0.3; }
    if (drone.y > maxY) { drone.y = maxY; drone.vy = Math.min(0, drone.vy * -0.3); }

    // Smooth circular separation from cryo-pods
    for (const pod of pods) {
      const d = dist(drone.x, drone.y, pod.x, pod.y);
      const minD = CONFIG.droneRadius + pod.r + 2;
      if (d < minD && d > 0.001) {
        const nx = (drone.x - pod.x) / d;
        const ny = (drone.y - pod.y) / d;
        drone.x = pod.x + nx * minD;
        drone.y = pod.y + ny * minD;
      }
    }

    // Drone aiming
    if (input.useMouseAim && elapsed - input.lastMouseMove < 6) {
      const targetAngle = Math.atan2(input.mouseY - drone.y, input.mouseX - drone.x);
      drone.angle += angleDiff(drone.angle, targetAngle) * Math.min(1, dt * 18);
    } else if (mag > 0) {
      const targetAngle = Math.atan2(my, mx);
      drone.angle += angleDiff(drone.angle, targetAngle) * Math.min(1, dt * 12);
    }

    // Refill pad check
    drone.onPad = false;
    for (const rp of refillPads) {
      rp.phase += dt * 2.2;
      if (dist(drone.x, drone.y, rp.x, rp.y) <= rp.r + 12) {
        drone.onPad = true;
      }
    }

    // Pulse cooldown
    if (drone.pulseCooldown > 0) {
      drone.pulseCooldown = Math.max(0, drone.pulseCooldown - dt);
    }

    // Cryo-beam firing logic
    const wantsFire = input.mouseDown || input.keys.has('Space');
    if (wantsFire && drone.coolant > 1.5) {
      drone.firing = true;
      drone.coolant = Math.max(0, drone.coolant - CONFIG.beamCoolantDrain * dt);
      applyBeamEffects(dt);
    } else {
      drone.firing = false;
      const regen = drone.onPad ? CONFIG.padCoolantRegen : CONFIG.coolantRegen;
      drone.coolant = Math.min(drone.maxCoolant, drone.coolant + regen * dt);
    }
    if (drone.firing && drone.onPad) {
      drone.coolant = Math.min(drone.maxCoolant, drone.coolant + CONFIG.padCoolantRegen * 0.45 * dt);
    }
    audio.updateBeam(drone.firing);

    // Subtle drone coolant mist trail
    if (Math.hypot(drone.vx, drone.vy) > 65 && Math.random() < 0.35) {
      particles.push({
        x: drone.x - Math.cos(drone.angle) * 14 + (Math.random() - 0.5) * 6,
        y: drone.y - Math.sin(drone.angle) * 14 + (Math.random() - 0.5) * 6,
        vx: -drone.vx * 0.14 + (Math.random() - 0.5) * 18,
        vy: -drone.vy * 0.14 + (Math.random() - 0.5) * 18,
        life: 0.32,
        maxLife: 0.32,
        size: 2.2 + Math.random() * 1.8,
        color: drone.onPad ? '#80ffff' : '#4ad8f5',
        drag: 2.2,
      });
    }

    // Spawn thermal breaches
    const maxBreaches = Math.min(7, CONFIG.maxBreachesBase + Math.floor((cycle - 1) * 0.8));
    breachSpawnTimer -= dt;
    if (breachSpawnTimer <= 0 && breaches.length < maxBreaches) {
      spawnBreach();
      const baseInterval = Math.max(2.9, 6.4 - (cycle - 1) * 0.5);
      breachSpawnTimer = baseInterval * (0.8 + Math.random() * 0.45);
    }

    // Spawn heat wisps in cycle 2+
    if (cycle >= 2) {
      wispSpawnTimer -= dt;
      if (wispSpawnTimer <= 0 && wisps.length < Math.min(6, 1 + cycle)) {
        const src = breaches.length > 0 ? breaches[Math.floor(Math.random() * breaches.length)] : null;
        spawnWisp(src);
        wispSpawnTimer = Math.max(3.6, 8.2 - cycle * 0.55);
      }
    }

    // Spawn bonus cryo cells
    cellSpawnTimer -= dt;
    if (cellSpawnTimer <= 0) {
      spawnCryoCell();
      cellSpawnTimer = 14 + Math.random() * 6;
    }

    // Update cryo cells
    for (let i = cryoCells.length - 1; i >= 0; i--) {
      const c = cryoCells[i];
      c.phase += dt * 4;
      c.life -= dt;
      if (dist(drone.x, drone.y, c.x, c.y) < CONFIG.droneRadius + c.r + 8) {
        drone.coolant = drone.maxCoolant;
        score += 120;
        audio.playPickup();
        spawnBurst(c.x, c.y, 18, '#7af5ff', 140, 0.5, 3.2);
        addFloatingText(c.x, c.y - 16, 'LN₂ +120', '#9ef4ff');
        cryoCells.splice(i, 1);
      } else if (c.life <= 0) {
        cryoCells.splice(i, 1);
      }
    }

    // Update thermal breaches & heat nearby pods
    for (let i = breaches.length - 1; i >= 0; i--) {
      const b = breaches[i];
      b.phase += dt * 5.2;
      b.hitFlash = Math.max(0, b.hitFlash - dt * 4);
      b.sparkTimer -= dt;

      if (b.sparkTimer <= 0) {
        b.sparkTimer = 0.11;
        particles.push({
          x: b.x + (Math.random() - 0.5) * 24,
          y: b.y + (Math.random() - 0.5) * 18,
          vx: (Math.random() - 0.5) * 32,
          vy: -28 - Math.random() * 44,
          life: 0.45,
          maxLife: 0.45,
          size: 2.2 + Math.random() * 2.5,
          color: Math.random() < 0.5 ? '#ff9838' : '#ff5247',
          drag: 1.0,
        });
      }

      // Radiate heat onto nearby cryo-pods
      for (const pod of pods) {
        if (pod.lost) continue;
        const d = dist(b.x, b.y, pod.x, pod.y);
        if (d < CONFIG.breachHeatRange) {
          const factor = 1 - d / CONFIG.breachHeatRange;
          pod.heat = Math.min(1, pod.heat + b.heatOutput * factor * factor * 1.45 * dt);
        }
      }
    }

    // Update heat wisps
    for (let i = wisps.length - 1; i >= 0; i--) {
      const w = wisps[i];
      w.phase += dt * 7;
      w.hitFlash = Math.max(0, w.hitFlash - dt * 5);

      let target = pods.find((p) => p.label === w.targetLabel && !p.lost);
      if (!target) {
        const alive = pods.filter((p) => !p.lost);
        if (alive.length > 0) {
          target = alive[Math.floor(Math.random() * alive.length)];
          w.targetLabel = target.label;
        }
      }

      if (target) {
        const dx = target.x - w.x;
        const dy = target.y - w.y;
        const d = Math.hypot(dx, dy) || 1;
        const stopDist = target.r + w.r + 12;
        if (d > stopDist) {
          w.vx = lerp(w.vx, (dx / d) * w.speed, dt * 4);
          w.vy = lerp(w.vy, (dy / d) * w.speed, dt * 4);
          w.x += w.vx * dt;
          w.y += w.vy * dt;
        } else {
          // Orbit and warm the pod
          w.x += (-dy / d) * 35 * dt;
          w.y += (dx / d) * 35 * dt;
          target.heat = Math.min(1, target.heat + 0.085 * dt);
        }
      }
    }

    // Update cryo-pods
    let alivePods = 0;
    let criticalFound = false;
    for (const pod of pods) {
      pod.pulsePhase += dt * (pod.heat > CONFIG.criticalThreshold ? 9 : 2.8);
      pod.frostGlow = Math.max(0, pod.frostGlow - dt * 2.5);

      if (pod.lost) continue;
      alivePods++;

      const ambientDrift = CONFIG.ambientDriftBase * (1 + (cycle - 1) * 0.16);
      pod.heat = Math.min(1, pod.heat + ambientDrift * dt);

      if (pod.heat >= CONFIG.criticalThreshold) {
        criticalFound = true;
      }

      if (pod.heat >= 1) {
        pod.lost = true;
        alivePods--;
        audio.playPodLost();
        triggerShake(12, 0.45);
        spawnBurst(pod.x, pod.y, 40, '#ff4d6d', 220, 0.85, 5);
        spawnBurst(pod.x, pod.y, 20, '#d8f6ff', 140, 0.7, 3.8);
        addFloatingText(pod.x, pod.y - 36, 'POD BREACHED!', '#ff4d6d');
      }
    }

    if (criticalFound) {
      audio.playPodCritical();
    }

    if (alivePods <= 0) {
      triggerGameOver();
      return;
    }

    // Update particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      const d = Math.exp(-p.drag * dt);
      p.vx *= d;
      p.vy *= d;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }

    // Update shockwaves
    for (let i = shockwaves.length - 1; i >= 0; i--) {
      const s = shockwaves[i];
      s.life -= dt;
      if (s.life <= 0) {
        shockwaves.splice(i, 1);
        continue;
      }
      const progress = 1 - s.life / s.maxLife;
      s.r = lerp(18, s.maxR, 1 - Math.pow(1 - progress, 3));
    }

    // Update floating texts
    for (let i = floatingTexts.length - 1; i >= 0; i--) {
      const t = floatingTexts[i];
      t.life -= dt;
      t.y -= 32 * dt;
      if (t.life <= 0) {
        floatingTexts.splice(i, 1);
      }
    }

    updateFrostMotes(dt);

    // Passive score trickles while keeping pods alive
    score += dt * alivePods * 0.8;

    // Periodic HUD sync
    if (elapsed - lastHudSync > 0.06) {
      syncHud(false);
    }
  }

  function applyBeamEffects(dt) {
    // Emit crisp directional LN2 spray particles
    const nozzleX = drone.x + Math.cos(drone.angle) * 20;
    const nozzleY = drone.y + Math.sin(drone.angle) * 20;

    for (let i = 0; i < 3; i++) {
      const spread = (Math.random() - 0.5) * CONFIG.beamHalfAngle * 1.8;
      const a = drone.angle + spread;
      const spd = 330 + Math.random() * 210;
      particles.push({
        x: nozzleX,
        y: nozzleY,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: 0.36 + Math.random() * 0.16,
        maxLife: 0.5,
        size: 3 + Math.random() * 3.8,
        color: Math.random() < 0.35 ? '#e6fdff' : '#58e8ff',
        drag: 1.8,
      });
    }

    const inCone = (tx, ty, targetRadius) => {
      const d = dist(drone.x, drone.y, tx, ty);
      if (d > CONFIG.beamRange + targetRadius) return false;
      const a = Math.atan2(ty - drone.y, tx - drone.x);
      return Math.abs(angleDiff(drone.angle, a)) <= CONFIG.beamHalfAngle + Math.atan2(targetRadius, Math.max(24, d));
    };

    // Cool pods
    for (const pod of pods) {
      if (pod.lost) continue;
      if (inCone(pod.x, pod.y, pod.r)) {
        pod.heat = Math.max(0, pod.heat - 0.28 * dt);
        pod.frostGlow = Math.min(1, pod.frostGlow + dt * 4);
      }
    }

    // Seal thermal breaches
    for (let i = breaches.length - 1; i >= 0; i--) {
      const b = breaches[i];
      if (inCone(b.x, b.y, b.r)) {
        b.stability -= 1.0 * dt;
        b.hitFlash = 1;
        if (Math.random() < 0.3) {
          spawnBurst(b.x, b.y, 1, '#c8f8ff', 80, 0.3, 2.8);
        }
        if (b.stability <= 0) {
          sealBreach(i);
        }
      }
    }

    // Freeze/dissipate heat wisps
    for (let i = wisps.length - 1; i >= 0; i--) {
      const w = wisps[i];
      if (inCone(w.x, w.y, w.r)) {
        w.hp -= 1.15 * dt;
        w.hitFlash = 1;
        w.x += Math.cos(drone.angle) * 75 * dt;
        w.y += Math.sin(drone.angle) * 75 * dt;
        if (w.hp <= 0) {
          audio.playWispKill();
          spawnBurst(w.x, w.y, 14, '#7bf0ff', 150, 0.4, 3);
          addFloatingText(w.x, w.y - 12, '+80', '#9ef4ff');
          score += 80;
          wisps.splice(i, 1);
        }
      }
    }
  }

  function syncHud(force) {
    if (!force && elapsed - lastHudSync < 0.05) return;
    lastHudSync = elapsed;

    const alive = pods.filter((p) => !p.lost);
    const avgHeat = alive.length > 0
      ? alive.reduce((sum, p) => sum + p.heat, 0) / alive.length
      : 1;
    const tempC = Math.round(lerp(CONFIG.baseTempC, CONFIG.thawTempC, avgHeat));

    ui.hudCycle.textContent = String(cycle).padStart(2, '0');
    ui.hudScore.textContent = String(Math.floor(score)).padStart(5, '0');
    ui.hudPods.textContent = `${alive.length}/${pods.length}`;
    ui.hudCoolantText.textContent = `${Math.round(drone.coolant)}%`;
    ui.hudCoolantBar.style.width = `${clamp(drone.coolant, 0, 100)}%`;
    ui.hudTempText.textContent = `${tempC}°C`;
    ui.hudTempBar.style.width = `${clamp(avgHeat * 100, 4, 100)}%`;

    if (drone.pulseCooldown <= 0 && drone.coolant >= CONFIG.pulseCost) {
      ui.hudPulseStatus.textContent = 'READY';
      ui.hudPulseStatus.className = 'hud-value-sm ready';
    } else if (drone.pulseCooldown > 0) {
      ui.hudPulseStatus.textContent = `${drone.pulseCooldown.toFixed(1)}s`;
      ui.hudPulseStatus.className = 'hud-value-sm cooling';
    } else {
      ui.hudPulseStatus.textContent = 'LOW LN₂';
      ui.hudPulseStatus.className = 'hud-value-sm cooling';
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  function render() {
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

    // Outer edge-to-edge backdrop
    ctx.fillStyle = '#040911';
    ctx.fillRect(0, 0, view.width, view.height);

    ctx.save();
    let sx = 0;
    let sy = 0;
    if (shakeTime > 0) {
      sx = (Math.random() - 0.5) * shakeMag * 2;
      sy = (Math.random() - 0.5) * shakeMag * 2;
    }

    ctx.translate(view.offsetX + sx, view.offsetY + sy);
    ctx.scale(view.scale, view.scale);

    // Floor background cache
    if (floorPatternCanvas) {
      ctx.drawImage(floorPatternCanvas, 0, 0);
    }

    drawRefillPads();
    drawBreaches();
    drawCryoCells();
    drawPods();
    drawBeam();
    drawShockwaves();
    drawWisps();
    drawDrone();
    drawParticles();
    drawFrostMotes();
    drawFloatingTexts();

    // Subtle icy vignette around vault interior
    const vig = ctx.createRadialGradient(
      WORLD_W * 0.5, WORLD_H * 0.5, WORLD_H * 0.36,
      WORLD_W * 0.5, WORLD_H * 0.5, WORLD_W * 0.62
    );
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, 'rgba(2, 8, 16, 0.55)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    ctx.restore();
  }

  function drawRefillPads() {
    for (const rp of refillPads) {
      const pulse = 0.5 + 0.5 * Math.sin(rp.phase);

      const glow = ctx.createRadialGradient(rp.x, rp.y, 6, rp.x, rp.y, rp.r + 18);
      glow.addColorStop(0, `rgba(84, 232, 255, ${0.22 + pulse * 0.1})`);
      glow.addColorStop(1, 'rgba(84, 232, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r + 18, 0, Math.PI * 2);
      ctx.fill();

      // Outer ring
      ctx.strokeStyle = `rgba(90, 234, 255, ${0.42 + pulse * 0.25})`;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r, rp.phase * 0.25, rp.phase * 0.25 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Inner docking circle
      ctx.fillStyle = 'rgba(10, 36, 56, 0.85)';
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r - 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(140, 245, 255, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = 'rgba(165, 246, 255, 0.85)';
      ctx.font = '700 12px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('LN₂', rp.x, rp.y);
    }
  }

  function drawBreaches() {
    for (const b of breaches) {
      const ratio = clamp(b.stability / b.maxStability, 0, 1);
      const pulse = 0.5 + 0.5 * Math.sin(b.phase);

      // Heat shimmer halo
      const heatRadius = 90 + pulse * 18;
      const halo = ctx.createRadialGradient(b.x, b.y, 4, b.x, b.y, heatRadius);
      halo.addColorStop(0, `rgba(255, 118, 42, ${0.42 + pulse * 0.14})`);
      halo.addColorStop(0.5, 'rgba(255, 72, 42, 0.12)');
      halo.addColorStop(1, 'rgba(255, 72, 42, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(b.x, b.y, heatRadius, 0, Math.PI * 2);
      ctx.fill();

      // Fissure core
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.fillStyle = b.hitFlash > 0.1 ? '#b8f7ff' : '#3a1408';
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const rad = i % 2 === 0 ? b.r : b.r * 0.62;
        if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = b.hitFlash > 0.1 ? '#8ff4ff' : `rgba(255, 166, 66, ${0.75 + pulse * 0.25})`;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Glowing molten center
      ctx.fillStyle = b.hitFlash > 0.1 ? '#ffffff' : '#ffaa44';
      ctx.beginPath();
      ctx.arc(0, 0, 8 + pulse * 3.5, 0, Math.PI * 2);
      ctx.fill();

      // Stability gauge ring
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(0, 0, b.r + 10, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = b.hitFlash > 0.1 ? '#64f0ff' : '#ff7b29';
      ctx.beginPath();
      ctx.arc(0, 0, b.r + 10, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * ratio);
      ctx.stroke();

      ctx.restore();
    }
  }

  function drawPods() {
    for (const pod of pods) {
      const heat = clamp(pod.heat, 0, 1);
      const isCrit = !pod.lost && heat >= CONFIG.criticalThreshold;
      const pulse = 0.5 + 0.5 * Math.sin(pod.pulsePhase);

      let coreColor = '#54e8ff';
      let glowColor = 'rgba(84, 232, 255, 0.34)';
      if (pod.lost) {
        coreColor = '#3a4654';
        glowColor = 'rgba(255, 66, 97, 0.12)';
      } else if (heat > 0.68) {
        coreColor = '#ff4261';
        glowColor = `rgba(255, 66, 97, ${0.35 + pulse * 0.28})`;
      } else if (heat > 0.38) {
        coreColor = '#ffab40';
        glowColor = 'rgba(255, 171, 64, 0.32)';
      }

      // Ambient glow
      const halo = ctx.createRadialGradient(pod.x, pod.y, 10, pod.x, pod.y, pod.r + 30);
      halo.addColorStop(0, glowColor);
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(pod.x, pod.y, pod.r + 30, 0, Math.PI * 2);
      ctx.fill();

      // Critical warning ring
      if (isCrit) {
        ctx.strokeStyle = `rgba(255, 66, 97, ${0.35 + pulse * 0.55})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(pod.x, pod.y, pod.r + 14 + pulse * 7, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Frost cooling flash ring
      if (pod.frostGlow > 0.04 && !pod.lost) {
        ctx.strokeStyle = `rgba(170, 250, 255, ${pod.frostGlow * 0.7})`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(pod.x, pod.y, pod.r + 9, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Metallic octagonal base casing
      ctx.save();
      ctx.translate(pod.x, pod.y);
      ctx.fillStyle = '#0e1f30';
      ctx.strokeStyle = pod.lost ? '#4e5d6b' : '#7ad8f5';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
        const rad = pod.r + 3;
        if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Inner cryo glass dome
      const innerGrad = ctx.createRadialGradient(-8, -8, 2, 0, 0, pod.r - 6);
      if (pod.lost) {
        innerGrad.addColorStop(0, '#44353c');
        innerGrad.addColorStop(1, '#1a1e24');
      } else {
        innerGrad.addColorStop(0, '#eaffff');
        innerGrad.addColorStop(0.45, coreColor);
        innerGrad.addColorStop(1, '#082032');
      }
      ctx.fillStyle = innerGrad;
      ctx.beginPath();
      ctx.arc(0, 0, pod.r - 8, 0, Math.PI * 2);
      ctx.fill();

      // Frost crystal crosshairs inside dome
      if (!pod.lost) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, -14);
        ctx.lineTo(0, 14);
        ctx.moveTo(-14, 0);
        ctx.lineTo(14, 0);
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(255, 66, 97, 0.7)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-10, -10);
        ctx.lineTo(10, 10);
        ctx.moveTo(10, -10);
        ctx.lineTo(-10, 10);
        ctx.stroke();
      }

      // Diegetic thermal integrity ring
      const integrity = 1 - heat;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, 0, pod.r + 7, 0, Math.PI * 2);
      ctx.stroke();

      if (!pod.lost) {
        ctx.strokeStyle = coreColor;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(0, 0, pod.r + 7, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * integrity);
        ctx.stroke();
      }

      // Pod ID & Temp readout
      const tempC = Math.round(lerp(CONFIG.baseTempC, CONFIG.thawTempC, heat));
      ctx.fillStyle = pod.lost ? '#ff647d' : '#c9f3ff';
      ctx.font = '700 10px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(pod.lost ? 'THAWED' : `${pod.label} ${tempC}°C`, 0, pod.r + 12);

      ctx.restore();
    }
  }

  function drawCryoCells() {
    for (const c of cryoCells) {
      const bob = Math.sin(c.phase) * 4;
      const glow = ctx.createRadialGradient(c.x, c.y + bob, 2, c.x, c.y + bob, 26);
      glow.addColorStop(0, 'rgba(130, 250, 255, 0.55)');
      glow.addColorStop(1, 'rgba(84, 232, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(c.x, c.y + bob, 26, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(c.x, c.y + bob);
      ctx.rotate(Math.PI * 0.25);
      ctx.fillStyle = '#c8fcff';
      ctx.strokeStyle = '#1fbce6';
      ctx.lineWidth = 2;
      ctx.fillRect(-9, -9, 18, 18);
      ctx.strokeRect(-9, -9, 18, 18);
      ctx.restore();
    }
  }

  function drawBeam() {
    if (!drone.firing || state !== 'playing') return;

    const nozzleX = drone.x + Math.cos(drone.angle) * 18;
    const nozzleY = drone.y + Math.sin(drone.angle) * 18;
    const grad = ctx.createRadialGradient(nozzleX, nozzleY, 6, nozzleX, nozzleY, CONFIG.beamRange);
    grad.addColorStop(0, 'rgba(220, 254, 255, 0.55)');
    grad.addColorStop(0.45, 'rgba(84, 232, 255, 0.26)');
    grad.addColorStop(1, 'rgba(84, 232, 255, 0)');

    ctx.save();
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(nozzleX, nozzleY);
    ctx.arc(
      nozzleX,
      nozzleY,
      CONFIG.beamRange,
      drone.angle - CONFIG.beamHalfAngle,
      drone.angle + CONFIG.beamHalfAngle
    );
    ctx.closePath();
    ctx.fill();

    // Inner bright jet core
    ctx.strokeStyle = 'rgba(215, 253, 255, 0.65)';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(nozzleX, nozzleY);
    ctx.lineTo(
      nozzleX + Math.cos(drone.angle) * (CONFIG.beamRange * 0.42),
      nozzleY + Math.sin(drone.angle) * (CONFIG.beamRange * 0.42)
    );
    ctx.stroke();
    ctx.restore();
  }

  function drawShockwaves() {
    for (const s of shockwaves) {
      const alpha = s.life / s.maxLife;
      ctx.strokeStyle = `rgba(120, 248, 255, ${alpha * 0.85})`;
      ctx.lineWidth = 10 * alpha + 2;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = `rgba(255, 255, 255, ${alpha * 0.5})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r * 0.88, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function drawWisps() {
    for (const w of wisps) {
      const pulse = 0.5 + 0.5 * Math.sin(w.phase);
      const r = w.r + pulse * 3;
      const glow = ctx.createRadialGradient(w.x, w.y, 2, w.x, w.y, r * 2.1);
      glow.addColorStop(0, w.hitFlash > 0.1 ? 'rgba(180, 250, 255, 0.8)' : 'rgba(255, 110, 48, 0.7)');
      glow.addColorStop(1, 'rgba(255, 70, 30, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(w.x, w.y, r * 2.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = w.hitFlash > 0.1 ? '#ffffff' : '#ffcf70';
      ctx.beginPath();
      ctx.arc(w.x, w.y, w.r * 0.65, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawDrone() {
    ctx.save();
    ctx.translate(drone.x, drone.y);

    // Grounded soft shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.ellipse(0, 10, 19, 14, 0, 0, Math.PI * 2);
    ctx.fill();

    // LN2 refill aura
    if (drone.onPad) {
      ctx.strokeStyle = 'rgba(130, 255, 255, 0.65)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, 28 + Math.sin(drone.thrusterPhase) * 2.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.rotate(drone.angle);

    // Rear thruster glow
    const thrust = 0.5 + 0.5 * Math.sin(drone.thrusterPhase);
    ctx.fillStyle = `rgba(84, 232, 255, ${0.45 + thrust * 0.35})`;
    ctx.beginPath();
    ctx.ellipse(-18, -6, 6 + thrust * 3, 3.2, 0, 0, Math.PI * 2);
    ctx.ellipse(-18, 6, 6 + thrust * 3, 3.2, 0, 0, Math.PI * 2);
    ctx.fill();

    // Side stabilizers
    ctx.fillStyle = '#183750';
    ctx.strokeStyle = '#6fe6ff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(-14, -17, 18, 8, 3);
    ctx.roundRect(-14, 9, 18, 8, 3);
    ctx.fill();
    ctx.stroke();

    // Main drone chassis
    const bodyGrad = ctx.createLinearGradient(-14, -14, 18, 14);
    bodyGrad.addColorStop(0, '#1e425e');
    bodyGrad.addColorStop(1, '#eaf8ff');
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.moveTo(20, 0);
    ctx.lineTo(6, -13);
    ctx.lineTo(-14, -10);
    ctx.lineTo(-18, 0);
    ctx.lineTo(-14, 10);
    ctx.lineTo(6, 13);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#8ef4ff';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Cryo nozzle tip
    ctx.fillStyle = '#54e8ff';
    ctx.beginPath();
    ctx.roundRect(14, -4, 9, 8, 2);
    ctx.fill();

    // Core visor indicator reflecting coolant
    const coolantRatio = drone.coolant / drone.maxCoolant;
    ctx.fillStyle = coolantRatio > 0.25 ? '#54e8ff' : '#ff5566';
    ctx.beginPath();
    ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawParticles() {
    for (const p of particles) {
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.4 + alpha * 0.6), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawFrostMotes() {
    for (const m of frostMotes) {
      const twinkle = 0.65 + 0.35 * Math.sin(m.twinkle);
      ctx.fillStyle = `rgba(210, 248, 255, ${m.alpha * twinkle})`;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawFloatingTexts() {
    ctx.font = '700 14px "Cascadia Code", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of floatingTexts) {
      const alpha = clamp(t.life / t.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#031018';
      ctx.fillText(t.text, t.x + 1, t.y + 1);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------------------
  // Resize & Coordinate Mapping
  // ---------------------------------------------------------------------------
  function handleResize() {
    view.width = window.innerWidth;
    view.height = window.innerHeight;
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.floor(view.width * view.dpr);
    canvas.height = Math.floor(view.height * view.dpr);

    const scaleX = view.width / WORLD_W;
    const scaleY = view.height / WORLD_H;
    view.scale = Math.min(scaleX, scaleY);
    view.offsetX = (view.width - WORLD_W * view.scale) * 0.5;
    view.offsetY = (view.height - WORLD_H * view.scale) * 0.5;
  }

  function clientToWorld(clientX, clientY) {
    return {
      x: (clientX - view.offsetX) / view.scale,
      y: (clientY - view.offsetY) / view.scale,
    };
  }

  // ---------------------------------------------------------------------------
  // Event Binding
  // ---------------------------------------------------------------------------
  window.addEventListener('resize', handleResize);

  window.addEventListener('keydown', (e) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }

    input.keys.add(e.code);

    if (e.code === 'KeyP' || e.code === 'Escape') {
      if (state === 'playing' || state === 'paused') togglePause();
    } else if (e.code === 'KeyM') {
      toggleMute();
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyE') {
      activateCryoPulse();
    } else if (e.code === 'Enter' && (state === 'title' || state === 'gameover')) {
      startGame();
    }
  });

  window.addEventListener('keyup', (e) => {
    input.keys.delete(e.code);
  });

  canvas.addEventListener('mousemove', (e) => {
    const pos = clientToWorld(e.clientX, e.clientY);
    input.mouseX = pos.x;
    input.mouseY = pos.y;
    input.useMouseAim = true;
    input.lastMouseMove = elapsed;
  });

  canvas.addEventListener('mousedown', (e) => {
    audio.unlock();
    const pos = clientToWorld(e.clientX, e.clientY);
    input.mouseX = pos.x;
    input.mouseY = pos.y;
    input.useMouseAim = true;
    input.lastMouseMove = elapsed;

    if (e.button === 0) {
      input.mouseDown = true;
    } else if (e.button === 2) {
      activateCryoPulse();
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) input.mouseDown = false;
  });

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  window.addEventListener('blur', () => {
    input.keys.clear();
    input.mouseDown = false;
    if (state === 'playing') togglePause();
  });

  // UI Buttons
  ui.btnStart.addEventListener('click', startGame);
  ui.btnRestart.addEventListener('click', startGame);
  ui.btnRestartPause.addEventListener('click', startGame);
  ui.btnResume.addEventListener('click', togglePause);
  ui.btnPause.addEventListener('click', togglePause);
  ui.btnMute.addEventListener('click', toggleMute);

  // ---------------------------------------------------------------------------
  // Boot & Main Loop
  // ---------------------------------------------------------------------------
  buildFloorCache();
  initFrostMotes();
  setupVaultEntities();
  handleResize();
  setOverlayVisibility();

  let lastFrameTime = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    update(dt);
    render();

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
