import { createHash } from 'node:crypto';

/**
 * Returns the IANA timezone when it is supported by the current runtime, otherwise `null`.
 */
export function normalizeTimeZone(timeZone: unknown): string | null {
	if (typeof timeZone !== 'string') return null;

	const candidate = timeZone.trim();

	if (candidate === '') return null;

	try {
		new Intl.DateTimeFormat('en-US', { timeZone: candidate });
		return candidate;
	} catch {
		return null;
	}
}

export function getServerTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

type ZonedParts = {
	year: string;
	month: string;
	day: string;
	hour: string;
	minute: string;
	second: string;
};

export function getZonedParts(date: Date, timeZone: string): ZonedParts {
	const formatter = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
	});

	const parts = formatter.formatToParts(date);
	const values = Object.fromEntries(
		parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]),
	) as Record<keyof ZonedParts, string>;

	return {
		year: values.year,
		month: values.month,
		day: values.day,
		hour: values.hour === '24' ? '00' : values.hour,
		minute: values.minute,
		second: values.second,
	};
}

export function hasSecondsField(cron: string): boolean {
	return cron.trim().split(/\s+/).length === 6;
}

/**
 * The logical schedule slot in the configured timezone.
 *
 * During a fall-back DST transition two UTC instants can have the same local wall time. Using the
 * wall-clock slot, rather than the UTC timestamp, makes both cron ticks resolve to one cursor.
 */
export function getScheduleSlotKey(fireDate: Date, cron: string, timeZone?: string | null): string {
	const normalizedTimeZone = normalizeTimeZone(timeZone) ?? getServerTimeZone();
	const parts = getZonedParts(fireDate, normalizedTimeZone);
	const second = hasSecondsField(cron) ? parts.second : '00';

	return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${second}`;
}

/**
 * A stable version for the exact cron/timezone schedule. Editing either value rotates the cursor
 * namespace so an old in-flight schedule cannot claim the new plan's slots.
 */
export function getScheduleVersion(cron: string, timeZone?: string | null): string {
	const normalizedTimeZone = normalizeTimeZone(timeZone) ?? 'server';
	const normalizedCron = cron.trim().replace(/\s+/g, ' ');

	return createHash('sha256').update(`${normalizedTimeZone}\u0000${normalizedCron}`).digest('hex').slice(0, 24);
}
