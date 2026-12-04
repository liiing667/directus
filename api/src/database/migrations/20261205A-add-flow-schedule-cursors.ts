import type { Knex } from 'knex';

const TABLE_NAME = 'directus_flow_schedule_cursors';

export async function up(knex: Knex): Promise<void> {
	if (await knex.schema.hasTable(TABLE_NAME)) return;

	await knex.schema.createTable(TABLE_NAME, (table) => {
		table.uuid('flow_id').primary().references('id').inTable('directus_flows').onDelete('CASCADE');
		table.string('schedule_version', 64).notNullable();
		table.string('cron', 255).notNullable();
		table.string('timezone', 64).nullable();
		table.string('cursor_slot', 128).notNullable();
		table.timestamp('cursor_at').notNullable();
		table.timestamp('next_run_at').nullable();
		table.integer('run_count').notNullable().defaultTo(0);
		table.timestamp('last_run_at').nullable();
		table.timestamp('date_updated').notNullable().defaultTo(knex.fn.now());
	});
}

export async function down(knex: Knex): Promise<void> {
	await knex.schema.dropTableIfExists(TABLE_NAME);
}
