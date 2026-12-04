import { describe, expect, test, vi } from 'vitest';
import { getTriggers } from './triggers';

vi.mock('vue-i18n', () => ({
	useI18n: () => ({ t: (key: string) => key }),
}));

vi.mock('../../../../utils/get-root-path', () => ({
	getPublicURL: () => 'http://localhost:8055/',
}));

describe('webhook trigger options', () => {
	const { triggers } = getTriggers();
	const webhook = triggers.find((t) => t.id === 'webhook')!;
	const getOptions = webhook.options as (opts: Record<string, any>) => Record<string, any>[];

	test('cacheQueryParams field should be visible when cacheEnabled is true (default)', () => {
		const options = getOptions({ method: 'GET', cacheEnabled: true });
		const cacheQueryParams = options.find((o) => o['field'] === 'cacheQueryParams');

		expect(cacheQueryParams).toBeDefined();
		expect(cacheQueryParams!['meta']['hidden']).toBe(false);
	});

	test('cacheQueryParams field should be visible when cacheEnabled is undefined (default)', () => {
		const options = getOptions({ method: 'GET', cacheEnabled: undefined });
		const cacheQueryParams = options.find((o) => o['field'] === 'cacheQueryParams');

		expect(cacheQueryParams).toBeDefined();
		expect(cacheQueryParams!['meta']['hidden']).toBe(false);
	});

	test('cacheQueryParams field should be hidden when cacheEnabled is false', () => {
		const options = getOptions({ method: 'GET', cacheEnabled: false });
		const cacheQueryParams = options.find((o) => o['field'] === 'cacheQueryParams');

		expect(cacheQueryParams).toBeDefined();
		expect(cacheQueryParams!['meta']['hidden']).toBe(true);
	});

	test('cacheQueryParams field should be hidden for non-GET methods', () => {
		const options = getOptions({ method: 'POST', cacheEnabled: true });
		const cacheQueryParams = options.find((o) => o['field'] === 'cacheQueryParams');

		expect(cacheQueryParams).toBeDefined();
		expect(cacheQueryParams!['meta']['hidden']).toBe(true);
	});
});

describe('manual trigger options', () => {
	const { triggers } = getTriggers();
	const manual = triggers.find((t) => t.id === 'manual')!;
	const options = (manual.options as (opts: Record<string, any>) => Record<string, any>[])({});

	test('location field offers a hidden choice', () => {
		const location = options.find((o) => o['field'] === 'location');

		expect(location!['meta']['options']['choices'].map((choice: Record<string, any>) => choice['value'])).toEqual([
			'both',
			'collection',
			'item',
			'hidden',
		]);
	});

	test('requireSelection field is hidden for item only and hidden locations', () => {
		const requireSelection = options.find((o) => o['field'] === 'requireSelection');

		expect(requireSelection!['meta']['conditions']).toEqual([
			{ rule: { location: { _in: ['item', 'hidden'] } }, hidden: true },
		]);
	});
});

describe('schedule trigger timezone', () => {
	const { triggers } = getTriggers();
	const schedule = triggers.find((trigger) => trigger.id === 'schedule')!;
	const fields = schedule.options as Record<string, any>[];

	test('exposes a grouped IANA timezone selector', () => {
		const timezoneField = fields.find((field) => field.field === 'timezone');

		expect(timezoneField?.meta?.interface).toBe('select-dropdown');
		expect(timezoneField?.meta?.options?.allowNone).toBe(true);
		expect(timezoneField?.meta?.options?.choices?.length).toBeGreaterThan(10);
		expect(
			timezoneField?.meta?.options?.choices?.some((group: any) =>
				group.children?.some((choice: any) => choice.value === 'America/New_York'),
			),
		).toBe(true);
	});

	test('shows the configured timezone in the trigger overview', () => {
		const overview = schedule.overview({ cron: '0 1 * * *', timezone: 'America/New_York' }, { flow: {} as any });

		expect(overview).toEqual(
			expect.arrayContaining([
				{ label: 'triggers.schedule.cron', text: '0 1 * * *' },
				{ label: 'triggers.schedule.timezone', text: 'America/New_York' },
			]),
		);
	});

	test('falls back to the server timezone label when no timezone is configured', () => {
		const overview = schedule.overview({ cron: '* * * * *' }, { flow: {} as any });

		expect(overview).toEqual(
			expect.arrayContaining([{ label: 'triggers.schedule.timezone', text: 'triggers.schedule.server_timezone' }]),
		);
	});
});
