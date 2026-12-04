import { describe, expect, test } from 'vitest';
import { createBatchSourceHash, createRowChecksum } from './import-batch-store.js';

describe('import batch checksums', () => {
	test('is stable for object key order and nested values', () => {
		const first = createRowChecksum({ name: 'Ada', meta: { role: 'admin', id: 1 } });
		const second = createRowChecksum({ meta: { id: 1, role: 'admin' }, name: 'Ada' });

		expect(first).toBe(second);
		expect(first).toMatch(/^[a-f0-9]{64}$/);
	});

	test('changes when row data changes', () => {
		const before = createRowChecksum({ email: 'bad@example.com' });
		const after = createRowChecksum({ email: 'fixed@example.com' });

		expect(before).not.toBe(after);
	});

	test('builds an order-sensitive batch source hash', () => {
		const first = createRowChecksum({ row: 1 });
		const second = createRowChecksum({ row: 2 });

		expect(createBatchSourceHash([first, second])).not.toBe(createBatchSourceHash([second, first]));
		expect(createBatchSourceHash([first, second])).toBe(createBatchSourceHash([first, second]));
	});
});
