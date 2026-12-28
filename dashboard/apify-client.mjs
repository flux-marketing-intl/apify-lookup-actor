/** Server-side Apify client. Never import this module into browser JavaScript. */
const BASE = 'https://api.apify.com/v2';
export const ACTOR_ID = '9BbmI05zFhTwy30PD';
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT']);

export class LookupApiError extends Error {
    constructor(code, message, details = {}) {
        super(message);
        this.name = 'LookupApiError';
        this.code = code;
        this.status = details.status;
        this.runId = details.runId;
    }
}

function idSegment(value, label) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_~-]{1,128}$/.test(value)) {
        throw new LookupApiError('INVALID_ID', `Invalid ${label}.`);
    }
    return value;
}

function runEnvelope(body) {
    const run = body?.data;
    if (!run || typeof run.status !== 'string') {
        throw new LookupApiError('INVALID_RESPONSE', 'Unexpected Apify run response.');
    }
    idSegment(run.id, 'run ID');
    return run;
}

function isLookupRow(row) {
    return row && row.schemaVersion === 1 && typeof row.requestId === 'string'
        && ['FOUND', 'NOT_FOUND', 'INVALID_QUERY'].includes(row.status)
        && ['recordId', 'name', 'email', 'phone'].includes(row.lookupType)
        && ['demo', 'inline', 'dataset'].includes(row.source)
        && typeof row.synthetic === 'boolean'
        && Number.isInteger(row.matchCount) && row.matchCount >= 0
        && Number.isInteger(row.returnedCount) && Array.isArray(row.records)
        && row.returnedCount === row.records.length && row.matchCount >= row.returnedCount
        && typeof row.truncated === 'boolean'
        && row.records.every((r) => r && typeof r.recordId === 'string');
}

export function createApifyLookupClient({
    token = process.env.APIFY_TOKEN,
    actorId = ACTOR_ID,
    fetchImpl = globalThis.fetch,
    requestTimeoutMs = 20000,
} = {}) {
    if (!token || typeof token !== 'string') {
        throw new LookupApiError('TOKEN_REQUIRED', 'Set APIFY_TOKEN on the server.');
    }
    const actor = idSegment(actorId, 'Actor ID');

    async function request(path, { method = 'GET', body, signal } = {}) {
        const timeout = AbortSignal.timeout(requestTimeoutMs);
        const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
        let response;
        try {
            response = await fetchImpl(BASE + path, {
                method,
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: 'application/json',
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: combined,
                redirect: 'error',
            });
        } catch {
            throw new LookupApiError('REQUEST_FAILED', 'Could not reach Apify. The request may have reached Apify; do not automatically retry run creation.');
        }
        if (!response.ok) {
            throw new LookupApiError('APIFY_HTTP_ERROR', `Apify returned HTTP ${response.status}.`, { status: response.status });
        }
        try { return await response.json(); }
        catch { throw new LookupApiError('INVALID_RESPONSE', 'Apify did not return valid JSON.'); }
    }

    async function start(input, { signal } = {}) {
        if (!input || !Array.isArray(input.lookupRequests) || input.lookupRequests.length < 1 || input.lookupRequests.length > 1000) {
            throw new LookupApiError('INVALID_INPUT', 'Provide 1–1,000 lookup requests.');
        }
        if (input.source && input.source !== 'demo' && input.confirmAuthorized !== true) {
            throw new LookupApiError('AUTHORIZATION_REQUIRED', 'Confirm that you are authorized to process the supplied records.');
        }
        return runEnvelope(await request(`/actors/${actor}/runs`, { method: 'POST', body: input, signal }));
    }

    async function getRun(runId, { signal } = {}) {
        const id = idSegment(runId, 'run ID');
        const run = runEnvelope(await request(`/actor-runs/${id}`, { signal }));
        if (run.id !== id) throw new LookupApiError('INVALID_RESPONSE', 'Apify returned the wrong run.');
        return run;
    }

    async function getOutputs(run, { signal } = {}) {
        if (run.status !== 'SUCCEEDED') {
            throw new LookupApiError('RUN_NOT_SUCCEEDED', 'Results are available after a successful run.', { runId: run.id });
        }
        const datasetId = idSegment(run.defaultDatasetId, 'dataset ID');
        const storeId = idSegment(run.defaultKeyValueStoreId, 'key-value store ID');
        const results = [];
        const pageSize = 250;
        for (let offset = 0; offset < 1000; offset += pageSize) {
            const page = await request(`/datasets/${datasetId}/items?format=json&clean=true&limit=${pageSize}&offset=${offset}`, { signal });
            if (!Array.isArray(page) || page.length > pageSize || !page.every(isLookupRow)) {
                throw new LookupApiError('INVALID_RESPONSE', 'Dataset does not match the lookup output contract.', { runId: run.id });
            }
            results.push(...page);
            if (page.length < pageSize) break;
        }
        const summary = await request(`/key-value-stores/${storeId}/records/SUMMARY`, { signal });
        if (!summary || summary.schemaVersion !== 1 || summary.status !== 'SUCCEEDED'
            || summary.processed !== results.length || summary.requested !== results.length
            || new Set(results.map((row) => row.requestId)).size !== results.length) {
            throw new LookupApiError('INCOMPLETE_OUTPUT', 'Run summary and result rows do not agree.', { runId: run.id });
        }
        return { results, summary };
    }

    return { start, getRun, getOutputs, isTerminal: (status) => TERMINAL.has(status) };
}
