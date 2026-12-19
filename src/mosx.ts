import { MosxTracker } from "./tracker/ordered"
import type { IMosxBatchTracker, IMosxTrackerParams } from "./tracker/types"
import type { DefinitionType } from "./decorators"
import { snapshot } from "./tree/snapshot"
import { MosxAdmin } from "./admin"
import { schemaMetadata } from "./schema/metadata"
import { batch } from "./reactivity/computation"

const mosx = Symbol("mosx")

export interface IMeta {
  type?: string
  props?: IMetaProperty[]
  hidden?: boolean
  schema?: true
}

export interface IMetaProperty {
  key: string
  type: DefinitionType
  hidden?: boolean
  getter?: boolean
}

export abstract class Mosx {
  public static $mx: IMeta
  private [mosx]!: MosxAdmin

  constructor(owner?: Mosx, tags: string | string[] = []) {
    Mosx.inject(this, owner, tags)
  }

  public static [Symbol.hasInstance](instance: unknown) {
    return this === Mosx ? !!Mosx.admin(instance) : Function.prototype[Symbol.hasInstance].call(this, instance)
  }

  /** @internal */
  public static admin(target: unknown): MosxAdmin | undefined {
    return target !== null && typeof target === "object" && Object.prototype.hasOwnProperty.call(target, mosx)
      ? (target as Mosx)[mosx] : undefined
  }

  public static inject<T extends object>(target: T, owner?: unknown, tags: string | string[] = []): T {
    const parent = Mosx.admin(owner)
    if (owner != null && !parent) { throw Error("Owner must be a Mosx object") }
    let admin = Mosx.admin(target)
    if (!admin) {
      admin = new MosxAdmin(target, parent)
      Object.defineProperty(target, mosx, { value: admin })
    } else if (owner !== undefined) {
      admin.setParent(parent ?? null)
    }
    admin.addTag(tags)
    return target
  }

  public static new<T extends object, A extends any[]>(Class: new (...args: A) => T, parent?: unknown, tags: string | string[] = []) {
    return (...args: A): T => {
      const target = new Class(...args)
      Mosx.inject(target, parent, tags)
      return target
    }
  }

  public static isParent(target: unknown, parent: unknown): boolean {
    const owner = Mosx.admin(parent)
    for (let admin = Mosx.admin(target)?.owner; admin; admin = admin.owner) {
      if (admin === owner) { return true }
    }
    return false
  }

  public static getParent(target: unknown): Mosx | null {
    return (Mosx.admin(target)?.owner?.target as Mosx | undefined) ?? null
  }

  public static setParent(target: object, owner?: unknown) {
    Mosx.inject(target, owner ?? null)
  }

  public static getSnapshot(target: unknown, tags?: string | string[], spy = false): unknown {
    return snapshot(target, { tags, spy })
  }

  public static createTracker<T extends object>(target: T, params?: IMosxTrackerParams): IMosxBatchTracker<T> {
    const admin = Mosx.admin(target)
    if (!admin) { throw Error("Tracker can be created only for a Mosx object") }
    if (admin.owner) { throw Error("Tracker can be created only for a root object") }
    return admin.tracker ?? new MosxTracker(target, params)
  }

  public static getTracker(target: unknown): MosxTracker | null {
    for (let admin = Mosx.admin(target); admin; admin = admin.owner ?? undefined) {
      if (admin.tracker) { return admin.tracker }
    }
    return null
  }

  public static getTags(target: unknown): Set<string> | null {
    const admin = Mosx.admin(target)
    return admin ? new Set(admin.tags) : null
  }

  public static addTag(target: object, tags: string | string[]) {
    Mosx.inject(target, undefined, tags)
  }

  public static deleteTag(target: unknown, tag: string) {
    const admin = Mosx.admin(target)
    if (!admin) { throw Error("Tags can be deleted only from a Mosx object") }
    admin.deleteTag(tag)
  }

  public static meta(target: any): IMeta {
    return schemaMetadata(target) ?? target.constructor?.$mx ?? { props: [] }
  }

  public static batch<T>(fn: () => T): T { return batch(fn) }

  public static destroy(target: any) {
    const admin = Mosx.admin(target)
    if (!admin) { throw Error("Target must be a Mosx object") }
    admin.setParent(null)
  }
}
