# Authorized Record Lookup

A TypeScript Apify Actor for a dashboard's batch record-lookup workflow. It returns a consistent result per request and a run summary. It supports synthetic demo data, records supplied by the caller, and existing Apify datasets the caller is authorized to process. It does **not** crawl third-party people-search sites, bypass CAPTCHA, enrich private records, or query an external data broker.

## Local dashboard

The repository includes **Lookup Desk**, a lightweight web interface and server-side Apify client under `dashboard/`. It requires Node.js 24 and no additional dependencies for the dashboard itself.

1. Open a terminal in a local clone of this repository.
2. Create an appropriately scoped Apify API token in Apify Console. Never commit it or put it into browser JavaScript.
3. Set the token in the terminal and start the server. On Windows PowerShell:

   ```powershell
   $env:APIFY_TOKEN = "YOUR_APIFY_TOKEN"
   npm run dashboard
   ```

   On macOS or Linux:

   ```bash
   export APIFY_TOKEN="YOUR_APIFY_TOKEN"
   npm run dashboard
   ```

4. Open `http://127.0.0.1:8787` and run the prefilled demo batch. Change the data source only if you own or have permission to process the records. Use the result-field selector to limit what appears in the output.

The backend listens only on the loopback address and rejects cross-origin requests. It keeps run IDs in the current server process, polls the Actor through the API, and verifies output against the run summary before displaying it. Restarting the dashboard clears the local run list; results remain in the corresponding Apify run. Do not expose this local server publicly. For a hosted team dashboard, add authentication, access control and per-user run ownership before deployment. No Apify token is returned to the front end.

## Quick start

Build this Actor on Apify and select the prefilled **Synthetic demo** input. It uses fictional records only. See [examples/demo-input.json](examples/demo-input.json) and [examples/inline-input.json](examples/inline-input.json) for inputs.

### Record sources

| Source | Requirements |
| --- | --- |
| `demo` | No external data. Prefilled requests match synthetic fixtures. |
| `inline` | Set `confirmAuthorized: true` and provide an array of records you are entitled to process. |
| `dataset` | Set `confirmAuthorized: true` and an existing `sourceDatasetId`. The Actor must have read access under its Apify token/permissions. No arbitrary URLs or external credentials are accepted. |

For inline and dataset modes, each record must have a unique string `recordId`. Optional string fields are `name`, `email`, `phone`, `city`, `state`, and `country`. Other fields are excluded. Duplicate record IDs or malformed records fail the run with an input-validation error. Dataset source access is checked using the SDK, and results are paginated. Supply only records you are authorized to use, and keep real records out of this public repository.

## Input contract

```json
{
    "source": "demo",
    "lookupRequests": [
        { "requestId": "q-001", "type": "recordId", "value": "demo-001" },
        { "requestId": "q-002", "type": "name", "value": "Demo Person A" },
        { "requestId": "q-003", "type": "recordId", "value": "demo-404" }
    ],
    "maxMatches": 10,
    "returnFields": ["name"]
}
```

- Supported lookup types: `recordId`, `name`, `email`, `phone`.
- Lookup IDs are case-sensitive. Names ignore case and repeated whitespace. Email addresses ignore case. Phones compare digit strings, including common US +1 versus 10-digit formatting. This is exact matching, not identity verification, international-number validation, or fuzzy search.
- `requestId` must be unique within the run. Use opaque correlation IDs, not personal information.
- Limits: 1–1,000 requests, at most 10,000 supplied source records, and 1–100 returned matches per request.
- `returnFields` selects optional result fields; `recordId` is always returned. The default is name only.

## Output contract

The default dataset contains exactly one item per completed lookup. Example:

```json
{
    "schemaVersion": 1,
    "requestId": "q-001",
    "lookupType": "recordId",
    "source": "demo",
    "synthetic": true,
    "status": "FOUND",
    "matchCount": 1,
    "returnedCount": 1,
    "truncated": false,
    "records": [
        { "recordId": "demo-001", "name": "Demo Person A" }
    ]
}
```

Statuses: `FOUND`, `NOT_FOUND`, `INVALID_QUERY`. Invalid query values include an `errorCode`. `matchCount` counts all exact matches in the supplied dataset; `returnedCount` and `truncated` account for the cap. A missing record is not a claim that a person does not exist. The input query value isn't copied into the result. Demo results always carry `synthetic: true`.

The default key-value store's `SUMMARY` record contains run status, source, requested/processed counts, found/not-found/invalid counts, and an error code on failure. Aborted runs may contain partial results; reconcile them using `requestId`.

## Dashboard integration

Run on your dashboard **server or backend**, not in browser JavaScript. Store the Apify API token as a protected environment variable. Keep the Actor private and do not commit tokens or source records.

```javascript
const token = process.env.APIFY_TOKEN;
if (!token) throw new Error('APIFY_TOKEN is required');
const base = 'https://api.apify.com/v2';
const actorId = '9BbmI05zFhTwy30PD';
const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
};

// 1. Create a run; don't tie a long-running request to the browser.
const started = await fetch(`${base}/actors/${actorId}/runs`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
        source: 'demo',
        lookupRequests: [
            { requestId: 'q-001', type: 'recordId', value: 'demo-001' },
            { requestId: 'q-002', type: 'recordId', value: 'demo-404' },
        ],
        returnFields: ['name'],
    }),
});
if (!started.ok) throw new Error(`Run start failed: ${started.status}`);
const { data: run } = await started.json();

// 2. Persist run.id in your backend. Poll from a later backend job.
// GET /v2/actor-runs/{run.id}
const statusResponse = await fetch(`${base}/actor-runs/${run.id}`, { headers });
if (!statusResponse.ok) throw new Error('Run status request failed');
const { data: status } = await statusResponse.json();

// 3. When status.status is SUCCEEDED, fetch the dataset.
if (status.status === 'SUCCEEDED') {
    const itemsResponse = await fetch(
        `${base}/datasets/${status.defaultDatasetId}/items?format=json&clean=true`,
        { headers },
    );
    if (!itemsResponse.ok) throw new Error('Dataset request failed');
    const results = await itemsResponse.json();
    // Match results to your dashboard requests using requestId.
}
```

For long-running jobs, apply bounded polling with backoff and handle failed/aborted/timed-out runs separately. Read each run's default dataset and SUMMARY via the Apify API, subject to permissions. See the [Actor API](https://docs.apify.com/api/v2), [dataset API](https://docs.apify.com/api/v2/dataset-items-get), and [SDK documentation](https://docs.apify.com/sdk/js).

## Development and verification

- `npm test` runs deterministic local tests of validation, normalization, matching, limits and output minimization using Node.js 24, plus local dashboard API tests with a simulated Apify client.
- `npm run build` compiles the TypeScript code in the existing Apify Docker image.
- Build and run the Actor on Apify to verify the real SDK environment. The dataset source requires a separate run using an authorized dataset and appropriate permissions.
- The previous connectivity diagnostic is retained in Git history, not in this lookup entry point. This Actor does not need a proxy or disable TLS verification.
