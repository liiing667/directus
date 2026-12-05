import { InvalidPayloadError } from '@directus/errors';
import type { AbstractServiceOptions, Item, PrimaryKey } from '@directus/types';
import { validateAccess } from '../permissions/modules/validate-access/validate-access.js';
import { ItemsService } from './items.js';
import { VersionsService } from './versions.js';

export type PublishConflictAction = 'publish' | 'discard';

export type PublishConflictRecord = Item & {
	id: string;
	collection: string;
	item: string;
	version_id: PrimaryKey | null;
	status: 'open' | 'resolved_published' | 'resolved_discarded' | string;
};

export class PublishConflictsService extends ItemsService<PublishConflictRecord> {
	constructor(options: AbstractServiceOptions) {
		super('directus_publish_conflicts', options);
	}

	async resolve(
		pk: PrimaryKey,
		action: PublishConflictAction,
	): Promise<{ conflict: PublishConflictRecord; publish?: unknown }> {
		const conflict = await this.readOne(pk);

		if (!conflict) {
			throw new InvalidPayloadError({ reason: `Publish conflict "${String(pk)}" does not exist` });
		}

		if (conflict.status !== 'open') {
			return { conflict };
		}

		if (this.accountability) {
			await validateAccess(
				{
					accountability: this.accountability,
					action: 'update',
					collection: conflict.collection,
					primaryKeys: [conflict.item],
				},
				{
					schema: this.schema,
					knex: this.knex,
				},
			);
		}

		if (action === 'discard') {
			await this.updateOne(pk, {
				status: 'resolved_discarded',
				resolved_by: this.accountability?.user ?? null,
				date_resolved: new Date(),
				resolution: 'Conflict discarded without publishing.',
			});

			return { conflict: (await this.readOne(pk)) as PublishConflictRecord };
		}

		if (!conflict.version_id) {
			throw new InvalidPayloadError({ reason: `Publish conflict "${String(pk)}" has no content version to recover` });
		}

		const versionsService = new VersionsService({
			knex: this.knex,
			schema: this.schema,
			accountability: this.accountability,
		});

		const selectedFields =
			typeof conflict.selected_fields === 'string'
				? (JSON.parse(conflict.selected_fields) as string[])
				: Array.isArray(conflict.selected_fields)
					? (conflict.selected_fields as string[])
					: undefined;

		const publishResult = await versionsService.publish(conflict.version_id, {
			mainHash: conflict.current_hash ?? undefined,
			fields: selectedFields,
			force: true,
			conflictId: conflict.id,
		});

		return {
			conflict: (await this.readOne(pk)) as PublishConflictRecord,
			publish: publishResult,
		};
	}
}
