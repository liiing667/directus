import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createMockKnex } from '../test-utils/knex.js';
import { claimFlowScheduleSlot, FLOW_SCHEDULE_CURSORS_TABLE, isUniqueViolationError } from './schedule-cursor.js';

const flow = {
	id: 'flow-1',
	options: { cron: '0 1 * * *', timezone: 'America/New_York' },
};

const fireDate = new Date('2025-11-02T05:00:00Z');
const nextRunAt = new Date('2025-11-03T05:00:00Z');

describe('claimFlowScheduleSlot', () => {
	const { db, tracker } = createMockKnex();

	beforeEach(() => {
		tracker.reset();
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	test('claims a new logical slot with an atomic cursor update', async () => {
		tracker.on.select('directus_flows').response({ status: 'active' });
		tracker.on.update(FLOW_SCHEDULE_CURSORS_TABLE).response(1);

		await expect(claimFlowScheduleSlot(db as any, flow, fireDate, nextRunAt)).resolves.toBe(true);
	});

	test('does not claim the same timezone slot twice', async () => {
		tracker.on.select('directus_flows').response({ status: 'active' });
		tracker.on.update(FLOW_SCHEDULE_CURSORS_TABLE).response(0);
		tracker.on.select(FLOW_SCHEDULE_CURSORS_TABLE).response({
			flow_id: flow.id,
			schedule_version: 'some-version',
			cursor_slot: '2025-11-02T01:00:00',
		});

		await expect(claimFlowScheduleSlot(db as any, flow, fireDate, nextRunAt)).resolves.toBe(false);
	});

	test('creates the cursor row for the first claim', async () => {
		tracker.on.select('directus_flows').response({ status: 'active' });
		tracker.on.update(FLOW_SCHEDULE_CURSORS_TABLE).response(0);
		tracker.on.select(FLOW_SCHEDULE_CURSORS_TABLE).response(undefined);
		tracker.on.insert(FLOW_SCHEDULE_CURSORS_TABLE).response([]);

		await expect(claimFlowScheduleSlot(db as any, flow, fireDate, nextRunAt)).resolves.toBe(true);
	});

	test('skips claims for paused flows', async () => {
		tracker.on.select('directus_flows').response({ status: 'inactive' });

		await expect(claimFlowScheduleSlot(db as any, flow, fireDate, nextRunAt)).resolves.toBe(false);
	});

	test('recognizes database unique violations', () => {
		expect(isUniqueViolationError({ code: '23505' })).toBe(true);
		expect(isUniqueViolationError({ code: 'ER_DUP_ENTRY', errno: 1062 })).toBe(true);
		expect(isUniqueViolationError({ message: 'ORA-00001: unique constraint violated' })).toBe(true);
		expect(isUniqueViolationError(new Error('connection lost'))).toBe(false);
	});
});
