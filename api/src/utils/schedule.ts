import { CronJob, validateCronExpression } from 'cron';
import { SynchronizedClock } from '../synchronization.js';
import { getServerTimeZone, normalizeTimeZone } from './schedule-time.js';

export { getServerTimeZone, normalizeTimeZone };

export interface ScheduledJob {
	stop(): Promise<void>;
}

export interface ScheduleCallbackContext {
	nextRunAt: Date | null;
}

export interface ScheduleJobOptions {
	timeZone?: string | null;
}

export function validateCron(rule: string): boolean {
	return validateCronExpression(rule).valid;
}

export function scheduleSynchronizedJob(
	id: string,
	rule: string,
	cb: (fireDate: Date, context: ScheduleCallbackContext) => void | Promise<void>,
	options: ScheduleJobOptions = {},
): ScheduledJob {
	const timeZone = normalizeTimeZone(options.timeZone);
	const clockKey = timeZone ? `${id}:${rule}:${timeZone}` : `${id}:${rule}`;
	const clock = new SynchronizedClock(clockKey);

	const job = CronJob.from({
		cronTime: rule,
		timeZone: timeZone ?? undefined,
		onTick: async (fireDate: Date) => {
			// Get next execution time for synchronization
			const nextDate = job.nextDate();
			const nextTimestamp = nextDate.toMillis();
			const nextRunAt = new Date(nextTimestamp);

			const wasSet = await clock.set(nextTimestamp);

			if (wasSet) {
				await cb(fireDate, { nextRunAt });
			}
		},
		start: true,
	});

	const stop = async () => {
		job.stop();

		await clock.reset();
	};

	return { stop };
}

export function getNextScheduleRun(rule: string, timeZone?: string | null): Date | null {
	if (!validateCron(rule)) return null;

	const normalizedTimeZone = normalizeTimeZone(timeZone);
	const job = CronJob.from({
		cronTime: rule,
		timeZone: normalizedTimeZone ?? undefined,
		start: false,
	});

	try {
		const nextDate = job.nextDate();
		return nextDate.toJSDate();
	} finally {
		job.stop();
	}
}
