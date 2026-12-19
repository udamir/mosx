import { actorFields, itemFields } from "../rpg/world.mjs"
import { codecPeer, writeActor } from "./fixture.mjs"

const escape = key => key.replaceAll("~", "~0").replaceAll("/", "~1")

export function productionJournal(api, codec, trace, send, options) {
  const { initial, players, realm, sharedWorld } = trace
  const types = {
    World: ["realm", "world", "inventories"], PublicWorld: ["realm", "world"],
    PrivateWorld: ["inventories"], Actor: [...actorFields, ...Object.keys(trace.actorExtras)],
    Bag: ["items"], Item: itemFields,
  }
  const journal = new api.TickJournal({
    encoder: { types, ...options.encoder },
    prepareDelay: options.prepareDelay,
    public: sharedWorld ? { entities: initial.actors, snapshot: () => ({ realm }) } : undefined,
  })
  const clients = players.map((player, index) => {
    const items = Object.fromEntries([...initial.bags.get(player)].map(([key, value]) => [key, { ...value }]))
    const inventories = { [player]: { items } }
    const view = journal.openView({
      entities: sharedWorld ? undefined : [...initial.visible[index]].map(id => [id, initial.actors.get(id)]),
      snapshot: () => sharedWorld ? { inventories } : { realm, inventories },
    })
    view.subscribe(bytes => send(index, bytes))
    const replica = new api.TickReplica(sharedWorld)
    const auditPublic = codecPeer(codec, false)
    const auditPrivate = codecPeer(codec, false)
    return {
      view, items, path: "/inventories/" + escape(player) + "/items/",
      peer: {
        bootstrap() {
          const snapshot = view.snapshot()
          replica.reset(snapshot)
          if (options.verify) {
            if (sharedWorld) { api.visitPatchStreams(snapshot, auditPublic.install, auditPrivate.install) }
            else { auditPrivate.install(snapshot) }
          }
          return snapshot.byteLength
        },
        decode(bytes, inspect) {
          if (inspect) {
            if (sharedWorld) {
              api.visitPatchStreams(bytes, part => auditPublic.apply(part, inspect), part => auditPrivate.apply(part, inspect))
            } else {
              auditPrivate.apply(bytes, inspect)
            }
          }
          replica.apply(bytes)
        },
        state: () => replica.state,
      },
    }
  })
  return {
    peers: clients.map(client => client.peer),
    publish(step) {
      // The fixture separates the solver's intermediate writes from final-state publication.
      if (options.substeps > 1) {
        const scratch = {}
        for (const [, change] of step.changes) { writeActor(scratch, change, options.substeps) }
      }
      const views = clients.map(({ view }, i) => ({
        view, enter: sharedWorld ? undefined : step.views[i].enter,
        leave: sharedWorld ? undefined : step.views[i].leave, patches: [],
      }))
      for (const [i, , key, value] of step.inventory) {
        const { items, path } = clients[i]
        const target = path + escape(key)
        const previous = items[key]
        if (!value) {
          if (previous !== undefined) {
            delete items[key]
            views[i].patches.push({ op: "remove", path: target })
          }
        } else if (previous === undefined) {
          items[key] = { ...value }
          views[i].patches.push({ op: "add", path: target, value })
        } else {
          for (const field of itemFields) {
            if (!Object.is(previous[field], value[field])) {
              previous[field] = value[field]
              views[i].patches.push({ op: "replace", path: target + "/" + field, value: value[field] })
            }
          }
        }
      }
      journal.publish({
        changes: step.changes, views,
        public: sharedWorld ? { leave: step.removed, enter: step.added } : undefined,
      })
    },
    close() { for (const client of clients) { client.view.close() } },
  }
}
