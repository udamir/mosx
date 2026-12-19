import { actor, item, randomSource, simulateTrace } from "./world.mjs"

export const genres = {
  fps: { realm: "Arena", players: 32, objects: 160, size: 384, radius: 72, hz: 60, substeps: 2,
    actorExtras: { yaw: "number", vx: "number", vy: "number" } },
  arcade: { realm: "Wave survival", players: 32, objects: 224, size: 240, radius: 240, hz: 60, substeps: 1,
    sharedWorld: true, actorExtras: { score: "number", combo: "number" } },
  racing: { realm: "Circuit", players: 24, objects: 144, size: 600, radius: 104, hz: 60, substeps: 6, viewGroups: "heat",
    actorExtras: { speed: "number", heading: "number", lap: "number", checkpoint: "number", heat: "number", steering: "number", slip: "number" } },
}

function fixture(config, seed, makePlayer) {
  const players = Array.from({ length: config.players }, (_, i) => "p" + i)
  const actors = new Map(players.map((id, i) => [id, makePlayer(i, 0)]))
  const bags = new Map(players.map(id => [id, new Map([["gear", item(id, "gear", 20, 1)]])]))
  return { players, actors, bags, random: randomSource(seed) }
}

// Canonical game-float precision shared by both wire formats.
const worldFloat = n => Math.fround(n) + 0

function bound(n, size) {
  return Math.min(size - 1, Math.max(0, n))
}

// A compact arena with overlapping firing lanes. Bullets persist and move,
// then disappear. Ammunition and reserve counts are owner-only.
function fps(config, ticks, seed) {
  const { size, objects } = config
  function pose(i, tick) {
    const phase = i * Math.PI / 16 + tick * (0.023 + i % 4 * 0.001)
    const vx = worldFloat(-Math.sin(phase) * 2.4)
    const vy = worldFloat(Math.cos(phase) * 1.8)
    return {
      x: worldFloat(size / 2 + Math.cos(phase) * (65 + i % 4 * 12)),
      y: worldFloat(size / 2 + Math.sin(phase * 2) * (52 + i % 5 * 9)),
      vx, vy, yaw: worldFloat(phase % (2 * Math.PI)),
    }
  }
  const state = fixture(config, seed, (i, tick) => ({
    ...actor("player", "Agent " + i, 0, 0, 100, i % 2, "ready"), ...pose(i, tick),
  }))
  const { players, actors, random } = state
  for (let i = 0; i < objects; i++) {
    actors.set("cover" + i, {
      ...actor("cover", "Cover", Math.floor(random() * size), Math.floor(random() * size), 100, 0, "fixed"),
      yaw: 0, vx: 0, vy: 0,
    })
  }
  const live = new Map()
  return simulateTrace(config, ticks, state, tick => {
    const changes = players.map((id, i) => [id, {
      ...pose(i, tick),
      hp: 100 - ((tick + i * 7) % 21) * 3,
      mode: (tick + i) % 24 >= 20 ? "reload" : (tick + i) % 4 === 0 ? "fire" : "run",
    }])
    const added = [], removed = [], inventory = []
    for (const [id, shot] of live) {
      const age = tick - shot.tick
      if (age >= 7) {
        removed.push(id)
        live.delete(id)
      } else {
        changes.push([id, { x: worldFloat(bound(shot.x + shot.vx * age, size)), y: worldFloat(bound(shot.y + shot.vy * age, size)) }])
      }
    }
    for (let i = tick % 2; i < players.length; i += 2) {
      const [owner, { x, y, yaw, mode }] = changes[i]
      const rounds = mode === "reload" ? 30 : 30 - ((tick + i) % 20)
      inventory.push([i, owner, "gear", item(owner, "gear", rounds, 90 - Math.floor(tick / 24) % 60)])
      if (mode === "reload") { continue }
      const vx = worldFloat(Math.cos(yaw) * 11)
      const vy = worldFloat(Math.sin(yaw) * 11)
      const id = "shot:" + tick + ":" + i
      live.set(id, { x, y, vx, vy, tick })
      added.push([id, { ...actor("projectile", "Round", x, y, 0, 0, "flight"), vx, vy, yaw }])
    }
    return { changes, added, removed, inventory }
  })
}

// Everyone sees the same arena. A long-lived swarm moves each frame while
// short-lived enemies and pickups arrive in bursts. Scores are shared.
function arcade(config, ticks, seed) {
  const { size, objects } = config
  const center = size / 2
  function pose(i, tick) {
    return { x: Math.round(center + Math.sin(tick * 0.10 + i * 0.6) * 78),
      y: Math.round(center + Math.cos(tick * 0.13 + i * 0.6) * 72) }
  }
  const state = fixture(config, seed, (i, tick) => ({
    ...actor("player", "Pilot " + i, 0, 0, 10, 0, "play"), ...pose(i, tick), score: 0, combo: 0,
  }))
  const { players, actors, random } = state
  const swarm = Array.from({ length: objects }, (_, i) => {
    const x = Math.floor(random() * size)
    const y = Math.floor(random() * size)
    const id = "drone" + i
    actors.set(id, { ...actor("enemy", "Drone", x, y, 3, 0, "seek"), score: 0, combo: 0 })
    return { id, x, y }
  })
  const live = new Map()
  return simulateTrace(config, ticks, state, tick => {
    const changes = players.map((id, i) => [id, {
      ...pose(i, tick), hp: 10 - (Math.floor(tick / 11) + i) % 7, score: (i + 1) * Math.floor(tick / 3),
      combo: (tick + i) % 13, mode: tick % 17 < 3 ? "boost" : "play",
    }])
    for (const [i, enemy] of swarm.entries()) {
      changes.push([enemy.id, {
        x: bound(enemy.x + Math.round(13 * Math.sin(tick * 0.09 + i)), size),
        y: bound(enemy.y + Math.round(18 * Math.cos(tick * 0.07 + i)), size),
        hp: 1 + (tick + i) % 3,
      }])
    }
    const added = [], removed = [], inventory = []
    for (const [id, spawn] of live) {
      const age = tick - spawn.tick
      if (age >= spawn.life) {
        live.delete(id)
        removed.push(id)
      } else if (spawn.kind === "enemy") {
        changes.push([id, { x: bound(spawn.x + age, size), y: bound(spawn.y - age, size), hp: 1 + age % 3 }])
      }
    }
    if (tick % 12 === 1) {
      for (let i = 0; i < 48; i++) {
        const id = "wave:" + tick + ":" + i
        const kind = i % 4 === 0 ? "pickup" : "enemy"
        const x = Math.floor(random() * size), y = Math.floor(random() * size)
        live.set(id, { kind, x, y, tick, life: 8 })
        added.push([id, { ...actor(kind, kind === "pickup" ? "Energy" : "Raider", x, y, 1, 0, "active"), score: 0, combo: 0 }])
      }
    }
    const i = tick % players.length
    inventory.push([i, players[i], "gear", item(players[i], "gear", tick % 5, 1)])
    return { changes, added, removed, inventory }
  })
}

// Fixed race heats keep interest stable while six simulation substeps feed each
// tick. Continuous transforms and private boost changes dominate the stream.
function racing(config, ticks, seed) {
  const { size, objects } = config
  const center = size / 2
  function pose(i, tick) {
    const angle = i * 0.105 + tick * (0.039 + i % 7 * 0.0009)
    const lane = 160 + i % 3 * 3.4
    const lap = Math.floor(angle / (2 * Math.PI))
    return {
      x: worldFloat(center + Math.cos(angle) * lane),
      y: worldFloat(center + Math.sin(angle) * 108),
      heading: worldFloat(angle % (2 * Math.PI)), speed: worldFloat(184 + 20 * Math.sin(angle * 2 + i)),
      lap, checkpoint: Math.floor((angle % (2 * Math.PI)) * 4 / Math.PI),
      heat: i % 4, steering: worldFloat(Math.sin(angle * 2)), slip: worldFloat(Math.cos(angle * 3) * 0.07),
    }
  }
  const state = fixture(config, seed, (i, tick) => ({
    ...actor("car", "Car " + i, 0, 0, 100, 0, "drive"), ...pose(i, tick),
  }))
  const { players, actors, random } = state
  for (let i = 0; i < objects; i++) {
    const angle = (i / objects) * 2 * Math.PI
    actors.set("track:" + i, {
      ...actor("marker", "Track marker", worldFloat(center + Math.cos(angle) * (175 + random() * 4)),
        worldFloat(center + Math.sin(angle) * 124), 0, 0, "fixed"),
      lap: 0, checkpoint: 0, speed: 0, heading: 0, heat: i % 4, steering: 0, slip: 0,
    })
  }
  return simulateTrace(config, ticks, state, tick => {
    const changes = players.map((id, i) => [id, {
      ...pose(i, tick), mode: (tick + i * 3) % 37 < 5 ? "boost" : "drive",
    }])
    const inventory = players.flatMap((id, i) => (tick + i) % 5 === 0
      ? [[i, id, "gear", item(id, "gear", 100 - (tick + i) % 55, 1)]]
      : [])
    return { changes, inventory, added: [], removed: [] }
  })
}

export const genreTraces = { fps, arcade, racing }
