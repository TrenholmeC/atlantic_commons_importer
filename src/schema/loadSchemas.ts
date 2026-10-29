import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  itemSchemaSchema,
  rawItemSchemaSchema,
  type ImpliedStatementSpec,
  type ItemSchema,
  type PropertySpec,
  type RawQualifierSpec,
} from './schemaTypes';
import { loadPropertyRegistry, type PropertyRegistry } from './propertyRegistry';

const PROPERTIES_FILE = 'properties.json';

function enrichQualifier(qualifier: RawQualifierSpec, registry: PropertyRegistry, schemaId: string, propertyPid: string, file: string, dir: string) {
  const definition = registry.get(qualifier.pid);
  if (!definition) {
    throw new Error(
      `Unknown qualifier property "${qualifier.pid}" (on property "${propertyPid}") referenced by schema "${schemaId}" in ${file} — ` +
        `add it to ${PROPERTIES_FILE} in ${dir}.`,
    );
  }
  return { ...qualifier, datatype: definition.datatype, labels: definition.labels };
}

/**
 * Checks one `subjectRef`/`valueRef`/qualifier-`valueRef` (schemaTypes.ts's
 * `impliedStatementRefSchema`): `"$self"` always resolves, but a property
 * pid ref must name one of *this schema's own* declared properties (refs
 * navigate that node's own claims — a property the schema never declares
 * can never have a value there) and that property's real datatype must be
 * `wikibase-item`, since a ref always resolves to another node's QID.
 */
function validateImpliedStatementRef(
  ref: string,
  propertyPidsOnSchema: Set<string>,
  registry: PropertyRegistry,
  schemaId: string,
  file: string,
  dir: string,
  fieldDescription: string,
): void {
  if (ref === '$self') return;
  if (!propertyPidsOnSchema.has(ref)) {
    throw new Error(
      `impliedStatements ${fieldDescription} "${ref}" in schema "${schemaId}" (${file}) is not a property declared by this ` +
        'schema — it must be "$self" or one of this schema\'s own property pids.',
    );
  }
  const definition = registry.get(ref);
  if (definition && definition.datatype !== 'wikibase-item') {
    throw new Error(
      `impliedStatements ${fieldDescription} "${ref}" in schema "${schemaId}" (${file}) must reference a property with ` +
        `datatype "wikibase-item" in ${PROPERTIES_FILE} (found "${definition.datatype}") — refs always resolve to another ` +
        "node's QID.",
    );
  }
}

/**
 * Looks up a qualifier declared on one of this schema's own properties —
 * used to validate a qualifier-value-copying ref (`"<pid>.<qualifierPid>"`,
 * schemaTypes.ts's `impliedStatementQualifierRefSchema`).
 */
function findDeclaredQualifier(properties: PropertySpec[], propPid: string, qualifierPid: string) {
  return properties.find((p) => p.pid === propPid)?.qualifiers?.find((q) => q.pid === qualifierPid);
}

/**
 * Checks one implied-statement qualifier's `valueRef` that copies a
 * qualifier's literal value (the `"<pid>.<qualifierPid>"` form): `<pid>`
 * must be this entry's own `subjectRef` or `valueRef` (there must be
 * exactly one claim entry to copy from — see docs/resolver.md), and that
 * property must actually declare a qualifier `<qualifierPid>` to copy.
 * Unlike a plain ref, no `wikibase-item` requirement applies here — the
 * copied value keeps whatever datatype the source qualifier has.
 */
function validateImpliedStatementQualifierCopyRef(
  ref: string,
  implied: ImpliedStatementSpec,
  qualifierPid: string,
  properties: PropertySpec[],
  schemaId: string,
  file: string,
  dir: string,
): void {
  const [propPid, sourceQualifierPid] = ref.split('.');
  if (propPid !== implied.subjectRef && propPid !== implied.valueRef) {
    throw new Error(
      `impliedStatements qualifier "${qualifierPid}" valueRef "${ref}" in schema "${schemaId}" (${file}) must reference ` +
        `this entry's own subjectRef ("${implied.subjectRef}") or valueRef ("${implied.valueRef}").`,
    );
  }
  const sourceQualifier = findDeclaredQualifier(properties, propPid, sourceQualifierPid);
  if (!sourceQualifier) {
    throw new Error(
      `impliedStatements qualifier "${qualifierPid}" valueRef "${ref}" in schema "${schemaId}" (${file}) — property ` +
        `"${propPid}" declares no qualifier "${sourceQualifierPid}" to copy — add it to ${PROPERTIES_FILE} in ${dir} ` +
        `or declare it under "${propPid}"'s own qualifiers.`,
    );
  }
}

/**
 * `impliedStatements` entries (declared once at the schema root — see
 * `impliedStatementSchema` in schemaTypes.ts) name a `pid` plus a
 * `subjectRef`/`valueRef` pair, and optional `qualifiers` of their own.
 * Every pid the resolver writes a node's QID for — the implied statement's
 * own `pid`, and any qualifier whose `valueRef` isn't a value-copying ref
 * (docs/resolver.md) — must have real datatype `wikibase-item`, and every
 * plain ref must resolve against a property this schema actually declares.
 * Checked here, at load time, against the same directory `properties.json`
 * qualifiers are checked against, so a schema author gets a clear error
 * instead of a confusing live wbeditentity failure later.
 */
function validateImpliedStatements(
  impliedStatements: ImpliedStatementSpec[] | undefined,
  properties: PropertySpec[],
  registry: PropertyRegistry,
  schemaId: string,
  file: string,
  dir: string,
): void {
  const propertyPidsOnSchema = new Set(properties.map((p) => p.pid));

  for (const implied of impliedStatements ?? []) {
    const definition = registry.get(implied.pid);
    if (!definition) {
      throw new Error(
        `Unknown impliedStatements property "${implied.pid}" referenced by schema "${schemaId}" in ${file} — ` +
          `add it to ${PROPERTIES_FILE} in ${dir}.`,
      );
    }
    if (definition.datatype !== 'wikibase-item') {
      throw new Error(
        `impliedStatements property "${implied.pid}" in schema "${schemaId}" (${file}) must have datatype "wikibase-item" ` +
          `in ${PROPERTIES_FILE} (found "${definition.datatype}") — implied statements always write the other item's QID ` +
          'as their value.',
      );
    }
    validateImpliedStatementRef(implied.subjectRef, propertyPidsOnSchema, registry, schemaId, file, dir, 'subjectRef');
    validateImpliedStatementRef(implied.valueRef, propertyPidsOnSchema, registry, schemaId, file, dir, 'valueRef');

    for (const qualifier of implied.qualifiers ?? []) {
      const qDefinition = registry.get(qualifier.pid);
      if (!qDefinition) {
        throw new Error(
          `Unknown impliedStatements qualifier property "${qualifier.pid}" (on implied "${implied.pid}") referenced by ` +
            `schema "${schemaId}" in ${file} — add it to ${PROPERTIES_FILE} in ${dir}.`,
        );
      }

      const isCopyRef = qualifier.valueRef !== '$self' && qualifier.valueRef.includes('.');
      if (isCopyRef) {
        validateImpliedStatementQualifierCopyRef(qualifier.valueRef, implied, qualifier.pid, properties, schemaId, file, dir);
        const [sourcePropPid, sourceQualifierPid] = qualifier.valueRef.split('.');
        const sourceQualifier = findDeclaredQualifier(properties, sourcePropPid, sourceQualifierPid);
        if (sourceQualifier && sourceQualifier.datatype !== qDefinition.datatype) {
          throw new Error(
            `impliedStatements qualifier "${qualifier.pid}" valueRef "${qualifier.valueRef}" in schema "${schemaId}" ` +
              `(${file}) copies a "${sourceQualifier.datatype}" value but "${qualifier.pid}" has datatype ` +
              `"${qDefinition.datatype}" in ${PROPERTIES_FILE} — they must match.`,
          );
        }
        continue;
      }

      if (qDefinition.datatype !== 'wikibase-item') {
        throw new Error(
          `impliedStatements qualifier property "${qualifier.pid}" (on implied "${implied.pid}") in schema "${schemaId}" ` +
            `(${file}) must have datatype "wikibase-item" in ${PROPERTIES_FILE} (found "${qDefinition.datatype}") — ` +
            "qualifier refs always write the other node's QID as their value.",
        );
      }
      validateImpliedStatementRef(
        qualifier.valueRef,
        propertyPidsOnSchema,
        registry,
        schemaId,
        file,
        dir,
        `qualifier "${qualifier.pid}" valueRef`,
      );
    }
  }
}

export function loadSchemas(dir: string = path.join(__dirname, 'schemas')): Map<string, ItemSchema> {
  const propertyRegistry = loadPropertyRegistry(dir);
  const schemas = new Map<string, ItemSchema>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json') || file === PROPERTIES_FILE) continue;
    const raw = JSON.parse(readFileSync(path.join(dir, file), 'utf-8'));
    const rawSchema = rawItemSchemaSchema.parse(raw);

    const properties = rawSchema.properties.map((prop) => {
      const definition = propertyRegistry.get(prop.pid);
      if (!definition) {
        throw new Error(
          `Unknown property "${prop.pid}" referenced by schema "${rawSchema.id}" in ${file} — ` +
            `add it to ${PROPERTIES_FILE} in ${dir}.`,
        );
      }
      const qualifiers = prop.qualifiers?.map((q) => enrichQualifier(q, propertyRegistry, rawSchema.id, prop.pid, file, dir));
      return {
        ...prop,
        datatype: definition.datatype,
        labels: definition.labels,
        qualifiers,
      };
    });

    validateImpliedStatements(rawSchema.impliedStatements, properties, propertyRegistry, rawSchema.id, file, dir);

    const parsed = itemSchemaSchema.parse({ ...rawSchema, properties });
    if (schemas.has(parsed.id)) {
      throw new Error(`Duplicate schema id "${parsed.id}" in ${file}`);
    }
    schemas.set(parsed.id, parsed);
  }
  return schemas;
}

export class SchemaRegistry {
  private readonly schemas: Map<string, ItemSchema>;

  constructor(dir?: string) {
    this.schemas = loadSchemas(dir);
  }

  get(id: string): ItemSchema | undefined {
    return this.schemas.get(id);
  }

  list(): ItemSchema[] {
    return Array.from(this.schemas.values());
  }
}
