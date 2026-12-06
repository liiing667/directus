import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { ForbiddenError, InvalidPayloadError, InvalidQueryError } from '@directus/errors';
import { isSystemCollection } from '@directus/system-data';
import type {
	AbstractServiceOptions,
	Accountability,
	MutationOptions,
	PrimaryKey,
	SchemaOverview,
} from '@directus/types';
import { parseJSON } from '@directus/utils';
import type { Knex } from 'knex';
import Papa from 'papaparse';
import { getCache } from '../../cache.js';
import getDatabase from '../../database/index.js';
import { validateAccess } from '../../permissions/modules/validate-access/validate-access.js';
import { getService } from '../../utils/get-service.js';
import { setDeep } from '../../utils/set-deep.js';
import { shouldClearCache } from '../../utils/should-clear-cache.js';
import { ExportService } from '../export.js';
import { keyExists } from './key-exists.js';
import {
	ImportBatchRecoveryEngine,
	type ImportBatchMode,
	type ImportBatchPrimaryKey,
	type ImportBatchPublishSnapshot,
	type ImportBatchReport,
	type ImportBatchSnapshotRow,
	type ImportBatchWriteRow,
} from './import-batch-recovery.js';

const BATCHES_TABLE = 'directus_import_batches';

export interface ImportBatchServiceOptions {
	mode?: ImportBatchMode;
	format?: string;
	stopOnError?: boolean;
	sourceHash?: string;
}

export interface ImportBatchesServiceAdapters {
	/** Override the collection writer, primarily for tests. */
	writeRow?: ImportBatchWriteRow;
	/** Override the export snapshot publisher, primarily for tests. */
	publishSnapshot?: ImportBatchPublishSnapshot;
}

/**
 * Product surface for resumable CSV/JSON imports. Each row is committed through the regular
 * ItemsService path in its own transaction while the batch ledger records exactly which rows
 * succeeded, which failed and which are still pending. Export snapshots are generated from the
 * ledger's committed rows, so a partial batch never exports rows that were not committed.
 */
export class ImportBatchesService {
	knex: Knex;
	accountability: Accountability | null;
	schema: SchemaOverview;
	adapters: ImportBatchesServiceAdapters;

	constructor(options: AbstractServiceOptions, adapters: ImportBatchesServiceAdapters = {}) {
		this.knex = options.knex || getDatabase();
		this.accountability = options.accountability || null;
		this.schema = options.schema;
		this.adapters = adapters;
	}

	async start(
		collection: string,
		items: Record<string, unknown>[],
		options: ImportBatchServiceOptions = {},
	): Promise<ImportBatchReport> {
		if (!Array.isArray(items) || items.length === 0) {
			throw new InvalidPayloadError({ reason: `"items" must be a non-empty array` });
		}

		await this.validateCollectionAccess(collection, options.mode ?? 'add');
		this.assertSingletonSize(collection, items.length);

		return this.withCacheClear(async () => {
			const engine = this.createEngine(collection, options);

			return engine.start({
				rows: items.map((data, index) => ({ rowNumber: index + 1, data })),
				mode: options.mode,
				sourceHash: options.sourceHash,
			});
		});
	}

	async startCsv(
		collection: string,
		stream: Readable,
		options: ImportBatchServiceOptions = {},
	): Promise<ImportBatchReport> {
		const items = await this.parseCsv(stream);
		return this.start(collection, items, options);
	}

	async retry(
		batchId: string,
		items?: Record<string, unknown>[],
		options: ImportBatchServiceOptions = {},
	): Promise<ImportBatchReport> {
		const batch = await this.readBatchRaw(batchId);
		const collection = batch.collection as string;
		const mode = options.mode ?? (batch.mode as ImportBatchMode) ?? 'add';

		await this.validateCollectionAccess(collection, mode);

		if (items) this.assertSingletonSize(collection, items.length);

		return this.withCacheClear(async () => {
			const engine = this.createEngine(collection, { ...options, mode });

			return engine.retry(batchId, {
				rows: items?.map((data, index) => ({ rowNumber: index + 1, data })),
				mode,
				sourceHash: options.sourceHash,
			});
		});
	}

	async retryCsv(
		batchId: string,
		stream: Readable,
		options: ImportBatchServiceOptions = {},
	): Promise<ImportBatchReport> {
		const items = await this.parseCsv(stream);
		return this.retry(batchId, items, options);
	}

	async run(batchId: string): Promise<ImportBatchReport> {
		const batch = await this.readBatchRaw(batchId);
		await this.validateCollectionAccess(batch.collection as string, (batch.mode as ImportBatchMode) ?? 'add');

		return this.withCacheClear(async () => {
			const engine = this.createEngine(batch.collection as string, {
				mode: (batch.mode as ImportBatchMode) ?? 'add',
			});

			return engine.run(batchId);
		});
	}

	async publishSnapshot(batchId: string, options: ImportBatchServiceOptions = {}): Promise<ImportBatchReport> {
		const batch = await this.readBatchRaw(batchId);
		await this.validateCollectionAccess(batch.collection as string, (batch.mode as ImportBatchMode) ?? 'add');

		const engine = this.createEngine(batch.collection as string, {
			mode: (batch.mode as ImportBatchMode) ?? 'add',
			format: options.format,
		});

		return engine.publishSnapshot(batchId);
	}

	async readOne(batchId: string): Promise<ImportBatchReport> {
		const batch = await this.readBatchRaw(batchId);
		await this.validateCollectionAccess(batch.collection as string, (batch.mode as ImportBatchMode) ?? 'add');

		const engine = this.createEngine(batch.collection as string, {
			mode: (batch.mode as ImportBatchMode) ?? 'add',
		});

		return engine.report(batchId);
	}

	async list(options: { limit?: number; status?: string; collection?: string } = {}) {
		let query = this.knex.table(BATCHES_TABLE);

		if (options.status) query = query.where('status', options.status);
		if (options.collection) query = query.where('collection', options.collection);

		query = query.orderBy('date_created', 'desc');

		if (options.limit !== undefined) query = query.limit(options.limit);

		return query;
	}

	private createEngine(collection: string, options: ImportBatchServiceOptions): ImportBatchRecoveryEngine {
		const writeRow: ImportBatchWriteRow =
			this.adapters.writeRow ?? ((trx, _row, data, context) => this.writeRow(trx, collection, data, context.mode));

		const publishSnapshot: ImportBatchPublishSnapshot =
			this.adapters.publishSnapshot ??
			((report, committedRows) => this.publishSnapshotRows(report, committedRows, options.format ?? 'csv'));

		return new ImportBatchRecoveryEngine({
			knex: this.knex,
			collection,
			mode: options.mode ?? 'add',
			writeRow,
			publishSnapshot,
			stopOnError: options.stopOnError ?? true,
		});
	}

	private async writeRow(
		trx: Knex,
		collection: string,
		data: Record<string, unknown>,
		mode: ImportBatchMode,
	): Promise<{ primaryKey: PrimaryKey }> {
		const service: any = getService(collection, {
			knex: trx,
			schema: this.schema,
			accountability: this.accountability,
		});

		const { primary: pkField, fields, singleton: isSingleton } = this.schema.collections[collection]!;
		const pkOverview = fields[pkField]!;
		const isAutoIncrement =
			['integer', 'bigInteger'].includes(pkOverview.type) && pkOverview.defaultValue === 'AUTO_INCREMENT';
		const isUuid = pkOverview.type === 'uuid';

		const payload = { ...data };
		const oldPk = payload[pkField] as PrimaryKey | undefined;
		delete payload[pkField];

		const mutationOptions: MutationOptions = {
			autoPurgeCache: false,
			autoPurgeSystemCache: false,
		};

		if (isSingleton) {
			const existingRow = await trx.select(pkField).from(collection).first();

			if (existingRow) {
				return {
					primaryKey: await service.updateOne(existingRow[pkField], payload, mutationOptions),
				};
			}

			return { primaryKey: await service.createOne(payload, mutationOptions) };
		}

		if (mode === 'merge') {
			const matchedExisting = oldPk != null && (await keyExists(trx, collection, pkField, oldPk));

			// A missing auto-increment key must be generated by the database, not inserted as a gap.
			if (!matchedExisting && isAutoIncrement) delete payload[pkField];
			else if (matchedExisting) payload[pkField] = oldPk as any;

			return { primaryKey: await service.upsertOne(payload, mutationOptions) };
		}

		if (isAutoIncrement) {
			return { primaryKey: await service.createOne(payload, mutationOptions) };
		}

		if (oldPk != null) {
			const conflict = await keyExists(trx, collection, pkField, oldPk);

			if (conflict) {
				if (isUuid) {
					payload[pkField] = randomUUID();
				} else {
					throw new InvalidPayloadError({
						reason: `Item with primary key "${oldPk}" in "${collection}" conflicts with an existing record and can't be safely remapped (only uuid keys are regenerated)`,
					});
				}
			} else {
				payload[pkField] = oldPk as any;
			}
		}

		return { primaryKey: await service.createOne(payload, mutationOptions) };
	}

	private async publishSnapshotRows(
		report: ImportBatchReport,
		committedRows: ImportBatchSnapshotRow[],
		format: string,
	): Promise<{ fileId: string; rowCount: number; format: string }> {
		if (committedRows.length === 0) {
			throw new InvalidQueryError({ reason: `Cannot publish an export snapshot for an empty batch` });
		}

		const collection = report.collection;
		const { primary: pkField } = this.schema.collections[collection]!;
		const primaryKeys = committedRows
			.map((row) => coerceFilterKey(row.primaryKey))
			.filter((value): value is string | number => value !== null);

		const exportService = new ExportService({
			knex: this.knex,
			schema: this.schema,
			accountability: this.accountability,
		});

		const savedFile = await exportService.exportToFile(
			collection,
			{
				fields: ['*'],
				filter: { [pkField]: { _in: primaryKeys } },
				limit: -1,
			},
			format as any,
			{
				file: {
					title: `import-${report.id}-snapshot`,
				},
			},
		);

		if (!savedFile) throw new Error(`Failed to create an export snapshot for import batch "${report.id}"`);

		return { fileId: String(savedFile), rowCount: committedRows.length, format };
	}

	private parseCsv(stream: Readable): Promise<Record<string, unknown>[]> {
		return new Promise((resolve, reject) => {
			const items: Record<string, unknown>[] = [];

			const parseStream = Papa.parse(Papa.NODE_STREAM_INPUT, {
				header: true,
				transformHeader: (header) => header.trim(),
				transform: (value: string) => {
					if (value.length === 0) return;

					try {
						const parsedJson = parseJSON(value);
						if (typeof parsedJson === 'number') return value;
						return parsedJson;
					} catch {
						return value;
					}
				},
			});

			stream.on('error', reject);

			stream
				.pipe(parseStream)
				.on('data', (obj: Record<string, unknown>) => {
					const result: Record<string, unknown> = Object.create(null);

					for (const field in obj) {
						if (obj[field] !== undefined) setDeep(result, field, obj[field]);
					}

					items.push(result);
				})
				.on('error', (error: Error) => reject(new InvalidPayloadError({ reason: error.message })))
				.on('end', () => resolve(items));
		});
	}

	private async readBatchRaw(batchId: string) {
		const batch = await this.knex.table(BATCHES_TABLE).where('id', batchId).first();
		if (!batch) throw new InvalidQueryError({ reason: `Import batch "${batchId}" not found` });
		return batch;
	}

	private assertSingletonSize(collection: string, count: number) {
		if (this.schema.collections[collection]?.singleton && count > 1) {
			throw new InvalidPayloadError({
				reason: `Cannot import multiple records into singleton collection "${collection}"`,
			});
		}
	}

	private async validateCollectionAccess(collection: string, mode: ImportBatchMode): Promise<void> {
		if (!this.schema.collections[collection]) {
			throw new InvalidQueryError({ reason: `Collection "${collection}" does not exist` });
		}

		if (this.accountability?.admin !== true && isSystemCollection(collection)) {
			throw new ForbiddenError();
		}

		if (!this.accountability) return;

		await validateAccess(
			{ accountability: this.accountability, action: 'create', collection },
			{ schema: this.schema, knex: this.knex },
		);

		if (mode === 'merge' || this.schema.collections[collection]!.singleton) {
			await validateAccess(
				{ accountability: this.accountability, action: 'update', collection },
				{ schema: this.schema, knex: this.knex },
			);
		}
	}

	private async withCacheClear<T>(callback: () => Promise<T>): Promise<T> {
		try {
			return await callback();
		} finally {
			const { cache } = getCache();
			if (shouldClearCache(cache)) await cache.clear();
		}
	}
}

function coerceFilterKey(value: ImportBatchPrimaryKey | null): string | number | null {
	if (value === null || value === undefined) return null;
	if (typeof value === 'number') return value;

	const numeric = Number(value);
	return Number.isInteger(numeric) && String(numeric) === value ? numeric : value;
}
