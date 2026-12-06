import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
	await knex.schema.createTable('directus_import_batches', (table) => {
		table.uuid('id').primary();
		table.string('collection').notNullable();
		table.string('mode').notNullable().defaultTo('add');
		table.string('status').notNullable();
		table.string('source_hash').notNullable();
		table.integer('total_rows').notNullable().defaultTo(0);
		table.integer('succeeded_count').notNullable().defaultTo(0);
		table.integer('reused_count').notNullable().defaultTo(0);
		table.integer('failed_count').notNullable().defaultTo(0);
		table.integer('collection_total').nullable();
		table.uuid('export_file_id').nullable();
		table.string('exported_at', 32).nullable();
		table.text('error').nullable();
		table.string('date_created', 32).notNullable();
		table.string('date_updated', 32).notNullable();
		table.string('completed_at', 32).nullable();

		table.index(['collection'], 'idx_import_batches_collection');
		table.index(['status'], 'idx_import_batches_status');
		table.index(['date_created'], 'idx_import_batches_date_created');
	});

	await knex.schema.createTable('directus_import_batch_rows', (table) => {
		table.uuid('id').primary();
		table.uuid('batch_id').notNullable().references('id').inTable('directus_import_batches').onDelete('CASCADE');
		table.integer('row_number').notNullable();
		table.string('checksum', 64).notNullable();
		table.text('data').notNullable();
		table.string('status').notNullable();
		table.string('primary_key').nullable();
		table.text('error').nullable();
		table.integer('attempts').notNullable().defaultTo(0);
		table.string('date_created', 32).notNullable();
		table.string('date_updated', 32).notNullable();
		table.string('processed_at', 32).nullable();

		table.unique(['batch_id', 'row_number'], {
			indexName: 'idx_import_batch_rows_batch_row',
		});

		table.index(['batch_id'], 'idx_import_batch_rows_batch_id');
		table.index(['status'], 'idx_import_batch_rows_status');
	});
}

export async function down(knex: Knex): Promise<void> {
	await knex.schema.dropTableIfExists('directus_import_batch_rows');
	await knex.schema.dropTableIfExists('directus_import_batches');
}
