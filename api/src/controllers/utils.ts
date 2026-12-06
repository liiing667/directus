import { useEnv } from '@directus/env';
import { ForbiddenError, InvalidPayloadError, InvalidQueryError } from '@directus/errors';
import { parseJSON } from '@directus/utils';
import { readableStreamToString } from '@directus/utils/node';
import { Router } from 'express';
import { z } from 'zod';
import { resolveLoginRedirect } from '../auth/utils/resolve-login-redirect.js';
import { clearSystemCache } from '../cache.js';
import { getDatabase } from '../database/index.js';
import { useLogger } from '../logger/index.js';
import collectionActive from '../middleware/collection-active.js';
import collectionExists from '../middleware/collection-exists.js';
import readFileUploadBody from '../middleware/read-file-upload-body.js';
import { respond } from '../middleware/respond.js';
import { ExportService } from '../services/export.js';
import { ImportBatchesService } from '../services/import/import-batches.js';
import { ImportService } from '../services/import/import.js';
import { RevisionsService } from '../services/revisions.js';
import { UtilsService } from '../services/utils.js';
import asyncHandler from '../utils/async-handler.js';
import { generateTranslations } from '../utils/generate-translations.js';
import { queryFlag } from '../utils/query-flag.js';
import { readMultipartFile } from '../utils/read-multipart-file.js';
import { sanitizeQuery } from '../utils/sanitize-query.js';

const router = Router();

const env = useEnv();

const randomStringSchema = z.object({
	length: z.coerce.number().int().min(1).max(500).default(32),
});

router.get(
	'/random/string',
	asyncHandler(async (req, res) => {
		const { nanoid } = await import('nanoid');

		const { data: value, error } = randomStringSchema.safeParse(req.query);

		if (error) throw new InvalidQueryError(error);

		return res.json({ data: nanoid(value.length) });
	}),
);

const SortSchema = z
	.object({
		item: z.union([z.string(), z.number()]),
		to: z.union([z.string(), z.number()]),
	})
	.strict();

router.post(
	'/sort/:collection',
	collectionExists,
	collectionActive('update'),
	asyncHandler(async (req, res) => {
		const { error } = SortSchema.safeParse(req.body);
		if (error) throw new InvalidPayloadError(error);

		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.sort(req.collection, req.body);

		return res.status(200).end();
	}),
);

router.post(
	'/revert/:revision',
	asyncHandler(async (req, _res, next) => {
		const service = new RevisionsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.revert(req.params['revision']!);
		next();
	}),
	respond,
);

router.post(
	'/import/:collection',
	collectionExists,
	collectionActive(),
	asyncHandler(async (req, res) => {
		const service = new ImportService({
			accountability: req.accountability,
			schema: req.schema,
		});

		// The upload is read as a stream and capped by readMultipartFile (busboy fileSize limit). Background
		// imports are made safe against responding before the body is read by the service itself, which
		// spools the upload to a temp file before it detaches (see ImportService.import).
		const { mimetype, stream } = await readMultipartFile(req, { maxFileSize: env.IMPORT_MAX_FILE_SIZE });

		await service.import(req.params['collection']!, mimetype, stream, {
			background: queryFlag(req.query['background']),
		});

		return res.status(200).end();
	}),
);

const ImportBatchSchema = z
	.array(
		z.object({
			collection: z.string(),
			items: z.array(z.record(z.string(), z.unknown())),
		}),
	)
	.min(1);

router.post(
	'/import',
	readFileUploadBody({ maxFileSize: env.IMPORT_MAX_FILE_SIZE }),
	asyncHandler(async (req, res, next) => {
		const { data: value, error } = ImportBatchSchema.safeParse(req.body);
		if (error) throw new InvalidPayloadError(error);

		if (req.query['mode'] !== undefined && ['add', 'merge'].includes(String(req.query['mode'])) === false) {
			throw new InvalidQueryError({ reason: `"mode" must be one of ["add", "merge"]` });
		}

		const mode = req.query['mode'] === 'merge' ? 'merge' : 'add';
		const dryRun = queryFlag(req.query['dryRun']);
		const dangerouslyAllowDelete = queryFlag(req.query['dangerouslyAllowDelete']);

		const service = new ImportService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const result = await service.importBatch(value, { mode, dryRun, dangerouslyAllowDelete });

		res.locals['payload'] = { data: result };
		return next();
	}),
	respond,
);

const ImportBatchStartSchema = z.object({
	collection: z.string(),
	items: z.array(z.record(z.string(), z.unknown())).min(1),
	mode: z.enum(['add', 'merge']).optional(),
});

const ImportBatchRetrySchema = z.object({
	items: z.array(z.record(z.string(), z.unknown())).min(1).optional(),
	mode: z.enum(['add', 'merge']).optional(),
});

router.get(
	'/import-batches',
	asyncHandler(async (req, res, next) => {
		const service = new ImportBatchesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const limit = req.query['limit'] !== undefined ? Number(req.query['limit']) : undefined;
		const status = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
		const collection = typeof req.query['collection'] === 'string' ? req.query['collection'] : undefined;

		if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
			throw new InvalidQueryError({ reason: `"limit" must be a positive integer` });
		}

		const data = await service.list({ limit, status, collection });

		res.locals['payload'] = { data };
		return next();
	}),
	respond,
);

router.get(
	'/import-batches/:batch',
	asyncHandler(async (req, res, next) => {
		const service = new ImportBatchesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const data = await service.readOne(req.params['batch']!);

		res.locals['payload'] = { data };
		return next();
	}),
	respond,
);

router.post(
	'/import-batches',
	readFileUploadBody({ maxFileSize: env.IMPORT_MAX_FILE_SIZE }),
	asyncHandler(async (req, res, next) => {
		const { data: value, error } = ImportBatchStartSchema.safeParse(req.body);
		if (error) throw new InvalidPayloadError(error);

		const service = new ImportBatchesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const data = await service.start(value.collection, value.items, { mode: value.mode });

		res.locals['payload'] = { data };
		return next();
	}),
	respond,
);

router.post(
	'/import-batches/csv/:collection',
	collectionExists,
	collectionActive(),
	asyncHandler(async (req, res, next) => {
		const { mimetype, stream } = await readMultipartFile(req, { maxFileSize: env.IMPORT_MAX_FILE_SIZE });

		if (!['text/csv', 'application/vnd.ms-excel'].includes(mimetype)) {
			throw new InvalidPayloadError({ reason: `"${mimetype}" is not a supported CSV media type` });
		}

		const service = new ImportBatchesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const mode = req.query['mode'] === 'merge' ? 'merge' : 'add';
		const data = await service.startCsv(req.params['collection']!, stream, { mode });

		res.locals['payload'] = { data };
		return next();
	}),
	respond,
);

router.post(
	'/import-batches/:batch/retry',
	asyncHandler(async (req, res, next) => {
		let body = req.body;

		if (req.is('multipart/form-data')) {
			const { mimetype, stream } = await readMultipartFile(req, { maxFileSize: env.IMPORT_MAX_FILE_SIZE });

			if (['text/csv', 'application/vnd.ms-excel'].includes(mimetype)) {
				const service = new ImportBatchesService({
					accountability: req.accountability,
					schema: req.schema,
				});

				const mode = req.query['mode'] === 'merge' ? 'merge' : undefined;
				const data = await service.retryCsv(req.params['batch']!, stream, { mode });

				res.locals['payload'] = { data };
				return next();
			}

			if (mimetype !== 'application/json') {
				stream.destroy();
				throw new InvalidPayloadError({ reason: `"${mimetype}" is not a supported retry media type` });
			}

			try {
				body = parseJSON(await readableStreamToString(stream));
			} catch {
				throw new InvalidPayloadError({ reason: `Uploaded file is not valid JSON` });
			}
		} else if (!body || Object.keys(body).length === 0) {
			throw new InvalidPayloadError({ reason: `No data was included in the body` });
		}

		const { data: value, error } = ImportBatchRetrySchema.safeParse(body);
		if (error) throw new InvalidPayloadError(error);

		const service = new ImportBatchesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const data = await service.retry(req.params['batch']!, value.items, { mode: value.mode });

		res.locals['payload'] = { data };
		return next();
	}),
	respond,
);

router.post(
	'/import-batches/:batch/retry/csv',
	asyncHandler(async (req, res, next) => {
		const { mimetype, stream } = await readMultipartFile(req, { maxFileSize: env.IMPORT_MAX_FILE_SIZE });

		if (!['text/csv', 'application/vnd.ms-excel'].includes(mimetype)) {
			throw new InvalidPayloadError({ reason: `"${mimetype}" is not a supported CSV media type` });
		}

		const service = new ImportBatchesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const mode = req.query['mode'] === 'merge' ? 'merge' : undefined;
		const data = await service.retryCsv(req.params['batch']!, stream, { mode });

		res.locals['payload'] = { data };
		return next();
	}),
	respond,
);

router.post(
	'/import-batches/:batch/run',
	asyncHandler(async (req, res, next) => {
		const service = new ImportBatchesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const data = await service.run(req.params['batch']!);

		res.locals['payload'] = { data };
		return next();
	}),
	respond,
);

router.post(
	'/import-batches/:batch/export',
	asyncHandler(async (req, res, next) => {
		const format = typeof req.body?.format === 'string' ? req.body.format : 'csv';

		if (!['csv', 'csv_utf8', 'json', 'xml', 'yaml'].includes(format)) {
			throw new InvalidQueryError({ reason: `"format" must be one of ["csv", "csv_utf8", "json", "xml", "yaml"]` });
		}

		const service = new ImportBatchesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const data = await service.publishSnapshot(req.params['batch']!, { format });

		res.locals['payload'] = { data };
		return next();
	}),
	respond,
);

router.post(
	'/export/:collection',
	collectionExists,
	collectionActive('read'),
	asyncHandler(async (req, _res, next) => {
		if (!req.body.query) {
			throw new InvalidPayloadError({ reason: `"query" is required` });
		}

		if (!req.body.format) {
			throw new InvalidPayloadError({ reason: `"format" is required` });
		}

		const service = new ExportService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const sanitizedQuery = await sanitizeQuery(req.body.query, req.schema, req.accountability ?? null);

		// We're not awaiting this, as it's supposed to run async in the background
		service.exportToFile(req.params['collection']!, sanitizedQuery, req.body.format, {
			file: req.body.file,
		});

		return next();
	}),
	respond,
);

router.post(
	'/translations/generate',
	asyncHandler(async (req, res, next) => {
		if (!req.accountability?.admin) throw new ForbiddenError();

		const result = await generateTranslations(req.body, {
			knex: getDatabase(),
			schema: req.schema,
			accountability: req.accountability,
		});

		try {
			await clearSystemCache({ forced: true });
		} catch (error) {
			useLogger().error(error, 'Failed to clear system cache after translation changes');
		}

		res.locals['payload'] = { data: result };
		return next();
	}),
	respond,
);

router.post(
	'/cache/clear',
	asyncHandler(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const clearSystemCache = 'system' in req.query && (req.query['system'] === '' || Boolean(req.query['system']));

		await service.clearCache({ system: clearSystemCache });

		res.status(200).end();
	}),
);

router.post(
	'/resolve-redirect',
	asyncHandler(async (req, res) => {
		if (!req.body?.redirect) {
			throw new InvalidPayloadError({ reason: `"redirect" is required` });
		}

		if (req.body?.provider && typeof req.body.provider !== 'string') {
			throw new InvalidPayloadError({ reason: `"provider" must be a string` });
		}

		try {
			const resolved = resolveLoginRedirect(req.body.redirect, {
				provider: req.body.provider,
			});

			return res.json({ data: resolved });
		} catch {
			throw new InvalidPayloadError({ reason: `Invalid "redirect" provided` });
		}
	}),
);

export default router;
