import { assertWritable, Atom } from "./computation"
import { enhance } from "./containers"
import { decorateField } from "./fields"
import type { FieldMode } from "./fields"

export interface ObservableArray<T> extends Array<T> {
  replace(items: Iterable<T> | ArrayLike<T>): T[]
  clear(): T[]
  remove(value: T): boolean
}

export type ObservableDecorator = PropertyDecorator & {
  <T>(value: T): T
  ref: PropertyDecorator
  shallow: PropertyDecorator
  deep: PropertyDecorator
  struct: PropertyDecorator
  array<T>(value?: T[]): ObservableArray<T>
  map<K, V>(value?: Iterable<readonly [K, V]>): Map<K, V>
  set<T>(value?: Iterable<T>): Set<T>
  object<T extends object>(value: T): T
  box<T>(value: T): { get(): T, set(next: T): void }
}
const localField = (mode: FieldMode): PropertyDecorator => (target, key) => decorateField(target, key, false, mode)
function observeValue<T>(value: T): T
function observeValue(target: object, key: string | symbol): void
function observeValue(target: any, key?: string | symbol): any {
  if (typeof key === "string" || typeof key === "symbol") { decorateField(target, key, false); return }
  return enhance(target)
}
export const observable: ObservableDecorator = Object.assign(observeValue, {
  ref: localField("ref"), shallow: localField("shallow"), deep: localField("deep"), struct: localField("struct"),
  array: <T>(value: T[] = []): ObservableArray<T> => enhance(value),
  map: <K, V>(value?: Iterable<readonly [K, V]>): Map<K, V> => enhance(new Map(value)),
  set: <T>(value?: Iterable<T>): Set<T> => enhance(new Set(value)),
  object: <T extends object>(value: T): T => enhance(value),
  box<T>(value: T) {
    const atom = new Atom()
    let current = enhance(value)
    return {
      get(): T { atom.read(); return current },
      set(next: T) { assertWritable(); if (!Object.is(current, next)) { current = enhance(next); atom.change() } },
    }
  },
})
