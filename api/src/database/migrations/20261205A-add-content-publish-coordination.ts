import type { Knex } from 'knex';
import { getHelpers } from '../helpers/index.js';

export async function up(knex: Knex): Promise<void> {
	const helpers = getHelpers(knex);
	const collectionLength = helpers.schema.getTableNameMaxLength();

	await knex.schema.createTable('directus_publish_cursors', (table) => {
		table.uuid('id').primary().notNullable();
		table.string('collection', collectionLength).notNullable();
		table.string('item', collectionLength).notNullable();
		table.integer('publish_sequence').notNullable().defaultTo(0);
		table.integer('latest_revision_id').nullable();
		table.uuid('latest_version_id').nullable();
		table.timestamp('date_created').defaultTo(knex.fn.now());
		table.timestamp('date_updated').defaultTo(knex.fn.now());
		table.unique(['collection', 'item'], 'directus_publish_cursors_item_unique');
	});

	await knex.schema.createTable('directus_publish_conflicts', (table) => {
		table.uuid('id').primary().notNullable();
		table.string('collection', collectionLength).notNullable();
		table.string('item', collectionLength).notNullable();
		table.uuid('version_id').nullable();
		table.uuid('created_by').references('id').inTable('directus_users').onDelete('SET NULL');
		table.text('requested_hash').nullable();
		table.text('current_hash').nullable();
		table.integer('base_revision_id').nullable();
		table.json('proposed_payload').nullable();
		table.json('selected_fields').nullable();
		table.string('status', 32).notNullable().defaultTo('open');
		table.integer('winner_revision_id').nullable();
		table.uuid('resolved_by').references('id').inTable('directus_users').onDelete('SET NULL');
		table.text('resolution').nullable();
		table.timestamp('date_created').defaultTo(knex.fn.now());
		table.timestamp('date_resolved').nullable();
		table.index(['collection', 'item', 'status'], 'directus_publish_conflicts_item_status_idx');
	});

	await knex.schema.alterTable('directus_revisions', (table) => {
		table.integer('publish_sequence').nullable();
		table.index(['collection', 'item', 'publish_sequence'], 'directus_revisions_publish_sequence_idx');
	});
}

export async function down(knex: Knex): Promise<void> {
	await knex.schema.alterTable('directus_revisions', (table) => {
		table.dropIndex(['collection', 'item', 'publish_sequence'], 'directus_revisions_publish_sequence_idx');
		table.dropColumn('publish_sequence');
	});

	await knex.schema.dropTableIfExists('directus_publish_conflicts');
	await knex.schema.dropTableIfExists('directus_publish_cursors');
}
