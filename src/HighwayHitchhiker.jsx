import { useEffect, useRef, useState } from 'react'

/* =========================================================================
 * Highway Hitchhiker
 * A retro LCD-style remake of the 1980s Radio Shack "Highway" handheld game.
 *
 * The file is organized in three layers:
 *   1. Constants + small helpers + the WebAudio sound module.
 *   2. Pure-ish GAME LOGIC (updateGame + spawners) that mutates a plain
 *      game-state object. No canvas / DOM here.
 *   3. RENDERING (drawGame + draw* helpers) that reads the state and paints
 *      the canvas. No state mutation here.
 * The React component at the bottom wires input, the rAF loop, the HUD and
 * the overlay screens together.
 * ====================================================================== */

/* ------------------------------------------------------------------ *
 * 1. Constants & helpers
 * ------------------------------------------------------------------ */

const W = 260 // logical canvas width
const H = 460 // logical canvas height
const LANES = 5
const LANE_W = W / LANES
const PLAYER_Y = H - 82
const CAR_W = 34
const CAR_H = 52

// Retro LCD palette — a washed greenish-grey "screen".
const COL = {
  screen: '#8ba36b',
  road: '#7d945d',
  shoulder: '#6d8450',
  ink: '#232f1c',
  shade: '#41512f',
  light: '#c7d69c',
  warn: '#b7452f',
  warnInk: '#7a2c1e',
}

const HS_KEY = 'highway-hitchhiker-highscore'

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
const lerp = (a, b, t) => a + (b - a) * t
const rand = (a, b) => a + Math.random() * (b - a)
const randInt = (a, b) => Math.floor(rand(a, b + 1))
const laneCenter = (lane) => lane * LANE_W + LANE_W / 2

const OBSTACLE_TYPES = ['dog', 'log', 'barricade']
const SLOT_SYMBOLS = ['fuel', 'coin', 'car', 'star', 'cherry']

/* --- Sound: tiny WebAudio blips, created lazily after a user gesture --- */
function createAudio() {
  let ctx = null
  let muted = false
  const ensure = () => {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext
      if (AC) ctx = new AC()
    }
    if (ctx && ctx.state === 'suspended') ctx.resume()
    return ctx
  }
  // One oscillator "note" with a quick attack/decay envelope.
  const note = (freq, t0, dur, type = 'square', vol = 0.14) => {
    if (!ctx) return
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(freq, t0)
    gain.gain.setValueAtTime(0.0001, t0)
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
    osc.connect(gain).connect(ctx.destination)
    osc.start(t0)
    osc.stop(t0 + dur + 0.02)
  }
  const seq = (steps, type, vol) => {
    if (muted || !ensure()) return
    const now = ctx.currentTime
    steps.forEach(([f, at, dur]) => note(f, now + at, dur, type, vol))
  }
  return {
    unlock: () => ensure(),
    toggleMute() {
      muted = !muted
      return muted
    },
    isMuted: () => muted,
    move: () => seq([[520, 0, 0.05]], 'square', 0.06),
    pickup: () => seq([[440, 0, 0.08], [660, 0.09, 0.1]], 'triangle', 0.13),
    chaching: () =>
      seq([[880, 0, 0.07], [1175, 0.08, 0.12]], 'square', 0.12),
    crash: () =>
      seq(
        [[200, 0, 0.16], [140, 0.06, 0.18], [90, 0.12, 0.22]],
        'sawtooth',
        0.16,
      ),
    reelStop: () => seq([[600, 0, 0.05], [400, 0.05, 0.06]], 'square', 0.1),
    jackpot: () =>
      seq(
        [[523, 0, 0.1], [659, 0.1, 0.1], [784, 0.2, 0.1], [1047, 0.3, 0.22]],
        'square',
        0.13,
      ),
    start: () => seq([[392, 0, 0.09], [523, 0.09, 0.09], [784, 0.18, 0.14]], 'triangle', 0.12),
  }
}

/* ------------------------------------------------------------------ *
 * 2. Game logic
 * ------------------------------------------------------------------ */

function createGame() {
  return {
    phase: 'start', // start | playing | crashing | bonus | gameover
    // player
    playerLane: 2,
    playerX: laneCenter(2),
    squash: 0, // >0 squashed wide (lane change / land), animated back to 0
    // world
    speed: 95,
    baseSpeed: 95,
    speedBoost: 0,
    roadOffset: 0,
    elapsed: 0,
    // entities
    obstacles: [],
    spawnTimer: 1.2,
    particles: [],
    popups: [],
    // quest (hitchhiker pickup / bus-stop dropoff)
    quest: { mode: 'pickup', entity: null, spawnTimer: 2.0 },
    dropoffCount: 0,
    carrying: false,
    bonusPending: 0, // brief beat after the 3rd fare before the bonus starts
    // scoring / lives
    score: 0,
    lives: 3,
    // feedback / timers
    shake: 0,
    invuln: 0,
    crashTimer: 0,
    crashCar: null, // { x, y, angle, vy, vAngle }
    // bonus round
    bonus: null,
  }
}

function resetForNewRun(g) {
  const fresh = createGame()
  Object.assign(g, fresh)
  g.phase = 'playing'
}

function spawnObstacle(g) {
  // Obstacles only ever appear in the 3 middle lanes (indices 1..3),
  // leaving the outer lanes free for the hitchhiker / bus stop quest.
  const lane = randInt(1, 3)
  const type = OBSTACLE_TYPES[randInt(0, OBSTACLE_TYPES.length - 1)]
  g.obstacles.push({ lane, y: -30, type, animT: rand(0, 6), flip: Math.random() < 0.5 })
}

function burst(g, x, y, color, n = 14, spread = 90) {
  for (let i = 0; i < n; i++) {
    const a = rand(0, Math.PI * 2)
    const sp = rand(spread * 0.4, spread)
    g.particles.push({
      x, y,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp - 20,
      life: rand(0.4, 0.8),
      maxLife: 0.8,
      size: rand(2, 4),
      color,
    })
  }
}

function popup(g, x, y, text, big = false) {
  g.popups.push({ x, y, text, life: 1.1, maxLife: 1.1, vy: -34, big })
}

function triggerCrash(g, ox, oy, audio) {
  g.lives -= 1
  g.phase = 'crashing'
  g.crashTimer = 1.25
  g.shake = 14
  g.crashCar = {
    x: g.playerX,
    y: PLAYER_Y,
    angle: 0,
    vAngle: rand(-6, 6),
    vy: -40,
  }
  burst(g, ox, oy, COL.ink, 22, 150)
  burst(g, ox, oy, COL.warn, 10, 130)
  audio && audio.crash()
}

function startBonus(g) {
  g.phase = 'bonus'
  g.bonus = {
    reels: [0, 1, 2].map((i) => ({
      pos: rand(0, SLOT_SYMBOLS.length),
      speed: rand(14, 18),
      spinning: true,
      result: null,
    })),
    stopIndex: 0,
    awarded: 0,
    resultTimer: 0,
    flash: 0,
    autoStop: 3.2, // safety timer so the round self-resolves without input
  }
}

function finishBonus(g) {
  // Award points based on how many of the three symbols match.
  const [a, b, c] = g.bonus.reels.map((r) => r.result)
  let pts = 25
  let label = 'FUEL BONUS'
  if (a === b && b === c) {
    pts = 500
    label = 'JACKPOT!'
  } else if (a === b || b === c || a === c) {
    pts = 150
    label = 'NICE MATCH'
  }
  g.bonus.awarded = pts
  g.bonus.label = label
  g.score += pts
  popup(g, W / 2, H / 2 + 70, '+' + pts, true)
  burst(g, W / 2, H / 2, COL.light, 26, 160)
  g.bonus.resultTimer = 1.9
}

function stopReel(g, audio) {
  const bo = g.bonus
  if (!bo || bo.stopIndex >= 3) return
  const reel = bo.reels[bo.stopIndex]
  if (!reel.spinning) return
  reel.spinning = false
  reel.pos = Math.round(reel.pos)
  reel.result = ((reel.pos % SLOT_SYMBOLS.length) + SLOT_SYMBOLS.length) % SLOT_SYMBOLS.length
  bo.stopIndex += 1
  audio && audio.reelStop()
  if (bo.stopIndex >= 3) {
    finishBonus(g)
    if (g.bonus.awarded >= 500) audio && audio.jackpot()
    else audio && audio.chaching()
  }
}

function endRun(g) {
  g.phase = 'gameover'
  const prev = Number(localStorage.getItem(HS_KEY) || 0)
  if (g.score > prev) localStorage.setItem(HS_KEY, String(g.score))
}

// Fractional lane position of the car (for forgiving-but-honest collisions).
const carFracLane = (g) => g.playerX / LANE_W - 0.5

function updatePlaying(g, dt, audio) {
  g.elapsed += dt
  // Speed ramps up slowly over time, plus permanent boosts from bonus rounds.
  g.baseSpeed = 95 + Math.min(120, g.elapsed * 2.4)
  g.speed = g.baseSpeed + g.speedBoost
  g.roadOffset = (g.roadOffset + g.speed * dt) % 40

  // Short beat between the 3rd fare and the gas-station bonus so the delivery
  // visibly registers before the slot machine takes over the screen.
  if (g.bonusPending > 0) {
    g.bonusPending -= dt
    if (g.bonusPending <= 0) {
      g.bonusPending = 0
      startBonus(g)
      return
    }
  }

  if (g.squash !== 0) g.squash = lerp(g.squash, 0, clamp(dt * 12, 0, 1))
  g.playerX = lerp(g.playerX, laneCenter(g.playerLane), clamp(dt * 14, 0, 1))
  if (g.invuln > 0) g.invuln -= dt
  if (g.shake > 0) g.shake = Math.max(0, g.shake - dt * 40)

  // --- obstacles ---
  g.spawnTimer -= dt
  if (g.spawnTimer <= 0) {
    spawnObstacle(g)
    g.spawnTimer = rand(0.6, 1.15) * (150 / g.speed)
  }
  const frac = carFracLane(g)
  for (const o of g.obstacles) {
    o.y += g.speed * dt
    o.animT += dt
    if (
      g.invuln <= 0 &&
      Math.abs(o.lane - frac) < 0.5 &&
      Math.abs(o.y - PLAYER_Y) < (CAR_H + 34) / 2 - 8
    ) {
      triggerCrash(g, laneCenter(o.lane), o.y, audio)
      return
    }
  }
  g.obstacles = g.obstacles.filter((o) => o.y < H + 40)

  // --- quest: hitchhiker pickup / bus-stop dropoff ---
  updateQuest(g, dt, audio)

  // --- particles / popups ---
  updateEffects(g, dt)
}

function updateQuest(g, dt, audio) {
  const q = g.quest
  const frac = carFracLane(g)
  if (!q.entity) {
    q.spawnTimer -= dt
    if (q.spawnTimer <= 0) {
      const lane = q.mode === 'pickup' ? 0 : LANES - 1
      q.entity = { lane, y: -24, waveT: 0 }
    }
    return
  }
  const e = q.entity
  e.y += g.speed * dt
  e.waveT += dt
  const near = Math.abs(e.lane - frac) < 0.55 && Math.abs(e.y - PLAYER_Y) < 34
  if (near) {
    if (q.mode === 'pickup') {
      g.carrying = true
      q.mode = 'dropoff'
      q.entity = null
      q.spawnTimer = 0.7
      popup(g, laneCenter(e.lane), e.y, 'HOP IN!')
      burst(g, laneCenter(e.lane), e.y, COL.light, 16, 120)
      audio && audio.pickup()
    } else {
      g.carrying = false
      g.dropoffCount += 1
      const pts = 100
      g.score += pts
      q.mode = 'pickup'
      q.entity = null
      q.spawnTimer = rand(1.6, 2.6)
      popup(g, laneCenter(e.lane), e.y, '+' + pts, true)
      burst(g, laneCenter(e.lane), e.y, COL.light, 20, 150)
      audio && audio.chaching()
      if (g.dropoffCount % 3 === 0) {
        // Delay the bonus a beat so this third fare's +100 lands on screen.
        g.bonusPending = 0.9
      }
    }
  } else if (e.y > H + 30) {
    // Missed — try again shortly.
    q.entity = null
    q.spawnTimer = q.mode === 'pickup' ? rand(1.4, 2.4) : rand(0.8, 1.4)
  }
}

function updateEffects(g, dt) {
  for (const p of g.particles) {
    p.x += p.vx * dt
    p.y += p.vy * dt
    p.vy += 220 * dt
    p.life -= dt
  }
  g.particles = g.particles.filter((p) => p.life > 0)
  for (const p of g.popups) {
    p.y += p.vy * dt
    p.vy *= 0.92
    p.life -= dt
  }
  g.popups = g.popups.filter((p) => p.life > 0)
}

function updateCrashing(g, dt, audio) {
  g.crashTimer -= dt
  if (g.shake > 0) g.shake = Math.max(0, g.shake - dt * 30)
  const c = g.crashCar
  if (c) {
    c.x += Math.sin(c.angle) * 4 * dt * 30
    c.y += c.vy * dt
    c.vy += 30 * dt
    c.angle += c.vAngle * dt
  }
  updateEffects(g, dt)
  if (g.crashTimer <= 0) {
    if (g.lives <= 0) {
      endRun(g)
    } else {
      // Resume: clear the road, recenter, brief grace period.
      g.obstacles = []
      g.playerLane = 2
      g.playerX = laneCenter(2)
      g.crashCar = null
      g.invuln = 1.3
      g.spawnTimer = 0.9
      g.squash = 0.4
      g.phase = 'playing'
    }
  }
}

function updateBonus(g, dt, audio) {
  const bo = g.bonus
  if (bo.flash > 0) bo.flash -= dt
  for (const r of bo.reels) {
    if (r.spinning) r.pos += r.speed * dt
  }
  updateEffects(g, dt)
  // Safety net: if the player never taps STOP (e.g. the button was hard to
  // reach), auto-stop a reel so the round always resolves and control returns.
  if (bo.stopIndex < 3) {
    bo.autoStop -= dt
    if (bo.autoStop <= 0) {
      stopReel(g, audio)
      bo.autoStop = 1.8
    }
  }
  if (bo.stopIndex >= 3) {
    bo.resultTimer -= dt
    if (bo.resultTimer <= 0) {
      // Back to the highway, a little faster each time.
      g.speedBoost += 22
      g.bonus = null
      g.invuln = 1.0
      g.spawnTimer = 1.0
      g.phase = 'playing'
    }
  }
}

function updateGame(g, dt, audio) {
  switch (g.phase) {
    case 'playing':
      updatePlaying(g, dt, audio)
      break
    case 'crashing':
      updateCrashing(g, dt, audio)
      break
    case 'bonus':
      updateBonus(g, dt, audio)
      break
    default:
      break
  }
}

/* ------------------------------------------------------------------ *
 * 3. Rendering
 * ------------------------------------------------------------------ */

function drawGame(ctx, g) {
  ctx.save()
  // Screen shake.
  if (g.shake > 0) {
    ctx.translate(rand(-g.shake, g.shake) * 0.4, rand(-g.shake, g.shake) * 0.4)
  }

  drawRoad(ctx, g)

  if (g.phase === 'playing' || g.phase === 'crashing') {
    drawQuestEntity(ctx, g)
    for (const o of g.obstacles) drawObstacle(ctx, o)
    if (g.phase === 'playing') drawCar(ctx, g)
    else drawCrashCar(ctx, g)
    drawParticles(ctx, g)
    drawPopups(ctx, g)
    if (g.carrying) drawPassengerBadge(ctx)
    drawFareProgress(ctx, g)
    if (g.invuln > 0 && g.phase === 'playing') drawGrace(ctx, g)
  }

  ctx.restore()

  if (g.phase === 'bonus') drawBonus(ctx, g)

  drawScreenOverlay(ctx)
}

function drawRoad(ctx, g) {
  ctx.fillStyle = COL.screen
  ctx.fillRect(0, 0, W, H)
  // Road surface (full width, per the top-down 5-lane view) with shoulders.
  ctx.fillStyle = COL.road
  ctx.fillRect(6, 0, W - 12, H)
  ctx.fillStyle = COL.shoulder
  ctx.fillRect(2, 0, 4, H)
  ctx.fillRect(W - 6, 0, 4, H)

  // Dashed lane dividers, scrolling downward.
  ctx.strokeStyle = COL.shade
  ctx.lineWidth = 2
  ctx.setLineDash([16, 24])
  ctx.lineDashOffset = -g.roadOffset
  for (let i = 1; i < LANES; i++) {
    const x = i * LANE_W
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, H)
    ctx.stroke()
  }
  ctx.setLineDash([])
}

function drawCarShape(ctx, w, h, body, ink, headlights = true) {
  // A chunky top-down car centred on the origin.
  const r = 7
  roundRect(ctx, -w / 2, -h / 2, w, h, r)
  ctx.fillStyle = body
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = ink
  ctx.stroke()
  // Windshield + rear window.
  ctx.fillStyle = ink
  roundRect(ctx, -w / 2 + 5, -h / 2 + 9, w - 10, 11, 3)
  ctx.fill()
  roundRect(ctx, -w / 2 + 6, h / 2 - 17, w - 12, 8, 3)
  ctx.fill()
  // Roof stripe.
  ctx.fillRect(-2, -h / 2 + 22, 4, h - 42)
  // Wheels.
  ctx.fillStyle = ink
  ctx.fillRect(-w / 2 - 2, -h / 2 + 10, 3, 12)
  ctx.fillRect(w / 2 - 1, -h / 2 + 10, 3, 12)
  ctx.fillRect(-w / 2 - 2, h / 2 - 20, 3, 12)
  ctx.fillRect(w / 2 - 1, h / 2 - 20, 3, 12)
  if (headlights) {
    ctx.fillStyle = COL.light
    ctx.fillRect(-w / 2 + 3, -h / 2 + 2, 6, 3)
    ctx.fillRect(w / 2 - 9, -h / 2 + 2, 6, 3)
  }
}

function drawCar(ctx, g) {
  ctx.save()
  ctx.translate(g.playerX, PLAYER_Y)
  const sx = 1 + g.squash
  const sy = 1 - g.squash
  ctx.scale(sx, sy)
  drawCarShape(ctx, CAR_W, CAR_H, COL.ink, COL.shade)
  ctx.restore()
}

function drawCrashCar(ctx, g) {
  const c = g.crashCar
  if (!c) return
  ctx.save()
  ctx.translate(c.x, c.y)
  ctx.rotate(c.angle)
  ctx.globalAlpha = clamp(g.crashTimer / 1.25, 0, 1)
  drawCarShape(ctx, CAR_W, CAR_H, COL.shade, COL.ink, false)
  // A couple of "damage" cross marks.
  ctx.strokeStyle = COL.ink
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(-8, -6); ctx.lineTo(8, 6)
  ctx.moveTo(8, -6); ctx.lineTo(-8, 6)
  ctx.stroke()
  ctx.restore()
}

function drawObstacle(ctx, o) {
  const x = laneCenter(o.lane)
  const y = o.y
  ctx.save()
  ctx.translate(x, y)
  if (o.flip) ctx.scale(-1, 1)
  if (o.type === 'dog') drawDog(ctx, o.animT)
  else if (o.type === 'log') drawLog(ctx)
  else drawBarricade(ctx)
  ctx.restore()
}

function drawDog(ctx, t) {
  // Little running dog with an animated leg / tail cycle.
  const swing = Math.sin(t * 12)
  ctx.fillStyle = COL.ink
  // Body.
  roundRect(ctx, -14, -6, 24, 12, 5)
  ctx.fill()
  // Head.
  ctx.beginPath()
  ctx.arc(13, -3, 6, 0, Math.PI * 2)
  ctx.fill()
  // Snout.
  ctx.fillRect(17, -3, 5, 4)
  // Ear.
  ctx.beginPath()
  ctx.moveTo(11, -8)
  ctx.lineTo(14, -14)
  ctx.lineTo(16, -8)
  ctx.fill()
  // Tail (wagging).
  ctx.save()
  ctx.translate(-14, -4)
  ctx.rotate(swing * 0.4 - 0.6)
  ctx.fillRect(-8, -2, 9, 3)
  ctx.restore()
  // Legs (running).
  ctx.lineWidth = 3
  ctx.strokeStyle = COL.ink
  ctx.beginPath()
  ctx.moveTo(-8, 5); ctx.lineTo(-8 + swing * 4, 12)
  ctx.moveTo(-2, 5); ctx.lineTo(-2 - swing * 4, 12)
  ctx.moveTo(6, 5); ctx.lineTo(6 + swing * 4, 12)
  ctx.moveTo(10, 5); ctx.lineTo(10 - swing * 4, 12)
  ctx.stroke()
}

function drawLog(ctx) {
  // Fallen log lying across the lane with visible end grain.
  ctx.fillStyle = COL.shade
  roundRect(ctx, -18, -8, 36, 16, 7)
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = COL.ink
  ctx.stroke()
  // End rings.
  ctx.fillStyle = COL.ink
  ctx.beginPath(); ctx.arc(-15, 0, 4, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = COL.light
  ctx.beginPath(); ctx.arc(-15, 0, 2, 0, Math.PI * 2); ctx.fill()
  // Bark lines.
  ctx.strokeStyle = COL.ink
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(-6, -6); ctx.lineTo(-6, 6)
  ctx.moveTo(4, -6); ctx.lineTo(4, 6)
  ctx.moveTo(12, -6); ctx.lineTo(12, 6)
  ctx.stroke()
}

function drawBarricade(ctx) {
  // Striped road barrier on two legs.
  ctx.fillStyle = COL.light
  roundRect(ctx, -18, -7, 36, 14, 3)
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = COL.ink
  ctx.stroke()
  // Diagonal warning stripes.
  ctx.save()
  ctx.beginPath()
  roundRect(ctx, -18, -7, 36, 14, 3)
  ctx.clip()
  ctx.fillStyle = COL.warnInk
  for (let sx = -26; sx < 26; sx += 10) {
    ctx.beginPath()
    ctx.moveTo(sx, -8)
    ctx.lineTo(sx + 6, -8)
    ctx.lineTo(sx + 14, 8)
    ctx.lineTo(sx + 8, 8)
    ctx.fill()
  }
  ctx.restore()
  // Legs.
  ctx.fillStyle = COL.ink
  ctx.fillRect(-14, 7, 3, 7)
  ctx.fillRect(11, 7, 3, 7)
}

function drawQuestEntity(ctx, g) {
  const e = g.quest.entity
  if (!e) return
  const x = laneCenter(e.lane)
  const y = e.y
  ctx.save()
  ctx.translate(x, y)
  if (g.quest.mode === 'pickup') drawHitchhiker(ctx, e.waveT)
  else drawBusStop(ctx, e.waveT)
  ctx.restore()
}

function drawHitchhiker(ctx, t) {
  // Standing figure with a waving, thumb-out arm.
  const wave = Math.sin(t * 8)
  ctx.fillStyle = COL.ink
  // Head.
  ctx.beginPath(); ctx.arc(0, -16, 5, 0, Math.PI * 2); ctx.fill()
  // Body.
  roundRect(ctx, -5, -11, 10, 16, 3)
  ctx.fill()
  // Legs.
  ctx.lineWidth = 3
  ctx.strokeStyle = COL.ink
  ctx.beginPath()
  ctx.moveTo(-2, 5); ctx.lineTo(-4, 14)
  ctx.moveTo(2, 5); ctx.lineTo(4, 14)
  ctx.stroke()
  // Static arm.
  ctx.beginPath()
  ctx.moveTo(-4, -8); ctx.lineTo(-9, -2)
  ctx.stroke()
  // Waving thumb arm.
  ctx.save()
  ctx.translate(4, -8)
  ctx.rotate(-0.5 + wave * 0.5)
  ctx.beginPath()
  ctx.moveTo(0, 0); ctx.lineTo(9, -2)
  ctx.stroke()
  ctx.fillStyle = COL.ink
  ctx.beginPath(); ctx.arc(10, -3, 2.4, 0, Math.PI * 2); ctx.fill()
  ctx.restore()
  // Little "thumb" sparkle marker above.
  ctx.fillStyle = COL.light
  ctx.globalAlpha = 0.6 + 0.4 * Math.sin(t * 6)
  ctx.fillRect(-1, -30, 2, 5)
  ctx.fillRect(-3, -28, 6, 2)
  ctx.globalAlpha = 1
}

function drawBusStop(ctx, t) {
  // Sign post with a bus glyph; gently bobbing arrow to say "over here".
  ctx.strokeStyle = COL.ink
  ctx.lineWidth = 3
  ctx.beginPath(); ctx.moveTo(0, 14); ctx.lineTo(0, -6); ctx.stroke()
  ctx.fillStyle = COL.light
  roundRect(ctx, -14, -24, 28, 20, 4)
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = COL.ink
  ctx.stroke()
  // Bus glyph.
  ctx.fillStyle = COL.ink
  roundRect(ctx, -9, -20, 18, 9, 2)
  ctx.fill()
  ctx.fillStyle = COL.light
  ctx.fillRect(-7, -18, 4, 3)
  ctx.fillRect(-1, -18, 4, 3)
  ctx.fillStyle = COL.ink
  ctx.beginPath(); ctx.arc(-5, -10, 2, 0, Math.PI * 2); ctx.fill()
  ctx.beginPath(); ctx.arc(5, -10, 2, 0, Math.PI * 2); ctx.fill()
  // Bobbing arrow.
  const bob = Math.sin(t * 6) * 2
  ctx.fillStyle = COL.warnInk
  ctx.beginPath()
  ctx.moveTo(-5, 20 + bob); ctx.lineTo(5, 20 + bob); ctx.lineTo(0, 27 + bob)
  ctx.fill()
}

function drawParticles(ctx, g) {
  for (const p of g.particles) {
    ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1)
    ctx.fillStyle = p.color
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size)
  }
  ctx.globalAlpha = 1
}

function drawPopups(ctx, g) {
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const p of g.popups) {
    const t = clamp(p.life / p.maxLife, 0, 1)
    const grow = p.big ? 1.4 - 0.4 * t : 1
    ctx.globalAlpha = t
    ctx.font = `bold ${Math.round((p.big ? 18 : 13) * grow)}px "Courier New", monospace`
    ctx.fillStyle = COL.light
    ctx.strokeStyle = COL.ink
    ctx.lineWidth = 3
    ctx.strokeText(p.text, p.x, p.y)
    ctx.fillText(p.text, p.x, p.y)
  }
  ctx.globalAlpha = 1
}

function drawPassengerBadge(ctx) {
  // Small indicator that a hitchhiker is on board — head over the roof.
  ctx.save()
  ctx.translate(W / 2, 16)
  ctx.fillStyle = COL.ink
  ctx.font = 'bold 11px "Courier New", monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('PASSENGER → BUS STOP', 0, 0)
  ctx.restore()
}

function drawFareProgress(ctx, g) {
  // Three pips in the top-right showing progress toward the next gas-station
  // bonus (every 3rd fare). While the bonus is pending, all three read as full
  // so the third delivery is unmistakable before the slot machine appears.
  const filled = g.bonusPending > 0 ? 3 : g.dropoffCount % 3
  const n = 3
  const r = 3.5
  const gap = 12
  const y = 12
  const x0 = W - 12 - (n - 1) * gap
  ctx.lineWidth = 2
  ctx.strokeStyle = COL.ink
  for (let i = 0; i < n; i++) {
    ctx.beginPath()
    ctx.arc(x0 + i * gap, y, r, 0, Math.PI * 2)
    if (i < filled) {
      ctx.fillStyle = COL.light
      ctx.fill()
    }
    ctx.stroke()
  }
}

function drawGrace(ctx, g) {
  // Blink the car area faintly while invulnerable after a crash.
  if (Math.floor(g.invuln * 8) % 2 === 0) return
  ctx.save()
  ctx.globalAlpha = 0.25
  ctx.fillStyle = COL.light
  ctx.beginPath()
  ctx.arc(g.playerX, PLAYER_Y, 30, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

/* --- bonus round: gas-station slot machine --- */
function drawSlotSymbol(ctx, type, s) {
  ctx.save()
  ctx.scale(s, s)
  ctx.lineWidth = 2
  ctx.strokeStyle = COL.ink
  ctx.fillStyle = COL.ink
  if (type === 'fuel') {
    roundRect(ctx, -8, -10, 13, 20, 2); ctx.fill()
    ctx.fillStyle = COL.light
    ctx.fillRect(-5, -7, 7, 5)
    ctx.strokeStyle = COL.ink
    ctx.beginPath(); ctx.moveTo(5, -4); ctx.lineTo(10, -4); ctx.lineTo(10, 6)
    ctx.stroke()
  } else if (type === 'coin') {
    ctx.beginPath(); ctx.arc(0, 0, 11, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = COL.light
    ctx.font = 'bold 13px "Courier New", monospace'
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText('$', 0, 1)
  } else if (type === 'car') {
    drawCarShape(ctx, 20, 14, COL.ink, COL.shade, false)
  } else if (type === 'star') {
    ctx.beginPath()
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 11 : 5
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r)
    }
    ctx.closePath(); ctx.fill()
  } else {
    // cherry
    ctx.beginPath(); ctx.arc(-4, 5, 5, 0, Math.PI * 2); ctx.fill()
    ctx.beginPath(); ctx.arc(5, 6, 5, 0, Math.PI * 2); ctx.fill()
    ctx.strokeStyle = COL.ink; ctx.lineWidth = 2
    ctx.beginPath(); ctx.moveTo(-4, 0); ctx.quadraticCurveTo(2, -10, 2, -10)
    ctx.moveTo(5, 1); ctx.quadraticCurveTo(2, -10, 2, -10)
    ctx.stroke()
  }
  ctx.restore()
}

function drawBonus(ctx, g) {
  const bo = g.bonus
  // Dim the highway behind the machine.
  ctx.fillStyle = 'rgba(35,47,28,0.55)'
  ctx.fillRect(0, 0, W, H)

  // Machine cabinet.
  const mx = W / 2
  const my = H / 2
  ctx.save()
  ctx.translate(mx, my)
  ctx.fillStyle = COL.screen
  roundRect(ctx, -108, -120, 216, 240, 14)
  ctx.fill()
  ctx.lineWidth = 3
  ctx.strokeStyle = COL.ink
  ctx.stroke()

  // Header sign.
  ctx.fillStyle = COL.ink
  roundRect(ctx, -96, -108, 192, 34, 8)
  ctx.fill()
  ctx.fillStyle = COL.light
  ctx.font = 'bold 20px "Courier New", monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('GAS STATION', 0, -90)

  // Three reel windows.
  const rw = 56
  const gap = 8
  const total = rw * 3 + gap * 2
  const startX = -total / 2
  for (let i = 0; i < 3; i++) {
    const rx = startX + i * (rw + gap) + rw / 2
    ctx.save()
    ctx.translate(rx, -18)
    ctx.fillStyle = COL.light
    roundRect(ctx, -rw / 2, -34, rw, 68, 6)
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = COL.ink
    ctx.stroke()
    // Clip the reel window and draw the (blurred while spinning) symbol.
    ctx.save()
    roundRect(ctx, -rw / 2, -34, rw, 68, 6)
    ctx.clip()
    const reel = bo.reels[i]
    const base = Math.floor(reel.pos)
    for (let k = -1; k <= 1; k++) {
      const idx = ((base + k) % SLOT_SYMBOLS.length + SLOT_SYMBOLS.length) % SLOT_SYMBOLS.length
      const frac = reel.pos - base
      const oy = (k + frac) * 46
      ctx.save()
      ctx.translate(0, oy)
      if (reel.spinning) ctx.globalAlpha = 0.85
      drawSlotSymbol(ctx, SLOT_SYMBOLS[idx], 1)
      ctx.restore()
    }
    ctx.restore()
    // Highlight a stopped reel.
    if (!reel.spinning) {
      ctx.strokeStyle = COL.warnInk
      ctx.lineWidth = 3
      roundRect(ctx, -rw / 2, -34, rw, 68, 6)
      ctx.stroke()
    }
    ctx.restore()
  }

  // Prompt / result.
  ctx.fillStyle = COL.ink
  ctx.font = 'bold 14px "Courier New", monospace'
  if (bo.stopIndex >= 3) {
    ctx.fillText(bo.label || '', 0, 66)
    ctx.font = 'bold 18px "Courier New", monospace'
    ctx.fillText('+' + bo.awarded, 0, 90)
  } else {
    ctx.fillText('TAP / SPACE TO STOP', 0, 78)
    ctx.font = 'bold 12px "Courier New", monospace'
    ctx.fillText('REEL ' + (bo.stopIndex + 1) + ' OF 3', 0, 98)
  }
  ctx.restore()

  drawParticles(ctx, g)
  drawPopups(ctx, g)
}

function drawScreenOverlay(ctx) {
  // Faint LCD scanlines for that handheld-screen texture.
  ctx.save()
  ctx.globalAlpha = 0.06
  ctx.fillStyle = '#000'
  for (let y = 0; y < H; y += 3) ctx.fillRect(0, y, W, 1)
  ctx.restore()
}

/* Rounded-rect path helper (path only; caller fills/strokes). */
function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

/* ------------------------------------------------------------------ *
 * React component
 * ------------------------------------------------------------------ */

export default function HighwayHitchhiker() {
  const canvasRef = useRef(null)
  const gameRef = useRef(null)
  const audioRef = useRef(null)
  const inputRef = useRef([])
  const rafRef = useRef(0)

  const [phase, setPhase] = useState('start')
  const [hud, setHud] = useState({ score: 0, lives: 3, speed: 0 })
  const [highScore, setHighScore] = useState(0)
  const [muted, setMuted] = useState(false)

  // Read the stored high score once.
  useEffect(() => {
    setHighScore(Number(localStorage.getItem(HS_KEY) || 0))
  }, [])

  // Set up the game state, canvas, input listeners and the rAF loop.
  useEffect(() => {
    const g = createGame()
    gameRef.current = g
    if (!audioRef.current) audioRef.current = createAudio()

    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = W * dpr
    canvas.height = H * dpr
    ctx.scale(dpr, dpr)

    const pushInput = (a) => inputRef.current.push(a)

    const applyInput = (a) => {
      const audio = audioRef.current
      // During the bonus round, ANY control (◀ ▶ or STOP / space) stops a reel,
      // so the on-screen buttons never appear "dead" and the player can't get
      // stuck if the middle button is awkward to reach.
      if (g.phase === 'bonus') {
        stopReel(g, audio)
        return
      }
      if (a === 'left' || a === 'right') {
        if (g.phase !== 'playing') return
        const nl = clamp(g.playerLane + (a === 'left' ? -1 : 1), 0, LANES - 1)
        if (nl !== g.playerLane) {
          g.playerLane = nl
          g.squash = 0.35
          audio && audio.move()
        }
      }
    }

    // --- keyboard ---
    const onKey = (e) => {
      const k = e.key.toLowerCase()
      if (k === 'arrowleft' || k === 'a') { pushInput('left'); e.preventDefault() }
      else if (k === 'arrowright' || k === 'd') { pushInput('right'); e.preventDefault() }
      else if (k === ' ' || k === 'enter') {
        e.preventDefault()
        if (g.phase === 'start') startGameNow()
        else if (g.phase === 'gameover') restartNow()
        else pushInput('action')
      }
    }
    window.addEventListener('keydown', onKey)

    // --- touch / pointer on the canvas ---
    let touchStartX = null
    const onPointerDown = (e) => {
      const audio = audioRef.current
      audio && audio.unlock()
      if (g.phase === 'bonus') { pushInput('action'); return }
      if (g.phase !== 'playing') return
      const rect = canvas.getBoundingClientRect()
      const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left
      touchStartX = x
      // Tap on left/right half moves that direction (swipe refines below).
      pushInput(x < rect.width / 2 ? 'left' : 'right')
    }
    const onTouchMove = (e) => {
      if (touchStartX == null) return
      const x = e.touches[0].clientX
      const dx = x - touchStartX
      if (Math.abs(dx) > 40) {
        pushInput(dx < 0 ? 'left' : 'right')
        touchStartX = x
      }
    }
    const onPointerUp = () => { touchStartX = null }
    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('touchmove', onTouchMove, { passive: true })
    canvas.addEventListener('pointerup', onPointerUp)

    // --- loop ---
    let last = performance.now()
    let lastHud = { score: -1, lives: -1, speed: -1 }
    let lastPhase = g.phase
    const frame = (now) => {
      let dt = (now - last) / 1000
      last = now
      if (dt > 0.05) dt = 0.05 // clamp big gaps (tab switches)

      // Drain queued input.
      const q = inputRef.current
      while (q.length) applyInput(q.shift())

      updateGame(g, dt, audioRef.current)
      drawGame(ctx, g)

      // Sync React (phase + HUD) only when values actually change.
      if (g.phase !== lastPhase) {
        lastPhase = g.phase
        setPhase(g.phase)
        if (g.phase === 'gameover') {
          setHighScore(Number(localStorage.getItem(HS_KEY) || 0))
        }
      }
      const driving = g.phase === 'playing' || g.phase === 'crashing' || g.phase === 'bonus'
      const sp = driving ? Math.round(g.speed * 0.55) : 0
      if (g.score !== lastHud.score || g.lives !== lastHud.lives || sp !== lastHud.speed) {
        lastHud = { score: g.score, lives: g.lives, speed: sp }
        setHud({ score: g.score, lives: g.lives, speed: sp })
      }
      rafRef.current = requestAnimationFrame(frame)
    }
    rafRef.current = requestAnimationFrame(frame)

    function startGameNow() {
      const audio = audioRef.current
      audio && audio.unlock()
      resetForNewRun(g)
      audio && audio.start()
    }
    function restartNow() {
      const audio = audioRef.current
      audio && audio.unlock()
      resetForNewRun(g)
      audio && audio.start()
    }
    // Expose to the button handlers via refs on the DOM element dataset.
    canvas.__start = startGameNow
    canvas.__restart = restartNow

    return () => {
      cancelAnimationFrame(rafRef.current)
      window.removeEventListener('keydown', onKey)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('touchmove', onTouchMove)
      canvas.removeEventListener('pointerup', onPointerUp)
    }
  }, [])

  const handleStart = () => canvasRef.current && canvasRef.current.__start()
  const handleRestart = () => canvasRef.current && canvasRef.current.__restart()
  const handleMove = (dir) => inputRef.current.push(dir)
  const handleMute = () => {
    const audio = audioRef.current
    if (audio) setMuted(audio.toggleMute())
  }

  return (
    <div className="h-[100dvh] w-full flex flex-col items-center justify-center bg-[#14181a] overflow-hidden py-2 px-2 select-none">
      <div
        className="relative rounded-[22px] p-3 shadow-2xl flex flex-col"
        style={{ background: '#1f2a24', maxWidth: '100%' }}
      >
        {/* Bezel top: title + mute */}
        <div className="flex items-center justify-between px-1 pb-2">
          <span className="text-[#c7d69c] font-mono text-xs tracking-widest">
            HIGHWAY&nbsp;HITCHHIKER
          </span>
          <button
            onClick={handleMute}
            className="text-[#c7d69c] font-mono text-xs border border-[#3a4a30] rounded px-2 py-0.5 active:scale-95"
            aria-label="Toggle sound"
          >
            {muted ? 'SND ✕' : 'SND ♪'}
          </button>
        </div>

        {/* HUD */}
        <div className="flex items-center justify-between px-1 pb-1 font-mono text-[#c7d69c]">
          <div className="text-sm">
            <span className="opacity-70 text-[10px] block leading-none">SCORE</span>
            <span className="text-lg leading-tight tabular-nums">{hud.score}</span>
          </div>
          <div className="flex items-center gap-1" aria-label={`${hud.lives} lives`}>
            {[0, 1, 2].map((i) => (
              <CarIcon key={i} on={i < hud.lives} />
            ))}
          </div>
          <div className="text-sm text-right">
            <span className="opacity-70 text-[10px] block leading-none">SPEED</span>
            <span className="text-lg leading-tight tabular-nums">{hud.speed}</span>
          </div>
        </div>

        {/* Screen + overlays. Height-driven so the whole console (HUD + screen
            + controls) always fits the viewport and the buttons stay reachable,
            even with a mobile browser's dynamic toolbars (100dvh). */}
        <div
          className="relative rounded-lg overflow-hidden self-center"
          style={{
            aspectRatio: `${W} / ${H}`,
            height: `min(calc(100dvh - 208px), calc((100vw - 40px) * ${H / W}), ${H * (340 / W)}px)`,
            width: 'auto',
            maxWidth: '100%',
            background: COL.screen,
          }}
        >
          <canvas
            ref={canvasRef}
            className="absolute inset-0 w-full h-full touch-none"
            style={{ imageRendering: 'pixelated' }}
          />

          {phase === 'start' && (
            <Overlay>
              <h1 className="font-mono text-2xl font-bold text-[#e6ecc9] tracking-wide">
                HIGHWAY
                <br />
                HITCHHIKER
              </h1>
              <p className="font-mono text-[11px] text-[#e6ecc9] leading-relaxed max-w-[230px] mt-3">
                Dodge dogs, logs &amp; barricades in the middle lanes. Grab the{' '}
                <b>hitchhiker</b> on the far LEFT, drop her at the <b>bus stop</b>{' '}
                on the far RIGHT. Three fares triggers a <b>gas-station bonus</b>!
              </p>
              <p className="font-mono text-[10px] text-[#c7d69c] mt-3 leading-relaxed">
                ← → / A D / tap-swipe to steer<br />
                SPACE to act · 3 crashes = game over
              </p>
              <button
                onClick={handleStart}
                className="mt-5 font-mono font-bold text-[#1f2a24] bg-[#c7d69c] rounded-lg px-6 py-2 shadow active:scale-95 animate-pop-in"
              >
                ▶ START DRIVING
              </button>
            </Overlay>
          )}

          {phase === 'gameover' && (
            <Overlay>
              <h2 className="font-mono text-2xl font-bold text-[#e6ecc9] animate-pop-in">
                GAME OVER
              </h2>
              <div className="font-mono text-[#e6ecc9] mt-4 text-center">
                <div className="text-sm opacity-80">FINAL SCORE</div>
                <div className="text-4xl font-bold tabular-nums">{hud.score}</div>
                <div className="text-sm mt-3 opacity-80">HIGH SCORE</div>
                <div className="text-2xl font-bold tabular-nums text-[#c7d69c]">
                  {Math.max(highScore, hud.score)}
                </div>
                {hud.score >= highScore && hud.score > 0 && (
                  <div className="text-xs mt-2 text-[#c7d69c] animate-blink">
                    ★ NEW HIGH SCORE ★
                  </div>
                )}
              </div>
              <button
                onClick={handleRestart}
                className="mt-6 font-mono font-bold text-[#1f2a24] bg-[#c7d69c] rounded-lg px-6 py-2 shadow active:scale-95"
              >
                ↻ DRIVE AGAIN
              </button>
            </Overlay>
          )}
        </div>

        {/* On-screen controls (mobile-friendly) */}
        <div className="grid grid-cols-3 gap-2 mt-3">
          <ControlButton onDown={() => handleMove('left')} label="◀" />
          <ControlButton
            onDown={() => {
              if (phase === 'bonus') inputRef.current.push('action')
            }}
            label={phase === 'bonus' ? 'STOP' : '▲'}
            muted={phase !== 'bonus'}
          />
          <ControlButton onDown={() => handleMove('right')} label="▶" />
        </div>
      </div>

      <p className="font-mono text-[10px] text-[#5a6b52] mt-3 text-center max-w-[320px]">
        A retro tribute to the 1980s Radio Shack “Highway” handheld.
      </p>
    </div>
  )
}

function CarIcon({ on }) {
  return (
    <svg width="18" height="22" viewBox="0 0 18 22" aria-hidden="true">
      <rect
        x="3" y="2" width="12" height="18" rx="3"
        fill={on ? '#c7d69c' : 'none'}
        stroke={on ? '#c7d69c' : '#3a4a30'}
        strokeWidth="2"
      />
      <rect x="5" y="5" width="8" height="4" rx="1" fill={on ? '#1f2a24' : '#2a3324'} />
    </svg>
  )
}

function Overlay({ children }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4 bg-[rgba(31,42,28,0.82)] backdrop-blur-[1px]">
      {children}
    </div>
  )
}

function ControlButton({ onDown, label, muted }) {
  return (
    <button
      onPointerDown={(e) => {
        e.preventDefault()
        onDown()
      }}
      className={`font-mono text-xl font-bold rounded-lg py-3 active:scale-95 border ${
        muted
          ? 'text-[#3a4a30] border-[#2a3324] bg-[#1a221c]'
          : 'text-[#1f2a24] bg-[#c7d69c] border-[#c7d69c]'
      }`}
    >
      {label}
    </button>
  )
}
