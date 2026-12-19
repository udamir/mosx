import { decodeValue, encodeValue } from "patchpack"

import { mx } from "../decorators"
import type { ITreeNode, IReversibleJsonPatch } from "../tracker/types"
import { bufferFrom, Serializer } from "."
import { escapePath, setValue, unescapePath } from "../tree/keys"
import { appendPatchValues, isPointer, patchOpcode, readPatchOpcode, readPatchValues } from "./patch-envelope"

export interface ILightSchema {
  [name: string]: ISchemaItem
}

export interface ISchemaItem {
  index: number
  parent: string
  props: string[]
  schema: IPropsSchema
}

export interface IPropsSchema {
  [prop: string]: string | IPropSchema
}

export interface IPropSchema {
  type: "map" | "set" | "array"
  items: string
}

export class LightSerializer<T = unknown> extends Serializer<T> {
  private _schema!: ILightSchema
  private receivedPaths?: Map<number, readonly string[]>

  public override onCreate() {
    this._schema = {}
    if (this.schemaScope) {
      let index = 0
      for (const [name, meta] of this.schemaScope) {
        const schema: IPropsSchema = {}
        const props = (meta.props ?? []).filter(prop => !prop.hidden).map(prop => prop.key)
        for (const key of props) { setValue(schema, key, "any") }
        setValue(this._schema, name, { index: index++, parent: "", props, schema })
      }
      return
    }
    const context = mx.$context

    const propType = (prop: any) => {
      if (typeof prop.type === "string") {
        return prop.type
      } else if (Array.isArray(prop.type)) {
        return {
          type: "array",
          items: typeof prop.type[0] === "function" ? prop.type[0].name : prop.type[0],
        }
      } else if (typeof prop.type === "function") {
        return prop.type.name
      } else if (typeof prop.type === "object") {
        return {
          type: "map" in prop.type ? "map" : "set",
          items: (prop.type.map ?? prop.type.set).name ?? prop.type.map ?? prop.type.set,
        }
      }
    }

    context.types.forEach(( { name, $mx } ) => {
      const propSchema: IPropsSchema = {}

      $mx.props.forEach((prop: any) => {
        setValue(propSchema, prop.key, propType(prop))
      })

      const meta = context.meta.get(name)
      if (!meta) { return }

      setValue(this._schema, name, {
        index: meta.index,
        parent: meta.parent,
        props: $mx.props.map((prop: any) => prop.key),
        schema: propSchema,
      })
    })

  }

  private entryTypePath (entry?: ITreeNode): string[] {
    const pathArr = []
    while (entry) {
      pathArr.push(entry.meta && entry.meta.type || "")
      entry = entry.parent
    }
    return pathArr.reverse()
  }

 /**
  * light compression
  * |      |  0 |  1 | 2...n+2 |                     n+3... |
  * |------|----|----|---------|----------------------------|
  * | byte | op | n  |    path | [params, value, oldValue]* |
  *
  * op:
  *  0 -> "add"
  *  1 -> "replace"
  *  2 -> "remove"
  *
  * n: length of path
  *
  * path:
  *  first byte >= 0 -> typeIndex, second byte -> propIndex
  *  first byte < 0  -> param
  *
  * "*" - encoded with the PatchPack value codec
  */

  public override encodePatch(patch: IReversibleJsonPatch, entry?: ITreeNode): Buffer {
    const pathTypes = this.entryTypePath(entry)

    const op = patchOpcode(patch.op)

    const pathArr = patch.path === "" ? [] : patch.path.slice(1).split("/")
    const pathBuffer: number[] = []
    const pathParams: unknown[] = []
    pathArr.forEach((key, i) => {
      const typeName = pathTypes[i]
      const indices = typeName ? this.typePropIndex(typeName, unescapePath(key)) : undefined
      if (indices) { pathBuffer.push(...indices) }
      else { pathBuffer.push(-1); pathParams.push(key) }
    })

    if (pathBuffer.length > 255) { throw Error("LightSerializer path exceeds 255 bytes") }
    appendPatchValues(pathParams, patch)
    const paramsBuffer = encodeValue(pathParams)
    const buffer = Buffer.allocUnsafeSlow(pathBuffer.length + 2 + paramsBuffer.length)
    buffer[0] = op
    buffer[1] = pathBuffer.length
    buffer.set(pathBuffer, 2)
    buffer.set(paramsBuffer, pathBuffer.length + 2)
    return buffer
  }

  private typePropIndex(type: string, prop: string): [number, number] | undefined {
    const meta = Object.hasOwn(this._schema, type) ? this._schema[type] : undefined
    if (!meta || meta.index > 127) { return }
    const index = meta.props.indexOf(prop)
    return index >= 0 && index < 128 ? [meta.index, index] : undefined
  }

  public override decodePatch(buffer: Buffer): IReversibleJsonPatch {
    if (buffer.length < 2) { throw Error("Invalid LightSerializer patch header") }
    const op = readPatchOpcode(buffer.readUInt8(0))
    const pathEnd = buffer.readUInt8(1) + 2
    if (pathEnd >= buffer.length) { throw Error("Invalid LightSerializer path length") }
    const params = decodeValue(buffer.subarray(pathEnd))
    if (!Array.isArray(params)) { throw Error("Invalid LightSerializer parameters") }

    let path = ""
    let param = 0
    for (let i = 2; i < pathEnd; i++) {
      const typeIndex = buffer.readInt8(i)
      if (typeIndex === -1) {
        const part: unknown = params[param++]
        if (typeof part !== "string" || part.includes("/") || !isPointer("/" + part)) {
          throw Error("Invalid LightSerializer path segment")
        }
        path += "/" + part
      } else {
        if (typeIndex < 0 || ++i >= pathEnd) { throw Error("Invalid LightSerializer indexed path") }
        path += "/" + escapePath(this.propName(typeIndex, buffer.readUInt8(i)))
      }
    }

    return readPatchValues(op, path, params, param)
  }

  private propName(typeIndex: number, propIndex: number): string {
    let prop: string | undefined
    if (this.receivedPaths) {
      prop = this.receivedPaths.get(typeIndex)?.[propIndex]
    } else if (this.schemaScope) {
      prop = Object.values(this._schema).find(type => type.index === typeIndex)?.props[propIndex]
    } else {
      const context = mx.$context
      const typeName = context.index[typeIndex]
      prop = typeName === undefined ? undefined : context.meta.get(typeName)?.ref.$mx.props[propIndex]?.key
    }
    if (prop === undefined) { throw Error("Unknown LightSerializer property index") }
    return prop
  }

  public override encodeSnapshot(value: unknown): Buffer {
    return bufferFrom(encodeValue([this._schema, value]))
  }

  public override decodeSnapshot(buffer: Buffer): unknown {
    const envelope = decodeValue(buffer)
    if (!Array.isArray(envelope) || envelope.length !== 2) { throw Error("Invalid LightSerializer snapshot") }
    const [schema, snapshot]: unknown[] = envelope
    if (schema === null || typeof schema !== "object" || Object.getPrototypeOf(schema) !== Object.prototype) {
      throw Error("Invalid LightSerializer schema")
    }
    const paths = new Map<number, readonly string[]>()
    for (const item of Object.values(schema) as unknown[]) {
      if (item === null || typeof item !== "object" || !("index" in item) || !("props" in item) ||
          typeof item.index !== "number" || !Number.isSafeInteger(item.index) || item.index < 0 ||
          paths.has(item.index) || !Array.isArray(item.props) || item.props.some(prop => typeof prop !== "string")) {
        throw Error("Invalid LightSerializer type descriptor")
      }
      paths.set(item.index, item.props)
    }
    this.receivedPaths = paths
    return snapshot
  }
}
