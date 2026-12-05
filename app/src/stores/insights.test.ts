import type { Panel } from '@directus/extensions';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ref } from 'vue';
import { useInsightsStore } from './insights';
import { fetchAll } from '@/utils/fetch-all';
import { unexpectedError } from '@/utils/unexpected-error';

const { apiPost, apiPatch, apiDelete, panelTypes } = vi.hoisted(() => ({
	apiPost: vi.fn(),
	apiPatch: vi.fn(),
	apiDelete: vi.fn(),
	panelTypes: { value: [] as Record<string, any>[] },
}));

vi.mock('@/api', () => {
	return {
		default: {
			post: apiPost,
			patch: apiPatch,
			delete: apiDelete,
		},
	};
});

vi.mock('@/stores/permissions', () => {
	return {
		usePermissionsStore: () => ({
			hasPermission: () => true,
		}),
	};
});

vi.mock('@/extensions', () => {
	return {
		useExtensions: () => ({
			panels: ref(panelTypes.value),
		}),
	};
});

vi.mock('@/utils/fetch-all', () => {
	return {
		fetchAll: vi.fn(),
	};
});

vi.mock('@/utils/unexpected-error', () => {
	return {
		unexpectedError: vi.fn(),
	};
});

beforeEach(() => {
	setActivePinia(
		createTestingPinia({
			createSpy: vi.fn,
			stubActions: false,
		}),
	);
});

afterEach(() => {
	vi.clearAllMocks();
	panelTypes.value = [];
});

describe('saveChanges action', () => {
	test('should persist edits, refresh data, and clear staged changes', async () => {
		const insightsStore = useInsightsStore();

		const createdPanel = {
			id: '_temp-panel',
			width: 4,
			height: 4,
			position_x: 0,
			position_y: 0,
			type: 'table',
			options: {},
		} as Panel;

		const updatedPanel = { id: 'panel-1', name: 'Updated panel' } as Partial<Panel>;
		const deletedPanels = ['panel-2'];

		insightsStore.edits.create = [createdPanel];
		insightsStore.edits.update = [updatedPanel];
		insightsStore.edits.delete = deletedPanels;
		insightsStore.data = { '_temp-panel': { existing: true } };

		apiPost.mockResolvedValue({ data: {} });
		apiPatch.mockResolvedValue({ data: {} });
		apiDelete.mockResolvedValue({ data: {} });

		(fetchAll as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]).mockResolvedValueOnce([]);

		await insightsStore.saveChanges();

		expect(apiPost).toHaveBeenCalledWith('/panels', [expect.objectContaining({ type: 'table' })]);
		// @ts-ignore
		expect(apiPost.mock.calls[0][1][0].id).toBeUndefined();
		expect(apiPatch).toHaveBeenCalledWith('/panels', [updatedPanel]);
		expect(apiDelete).toHaveBeenCalledWith('/panels', { data: deletedPanels });
		expect(fetchAll).toHaveBeenCalledTimes(2);
		expect(insightsStore.data).not.toHaveProperty('_temp-panel');
		expect(insightsStore.edits.create).toEqual([]);
		expect(insightsStore.edits.update).toEqual([]);
		expect(insightsStore.edits.delete).toEqual([]);
		expect(insightsStore.saving).toBe(false);
	});

	test('should report errors and keep edits when persistence fails', async () => {
		const insightsStore = useInsightsStore();
		const error = new Error('fail');

		insightsStore.edits.create = [
			{
				id: '_temp-panel',
				width: 4,
				height: 4,
				position_x: 0,
				position_y: 0,
				type: 'table',
				options: {},
			} as Panel,
		];

		apiPost.mockRejectedValue(error);

		await insightsStore.saveChanges();

		expect(unexpectedError).toHaveBeenCalledWith(error);
		expect(insightsStore.edits.create).toHaveLength(1);
		expect(insightsStore.saving).toBe(false);
		expect(apiPatch).not.toHaveBeenCalled();
		expect(apiDelete).not.toHaveBeenCalled();
	});

	test('should only call POST /panels if only create edits exist', async () => {
		const insightsStore = useInsightsStore();
		const createdPanel = { id: '_temp-panel', type: 'table' } as Panel;
		insightsStore.edits.create = [createdPanel];
		apiPost.mockResolvedValue({ data: {} });
		(fetchAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);

		await insightsStore.saveChanges();

		expect(apiPost).toHaveBeenCalled();
		expect(apiPatch).not.toHaveBeenCalled();
		expect(apiDelete).not.toHaveBeenCalled();
	});

	test('should only call PATCH /panels if only update edits exist', async () => {
		const insightsStore = useInsightsStore();
		const updatedPanel = { id: 'panel-1', name: 'Updated panel' } as Partial<Panel>;
		insightsStore.edits.update = [updatedPanel];
		apiPatch.mockResolvedValue({ data: {} });
		(fetchAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);

		await insightsStore.saveChanges();

		expect(apiPost).not.toHaveBeenCalled();
		expect(apiPatch).toHaveBeenCalled();
		expect(apiDelete).not.toHaveBeenCalled();
	});

	test('should only call DELETE /panels if only delete edits exist', async () => {
		const insightsStore = useInsightsStore();
		insightsStore.edits.delete = ['panel-2'];
		apiDelete.mockResolvedValue({ data: {} });
		(fetchAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);

		await insightsStore.saveChanges();

		expect(apiPost).not.toHaveBeenCalled();
		expect(apiPatch).not.toHaveBeenCalled();
		expect(apiDelete).toHaveBeenCalled();
	});

	test('should not call any API if no edits exist', async () => {
		const insightsStore = useInsightsStore();
		(fetchAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);

		await insightsStore.saveChanges();

		expect(apiPost).not.toHaveBeenCalled();
		expect(apiPatch).not.toHaveBeenCalled();
		expect(apiDelete).not.toHaveBeenCalled();
	});
});

describe('refresh action', () => {
	test('should keep multi-query panel results in query order regardless of response key order', async () => {
		panelTypes.value = [
			{
				id: 'multi-query',
				query: () => [
					{ collection: 'first', query: { fields: ['id'] } },
					{ collection: 'second', query: { fields: ['id'] } },
				],
			},
		];

		const insightsStore = useInsightsStore();

		(fetchAll as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce([{ id: 'dashboard-1' }])
			.mockResolvedValueOnce([{ id: 'panel-1', dashboard: 'dashboard-1', type: 'multi-query', options: {} }]);

		await insightsStore.hydrate();

		apiPost.mockImplementation(async (_url: string, { query }: { query: string }) => {
			const keys = [...query.matchAll(/query_(\w+)/g)].map(([, key]) => key);

			// Return the aliases in reverse order; once the store strips the `query_` prefix, all-digit hashes sort first, so key order can't be trusted
			const data = Object.fromEntries(keys.reverse().map((key) => [`query_${key}`, [{ key }]]));

			return { data: { data } };
		});

		await insightsStore.refresh('dashboard-1');

		const sentKeys = [...apiPost.mock.calls[0]![1].query.matchAll(/query_(\w+)/g)].map(([, key]) => key);

		expect(insightsStore.data['panel-1']).toEqual([[{ key: sentKeys[0] }], [{ key: sentKeys[1] }]]);
	});

	test('should bump the shared query version and reload a panel when a filter variable changes', async () => {
		panelTypes.value = [
			{
				id: 'filtered-metric',
				query: (options: Record<string, any>) => ({
					collection: 'articles',
					query: { aggregate: { count: ['*'] }, filter: options.filter ?? {} },
				}),
			},
		];

		const insightsStore = useInsightsStore();

		(fetchAll as ReturnType<typeof vi.fn>).mockResolvedValueOnce([{ id: 'dashboard-1' }]).mockResolvedValueOnce([
			{
				id: 'panel-1',
				dashboard: 'dashboard-1',
				type: 'filtered-metric',
				options: { collection: 'articles', filter: { status: { _eq: '{{ currentStatus }}' } } },
			},
		]);

		await insightsStore.hydrate();

		apiPost.mockImplementation(async (_url: string, { query }: { query: string }) => {
			const keys = [...query.matchAll(/query_(\w+)/g)].map(([, key]) => key);
			const data = Object.fromEntries(keys.map((key) => [`query_${key}`, [{ count: { '*': 1 } }]]));
			return { data: { data } };
		});

		await insightsStore.refresh('dashboard-1');
		const versionAfterRefresh = insightsStore.queryVersion;

		insightsStore.setVariable('currentStatus', 'published');

		// The filter snapshot changed, so the shared version advances and the outgoing query
		// carries the resolved filter rather than the stale mustache placeholder
		expect(insightsStore.queryVersion).toBe(versionAfterRefresh + 1);
		const latestQuery = apiPost.mock.calls.at(-1)![1].query as string;
		expect(latestQuery).toContain('published');
		expect(latestQuery).not.toContain('{{ currentStatus }}');
	});

	test('should discard a stale in-flight response once a newer filter bumps the query version', async () => {
		panelTypes.value = [
			{
				id: 'filtered-metric',
				query: (options: Record<string, any>) => ({
					collection: 'articles',
					query: { aggregate: { count: ['*'] }, filter: options.filter ?? {} },
				}),
			},
		];

		const insightsStore = useInsightsStore();

		(fetchAll as ReturnType<typeof vi.fn>).mockResolvedValueOnce([{ id: 'dashboard-1' }]).mockResolvedValueOnce([
			{
				id: 'panel-1',
				dashboard: 'dashboard-1',
				type: 'filtered-metric',
				options: { collection: 'articles', filter: { status: { _eq: '{{ currentStatus }}' } } },
			},
		]);

		await insightsStore.hydrate();

		const respond =
			(rows: unknown) =>
			async (_url: string, { query }: { query: string }) => {
				const keys = [...query.matchAll(/query_(\w+)/g)].map(([, key]) => key);
				return { data: { data: Object.fromEntries(keys.map((key) => [`query_${key}`, rows])) } };
			};

		apiPost.mockImplementation(respond([{ count: { '*': 10 } }]));
		await insightsStore.refresh('dashboard-1');
		expect(insightsStore.data['panel-1']).toEqual([{ count: { '*': 10 } }]);

		let resolveSlow: (value: unknown) => void = () => {};
		apiPost
			.mockImplementationOnce(() => new Promise((resolve) => (resolveSlow = resolve)))
			.mockImplementation(respond([{ count: { '*': 4 } }]));

		const slowRefresh = insightsStore.refresh('dashboard-1');
		insightsStore.setVariable('currentStatus', 'published');

		await vi.waitFor(() => expect(insightsStore.data['panel-1']).toEqual([{ count: { '*': 4 } }]));

		// The slow request resolved against the older filter snapshot and must not overwrite fresh data
		resolveSlow({ data: { data: { query_stale: [{ count: { '*': 999 } }] } } });
		await slowRefresh;

		expect(insightsStore.data['panel-1']).toEqual([{ count: { '*': 4 } }]);
	});
});

describe('permission snapshot handling', () => {
	test('should purge cached panel data and reload every widget when permissions change', async () => {
		panelTypes.value = [
			{
				id: 'filtered-metric',
				query: (options: Record<string, any>) => ({
					collection: options.collection,
					query: { aggregate: { count: ['*'] } },
				}),
			},
		];

		const insightsStore = useInsightsStore();

		(fetchAll as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce([{ id: 'dashboard-1' }])
			.mockResolvedValueOnce([
				{ id: 'panel-1', dashboard: 'dashboard-1', type: 'filtered-metric', options: { collection: 'articles' } },
			]);

		await insightsStore.hydrate();

		apiPost.mockImplementation(async (_url: string, { query }: { query: string }) => {
			const keys = [...query.matchAll(/query_(\w+)/g)].map(([, key]) => key);
			return { data: { data: Object.fromEntries(keys.map((key) => [`query_${key}`, [{ count: { '*': 10 } }]])) } };
		});

		await insightsStore.refresh('dashboard-1');
		expect(insightsStore.data['panel-1']).toBeDefined();

		const queryVersionBefore = insightsStore.queryVersion;
		const permissionVersionBefore = insightsStore.permissionsVersion;

		// After read access is revoked the re-query returns no rows for the collection
		apiPost.mockImplementation(async (_url: string, { query }: { query: string }) => {
			const keys = [...query.matchAll(/query_(\w+)/g)].map(([, key]) => key);
			return { data: { data: Object.fromEntries(keys.map((key) => [`query_${key}`, []])) } };
		});

		await insightsStore.handlePermissionsChange();

		expect(insightsStore.permissionsVersion).toBe(permissionVersionBefore + 1);
		expect(insightsStore.queryVersion).toBe(queryVersionBefore + 1);
		expect(insightsStore.data['panel-1']).toEqual([]);
	});

	test('should reload panels across every dashboard, not only the currently open one', async () => {
		panelTypes.value = [
			{
				id: 'filtered-metric',
				query: (options: Record<string, any>) => ({
					collection: options.collection,
					query: { aggregate: { count: ['*'] } },
				}),
			},
		];

		const insightsStore = useInsightsStore();

		(fetchAll as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce([{ id: 'dashboard-1' }, { id: 'dashboard-2' }])
			.mockResolvedValueOnce([
				{ id: 'a', dashboard: 'dashboard-1', type: 'filtered-metric', options: { collection: 'articles' } },
				{ id: 'b', dashboard: 'dashboard-2', type: 'filtered-metric', options: { collection: 'articles' } },
			]);

		await insightsStore.hydrate();

		apiPost.mockImplementation(async (_url: string, { query }: { query: string }) => {
			const keys = [...query.matchAll(/query_(\w+)/g)].map(([, key]) => key);
			return { data: { data: Object.fromEntries(keys.map((key) => [`query_${key}`, []])) } };
		});

		await insightsStore.handlePermissionsChange();

		const reloadedAliases = apiPost.mock.calls.flatMap((call) => [...String(call[1].query).matchAll(/query_(\w+)/g)]);

		expect(reloadedAliases.length).toBeGreaterThanOrEqual(2);
	});

	test('should reset data and version bookkeeping together when the cache is cleared', () => {
		const insightsStore = useInsightsStore();

		insightsStore.data = { 'panel-1': [{ id: 1 }] };
		insightsStore.errors = { 'panel-1': new Error('boom') };
		insightsStore.loading = ['panel-1'];

		insightsStore.clearCache();

		expect(insightsStore.data).toEqual({});
		expect(insightsStore.errors).toEqual({});
		expect(insightsStore.loading).toEqual([]);
	});

	test('should reload and bump the version when a staged panel option edit changes the query', async () => {
		panelTypes.value = [
			{
				id: 'filtered-metric',
				query: (options: Record<string, any>) => ({
					collection: options.collection,
					query: { aggregate: { count: ['*'] }, filter: options.filter ?? {} },
				}),
			},
		];

		const insightsStore = useInsightsStore();

		(fetchAll as ReturnType<typeof vi.fn>).mockResolvedValueOnce([{ id: 'dashboard-1' }]).mockResolvedValueOnce([
			{
				id: 'panel-1',
				dashboard: 'dashboard-1',
				type: 'filtered-metric',
				// Saved panel has both a collection and a filter
				options: { collection: 'articles', filter: { status: { _eq: 'draft' } } },
			},
		]);

		await insightsStore.hydrate();

		apiPost.mockImplementation(async (_url: string, { query }: { query: string }) => {
			const keys = [...query.matchAll(/query_(\w+)/g)].map(([, key]) => key);
			return { data: { data: Object.fromEntries(keys.map((key) => [`query_${key}`, []])) } };
		});

		// The panel editor stages the full merged panel (the saved options with the filter replaced),
		// mirroring how panel-configuration.vue submits `assign({}, existing, edits)`
		await insightsStore.refresh('dashboard-1');
		const versionBefore = insightsStore.queryVersion;
		const callsBefore = apiPost.mock.calls.length;

		insightsStore.stagePanelUpdate({
			id: 'panel-1',
			edits: { options: { collection: 'articles', filter: { status: { _eq: 'published' } } } },
		});

		// The effective query changed, so a reload must have been issued and the version bumped
		expect(apiPost.mock.calls.length).toBeGreaterThan(callsBefore);
		expect(insightsStore.queryVersion).toBe(versionBefore + 1);
		const reloadedQuery = apiPost.mock.calls.at(-1)![1].query as string;
		expect(reloadedQuery).toContain('articles');
		expect(reloadedQuery).toContain('published');
	});
});
