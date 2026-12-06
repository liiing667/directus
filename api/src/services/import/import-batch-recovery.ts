import { createHash, randomUUID } from 'node:crypto';

export const IMPORT_BATCH_STATUS = {
	PENDING: 'pending',
	RUNNING: 'running',
	FAILED: 'failed',
	COMPLETED: 'completed',
} as const;

export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUS)[keyof typeof IMPORT_BATCH_STATUS];

export const IMPORT_BATCH_ROW_STATUS = {
	PENDING: 'pending',
	SUCCEEDED: 'succeeded',
	FAILED: 'failed',
} as const;

export type ImportBatchRowStatus = (typeof IMPORT_BATCH_ROW_STATUS)[keyof typeof IMPORT_BATCH_ROW_STATUS];

export type ImportBatchMode = 'add' | 'merge';

export type ImportBatchPrimaryKey = string | number;

export interface ImportBatchRowInput {
	/** 1-based source row number. Defaults to the input position. */
	rowNumber?: number;
	data: Record<string, unknown>;
}

export interface ImportBatchStartInput {
	rows: ImportBatchRowInput[];
	mode?: ImportBatchMode;
	/** Stable identifier for the source document (for example a content hash). */
	sourceHash?: string;
}

export interface ImportBatchRetryInput {
	rows?: ImportBatchRowInput[];
	mode?: ImportBatchMode;
	sourceHash?: string;
}

export interface ImportBatchLedgerRow {
	id: string;
	batch_id: string;
	row_number: number;
	checksum: string;
	data: string;
	status: ImportBatchRowStatus;
	primary_key: string | null;
	error: string | null;
	attempts: number;
	date_created: string;
	date_updated: string;
	processed_at: string | null;
}

export interface ImportBatchSnapshotRow {
	rowNumber: number;
	data: Record<string, unknown>;
	primaryKey: ImportBatchPrimaryKey | null;
}

export interface ImportBatchRowReport {
	rowNumber: number;
	checksum: string;
	status: ImportBatchRowStatus;
	primaryKey: ImportBatchPrimaryKey | null;
	error: string | null;
	attempts: number;
	processedAt: string | null;
}

export interface ImportBatchReport {
	id: string;
	collection: string;
	mode: ImportBatchMode;
	status: ImportBatchStatus;
	sourceHash: string;
	totalRows: number;
	succeededCount: number;
	reusedCount: number;
	failedCount: number;
	pendingCount: number;
	collectionTotal: number;
	exportFileId: string | null;
	exportedAt: string | null;
	error: string | null;
	completedAt: string | null;
	createdAt: string;
	updatedAt: string;
	rows: ImportBatchRowReport[];
}

export interface ImportBatchSnapshotResult {
	fileId?: string;
	id?: string;
	rowCount?: number;
	format?: string;
	bytes?: number;
}

export type ImportBatchWriteRowResult = { primaryKey?: ImportBatchPrimaryKey } | ImportBatchPrimaryKey | void;

export type ImportBatchWriteRow = (
	trx: any,
	row: ImportBatchLedgerRow,
	data: Record<string, unknown>,
	context: {
		batch: ImportBatchLedgerBatch;
		mode: ImportBatchMode;
		reused: boolean;
		primaryKey: ImportBatchPrimaryKey | null;
	},
) => Promise<ImportBatchWriteRowResult> | ImportBatchWriteRowResult;

export type ImportBatchPublishSnapshot = (
	report: ImportBatchReport,
	committedRows: ImportBatchSnapshotRow[],
) => Promise<ImportBatchSnapshotResult> | ImportBatchSnapshotResult;

export interface ImportBatchLedgerBatch {
	id: string;
	collection: string;
	mode: ImportBatchMode;
	status: ImportBatchStatus;
	source_hash: string;
	total_rows: number;
	succeeded_count: number;
	reused_count: number;
	failed_count: number;
	collection_total: number | null;
	export_file_id: string | null;
	exported_at: string | null;
	error: string | null;
	date_created: string;
	date_updated: string;
	completed_at: string | null;
}

export interface ImportBatchRecoveryEngineOptions {
	knex: any;
	collection: string;
	mode?: ImportBatchMode;
	writeRow: ImportBatchWriteRow;
	/** Publishes an export snapshot built from the rows that were actually committed to the collection. */
	publishSnapshot?: ImportBatchPublishSnapshot;
	/** Stop at the first failed row and leave the remaining rows pending for a later retry. */
	stopOnError?: boolean;
	/** Injectable clock, primarily for tests. */
	now?: () => string;
}

const BATCHES_TABLE = 'directus_import_batches';
const ROWS_TABLE = 'directus_import_batch_rows';

/**
 * Import rows one transaction at a time while keeping one durable ledger per batch.
 *
 * A failed row never discards the rows that were already committed, and a retry reconciles the
 * corrected source against that ledger by checksum. Rows that already succeeded are reused instead
 * of inserted again, so retrying the same document cannot create duplicates. Export snapshots are
 * always materialised from the ledger's committed rows, which keeps the report, the collection
 * count and the snapshot count consistent even after a partial failure.
 */
export class ImportBatchRecoveryEngine {
	knex: any;
	collection: string;
	mode: ImportBatchMode;
	writeRow: ImportBatchWriteRow;
	onPublishSnapshot: ImportBatchPublishSnapshot | undefined;
	stopOnError: boolean;
	now: () => string;

	constructor(options: ImportBatchRecoveryEngineOptions) {
		if (!options?.writeRow) throw new Error('ImportBatchRecoveryEngine requires a writeRow callback');

		this.knex = options.knex;
		this.collection = options.collection;
		this.mode = options.mode ?? 'add';
		this.writeRow = options.writeRow;
		this.onPublishSnapshot = options.publishSnapshot;
		this.stopOnError = options.stopOnError ?? true;
		this.now = options.now ?? (() => new Date().toISOString());
	}

	async start(input: ImportBatchStartInput): Promise<ImportBatchReport> {
		if (!Array.isArray(input?.rows)) throw new Error('ImportBatchRecoveryEngine.start requires rows');

		const rows = normalizeRows(input.rows);
		const id = randomUUID();
		const now = this.now();
		const mode = input.mode ?? this.mode;
		const sourceHash = input.sourceHash ?? checksumRows(rows);

		const batch: ImportBatchLedgerBatch = {
			id,
			collection: this.collection,
			mode,
			status: IMPORT_BATCH_STATUS.RUNNING,
			source_hash: sourceHash,
			total_rows: rows.length,
			succeeded_count: 0,
			reused_count: 0,
			failed_count: 0,
			collection_total: null,
			export_file_id: null,
			exported_at: null,
			error: null,
			date_created: now,
			date_updated: now,
			completed_at: null,
		};

		await this.knex.table(BATCHES_TABLE).insert(batch);

		if (rows.length > 0) {
			const ledgerRows = rows.map((row) => ({
				id: randomUUID(),
				batch_id: id,
				row_number: row.rowNumber,
				checksum: checksum(row.data),
				data: JSON.stringify(row.data),
				status: IMPORT_BATCH_ROW_STATUS.PENDING,
				primary_key: null,
				error: null,
				attempts: 0,
				date_created: now,
				date_updated: now,
				processed_at: null,
			}));

			await this.knex.table(ROWS_TABLE).insert(ledgerRows);
		}

		return this.run(id);
	}

	/**
	 * Resume a batch. Rows that already succeeded are skipped; failed and pending rows are retried
	 * from the data stored in the ledger. When a retry is given a corrected source, the ledger is
	 * first reconciled by row number and checksum.
	 */
	async retry(batchId: string, input: ImportBatchRetryInput = {}): Promise<ImportBatchReport> {
		const batch = await this.fetchBatch(batchId);
		const ledgerRows = await this.fetchRows(batchId);

		if (batch.status === IMPORT_BATCH_STATUS.COMPLETED) {
			return this.buildReport(batch, ledgerRows);
		}

		if (input.mode) {
			batch.mode = input.mode;
			this.mode = input.mode;
		}

		// Every row that already succeeded is reused, whether or not it appears in the corrected source.
		let reusedCount = ledgerRows.filter((row) => row.status === IMPORT_BATCH_ROW_STATUS.SUCCEEDED).length;

		if (input.rows) {
			const hasExplicitRowNumbers = input.rows.some((row) => row.rowNumber !== undefined);
			let providedRows = normalizeRows(input.rows);

			// A retry may contain only the failed/pending rows. If the caller didn't provide row
			// numbers and the source is shorter than the ledger, align it with the retryable rows.
			if (!hasExplicitRowNumbers && providedRows.length !== ledgerRows.length) {
				const retryableRows = ledgerRows.filter((row) => row.status !== IMPORT_BATCH_ROW_STATUS.SUCCEEDED);

				if (providedRows.length <= retryableRows.length) {
					providedRows = providedRows.map((row, index) => ({
						...row,
						rowNumber: retryableRows[index]!.row_number,
					}));
				}
			}

			const providedByNumber = new Map(providedRows.map((row) => [row.rowNumber, row]));
			const existingNumbers = new Set(ledgerRows.map((row) => row.row_number));
			const now = this.now();

			for (const ledgerRow of ledgerRows) {
				const provided = providedByNumber.get(ledgerRow.row_number);

				if (!provided) continue;

				const nextChecksum = checksum(provided.data);

				if (ledgerRow.status === IMPORT_BATCH_ROW_STATUS.SUCCEEDED) {
					if (ledgerRow.checksum === nextChecksum) {
						continue;
					}

					throw new Error(
						`Cannot change row ${ledgerRow.row_number} of batch "${batchId}": it was already imported successfully`,
					);
				}

				await this.knex
					.table(ROWS_TABLE)
					.where('id', ledgerRow.id)
					.update({
						checksum: nextChecksum,
						data: JSON.stringify(provided.data),
						status: IMPORT_BATCH_ROW_STATUS.PENDING,
						primary_key: null,
						error: null,
						date_updated: now,
						processed_at: null,
					});
			}

			const newRows: ImportBatchLedgerRow[] = [];

			for (const provided of providedRows) {
				if (existingNumbers.has(provided.rowNumber)) continue;

				newRows.push({
					id: randomUUID(),
					batch_id: batchId,
					row_number: provided.rowNumber,
					checksum: checksum(provided.data),
					data: JSON.stringify(provided.data),
					status: IMPORT_BATCH_ROW_STATUS.PENDING,
					primary_key: null,
					error: null,
					attempts: 0,
					date_created: now,
					date_updated: now,
					processed_at: null,
				});
			}

			if (newRows.length > 0) await this.knex.table(ROWS_TABLE).insert(newRows);

			batch.source_hash = input.sourceHash ?? checksumRows(providedRows);
		}

		batch.reused_count = reusedCount;
		batch.status = IMPORT_BATCH_STATUS.RUNNING;
		batch.error = null;
		batch.completed_at = null;
		batch.date_updated = this.now();

		await this.knex.table(BATCHES_TABLE).where('id', batchId).update({
			mode: batch.mode,
			status: batch.status,
			source_hash: batch.source_hash,
			reused_count: batch.reused_count,
			error: batch.error,
			completed_at: batch.completed_at,
			date_updated: batch.date_updated,
		});

		return this.run(batchId, { reusedCount });
	}

	/** Process only rows that are still pending or failed. A completed batch is a no-op. */
	async run(batchId: string, options: { reusedCount?: number } = {}): Promise<ImportBatchReport> {
		const batch = await this.fetchBatch(batchId);

		if (batch.status === IMPORT_BATCH_STATUS.COMPLETED) {
			return this.buildReport(batch, await this.fetchRows(batchId));
		}

		const startedAt = this.now();

		await this.knex.table(BATCHES_TABLE).where('id', batchId).update({
			status: IMPORT_BATCH_STATUS.RUNNING,
			date_updated: startedAt,
		});

		batch.status = IMPORT_BATCH_STATUS.RUNNING;
		batch.date_updated = startedAt;

		const ledgerRows = await this.fetchRows(batchId);
		const mode = batch.mode ?? this.mode;
		const succeededBeforeRun = ledgerRows.filter((row) => row.status === IMPORT_BATCH_ROW_STATUS.SUCCEEDED).length;
		const reusedCount = Number(options.reusedCount ?? Math.max(Number(batch.reused_count ?? 0), succeededBeforeRun));

		for (const ledgerRow of ledgerRows) {
			if (ledgerRow.status === IMPORT_BATCH_ROW_STATUS.SUCCEEDED) continue;

			const data = parseRowData(ledgerRow.data);
			const attempts = Number(ledgerRow.attempts ?? 0) + 1;

			try {
				const primaryKey = await this.knex.transaction(async (trx: any) => {
					const written = await this.writeRow(trx, ledgerRow, data, {
						batch,
						mode,
						reused: false,
						primaryKey: null,
					});

					const result = extractPrimaryKey(written);
					const processedAt = this.now();

					await trx
						.table(ROWS_TABLE)
						.where('id', ledgerRow.id)
						.update({
							status: IMPORT_BATCH_ROW_STATUS.SUCCEEDED,
							primary_key: result === null ? null : String(result),
							error: null,
							attempts,
							processed_at: processedAt,
							date_updated: processedAt,
						});

					return result;
				});

				ledgerRow.status = IMPORT_BATCH_ROW_STATUS.SUCCEEDED;
				ledgerRow.primary_key = primaryKey === null ? null : String(primaryKey);
				ledgerRow.error = null;
				ledgerRow.attempts = attempts;
				ledgerRow.processed_at = this.now();
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				const failedAt = this.now();

				await this.knex.table(ROWS_TABLE).where('id', ledgerRow.id).update({
					status: IMPORT_BATCH_ROW_STATUS.FAILED,
					primary_key: null,
					error: message,
					attempts,
					processed_at: failedAt,
					date_updated: failedAt,
				});

				ledgerRow.status = IMPORT_BATCH_ROW_STATUS.FAILED;
				ledgerRow.primary_key = null;
				ledgerRow.error = message;
				ledgerRow.attempts = attempts;
				ledgerRow.processed_at = failedAt;

				if (this.stopOnError) break;
			}
		}

		const refreshedRows = await this.fetchRows(batchId);
		const counts = countRows(refreshedRows);
		const collectionTotal = await this.countCollection();
		const completed = counts.failed === 0 && counts.pending === 0;
		const now = this.now();

		const updated: Partial<ImportBatchLedgerBatch> = {
			status: completed ? IMPORT_BATCH_STATUS.COMPLETED : IMPORT_BATCH_STATUS.FAILED,
			total_rows: refreshedRows.length,
			succeeded_count: counts.succeeded,
			reused_count: reusedCount,
			failed_count: counts.failed,
			collection_total: collectionTotal,
			completed_at: completed ? (batch.completed_at ?? now) : null,
			date_updated: now,
		};

		await this.knex.table(BATCHES_TABLE).where('id', batchId).update(updated);

		Object.assign(batch, updated);
		batch.status = updated.status as ImportBatchStatus;
		batch.completed_at = updated.completed_at as string | null;

		let report = this.buildReport(batch, refreshedRows);

		if (completed && this.onPublishSnapshot) {
			try {
				report = await this.publishSnapshot(batchId);
			} catch (error) {
				// The rows and the ledger are already committed. Keep the batch completed and surface
				// the snapshot failure in the report so it can be published again without re-importing.
				const message = error instanceof Error ? error.message : String(error);
				const failedAt = this.now();

				await this.knex.table(BATCHES_TABLE).where('id', batchId).update({
					error: message,
					date_updated: failedAt,
				});

				batch.error = message;
				batch.date_updated = failedAt;
				report = this.buildReport(batch, refreshedRows);
			}
		}

		return report;
	}

	/** Read the durable report for a batch without mutating anything. */
	async report(batchId: string): Promise<ImportBatchReport> {
		const batch = await this.fetchBatch(batchId);
		return this.buildReport(batch, await this.fetchRows(batchId));
	}

	/**
	 * Materialise an export snapshot from the rows the ledger says were committed. This is deliberately
	 * independent of the input document: a failed batch exports what is actually in the collection,
	 * never the uncommitted half of the source plan.
	 */
	async publishSnapshot(batchId: string): Promise<ImportBatchReport> {
		if (!this.onPublishSnapshot) throw new Error('No publishSnapshot callback was configured');

		const batch = await this.fetchBatch(batchId);
		const ledgerRows = await this.fetchRows(batchId);
		const committedRows = ledgerRows
			.filter((row) => row.status === IMPORT_BATCH_ROW_STATUS.SUCCEEDED)
			.map((row) => ({
				rowNumber: row.row_number,
				data: parseRowData(row.data),
				primaryKey: toPrimaryKey(row.primary_key),
			}));

		const report = this.buildReport(batch, ledgerRows);
		const result = await this.onPublishSnapshot(report, committedRows);
		const fileId = result?.fileId ?? result?.id;

		if (!fileId) throw new Error('publishSnapshot callback must return a fileId');

		const exportedAt = this.now();
		const collectionTotal = await this.countCollection();

		await this.knex.table(BATCHES_TABLE).where('id', batchId).update({
			export_file_id: fileId,
			exported_at: exportedAt,
			collection_total: collectionTotal,
			error: null,
			date_updated: exportedAt,
		});

		batch.export_file_id = fileId;
		batch.exported_at = exportedAt;
		batch.collection_total = collectionTotal;
		batch.error = null;
		batch.date_updated = exportedAt;

		return this.buildReport(batch, ledgerRows);
	}

	private async fetchBatch(batchId: string): Promise<ImportBatchLedgerBatch> {
		const batch = await this.knex.table(BATCHES_TABLE).where('id', batchId).first();
		if (!batch) throw new Error(`Import batch "${batchId}" not found`);
		return batch as ImportBatchLedgerBatch;
	}

	private async fetchRows(batchId: string): Promise<ImportBatchLedgerRow[]> {
		const rows = await this.knex.table(ROWS_TABLE).where('batch_id', batchId).orderBy('row_number', 'asc');
		return rows as ImportBatchLedgerRow[];
	}

	private async countCollection(): Promise<number> {
		try {
			const result = await this.knex.table(this.collection).count({ count: '*' });
			const row = Array.isArray(result) ? result[0] : result;
			const value = typeof row === 'number' || typeof row === 'string' ? row : (row as any)?.count;
			return Number(value ?? 0);
		} catch {
			return 0;
		}
	}

	private buildReport(batch: ImportBatchLedgerBatch, ledgerRows: ImportBatchLedgerRow[]): ImportBatchReport {
		const counts = countRows(ledgerRows);

		return {
			id: batch.id,
			collection: batch.collection,
			mode: batch.mode,
			status: batch.status,
			sourceHash: batch.source_hash,
			totalRows: ledgerRows.length,
			succeededCount: counts.succeeded,
			reusedCount: Number(batch.reused_count ?? 0),
			failedCount: counts.failed,
			pendingCount: counts.pending,
			collectionTotal: Number(batch.collection_total ?? 0),
			exportFileId: batch.export_file_id ?? null,
			exportedAt: batch.exported_at ?? null,
			error: batch.error ?? null,
			completedAt: batch.completed_at ?? null,
			createdAt: batch.date_created,
			updatedAt: batch.date_updated,
			rows: ledgerRows.map((row) => ({
				rowNumber: row.row_number,
				checksum: row.checksum,
				status: row.status,
				primaryKey: toPrimaryKey(row.primary_key),
				error: row.error ?? null,
				attempts: Number(row.attempts ?? 0),
				processedAt: row.processed_at ?? null,
			})),
		};
	}
}

function normalizeRows(rows: ImportBatchRowInput[]): Array<ImportBatchRowInput & { rowNumber: number }> {
	const seen = new Set<number>();

	return rows.map((row, index) => {
		const rowNumber = row.rowNumber ?? index + 1;

		if (!Number.isInteger(rowNumber) || rowNumber < 1) {
			throw new Error(`Invalid import row number "${String(rowNumber)}"`);
		}

		if (seen.has(rowNumber)) throw new Error(`Duplicate import row number "${rowNumber}"`);

		seen.add(rowNumber);

		return { ...row, rowNumber };
	});
}

function checksumRows(rows: ImportBatchRowInput[]): string {
	return createHash('sha256')
		.update(stableStringify(rows.map((row) => ({ rowNumber: row.rowNumber, data: row.data }))))
		.digest('hex');
}

function checksum(data: Record<string, unknown>): string {
	return createHash('sha256').update(stableStringify(data)).digest('hex');
}

/** Deterministic JSON so key order in a CSV-derived object never changes a row checksum. */
function stableStringify(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';

	if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;

	const entries = Object.entries(value as Record<string, unknown>)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`);

	return `{${entries.join(',')}}`;
}

function parseRowData(value: string | Record<string, unknown>): Record<string, unknown> {
	if (typeof value === 'string') return JSON.parse(value) as Record<string, unknown>;
	return value;
}

function countRows(rows: ImportBatchLedgerRow[]) {
	let succeeded = 0;
	let failed = 0;
	let pending = 0;

	for (const row of rows) {
		if (row.status === IMPORT_BATCH_ROW_STATUS.SUCCEEDED) succeeded++;
		else if (row.status === IMPORT_BATCH_ROW_STATUS.FAILED) failed++;
		else pending++;
	}

	return { succeeded, failed, pending };
}

function extractPrimaryKey(result: unknown): ImportBatchPrimaryKey | null {
	if (result === undefined || result === null) return null;
	if (typeof result === 'string' || typeof result === 'number') return result;

	const primaryKey = (result as { primaryKey?: ImportBatchPrimaryKey }).primaryKey;
	if (primaryKey === undefined || primaryKey === null) return null;

	return primaryKey;
}

function toPrimaryKey(value: string | null | undefined): ImportBatchPrimaryKey | null {
	if (value === undefined || value === null || value === '') return null;
	return value;
}
