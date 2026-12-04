import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
	await knex.schema.createTable('directus_import_batches', (table) => {
		table.string('id', 128).primary().notNullable();
		table.string('collection', 128).notNullable().index();
		table.string('mode', 16).notNullable().defaultTo('add');
		table.string('status', 20).notNullable().index();
		table.string('source_hash', 128).notNullable();
		table.integer('total_rows').notNullable().defaultTo(0);
		table.integer('succeeded_count').notNullable().defaultTo(0);
		table.integer('reused_count').notNullable().defaultTo(0);
		table.integer('failed_count').notNullable().defaultTo(0);
		table.integer('collection_total').nullable();
		table.uuid('export_file_id').nullable();
		table.timestamp('exported_at').nullable();
		table.text('error').nullable();
		table.timestamp('date_created').notNullable().defaultTo(knex.fn.now()).index();
		table.timestamp('date_updated').notNullable().defaultTo(knex.fn.now());
		table.timestamp('completed_at').nullable();
	});

	await knex.schema.createTable('directus_import_batch_rows', (table) => {
		table.uuid('id').primary().notNullable();
		table
			.string('batch_id', 128)
			.notNullable()
			.references('id')
			.inTable('directus_import_batches')
			.onDelete('CASCADE')
			.index();
		table.integer('row_number').notNullable();
		table.string('checksum', 128).notNullable();
		table.json('data').notNullable();
		table.string('status', 20).notNullable().index();
		table.string('primary_key', 255).nullable();
		table.text('error').nullable();
		table.integer('attempts').notNullable().defaultTo(0);
		table.timestamp('date_created').notNullable().defaultTo(knex.fn.now());
		table.timestamp('date_updated').notNullable().defaultTo(knex.fn.now());
		table.timestamp('processed_at').nullable();
		table.unique(['batch_id', 'row_number']);
	});
}

export async function down(knex: Knex): Promise<void> {
	await knex.schema.dropTable('directus_import_batch_rows');
	await knex.schema.dropTable('directus_import_batches');
}
