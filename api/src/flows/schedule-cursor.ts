import type { Knex } from 'knex';
import { getScheduleSlotKey, getScheduleVersion, normalizeTimeZone } from '../utils/schedule-time.js';

export const FLOW_SCHEDULE_CURSORS_TABLE = 'directus_flow_schedule_cursors';

export interface ScheduleFlowLike {
	id: string;
	options: Record<string, any> | null;
}

export interface FlowScheduleCursorRow {
	flow_id: string;
	schedule_version: string;
	cron: string;
	timezone: string | null;
	cursor_slot: string;
	cursor_at: Date;
	next_run_at: Date | null;
	run_count: number;
	last_run_at: Date | null;
	date_updated: Date;
}

export function isUniqueViolationError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;

	const candidate = error as {
		code?: string;
		errno?: number;
		errorNum?: number;
		message?: string;
	};

	const code = candidate.code ?? '';

	if (
		code === '23505' ||
		code === 'ER_DUP_ENTRY' ||
		code === 'SQLITE_CONSTRAINT_UNIQUE' ||
		code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
	) {
		return true;
	}

	if (code.startsWith('SQLITE_CONSTRAINT') && /UNIQUE|PRIMARYKEY/i.test(code)) {
		return true;
	}

	if (candidate.errno === 19 || candidate.errno === 1062 || candidate.errorNum === 1) {
		return true;
	}

	return /unique constraint|duplicate key|duplicate entry|ORA-00001/i.test(candidate.message ?? '');
}

function claimValues(
	knex: Knex,
	params: {
		version: string;
		cron: string;
		timezone: string | null;
		slotKey: string;
		fireDate: Date;
		nextRunAt: Date | null;
		now: Date;
		incrementCount: boolean;
	},
) {
	return {
		schedule_version: params.version,
		cron: params.cron,
		timezone: params.timezone,
		cursor_slot: params.slotKey,
		cursor_at: params.fireDate,
		next_run_at: params.nextRunAt,
		last_run_at: params.now,
		date_updated: params.now,
		run_count: params.incrementCount ? knex.raw('run_count + 1') : 1,
	};
}

/**
 * Claims one logical timezone-aware schedule slot for a flow.
 *
 * The conditional cursor update is the cross-instance and DST guard. A repeated wall-clock slot
 * (for example both sides of a fall-back transition) or a tick from another node cannot advance
 * the same cursor twice.
 */
export async function claimFlowScheduleSlot(
	knex: Knex,
	flow: ScheduleFlowLike,
	fireDate: Date,
	nextRunAt: Date | null = null,
): Promise<boolean> {
	const cron = String(flow.options?.['cron'] ?? '');
	const timezone = normalizeTimeZone(flow.options?.['timezone']);
	const version = getScheduleVersion(cron, timezone);
	const slotKey = getScheduleSlotKey(fireDate, cron, timezone);
	const now = new Date();

	const flowStatus = await knex('directus_flows')
		.select('status')
		.where({ id: flow.id })
		.first<{ status: string } | undefined>();

	if (flowStatus?.status !== 'active') {
		return false;
	}

	const advanced = await knex(FLOW_SCHEDULE_CURSORS_TABLE)
		.where({ flow_id: flow.id, schedule_version: version })
		.andWhere((query) => {
			query.where('cursor_slot', '<>', slotKey).orWhereNull('cursor_slot');
		})
		.update(
			claimValues(knex, {
				version,
				cron,
				timezone,
				slotKey,
				fireDate,
				nextRunAt,
				now,
				incrementCount: true,
			}),
		);

	if (advanced > 0) {
		return true;
	}

	const existing = await getFlowScheduleCursor(knex, flow.id);

	if (existing?.schedule_version === version && existing.cursor_slot === slotKey) {
		return false;
	}

	try {
		await knex(FLOW_SCHEDULE_CURSORS_TABLE).insert({
			flow_id: flow.id,
			...claimValues(knex, {
				version,
				cron,
				timezone,
				slotKey,
				fireDate,
				nextRunAt,
				now,
				incrementCount: false,
			}),
		});

		return true;
	} catch (error) {
		if (!isUniqueViolationError(error)) throw error;

		const reconciled = await knex(FLOW_SCHEDULE_CURSORS_TABLE)
			.where({ flow_id: flow.id })
			.andWhere((query) => {
				query.where('schedule_version', '<>', version).orWhere((sameVersion) => {
					sameVersion.where('schedule_version', '=', version).andWhere((slotQuery) => {
						slotQuery.where('cursor_slot', '<>', slotKey).orWhereNull('cursor_slot');
					});
				});
			})
			.update(
				claimValues(knex, {
					version,
					cron,
					timezone,
					slotKey,
					fireDate,
					nextRunAt,
					now,
					incrementCount: true,
				}),
			);

		return reconciled > 0;
	}
}

export async function getFlowScheduleCursor(knex: Knex, flowId: string): Promise<FlowScheduleCursorRow | undefined> {
	return knex(FLOW_SCHEDULE_CURSORS_TABLE).where({ flow_id: flowId }).first<FlowScheduleCursorRow>();
}
