import { InvalidPayloadError } from '@directus/errors';
import express from 'express';
import { respond } from '../middleware/respond.js';
import useCollection from '../middleware/use-collection.js';
import { PublishConflictsService } from '../services/publish-conflicts.js';
import asyncHandler from '../utils/async-handler.js';

const router = express.Router();

router.use(useCollection('directus_publish_conflicts'));

router.get(
	'/',
	asyncHandler(async (req, res, next) => {
		const service = new PublishConflictsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const records = await service.readByQuery(req.sanitizedQuery);
		res.locals['payload'] = { data: records || null };
		return next();
	}),
	respond,
);

router.post(
	'/:pk/resolve',
	asyncHandler(async (req, res, next) => {
		const action = req.body?.['action'];

		if (action !== 'publish' && action !== 'discard') {
			throw new InvalidPayloadError({ reason: `"action" must be "publish" or "discard"` });
		}

		const service = new PublishConflictsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const result = await service.resolve(req.params['pk']!, action);
		res.locals['payload'] = { data: result };
		return next();
	}),
	respond,
);

export default router;
