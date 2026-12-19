const frontier = { players: 24, radius: 28, activeSize: 320, activeObjects: 1200 }

export const scenarios = {
  party: { players: 8, objects: 160, size: 144, radius: 24 },
  zone: { players: 24, objects: 480, size: 216, radius: 28 },
  frontier: { ...frontier, objects: 10_000, size: 4096 },
  continent: { ...frontier, objects: 100_000, size: 16_384 },
  capital: { ...frontier, objects: 100_000, size: 16_384, activeSize: 448, activeObjects: 12_000 },
}

export const actorFields = ["kind", "name", "x", "y", "hp", "level", "mode"]
export const itemFields = ["name", "count", "quality"]

export function randomSource(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
}

function inside(a, b, squareRadius) {
  const x = a.x - b.x
  const y = a.y - b.y
  return x * x + y * y <= squareRadius
}

// Keep distant objects indexed across ticks. Update only movers and spawns.
function spatialIndex(world, radius) {
  const cells = new Map()
  const positions = new Map()
  const cellKey = (x, y) => x + "," + y
  function remove(id) {
    const key = positions.get(id)
    if (key === undefined) { return }
    const cell = cells.get(key)
    cell.delete(id)
    if (!cell.size) { cells.delete(key) }
    positions.delete(id)
  }
  function update(id, actor) {
    const key = cellKey(Math.floor(actor.x / radius), Math.floor(actor.y / radius))
    if (positions.get(id) === key) { return }
    remove(id)
    let cell = cells.get(key)
    if (!cell) { cells.set(key, cell = new Set()) }
    cell.add(id)
    positions.set(id, key)
  }
  for (const [id, actor] of world) { update(id, actor) }
  return {
    remove,
    update,
    visible(players) {
      return players.map(id => {
        const player = world.get(id)
        const visible = new Set()
        const cx = Math.floor(player.x / radius)
        const cy = Math.floor(player.y / radius)
        for (let x = cx - 1; x <= cx + 1; x++) {
          for (let y = cy - 1; y <= cy + 1; y++) {
            const cell = cells.get(cellKey(x, y))
            if (cell) {
              for (const other of cell) {
                if (inside(player, world.get(other), radius * radius)) { visible.add(other) }
              }
            }
          }
        }
        return visible
      })
    },
  }
}

export function oracle(world, playerId, config) {
  const self = world.actors.get(playerId)
  const actors = {}
  for (const [id, actor] of world.actors) {
    const visible = config.viewGroups ? self[config.viewGroups] === actor[config.viewGroups]
      : config.sharedWorld || inside(self, actor, config.radius * config.radius)
    if (visible) { actors[id] = actor }
  }
  return { realm: config.realm ?? "Ember Vale", world: actors, inventories: { [playerId]: { items: Object.fromEntries(world.bags.get(playerId)) } } }
}

export function actor(kind, name, x, y, hp, level, mode) {
  return { kind, name, x, y, hp, level, mode }
}

export function item(player, slot, count, quality) {
  return { name: player + ":loot:" + slot, count, quality }
}

// Generate inputs once. Each runtime consumes identical state changes and AOI deltas.
export function makeTrace(config, ticks, seed) {
  const { players: playerCount, objects, size, radius } = config
  const localSize = config.activeSize ?? size
  const localCount = config.activeObjects ?? objects
  const origin = (size - localSize) / 2
  const localMin = origin + radius
  const localMax = origin + localSize - radius - 1
  const { inventorySlots = 8, patrolPeriod = 4, travelPeriod = 0 } = config
  const random = randomSource(seed)
  const players = Array.from({ length: playerCount }, (_, index) => "p" + index)
  const actors = new Map()
  const bags = new Map()
  const motion = []
  const chestIds = []
  for (const [index, id] of players.entries()) {
    const phase = index % 4 * Math.PI / 2 + Math.floor(index / 4) * 0.1
    motion.push({ id, phase, index, speed: 0.048 + index % 3 * 0.004 })
    const x = Math.round(size / 2 + Math.cos(phase) * localSize * 0.32)
    const y = Math.round(size / 2 + Math.sin(phase) * localSize * 0.32)
    actors.set(id, actor("player", "Ranger " + index, x, y, 100, 8 + index % 10, "idle"))
    bags.set(id, new Map(Array.from({ length: inventorySlots }, (_, slot) => ["i" + slot, item(id, slot, 1 + slot % 3, slot % 5)])))
  }
  const patrols = []
  for (let i = 0; i < localCount; i++) {
    const npc = i % 3 !== 0
    const id = (npc ? "npc" : "chest") + i
    const x = origin + Math.floor(random() * localSize)
    const y = origin + Math.floor(random() * localSize)
    actors.set(id, actor(npc ? "npc" : "chest", npc ? "Forest warden " + i : "Supply cache " + i, x, y, npc ? 75 : 0, 1 + i % 12, npc ? "guard" : "closed"))
    if (npc) { patrols.push({ id, x, y, phase: random() * Math.PI * 2 }) }
    else { chestIds.push(id) }
  }
  const ambient = []
  for (let i = localCount; i < objects; i++) {
    // The outer region has its own entities, kept outside the benchmark's player routes.
    let x, y
    do {
      x = Math.floor(random() * size)
      y = Math.floor(random() * size)
    } while (x >= localMin - 2 * radius && x <= localMax + 2 * radius &&
             y >= localMin - 2 * radius && y <= localMax + 2 * radius)
    const id = "outer" + i
    const moving = i < localCount + 256
    actors.set(id, actor(moving ? "npc" : "scenery", moving ? "Outland patrol" : "World prop", x, y, moving ? 75 : 0, 1, moving ? "guard" : "static"))
    if (moving) { ambient.push({ id, x, y }) }
  }
  return simulateTrace(config, ticks, { players, actors, bags }, tick => {
    const changes = []
    const added = []
    const removed = []
    const inventory = []
    for (const { id, phase, index, speed } of motion) {
      const t = travelPeriod ? phase + tick * 0.006 + Math.floor((tick + index % 4 * 8) / travelPeriod) * Math.PI / 2
        : phase + tick * speed
      changes.push([id, {
        x: Math.round(size / 2 + Math.cos(t) * localSize * 0.32),
        y: Math.round(size / 2 + Math.sin(t * 0.99) * localSize * 0.32),
        hp: 100 - tick % 31, mode: tick % 17 < 3 ? "combat" : "walk",
      }])
    }
    for (let i = tick % patrolPeriod; i < patrols.length; i += patrolPeriod) {
      const { id, x, y, phase } = patrols[i]
      changes.push([id, {
        x: Math.max(0, Math.min(size - 1, x + Math.round(7 * Math.cos(phase + tick * 0.07)))),
        y: Math.max(0, Math.min(size - 1, y + Math.round(7 * Math.sin(phase + tick * 0.07)))),
        hp: 75 - (tick + i) % 40, mode: (tick + i) % 11 < 3 ? "combat" : "patrol",
      }])
    }
    for (let i = tick % 4; i < ambient.length; i += 4) {
      const { id, x, y } = ambient[i]
      changes.push([id, { x: Math.max(0, Math.min(size - 1, x + tick % 5 - 2)), y, hp: 75 - (tick + i) % 40 }])
    }
    const chest = chestIds[tick % chestIds.length]
    changes.push([chest, { mode: tick % 2 ? "open" : "closed" }])
    if (tick % 4 === 1) {
      const player = actors.get(players[tick % playerCount])
      added.push(["drop" + tick, actor("drop", "Dropped satchel", player.x, player.y, 0, 1, "available")])
    }
    if (tick > 12 && tick % 4 === 1) { removed.push("drop" + (tick - 12)) }
    for (let i = tick % 3; i < players.length; i += 3) {
      const owner = players[i]
      const cycle = Math.floor(tick / 3)
      const slot = Math.floor(cycle / 3) % 5
      const action = cycle % 3
      inventory.push([i, owner, "temp" + slot, action === 2 ? undefined : item(owner, "temp" + slot, 1 + action, slot)])
      inventory.push([i, owner, "i" + slot, item(owner, slot, 1 + cycle % 9, slot)])
      if (inventorySlots > 8) {
        for (let j = 0; j < 8; j++) {
          const slot = 8 + (cycle * 8 + j) % (inventorySlots - 8)
          inventory.push([i, owner, "i" + slot, item(owner, slot, 1 + (tick + j) % 12, 1 + j % 4)])
        }
      }
    }
    return { changes, added, removed, inventory }
  })
}

export function simulateTrace(config, ticks, { players, actors, bags }, makeStep) {
  const { radius, realm = "Ember Vale", actorExtras = {}, sharedWorld = false } = config
  const groups = config.viewGroups && new Map()
  if (groups) {
    for (const [id, value] of actors) {
      const key = value[config.viewGroups]
      if (!groups.has(key)) { groups.set(key, new Set()) }
      groups.get(key).add(id)
    }
  }
  const index = sharedWorld || groups ? undefined : spatialIndex(actors, radius)
  const visibility = () => {
    if (index) { return index.visible(players) }
    if (groups) { return players.map(id => groups.get(actors.get(id)[config.viewGroups])) }
    const all = new Set(actors.keys())
    return players.map(() => all)
  }
  let visible = visibility()
  const initial = {
    actors: new Map(actors),
    bags: new Map([...bags].map(([id, bag]) => [id, new Map(bag)])),
    visible,
  }
  const steps = []
  const aoiMs = []
  for (let tick = 1; tick <= ticks; tick++) {
    const step = makeStep(tick)
    if (groups && (step.added.length || step.removed.length || step.changes.some(([id, value]) =>
      Object.hasOwn(value, config.viewGroups) && value[config.viewGroups] !== actors.get(id)[config.viewGroups]))) {
      throw Error("Fixed interest groups require stable entity membership")
    }
    applyWorld({ actors, bags }, step)
    const startAoi = performance.now()
    if (index) {
      for (const id of step.removed) { index.remove(id) }
      for (const [id] of step.added) { index.update(id, actors.get(id)) }
      for (const [id, change] of step.changes) {
        if (change.x !== undefined || change.y !== undefined) { index.update(id, actors.get(id)) }
      }
    }
    const next = visibility()
    step.views = next.map((set, i) => ({
      enter: [...set].filter(id => !visible[i].has(id)).map(id => [id, actors.get(id)]),
      leave: [...visible[i]].filter(id => !set.has(id)),
      visible: set,
    }))
    aoiMs.push(performance.now() - startAoi)
    steps.push(step)
    visible = next
  }
  return { players, initial, steps, aoiMs, realm, actorExtras, sharedWorld }
}

export function applyWorld({ actors, bags }, { changes, added, removed, inventory }) {
  for (const [id, change] of changes) { actors.set(id, { ...actors.get(id), ...change }) }
  for (const id of removed) { actors.delete(id) }
  for (const [id, value] of added) { actors.set(id, value) }
  for (const [, player, key, value] of inventory) {
    if (value) { bags.get(player).set(key, value) }
    else { bags.get(player).delete(key) }
  }
}
