import { Actor, log } from 'apify';

import {
    buildIndex, DEMO_RECORDS, InputError, LIMITS, lookup, parseInput, parseRecords, RETURN_FIELDS,
} from './lookup.js';
import type { Contact, LookupResult, Source } from './lookup.js';

type RunStatus = 'RUNNING' | 'SUCCEEDED' | 'ABORTED' | 'FAILED';

interface Summary {
    schemaVersion: number;
    status: RunStatus;
    source: Source | 'unknown';
    requested: number;
    processed: number;
    found: number;
    notFound: number;
    invalid: number;
    errorCode?: string;
}

const summary: Summary = {
    schemaVersion: 1, status: 'RUNNING', source: 'unknown',
    requested: 0, processed: 0, found: 0, notFound: 0, invalid: 0,
};

let aborting = false;
let pendingWrite: Promise<void> | undefined;

async function saveSummary(status: RunStatus) {
    summary.status = status;
    await Actor.setValue('SUMMARY', { ...summary });
}

function countResult(result: LookupResult) {
    summary.processed++;
    if (result.status === 'FOUND') summary.found++;
    else if (result.status === 'NOT_FOUND') summary.notFound++;
    else summary.invalid++;
}

async function loadDataset(datasetId: string): Promise<Contact[]> {
    const dataset = Actor.apifyClient.dataset(datasetId);
    const metadata = await dataset.get();
    if (!metadata) throw new InputError('The authorized dataset does not exist or is inaccessible.');
    if (metadata.itemCount > LIMITS.records) {
        throw new InputError(`The dataset exceeds the ${LIMITS.records}-record limit.`);
    }

    const records: unknown[] = [];
    while (!aborting) {
        const page = await dataset.listItems({
            offset: records.length,
            limit: Math.min(500, LIMITS.records + 1 - records.length),
            fields: ['recordId', ...RETURN_FIELDS],
        });
        if (page.total > LIMITS.records || records.length + page.items.length > LIMITS.records) {
            throw new InputError(`The dataset exceeds the ${LIMITS.records}-record limit.`);
        }
        records.push(...page.items);
        if (records.length >= page.total) break;
        if (!page.items.length) throw new InputError('Dataset pagination returned incomplete results.');
    }
    return parseRecords(records);
}

await Actor.init();

Actor.on('aborting', async () => {
    aborting = true;
    try {
        if (pendingWrite) await pendingWrite;
        await saveSummary('ABORTED');
    } catch {
        log.warning('Could not persist final abort summary.');
    }
    await Actor.exit();
});

try {
    const input = parseInput(await Actor.getInput());
    summary.source = input.source;
    summary.requested = input.requests.length;

    const records = input.source === 'demo' ? DEMO_RECORDS
        : input.source === 'inline' ? input.records
        : await loadDataset(input.sourceDatasetId!);
    const index = buildIndex(records);

    for (const request of input.requests) {
        if (aborting) break;
        const result = lookup(index, request, input);
        pendingWrite = Actor.pushData(result).then(() => countResult(result));
        await pendingWrite;
        pendingWrite = undefined;
    }

    if (!aborting) {
        await saveSummary('SUCCEEDED');
        log.info('Lookup run completed', { ...summary });
        await Actor.exit();
    }
} catch (error: unknown) {
    if (!aborting) {
        const code = error instanceof InputError ? 'INVALID_INPUT_OR_SOURCE' : 'RUN_FAILED';
        summary.errorCode = code;
        log.error(error instanceof InputError ? error.message : 'Lookup run failed. Check source access and Actor permissions.');
        // Keep source records, lookup values, and credentials out of error logs.
        try { await saveSummary('FAILED'); } catch { log.warning('Could not persist failure summary.'); }
        throw new Error(code);
    }
}
