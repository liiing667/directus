import type { SchemaOverview } from '@directus/types';
import { getCollectionFromSchema } from '../schema/get-collection-from-schema.js';

/**
 * Returns physical columns that should be stored in a revision snapshot.
 *
 * Many-to-one foreign keys such as `cover` are real columns and must be included so a
 * revision can restore a file reference. Alias fields for O2M/M2M/M2A data have no
 * column and are handled through nested relation revisions instead.
 */
export function getRevisionSnapshotFields(schema: SchemaOverview, collection: string, fields: string[]): string[] {
	const collectionInfo = getCollectionFromSchema(schema, collection);

	const aliasFields = getRevisionAliasFields(schema, collection);
	return fields.filter((field) => !aliasFields.includes(field));
}

export function getRevisionAliasFields(schema: SchemaOverview, collection: string): string[] {
	const collectionInfo = getCollectionFromSchema(schema, collection);

	return Object.values(collectionInfo.fields)
		.filter((field) => field.alias === true)
		.map((field) => field.field);
}
