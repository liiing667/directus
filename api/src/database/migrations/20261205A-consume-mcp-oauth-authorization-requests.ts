import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
	await knex.schema.alterTable('directus_oauth_codes', (table) => {
		table.string('state_hash', 64).nullable();
		table.string('request_hash', 64).nullable();
	});

	// Backfill existing rows before adding the unique constraint. `code_hash` is already
	// unique, so this keeps every legacy row distinct and avoids NULL semantics differing
	// between supported databases.
	await knex('directus_oauth_codes')
		.whereNull('state_hash')
		.update({
			state_hash: knex.raw('code_hash'),
			request_hash: knex.raw('code_hash'),
		});

	await knex.schema.alterTable('directus_oauth_codes', (table) => {
		table.unique(['client', 'state_hash']);
		table.unique(['request_hash']);
	});
}

export async function down(knex: Knex): Promise<void> {
	await knex.schema.alterTable('directus_oauth_codes', (table) => {
		table.dropUnique(['client', 'state_hash']);
		table.dropUnique(['request_hash']);
		table.dropColumn('request_hash');
		table.dropColumn('state_hash');
	});
}
