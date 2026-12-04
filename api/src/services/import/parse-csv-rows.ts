import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import { parseJSON } from '@directus/utils';
import Papa from 'papaparse';
import { setDeep } from '../../utils/set-deep.js';

export interface ParsedCsvRow {
	rowNumber: number;
	data: Record<string, unknown>;
}

export function createCsvRowObject(obj: Record<string, unknown>): Record<string, unknown> {
	const result: Record<string, unknown> = Object.create(null);

	for (const field in obj) {
		if (obj[field] !== undefined) {
			setDeep(result, field, obj[field]);
		}
	}

	return result;
}

export function createCsvParseStream() {
	return Papa.parse(Papa.NODE_STREAM_INPUT, {
		header: true,
		transformHeader: (header) => header.trim(),
		transform: (value: string) => {
			if (value.length === 0) return undefined;

			try {
				const parsedJson = parseJSON(value);

				if (typeof parsedJson === 'number') {
					return value;
				}

				return parsedJson;
			} catch {
				return value;
			}
		},
	});
}

export async function parseCsvRows(filePath: string, deadline?: number): Promise<ParsedCsvRow[]> {
	const rows: ParsedCsvRow[] = [];
	let rowNumber = 0;
	let timeout: NodeJS.Timeout | undefined;

	try {
		await new Promise<void>((resolve, reject) => {
			const fileStream = createReadStream(filePath);
			const parseStream = createCsvParseStream();
			const output = fileStream.pipe(parseStream) as unknown as Readable;

			output.on('data', (obj: Record<string, unknown>) => {
				rowNumber += 1;
				rows.push({ rowNumber, data: createCsvRowObject(obj) });
			});
			output.on('error', reject);
			fileStream.on('error', reject);
			output.on('end', () => resolve());

			if (deadline !== undefined) {
				const delay = Math.max(0, deadline - Date.now());
				timeout = setTimeout(() => {
					output.destroy();
					fileStream.destroy();
					reject(new Error('Timed out while parsing CSV import batch'));
				}, delay);
			}
		});
	} finally {
		if (timeout) clearTimeout(timeout);
	}

	return rows;
}
