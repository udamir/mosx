import type { IMeta } from "../mosx"

export const schemaMeta = Symbol("Mosx schema metadata")

export interface SchemaMeta extends IMeta {
  type: string
  schema: true
  parents?(): SchemaMeta | undefined
  children(): readonly SchemaMeta[]
  publicChildren(): readonly SchemaMeta[]
}

export function schemaMetadata(value: object): SchemaMeta | undefined {
  return (value as { [schemaMeta]?: SchemaMeta })[schemaMeta]
}
