import { createHash } from 'node:crypto';
import type { ImportCsvBatch, ImportCsvBatchRow } from '@directus/types';
import type { Knex } from 'knex';

export const IMPORT_BATCH_TABLE = 'directus_import_batches';
export const IMPORT_BATCH_ROW_TABLE = 'directus_import_batch_rows';

type DbClient = Knex | Knex.Transaction;

function canonicalize(value: unknown): string {
	if (value === null || value === undefined) return 'null';

	if (Array.isArray(value)) {
		return `[${value.map((entry) => canonicalize(entry)).join(',')}]`;
	}

	if (typeof value === 'object') {
		const record = value as Record<string, unknown>;
		const keys = Object.keys(record).sort();
		return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
	}

	return JSON.stringify(value);
}

export function createRowChecksum(data: Record<string, unknown>): string {
	return createHash('sha256').update(canonicalize(data)).digest('hex');
}

export function createBatchSourceHash(checksums: string[]): string {
	return createHash('sha256').update(checksums.join('\n')).digest('hex');
}

function parseJsonValue(value: unknown): unknown {
	if (typeof value !== 'string') return value;

	try {
		return JSON.parse(value) as unknown;
	} catch {
		return value;
	}
}

function toIsoString(value: unknown): string | null {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return value.toISOString();
	return String(value);
}

function serializeRow(record: Record<string, unknown>): ImportCsvBatchRow {
	return {
		id: String(record['id']),
		batchId: String(record['batch_id']),
		rowNumber: Number(record['row_number']),
		data: parseJsonValue(record['data']) as Record<string, unknown>,
		checksum: String(record['checksum']),
		status: record['status'] as ImportCsvBatchRow['status'],
		primaryKey: (record['primary_key'] as ImportCsvBatchRow['primaryKey'] | null | undefined) ?? null,
		error: (record['error'] as string | null | undefined) ?? null,
		attempts: Number(record['attempts'] ?? 0),
		createdAt: toIsoString(record['date_created']) ?? new Date(0).toISOString(),
		updatedAt: toIsoString(record['date_updated']) ?? new Date(0).toISOString(),
		processedAt: toIsoString(record['processed_at']),
	};
}

function serializeBatch(record: Record<string, unknown>, rows: ImportCsvBatchRow[]): ImportCsvBatch {
	return {
		id: String(record['id']),
		collection: String(record['collection']),
		mode: record['mode'] as ImportCsvBatch['mode'],
		status: record['status'] as ImportCsvBatch['status'],
		sourceHash: String(record['source_hash']),
		totalRows: Number(record['total_rows'] ?? rows.length),
		succeededCount: Number(record['succeeded_count'] ?? 0),
		reusedCount: Number(record['reused_count'] ?? 0),
		failedCount: Number(record['failed_count'] ?? 0),
		collectionTotal:
			record['collection_total'] === null || record['collection_total'] === undefined
				? null
				: Number(record['collection_total']),
		exportFileId: (record['export_file_id'] as ImportCsvBatch['exportFileId'] | null | undefined) ?? null,
		exportedAt: toIsoString(record['exported_at']),
		error: (record['error'] as string | null | undefined) ?? null,
		createdAt: toIsoString(record['date_created']) ?? new Date(0).toISOString(),
		updatedAt: toIsoString(record['date_updated']) ?? new Date(0).toISOString(),
		completedAt: toIsoString(record['completed_at']),
		rows,
	};
}

export async function insertImportBatchRows(client: DbClient, rows: ImportCsvBatchRow[]): Promise<void> {
	if (rows.length === 0) return;

	await client(IMPORT_BATCH_ROW_TABLE).insert(
		rows.map((row) => ({
			id: row.id,
			batch_id: row.batchId,
			row_number: row.rowNumber,
			data: JSON.stringify(row.data),
			checksum: row.checksum,
			status: row.status,
			primary_key: row.primaryKey === null ? null : String(row.primaryKey),
			error: row.error,
			attempts: row.attempts,
			date_created: row.createdAt,
			date_updated: row.updatedAt,
			processed_at: row.processedAt,
		})),
	);
}

export async function createImportBatch(client: DbClient, batch: ImportCsvBatch): Promise<void> {
	await client(IMPORT_BATCH_TABLE).insert({
		id: batch.id,
		collection: batch.collection,
		mode: batch.mode,
		status: batch.status,
		source_hash: batch.sourceHash,
		total_rows: batch.totalRows,
		succeeded_count: batch.succeededCount,
		reused_count: batch.reusedCount,
		failed_count: batch.failedCount,
		collection_total: batch.collectionTotal,
		export_file_id: batch.exportFileId,
		exported_at: batch.exportedAt,
		error: batch.error,
		date_created: batch.createdAt,
		date_updated: batch.updatedAt,
		completed_at: batch.completedAt,
	});

	await insertImportBatchRows(client, batch.rows);
}

export async function getImportBatchRows(client: DbClient, batchId: string): Promise<ImportCsvBatchRow[]> {
	const records = await client(IMPORT_BATCH_ROW_TABLE).where({ batch_id: batchId }).orderBy('row_number', 'asc');

	return (records as Record<string, unknown>[]).map(serializeRow);
}

export async function getImportBatch(client: DbClient, batchId: string): Promise<ImportCsvBatch | undefined> {
	const record = (await client(IMPORT_BATCH_TABLE).where({ id: batchId }).first()) as
		| Record<string, unknown>
		| undefined;

	if (!record) return undefined;

	return serializeBatch(record, await getImportBatchRows(client, batchId));
}

export async function listImportBatches(client: DbClient, collection?: string, limit = 100): Promise<ImportCsvBatch[]> {
	let query = client(IMPORT_BATCH_TABLE).orderBy('date_created', 'desc').limit(limit);

	if (collection) {
		query = query.where({ collection });
	}

	const records = await query;

	return Promise.all(
		(records as Record<string, unknown>[]).map(async (record) =>
			serializeBatch(record, await getImportBatchRows(client, String(record['id']))),
		),
	);
}

type BatchPatch = Partial<
	Pick<
		ImportCsvBatch,
		| 'mode'
		| 'status'
		| 'sourceHash'
		| 'totalRows'
		| 'succeededCount'
		| 'reusedCount'
		| 'failedCount'
		| 'collectionTotal'
		| 'exportFileId'
		| 'exportedAt'
		| 'error'
		| 'updatedAt'
		| 'completedAt'
	>
>;

export async function updateImportBatch(client: DbClient, batchId: string, patch: BatchPatch): Promise<void> {
	const values: Record<string, unknown> = {};

	const mapping: Record<keyof BatchPatch, string> = {
		mode: 'mode',
		status: 'status',
		sourceHash: 'source_hash',
		totalRows: 'total_rows',
		succeededCount: 'succeeded_count',
		reusedCount: 'reused_count',
		failedCount: 'failed_count',
		collectionTotal: 'collection_total',
		exportFileId: 'export_file_id',
		exportedAt: 'exported_at',
		error: 'error',
		updatedAt: 'date_updated',
		completedAt: 'completed_at',
	};

	for (const [key, column] of Object.entries(mapping) as [keyof BatchPatch, string][]) {
		if (patch[key] !== undefined) values[column] = patch[key];
	}

	await client(IMPORT_BATCH_TABLE).where({ id: batchId }).update(values);
}

type RowPatch = Partial<
	Pick<
		ImportCsvBatchRow,
		'data' | 'checksum' | 'status' | 'primaryKey' | 'error' | 'attempts' | 'updatedAt' | 'processedAt'
	>
>;

export async function updateImportBatchRow(client: DbClient, rowId: string, patch: RowPatch): Promise<void> {
	const values: Record<string, unknown> = {};

	if (patch.data !== undefined) values['data'] = JSON.stringify(patch.data);
	if (patch.checksum !== undefined) values['checksum'] = patch.checksum;
	if (patch.status !== undefined) values['status'] = patch.status;
	if (patch.primaryKey !== undefined)
		values['primary_key'] = patch.primaryKey === null ? null : String(patch.primaryKey);
	if (patch.error !== undefined) values['error'] = patch.error;
	if (patch.attempts !== undefined) values['attempts'] = patch.attempts;
	if (patch.updatedAt !== undefined) values['date_updated'] = patch.updatedAt;
	if (patch.processedAt !== undefined) values['processed_at'] = patch.processedAt;

	await client(IMPORT_BATCH_ROW_TABLE).where({ id: rowId }).update(values);
}

export async function markImportBatchExported(
	client: DbClient,
	batchId: string,
	fileId: string,
	exportedAt: string,
): Promise<void> {
	await updateImportBatch(client, batchId, {
		exportFileId: fileId,
		exportedAt,
		updatedAt: exportedAt,
	});
}
