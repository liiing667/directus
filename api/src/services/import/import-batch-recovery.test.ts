import { Readable } from 'node:stream';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ImportService } from './import.js';
import { getService } from '../../utils/get-service.js';

const memory = vi.hoisted(() => ({
	batches: new Map<string, any>(),
	rowsByBatch: new Map<string, any[]>(),
	parsedRows: [] as Array<{ rowNumber: number; data: Record<string, unknown> }>,
	trx: {},
}));

vi.mock('@directus/env', () => ({
	useEnv: () => ({
		IMPORT_TIMEOUT: 60_000,
		IMPORT_MAX_CONCURRENCY: 10,
		CACHE_AUTO_PURGE: false,
	}),
}));

vi.mock('@directus/errors', () => {
	class DirectusError extends Error {
		code: string;
		extensions: Record<string, unknown>;

		constructor(options: { message?: string; code?: string; extensions?: Record<string, unknown> } = {}) {
			super(options.message ?? 'Directus error');
			this.name = 'DirectusError';
			this.code = options.code ?? 'UNKNOWN';
			this.extensions = options.extensions ?? {};
		}
	}

	return {
		ContentTooLargeError: DirectusError,
		ForbiddenError: DirectusError,
		InvalidPayloadError: DirectusError,
		InvalidQueryError: DirectusError,
		LimitExceededError: DirectusError,
		TimeoutError: DirectusError,
		UnsupportedMediaTypeError: DirectusError,
	};
});

vi.mock('@directus/system-data', () => ({
	isSystemCollection: () => false,
}));

vi.mock('@directus/utils', () => ({
	parseJSON: (value: string) => JSON.parse(value),
	toArray: (value: unknown) => (Array.isArray(value) ? value : [value]),
}));

vi.mock('@directus/utils/node', () => ({
	createTmpFile: vi.fn(async () => ({
		path: '/tmp/import-batch-recovery-test.csv',
		cleanup: vi.fn(async () => undefined),
	})),
}));

vi.mock('async', () => ({
	queue: () => ({ started: false, push: vi.fn(), kill: vi.fn(), drain: vi.fn() }),
}));

vi.mock('papaparse', () => ({
	default: { NODE_STREAM_INPUT: 'NODE_STREAM_INPUT', parse: vi.fn() },
}));

vi.mock('stream-json/streamers/stream-array.js', () => ({
	default: { withParserAsStream: () => ({}) },
}));

vi.mock('../../cache.js', () => ({
	getCache: () => ({ cache: null }),
}));

vi.mock('../../database/index.js', () => ({
	default: vi.fn(),
	getDatabase: vi.fn(),
	getDatabaseClient: () => 'sqlite',
}));

vi.mock('../../emitter.js', () => ({
	default: { emitAction: vi.fn() },
}));

vi.mock('../../logger/index.js', () => ({
	useLogger: () => ({
		error: vi.fn(),
		warn: vi.fn((...args: unknown[]) => console.error('LOG_WARN', ...args)),
		trace: vi.fn(),
		info: vi.fn(),
	}),
}));

vi.mock('../../permissions/modules/validate-access/validate-access.js', () => ({
	validateAccess: vi.fn(),
}));

vi.mock('../../utils/get-service.js', () => ({
	getService: vi.fn(),
}));

vi.mock('../../utils/store.js', () => ({
	useStore: () => async (callback: (store: any) => Promise<void>) =>
		callback({
			get: async () => 0,
			set: async () => undefined,
		}),
}));

vi.mock('../../utils/transaction.js', () => ({
	transaction: async (_knex: unknown, handler: (trx: unknown) => Promise<unknown>) => handler(memory.trx),
}));

vi.mock('../notifications.js', () => ({ NotificationsService: vi.fn() }));
vi.mock('../users.js', () => ({ UsersService: vi.fn() }));

vi.mock('./parse-csv-rows.js', () => ({
	parseCsvRows: vi.fn(async () => memory.parsedRows),
	createCsvRowObject: (row: Record<string, unknown>) => row,
}));

vi.mock('./import-batch-store.js', () => {
	const stableChecksum = (data: Record<string, unknown>) => `checksum:${JSON.stringify(data)}`;

	return {
		IMPORT_BATCH_TABLE: 'directus_import_batches',
		IMPORT_BATCH_ROW_TABLE: 'directus_import_batch_rows',
		createRowChecksum: stableChecksum,
		createBatchSourceHash: (checksums: string[]) => checksums.join('|'),
		createImportBatch: async (_client: unknown, batch: any) => {
			memory.batches.set(batch.id, structuredClone(batch));
			memory.rowsByBatch.set(batch.id, structuredClone(batch.rows));
		},
		insertImportBatchRows: async (_client: unknown, rows: any[]) => {
			const existing = memory.rowsByBatch.get(rows[0]?.batchId) ?? [];
			existing.push(...structuredClone(rows));
			memory.rowsByBatch.set(rows[0]!.batchId, existing);
		},
		getImportBatchRows: async (_client: unknown, batchId: string) =>
			structuredClone(memory.rowsByBatch.get(batchId) ?? []),
		getImportBatch: async (_client: unknown, batchId: string) => {
			const batch = memory.batches.get(batchId);
			if (!batch) return undefined;
			return { ...structuredClone(batch), rows: structuredClone(memory.rowsByBatch.get(batchId) ?? []) };
		},
		listImportBatches: async () => [],
		updateImportBatch: async (_client: unknown, batchId: string, patch: Record<string, unknown>) => {
			Object.assign(memory.batches.get(batchId), patch);
		},
		updateImportBatchRow: async (_client: unknown, rowId: string, patch: Record<string, unknown>) => {
			for (const rows of memory.rowsByBatch.values()) {
				const row = rows.find((candidate: any) => candidate.id === rowId);
				if (row) {
					if (patch['primaryKey'] !== undefined) {
						patch['primaryKey'] = patch['primaryKey'] === null ? null : String(patch['primaryKey']);
					}
					Object.assign(row, patch);
					return;
				}
			}
		},
		markImportBatchExported: vi.fn(),
	};
});

describe('ImportService CSV batch recovery', () => {
	let service: ImportService;
	let createOne: ReturnType<typeof vi.fn>;
	let collectionRows: Map<string, Record<string, unknown>>;
	let autoIncrement: number;

	beforeEach(() => {
		vi.clearAllMocks();
		memory.batches.clear();
		memory.rowsByBatch.clear();
		memory.trx = {};
		collectionRows = new Map();
		autoIncrement = 0;

		createOne = vi.fn(async (payload: Record<string, unknown>) => {
			if (payload['email'] === 'bad@example.com') {
				throw {
					code: 'FAILED_VALIDATION',
					message: 'Invalid email',
					extensions: { field: 'email', type: 'email', rows: [5] },
				};
			}

			const id = payload['id'] === undefined ? ++autoIncrement : Number(payload['id']);
			collectionRows.set(String(id), { ...payload, id });
			return id;
		});

		vi.mocked(getService).mockReturnValue({
			createOne,
			upsertOne: vi.fn(),
			upsertSingleton: vi.fn(),
		} as any);

		const knex = Object.assign(
			() => ({
				count: async () => [{ count: String(collectionRows.size) }],
			}),
			{ isTransaction: false },
		);

		service = new ImportService({
			knex: knex as any,
			schema: {
				collections: {
					people: {
						primary: 'id',
						singleton: false,
						fields: {
							id: { type: 'integer', defaultValue: 'AUTO_INCREMENT' },
							name: { type: 'string' },
							email: { type: 'string' },
						},
					},
				},
				relations: [],
			} as any,
			accountability: { admin: true, user: 'admin-user' } as any,
		});
	});

	test('checkpoints four successful rows, retries only the corrected fifth row, and reconciles export count', async () => {
		memory.parsedRows = [
			{ rowNumber: 1, data: { name: 'Ada Lovelace', email: 'ada@example.com' } },
			{ rowNumber: 2, data: { name: 'Alan Turing', email: 'alan@example.com' } },
			{ rowNumber: 3, data: { name: 'Grace Hopper', email: 'grace@example.com' } },
			{ rowNumber: 4, data: { name: 'Linus Torvalds', email: 'linus@example.com' } },
			{ rowNumber: 5, data: { name: 'Bad Row', email: 'bad@example.com' } },
		];

		const failedImport = await service.importCSVBatchRecovery('people', 'text/csv', Readable.from(['header\nrows']), {
			batchId: 'batch-csv-recovery',
			mode: 'add',
		});

		expect(failedImport.status).toBe('partial');
		expect(failedImport.totalRows).toBe(5);
		expect(failedImport.succeededCount).toBe(4);
		expect(failedImport.reusedCount).toBe(0);
		expect(failedImport.failedCount).toBe(1);
		expect(failedImport.collectionTotal).toBe(4);
		expect(failedImport.rows.map((row) => [row.rowNumber, row.status])).toEqual([
			[1, 'succeeded'],
			[2, 'succeeded'],
			[3, 'succeeded'],
			[4, 'succeeded'],
			[5, 'failed'],
		]);
		expect(createOne).toHaveBeenCalledTimes(5);
		expect(collectionRows.size).toBe(4);

		memory.parsedRows = [
			{ rowNumber: 1, data: { name: 'Ada Lovelace', email: 'ada@example.com' } },
			{ rowNumber: 2, data: { name: 'Alan Turing', email: 'alan@example.com' } },
			{ rowNumber: 3, data: { name: 'Grace Hopper', email: 'grace@example.com' } },
			{ rowNumber: 4, data: { name: 'Linus Torvalds', email: 'linus@example.com' } },
			{ rowNumber: 5, data: { name: 'Fixed Row', email: 'fixed@example.com' } },
		];

		const retriedImport = await service.importCSVBatchRecovery(
			'people',
			'text/csv',
			Readable.from(['corrected header\nrows']),
			{ batchId: 'batch-csv-recovery', mode: 'add' },
		);

		expect(retriedImport.status).toBe('completed');
		expect(retriedImport.succeededCount).toBe(1);
		expect(retriedImport.reusedCount).toBe(4);
		expect(retriedImport.failedCount).toBe(0);
		expect(retriedImport.collectionTotal).toBe(5);
		expect(retriedImport.rows.map((row) => [row.rowNumber, row.status, row.primaryKey])).toEqual([
			[1, 'reused', '1'],
			[2, 'reused', '2'],
			[3, 'reused', '3'],
			[4, 'reused', '4'],
			[5, 'succeeded', '5'],
		]);

		// The four unchanged rows are checkpointed and are not created again.
		expect(createOne).toHaveBeenCalledTimes(6);
		expect(collectionRows.size).toBe(5);

		const report = await service.getCSVBatch('batch-csv-recovery');
		expect(report).toEqual(retriedImport);

		// The export snapshot generated from the collection sees exactly the five reconciled rows.
		const exportCsv = [
			'id,name,email',
			...[...collectionRows.values()].map((row) => `${row['id']},${row['name']},${row['email']}`),
		].join('\n');
		const exportRows = exportCsv.split('\n').slice(1);

		expect(exportRows).toHaveLength(report.totalRows);
		expect(exportRows).toHaveLength(report.succeededCount + report.reusedCount);
		expect(exportRows).toContain('5,Fixed Row,fixed@example.com');
	});
});
