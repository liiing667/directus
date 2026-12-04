import { SchemaBuilder } from '@directus/schema-builder';
import { describe, expect, test } from 'vitest';
import { getRevisionAliasFields, getRevisionSnapshotFields } from './get-revision-snapshot-fields.js';

const schema = new SchemaBuilder()
	.collection('directus_files', (collection) => {
		collection.field('id').id();
		collection.field('filename_disk').string();
	})
	.collection('articles', (collection) => {
		collection.field('id').id();
		collection.field('title').string();
		collection.field('cover').m2o('directus_files');
		collection.field('blocks').o2m('article_blocks', 'article_id');
	})
	.collection('article_blocks', (collection) => {
		collection.field('id').id();
		collection.field('article_id').m2o('articles');
		collection.field('content').json();
	})
	.build();

describe('getRevisionSnapshotFields', () => {
	test('keeps column-backed file references and excludes alias relation fields', () => {
		const fields = Object.keys(schema.collections['articles']!.fields);

		expect(getRevisionAliasFields(schema, 'articles')).toEqual(['blocks']);
		expect(getRevisionSnapshotFields(schema, 'articles', fields)).toEqual(
			expect.arrayContaining(['id', 'title', 'cover']),
		);
		expect(getRevisionSnapshotFields(schema, 'articles', fields)).not.toContain('blocks');
	});
});
