const $ = (id) => document.getElementById(id);
const form = $('lookup-form');
const queries = $('queries');
const source = $('source');
const fieldLabels = { name: 'Name', email: 'Email', phone: 'Phone', city: 'City', state: 'State', country: 'Country' };
let configured = false;
let activeRun = null;
let polling = false;
let results = null;

function message(text, error = false) {
    $('notice').textContent = text;
    $('notice').className = 'notice' + (error ? ' error' : '');
    $('notice').hidden = !text;
}
function connection(text, state) {
    $('connection').textContent = text;
    $('connection').className = 'chip ' + state;
}
function addQuery(type = 'name', value = '') {
    if (queries.children.length >= 1000) return;
    const row = document.createElement('div');
    row.className = 'query';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Lookup type');
    for (const [key, label] of [['recordId','Record ID'],['name','Name'],['email','Email'],['phone','Phone']]) {
        const option = document.createElement('option'); option.value = key; option.textContent = label; select.append(option);
    }
    select.value = type;
    const input = document.createElement('input'); input.placeholder = 'Lookup value'; input.value = value;
    input.maxLength = 512; input.autocomplete = 'off'; input.required = true; input.setAttribute('aria-label', 'Lookup value');
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'remove'; remove.textContent = '×'; remove.setAttribute('aria-label', 'Remove request');
    remove.addEventListener('click', () => { if (queries.children.length > 1) row.remove(); });
    row.append(select, input, remove); queries.append(row);
}
function setSource() {
    $('inline-config').hidden = source.value !== 'inline';
    $('dataset-config').hidden = source.value !== 'dataset';
    $('authorization').hidden = source.value === 'demo';
    $('confirm').checked = false;
}
function collectInput() {
    const mode = source.value;
    const input = {
        source: mode,
        lookupRequests: Array.from(queries.children, (row, idx) => ({
            requestId: 'q-' + String(idx + 1).padStart(3, '0'),
            type: row.querySelector('select').value,
            value: row.querySelector('input').value.trim(),
        })),
        maxMatches: Number($('max-matches').value),
        returnFields: Array.from($('field-list').querySelectorAll('input:checked'), el => el.value),
    };
    if (mode !== 'demo') {
        if (!$('confirm').checked) throw new Error('Confirm permission to process the selected records.');
        input.confirmAuthorized = true;
        if (mode === 'inline') {
            try { input.records = JSON.parse($('records').value); } catch { throw new Error('Enter a valid JSON array of supplied records.'); }
            if (!Array.isArray(input.records)) throw new Error('Supplied records must be a JSON array.');
        } else {
            input.sourceDatasetId = $('dataset-id').value.trim();
            if (!input.sourceDatasetId) throw new Error('Enter an existing Apify dataset ID.');
        }
    }
    return input;
}
async function api(path, options = {}) {
    const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.message || 'Dashboard request failed.');
    return body;
}
function setBusy(isBusy) {
    $('submit').disabled = isBusy || !configured;
    for (const control of form.querySelectorAll('input,select,textarea,button')) {
        if (control.id !== 'submit') control.disabled = isBusy;
    }
}
function recordList(items) {
    if (!items.length) { const muted = document.createElement('span'); muted.className = 'muted'; muted.textContent = '—'; return muted; }
    const list = document.createElement('ul'); list.className = 'record-list';
    for (const record of items) {
        const item = document.createElement('li');
        const title = document.createElement('strong'); title.textContent = record.name || record.recordId; item.append(title);
        if (record.name) { const id = document.createElement('span'); id.textContent = record.recordId; item.append(id); }
        for (const [key, label] of Object.entries(fieldLabels)) {
            if (key === 'name' || typeof record[key] !== 'string') continue;
            const detail = document.createElement('span'); detail.textContent = label + ': ' + record[key]; item.append(detail);
        }
        list.append(item);
    }
    return list;
}
function render(data) {
    results = data;
    const s = data.summary;
    $('processed').textContent = s.processed;
    $('found').textContent = s.found;
    $('not-found').textContent = s.notFound;
    $('invalid').textContent = s.invalid;
    $('rows').replaceChildren();
    for (const result of data.results) {
        const tr = document.createElement('tr');
        for (const v of [result.requestId, result.lookupType]) {
            const td = document.createElement('td'); td.textContent = v; tr.append(td);
        }
        const status = document.createElement('td'), badge = document.createElement('span');
        badge.className = 'chip ' + (result.status === 'FOUND' ? 'good' : result.status === 'NOT_FOUND' ? 'warn' : 'bad');
        badge.textContent = result.status.replaceAll('_', ' '); status.append(badge); tr.append(status);
        const matches = document.createElement('td'); matches.textContent = result.truncated ? result.returnedCount + ' / ' + result.matchCount : String(result.matchCount); tr.append(matches);
        const records = document.createElement('td'); records.append(recordList(result.records)); tr.append(records);
        $('rows').append(tr);
    }
    $('table-wrap').hidden = false; $('empty').hidden = true; $('running').hidden = true; $('download').disabled = false;
    $('run-info').textContent = data.runId + ' · ' + (s.source === 'demo' ? 'Synthetic demo' : s.source === 'inline' ? 'Supplied records' : 'Authorized dataset');
}
async function poll() {
    if (polling || !activeRun) return;
    polling = true; $('resume').hidden = true;
    const deadline = Date.now() + 120000;
    try {
        while (Date.now() < deadline) {
            const data = await api('/api/lookup-runs/' + encodeURIComponent(activeRun));
            $('running-status').textContent = data.status;
            if (data.status === 'SUCCEEDED') {
                render(data); activeRun = null; setBusy(false); return;
            }
            if (['FAILED','ABORTED','TIMED-OUT'].includes(data.status)) {
                message('Actor finished with status ' + data.status + '. Run: ' + activeRun, true);
                $('running').hidden = true; $('empty').hidden = false; activeRun = null; setBusy(false); return;
            }
            await new Promise(resolve => setTimeout(resolve, 1500));
        }
        $('running-status').textContent = 'Still running. Check again to retrieve the result.';
    } catch (error) {
        message(error.message, true);
        $('running-status').textContent = 'Run status unavailable. Check again without starting another run.';
    } finally {
        polling = false;
        if (activeRun) $('resume').hidden = false;
    }
}
form.addEventListener('submit', async (event) => {
    event.preventDefault(); if (!configured || activeRun) return;
    message('');
    let input;
    try { input = collectInput(); } catch (error) { message(error.message, true); return; }
    setBusy(true);
    $('table-wrap').hidden = true; $('empty').hidden = true; $('running').hidden = false;
    $('download').disabled = true; results = null;
    for (const id of ['processed','found','not-found','invalid']) $(id).textContent = '—';
    $('running-status').textContent = 'Starting Actor…'; $('run-info').textContent = 'Starting run';
    try {
        const run = await api('/api/lookup-runs', { method: 'POST', body: JSON.stringify(input) });
        activeRun = run.runId; $('run-info').textContent = run.runId;
        await poll();
    } catch (error) {
        message(error.message, true); $('running').hidden = true; $('empty').hidden = false; setBusy(false);
    }
});
$('add-query').addEventListener('click', () => addQuery());
$('resume').addEventListener('click', () => poll());
source.addEventListener('change', setSource);
$('download').addEventListener('click', () => {
    if (!results) return;
    const blob = new Blob([JSON.stringify(results, null, 2)], { type: 'application/json' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'lookup-results-' + results.runId + '.json';
    link.click(); URL.revokeObjectURL(link.href);
});
addQuery('recordId', 'demo-001');
addQuery('name', 'Demo Person A');
addQuery('recordId', 'demo-404');
setSource();
api('/api/config').then(data => {
    configured = data.configured;
    connection(configured ? 'Apify configured' : 'Token required', configured ? 'good' : 'warn');
    message(configured ? '' : 'Set APIFY_TOKEN in your local terminal, then restart the dashboard. The token never goes into this page.');
    setBusy(false);
}).catch(() => { connection('Server unavailable', 'bad'); message('Could not connect to the dashboard server.', true); });
