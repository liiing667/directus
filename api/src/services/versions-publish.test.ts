import { SchemaBuilder } from '@directus/schema-builder';
import { afterEach, describe, expect, test, vi } from 'vitest';
import objectHash from 'object-hash';
import { ItemsService } from './items.js';
import { PublishConflictsService } from './publish-conflicts.js';
import { VersionsService } from './versions.js';

vi.mock('../database/index', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('sqlite'),
}));

vi.mock('../database/helpers/index.js', () => ({
	getHelpers: vi.fn(() => ({
		date: { writeTimestamp: (value: string) => value },
	})),
}));

vi.mock('../cache.js', async () => {
	const { mockCache } = await import('../test-utils/cache.js');
	return mockCache();
});

vi.mock('../utils/should-clear-cache.js', () => ({
	shouldClearCache: vi.fn(() => false),
}));

vi.mock('./payload.js', () => ({
	PayloadService: vi.fn(),
}));

vi.mock('./revisions.js', async () => {
	const { mockRevisionsService } = await import('../test-utils/services/revisions-service.js');
	return mockRevisionsService();
});

vi.mock('./activity.js', async () => {
	const { mockItemsService } = await import('../test-utils/services/items-service.js');
	return { ActivityService: mockItemsService().ItemsService };
});

vi.mock('./items.js', async () => {
	const { mockItemsService } = await import('../test-utils/services/items-service.js');
	return mockItemsService();
});

const schema = new SchemaBuilder()
	.collection('directus_files', (collection) => {
		collection.field('id').id();
		collection.field('filename_disk').string();
	})
	.collection('articles', (collection) => {
		collection.field('id').id();
		collection.field('title').string();
		collection.field('cover').m2o('directus_files');
	})
	.build();

type RecordCall = { table: string; where?: Record<string, unknown>; data?: unknown; row?: unknown };

function createFakeDatabase() {
	const calls: { inserts: RecordCall[]; updates: RecordCall[]; selects: RecordCall[] } = {
		inserts: [],
		updates: [],
		selects: [],
	};

	const cursor = {
		id: 'cursor-1',
		publish_sequence: 0,
		latest_revision_id: null as number | null,
	};

	function createBuilder(table: string) {
		const builder: any = {
			_table: table,
			_where: {},
			_whereNull: null as string | null,
			_orderBy: null as { column: string; direction: string } | null,

			where(criteria: Record<string, unknown>) {
				this._where = { ...this._where, ...criteria };
				return this;
			},

			whereNull(column: string) {
				this._whereNull = column;
				return this;
			},

			orderBy(column: string, direction: string) {
				this._orderBy = { column, direction };
				return this;
			},

			async first() {
				calls.selects.push({ table, where: this._where });

				if (table === 'directus_publish_cursors') return cursor;
				if (table === 'directus_revisions') return { id: 76 };
				return undefined;
			},

			async insert(row: unknown) {
				calls.inserts.push({ table, row });
				return [(row as { id?: string }).id];
			},

			async update(data: unknown) {
				calls.updates.push({ table, where: this._where, data });
				return 1;
			},
		};

		return builder;
	}

	const db: any = (table: string) => createBuilder(table);
	db.isTransaction = true;
	db.calls = calls;
	db.cursor = cursor;

	return db;
}

describe('VersionsService.publish coordination', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	test('commits the item, file reference, and publish revision sequence together', async () => {
		const db = createFakeDatabase();
		const service = new VersionsService({ knex: db, schema, accountability: { admin: true } as any });

		const version = {
			id: 'version-1',
			collection: 'articles',
			item: 1,
			key: 'restore-old-cover',
			delta: { title: 'Historical title', cover: 'cover-old-file' },
		};
		const mainItem = { id: 1, title: 'Current title', cover: 'cover-current-file' };
		const currentHash = objectHash(mainItem);

		vi.spyOn(ItemsService.prototype, 'readOne').mockImplementation(async (key: unknown) => {
			return key === 'version-1' ? version : mainItem;
		});

		const updateOne = vi
			.spyOn(ItemsService.prototype, 'updateOne')
			.mockImplementation(
				async (_key: unknown, _data: unknown, options?: { onRevisionCreate?: (pk: unknown) => void }) => {
					options?.onRevisionCreate?.(77);
					return 1;
				},
			);

		const result = await service.publish('version-1', { mainHash: currentHash });

		expect(result).toEqual({
			itemKey: 1,
			revisionId: 77,
			publishSequence: 1,
			conflictId: null,
		});

		expect(updateOne).toHaveBeenCalledWith(
			1,
			expect.objectContaining({ title: 'Historical title', cover: 'cover-old-file' }),
			expect.objectContaining({ onRevisionCreate: expect.any(Function) }),
		);

		expect(db.calls.updates).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					table: 'directus_revisions',
					where: { id: 77 },
					data: { publish_sequence: 1 },
				}),
				expect.objectContaining({
					table: 'directus_publish_cursors',
					where: { id: 'cursor-1' },
					data: expect.objectContaining({
						publish_sequence: 1,
						latest_revision_id: 77,
						latest_version_id: 'version-1',
					}),
				}),
			]),
		);
	});

	test('preserves a stale concurrent publish as a recoverable conflict and does not overwrite', async () => {
		const db = createFakeDatabase();
		const service = new VersionsService({ knex: db, schema, accountability: { admin: true } as any });

		const version = {
			id: 'version-2',
			collection: 'articles',
			item: 1,
			key: 'editor-b',
			delta: { title: 'Editor B title', cover: 'cover-b-file' },
		};
		const mainItem = { id: 1, title: 'Editor A title', cover: 'cover-a-file' };

		vi.spyOn(ItemsService.prototype, 'readOne').mockImplementation(async (key: unknown) => {
			return key === 'version-2' ? version : mainItem;
		});

		const updateOne = vi.spyOn(ItemsService.prototype, 'updateOne');

		await expect(service.publish('version-2', { mainHash: 'stale-base-hash' })).rejects.toMatchObject({
			code: 'VERSION_HASH_MISMATCH',
			extensions: expect.objectContaining({
				mainHash: objectHash(mainItem),
				conflictId: expect.any(String),
				baseRevisionId: 76,
			}),
		});

		expect(updateOne).not.toHaveBeenCalled();

		const conflictInsert = db.calls.inserts.find((call) => call.table === 'directus_publish_conflicts');
		expect(conflictInsert?.row).toEqual(
			expect.objectContaining({
				status: 'open',
				collection: 'articles',
				item: '1',
				version_id: 'version-2',
				requested_hash: 'stale-base-hash',
				current_hash: objectHash(mainItem),
				base_revision_id: 76,
				proposed_payload: expect.objectContaining({ cover: 'cover-b-file' }),
			}),
		);
	});

	test('recovers an open conflict by publishing the preserved version and linking the new revision', async () => {
		const db = createFakeDatabase();
		const conflictService = new PublishConflictsService({
			knex: db,
			schema,
			accountability: { admin: true } as any,
		});

		const version = {
			id: 'version-2',
			collection: 'articles',
			item: 1,
			key: 'editor-b',
			delta: { title: 'Editor B title', cover: 'cover-b-file' },
		};
		const mainItem = { id: 1, title: 'Editor A title', cover: 'cover-a-file' };

		const conflict = {
			id: 'conflict-1',
			status: 'open',
			collection: 'articles',
			item: 1,
			version_id: 'version-2',
			current_hash: objectHash(mainItem),
			selected_fields: ['title', 'cover'],
		};

		vi.spyOn(ItemsService.prototype, 'readOne').mockImplementation(async (key: unknown) => {
			if (key === 'conflict-1') return conflict;
			if (key === 'version-2') return version;
			return mainItem;
		});

		vi.spyOn(ItemsService.prototype, 'updateOne').mockImplementation(
			async (_key: unknown, _data: unknown, options?: { onRevisionCreate?: (pk: unknown) => void }) => {
				options?.onRevisionCreate?.(88);
				return 1;
			},
		);

		const result = await conflictService.resolve('conflict-1', 'publish');

		expect(result.publish).toMatchObject({
			itemKey: 1,
			revisionId: 88,
			publishSequence: 1,
			conflictId: 'conflict-1',
		});

		expect(db.calls.updates).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					table: 'directus_publish_conflicts',
					where: { id: 'conflict-1' },
					data: expect.objectContaining({
						status: 'resolved_published',
						winner_revision_id: 88,
					}),
				}),
				expect.objectContaining({
					table: 'directus_revisions',
					where: { id: 88 },
					data: { publish_sequence: 1 },
				}),
			]),
		);
	});
});
