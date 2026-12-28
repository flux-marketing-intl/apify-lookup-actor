import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApifyLookupClient } from '../dashboard/apify-client.mjs';
import { createDashboardServer } from '../dashboard/server.mjs';

const row = (i: number) => ({
    schemaVersion: 1, requestId: 'q-' + i, source: 'demo', synthetic: true,
    lookupType: 'recordId', status: 'FOUND', matchCount: 1, returnedCount: 1,
    truncated: false, records: [{ recordId: 'demo-' + i, name: 'Demo Contact' }],
});
const summary = (n: number) => ({
    schemaVersion: 1, status: 'SUCCEEDED', source: 'demo',
    requested: n, processed: n, found: n, invalid: 0, notFound: 0,
});
const run = { id: 'fixture-run', status: 'SUCCEEDED', defaultDatasetId: 'fixture-dataset', defaultKeyValueStoreId: 'fixture-store' };
const input = { source: 'demo', lookupRequests: [{ requestId: 'q-1', type: 'recordId', value: 'demo-001' }] };

describe('server-side Apify client', () => {
    it('starts an Actor with a bearer token and fixed API host', async () => {
        let called = false;
        const client = createApifyLookupClient({ token: 'synthetic-test-token', fetchImpl: async (url, options) => {
            called = true;
            assert.equal(url, 'https://api.apify.com/v2/actors/9BbmI05zFhTwy30PD/runs');
            assert.equal(options.method, 'POST');
            assert.equal(options.headers.Authorization, 'Bearer synthetic-test-token');
            assert.equal(options.redirect, 'error');
            assert.deepEqual(JSON.parse(options.body), input);
            return Response.json({ data: { ...run, status: 'RUNNING' } });
        } });
        assert.equal((await client.start(input)).id, run.id);
        assert.ok(called);
    });
    it('does not start an unauthorized non-demo run or follow an arbitrary URL', async () => {
        const client = createApifyLookupClient({ token: 'test', fetchImpl: async () => { throw new Error('Unexpected network call'); } });
        await assert.rejects(client.start({ ...input, source: 'inline' }), /Confirm/);
        await assert.rejects(client.getRun('https://example.com/'), /Invalid run ID/);
    });
    it('reads paginated, schema-checked output and its summary', async () => {
        const all = Array.from({ length: 251 }, (_, i) => row(i));
        const client = createApifyLookupClient({ token: 'test', fetchImpl: async (url) => {
            const location = new URL(url);
            if (location.pathname.endsWith('/items')) {
                const offset = Number(location.searchParams.get('offset'));
                return Response.json(all.slice(offset, offset + 250));
            }
            assert.ok(location.pathname.endsWith('/records/SUMMARY'));
            return Response.json(summary(251));
        } });
        const output = await client.getOutputs(run);
        assert.equal(output.results.length, 251);
        assert.equal(output.summary.processed, 251);
    });
    it('rejects the old proxy diagnostic and inconsistent summaries', async () => {
        const old = createApifyLookupClient({ token: 'test', fetchImpl: async () => Response.json([{ provider: 'UNBLOCKER' }]) });
        await assert.rejects(old.getOutputs(run), /output contract/);
        const mismatch = createApifyLookupClient({ token: 'test', fetchImpl: async (url) =>
            Response.json(url.includes('/items') ? [row(1)] : summary(2)) });
        await assert.rejects(mismatch.getOutputs(run), /do not agree/);
    });
});

async function usingServer(client, action) {
    const server = createDashboardServer({ client });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    try { await action(base); }
    finally { await new Promise((resolve) => server.close(resolve)); }
}
describe('local dashboard server', () => {
    it('serves the dashboard without exposing a token, and blocks unrecognized run IDs', async () => {
        await usingServer(null, async (base) => {
            const html = await fetch(base);
            assert.equal(html.status, 200);
            assert.match(await html.text(), /Lookup Desk/);
            assert.match(html.headers.get('content-security-policy'), /default-src 'self'/);
            const config = await (await fetch(base + '/api/config')).json();
            assert.deepEqual(config, { configured: false, actorId: '9BbmI05zFhTwy30PD' });
            assert.equal((await fetch(base + '/api/lookup-runs/unknown')).status, 404);
            assert.equal((await fetch(base + '/api/lookup-runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })).status, 503);
        });
    });
    it('starts and reads only a dashboard-created run; rejects cross-origin requests', async () => {
        const client = {
            async start(data) { assert.equal(data.source, 'demo'); assert.equal(data.unrelated, undefined); return { ...run, status: 'RUNNING' }; },
            async getRun(id) { assert.equal(id, run.id); return run; },
            async getOutputs() { return { results: [row(1)], summary: summary(1) }; },
        };
        await usingServer(client, async (base) => {
            const blocked = await fetch(base + '/api/lookup-runs', { method: 'POST', headers: { origin: 'https://example.com', 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
            assert.equal(blocked.status, 403);
            const started = await fetch(base + '/api/lookup-runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, unrelated: 'ignored' }) });
            assert.equal(started.status, 202);
            assert.deepEqual(await started.json(), { runId: run.id, status: 'RUNNING' });
            const result = await fetch(base + '/api/lookup-runs/' + run.id);
            assert.equal(result.status, 200);
            assert.equal((await result.json()).results[0].requestId, 'q-1');
        });
    });
});
