import { describe, expect, test } from 'vitest';
import {
	getScheduleSlotKey,
	getScheduleVersion,
	getZonedParts,
	hasSecondsField,
	normalizeTimeZone,
} from './schedule-time.js';

describe('schedule timezone helpers', () => {
	test('accepts supported IANA timezones and rejects invalid values', () => {
		expect(normalizeTimeZone('America/New_York')).toBe('America/New_York');
		expect(normalizeTimeZone(' Asia/Shanghai ')).toBe('Asia/Shanghai');
		expect(normalizeTimeZone('Not/AZone')).toBeNull();
		expect(normalizeTimeZone('')).toBeNull();
		expect(normalizeTimeZone(undefined)).toBeNull();
	});

	test('formats zoned calendar parts', () => {
		expect(getZonedParts(new Date('2025-11-02T05:00:00Z'), 'America/New_York')).toMatchObject({
			year: '2025',
			month: '11',
			day: '02',
			hour: '01',
			minute: '00',
			second: '00',
		});
	});

	test('uses the same wall-clock slot for both fall-back DST instants', () => {
		const cron = '0 1 * * *';
		const firstOccurrence = new Date('2025-11-02T05:00:00Z');
		const secondOccurrence = new Date('2025-11-02T06:00:00Z');

		expect(getScheduleSlotKey(firstOccurrence, cron, 'America/New_York')).toBe('2025-11-02T01:00:00');
		expect(getScheduleSlotKey(secondOccurrence, cron, 'America/New_York')).toBe('2025-11-02T01:00:00');
	});

	test('keeps distinct normal slots separate', () => {
		const cron = '0 1 * * *';

		expect(getScheduleSlotKey(new Date('2025-11-01T05:00:00Z'), cron, 'America/New_York')).toBe('2025-11-01T01:00:00');
		expect(getScheduleSlotKey(new Date('2025-11-03T06:00:00Z'), cron, 'America/New_York')).toBe('2025-11-03T01:00:00');
	});

	test('includes seconds only for six-field cron expressions', () => {
		expect(hasSecondsField('* * * * *')).toBe(false);
		expect(hasSecondsField('* * * * * *')).toBe(true);

		const date = new Date('2025-01-01T00:00:30Z');
		expect(getScheduleSlotKey(date, '* * * * *', 'UTC')).toBe('2025-01-01T00:00:00');
		expect(getScheduleSlotKey(date, '* * * * * *', 'UTC')).toBe('2025-01-01T00:00:30');
	});

	test('rotates the persistent schedule version when cron or timezone changes', () => {
		const base = getScheduleVersion('0 1 * * *', 'America/New_York');

		expect(getScheduleVersion('0 1 * * *', 'America/New_York')).toBe(base);
		expect(getScheduleVersion('0 2 * * *', 'America/New_York')).not.toBe(base);
		expect(getScheduleVersion('0 1 * * *', 'Europe/London')).not.toBe(base);
		expect(getScheduleVersion('0 1 * * *', null)).not.toBe(base);
		expect(getScheduleVersion(' 0  1 * * * ', 'America/New_York')).toBe(base);
	});
});
