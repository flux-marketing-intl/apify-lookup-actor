import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { ACTOR_ID, createApifyLookupClient, LookupApiError } from './apify-client.mjs';

const STATIC = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
    ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
]);
const LIMIT = 1024 * 1024;
const MAX_TRACKED_RUNS = 1000;

function send(response, status, body, type = 'application/json; charset=utf-8') {
    response.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    response.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function readBody(request) {
    if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
        throw Object.assign(new Error('Use application/json.'), { status: 415, code: 'INVALID_CONTENT_TYPE' });
    }
    let bytes = 0;
    const chunks = [];
    for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > LIMIT) throw Object.assign(new Error('Input exceeds 1 MB. Use dataset mode for large sources.'), { status: 413, code: 'INPUT_TOO_LARGE' });
        chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw Object.assign(new Error('Invalid JSON input.'), { status: 400, code: 'INVALID_JSON' }); }
}

function inputShape(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw Object.assign(new Error('Input must be an object.'), { status: 400, code: 'INVALID_INPUT' });
    }
    const source = raw.source ?? 'demo';
    if (!['demo', 'inline', 'dataset'].includes(source)) {
        throw Object.assign(new Error('Unsupported record source.'), { status: 400, code: 'INVALID_SOURCE' });
    }
    return {
        source,
        lookupRequests: raw.lookupRequests,
        maxMatches: raw.maxMatches ?? 10,
        returnFields: raw.returnFields ?? ['name'],
        ...(source !== 'demo' ? { confirmAuthorized: raw.confirmAuthorized === true } : {}),
        ...(source === 'inline' ? { records: raw.records } : {}),
        ...(source === 'dataset' ? { sourceDatasetId: raw.sourceDatasetId } : {}),
    };
}

function publicRun(run) {
    return { runId: run.id, status: run.status };
}

/** Bind to loopback only. Run ownership is scoped to this local server process. */
export function createDashboardServer({ client = null } = {}) {
    const runIds = new Set();
    let startsInProgress = 0;
    return createServer(async (request, response) => {
        try {
            const host = request.headers.host ?? '';
            if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)
                || request.headers['sec-fetch-site'] === 'cross-site'
                || (request.headers.origin && request.headers.origin !== `http://${host}`)) {
                return send(response, 403, { code: 'ORIGIN_NOT_ALLOWED', message: 'Local same-origin requests only.' });
            }
            const path = new URL(request.url, `http://${host}`).pathname;
            if (request.method === 'GET' && STATIC.has(path)) {
                const [file, type] = STATIC.get(path);
                return send(response, 200, await readFile(new URL(`./public/${file}`, import.meta.url)), type);
            }
            if (request.method === 'GET' && path === '/api/config') {
                return send(response, 200, { configured: !!client, actorId: ACTOR_ID });
            }
            if (request.method === 'POST' && path === '/api/lookup-runs') {
                if (!client) return send(response, 503, { code: 'TOKEN_REQUIRED', message: 'Set APIFY_TOKEN on the server, then restart the dashboard.' });
                if (startsInProgress >= 2 || runIds.size >= MAX_TRACKED_RUNS) {
                    return send(response, 429, { code: 'RUN_LIMIT', message: 'Too many runs in this local dashboard session.' });
                }
                const input = inputShape(await readBody(request));
                startsInProgress++;
                try {
                    const run = await client.start(input);
                    runIds.add(run.id);
                    return send(response, 202, publicRun(run));
                } finally { startsInProgress--; }
            }
            const match = path.match(/^\/api\/lookup-runs\/([A-Za-z0-9_-]{1,128})$/);
            if (request.method === 'GET' && match) {
                if (!client || !runIds.has(match[1])) {
                    return send(response, 404, { code: 'RUN_NOT_FOUND', message: 'Run not found in this local dashboard session.' });
                }
                const run = await client.getRun(match[1]);
                const result = publicRun(run);
                if (run.status === 'SUCCEEDED') Object.assign(result, await client.getOutputs(run));
                return send(response, 200, result);
            }
            return send(response, 404, { code: 'NOT_FOUND', message: 'Page or API route not found.' });
        } catch (error) {
            if (response.headersSent) return response.end();
            if (error instanceof LookupApiError) {
                const status = error.code === 'INVALID_INPUT' || error.code === 'AUTHORIZATION_REQUIRED'
                    ? 400 : error.code === 'TOKEN_REQUIRED' ? 503 : 502;
                return send(response, status, { code: error.code, message: error.message });
            }
            const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
            return send(response, status, { code: status < 500 ? error.code : 'SERVER_ERROR', message: status < 500 ? error.message : 'Dashboard server error.' });
        }
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const port = Number(process.env.DASHBOARD_PORT ?? 8787);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DASHBOARD_PORT');
    const client = process.env.APIFY_TOKEN ? createApifyLookupClient() : null;
    const server = createDashboardServer({ client });
    server.listen(port, '127.0.0.1', () => {
        console.log(`Local lookup dashboard: http://127.0.0.1:${port}`);
        if (!client) console.log('Set APIFY_TOKEN and restart to enable Actor runs.');
    });
}
