import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, DEMO_RECORDS, lookup, normalize, parseInput, parseRecords } from '../src/lookup.ts';

const demo = buildIndex(DEMO_RECORDS);
const request = (type: 'recordId' | 'name' | 'email' | 'phone', value: string) =>
    ({ requestId: 'request-1', type, value });
const options = { source: 'demo' as const, returnFields: ['name'] as const, maxMatches: 10 };
const run = (type: 'recordId' | 'name' | 'email' | 'phone', value: string, maxMatches = 10) =>
    lookup(demo, request(type, value), { ...options, returnFields: ['name'], maxMatches });

describe('input validation', () => {
    it('defaults to demo and data-minimizing name-only output', () => {
        const input = parseInput({ lookupRequests: [request('recordId', 'demo-001')] });
        assert.equal(input.source, 'demo');
        assert.deepEqual(input.returnFields, ['name']);
        assert.equal(input.maxMatches, 10);
    });
    it('requires explicit authorization for inline and dataset sources', () => {
        for (const source of ['inline', 'dataset']) {
            assert.throws(() => parseInput({ source, lookupRequests: [request('name', 'Demo')] }), /confirmAuthorized/);
        }
    });
    it('rejects duplicate request IDs and duplicate record IDs', () => {
        assert.throws(() => parseInput({ lookupRequests: [request('name', 'A'), request('name', 'B')] }), /Duplicate requestId/);
        assert.throws(() => parseRecords([{ recordId: 'x' }, { recordId: 'x' }]), /Duplicate recordId/);
    });
    it('rejects limits, unsupported types, and URL dataset inputs', () => {
        assert.throws(() => parseInput({ maxMatches: 101, lookupRequests: [request('name', 'A')] }), /maxMatches/);
        assert.throws(() => parseInput({ lookupRequests: [{ ...request('name', 'A'), type: 'address' }] }), /unsupported type/);
        assert.throws(() => parseInput({
            source: 'dataset', confirmAuthorized: true, sourceDatasetId: 'https://example.com/',
            lookupRequests: [request('name', 'A')],
        }), /dataset ID/);
    });
    it('accepts authorized inline and dataset sources', () => {
        assert.equal(parseInput({
            source: 'inline', confirmAuthorized: true, records: [{ recordId: 'a', name: 'Test' }],
            lookupRequests: [request('recordId', 'a')],
        }).records[0].name, 'Test');
        assert.equal(parseInput({
            source: 'dataset', confirmAuthorized: true, sourceDatasetId: 'abc123',
            lookupRequests: [request('recordId', 'a')],
        }).sourceDatasetId, 'abc123');
    });
});
describe('exact match lookup', () => {
    it('returns the correct outcome for a found and a missing record', () => {
        assert.equal(run('recordId', 'demo-001').status, 'FOUND');
        assert.equal(run('recordId', 'demo-404').status, 'NOT_FOUND');
    });
    it('normalizes names, emails and US phone formatting', () => {
        assert.equal(run('name', ' demo   PERSON a ').matchCount, 2);
        assert.equal(run('email', 'DEMO-B@EXAMPLE.COM').records[0].recordId, 'demo-002');
        assert.equal(run('phone', '(202) 555-0103').records[0].recordId, 'demo-003');
        assert.equal(normalize('phone', 'invalid'), null);
    });
    it('returns invalid query rather than false not-found', () => {
        assert.equal(run('phone', 'abc').status, 'INVALID_QUERY');
        assert.equal(run('email', 'invalid').errorCode, 'INVALID_QUERY_VALUE');
    });
    it('returns counts and marks a truncated match list', () => {
        const result = run('name', 'Demo Person A', 1);
        assert.equal(result.matchCount, 2);
        assert.equal(result.returnedCount, 1);
        assert.equal(result.truncated, true);
    });
    it('does not echo lookup values or return unnecessary fields', () => {
        const result = run('email', 'demo-a@example.com');
        assert.deepEqual(result.records, [{ recordId: 'demo-001', name: 'Demo Person A' }]);
        assert.ok(!('value' in result));
        assert.equal(result.synthetic, true);
    });
    it('returns only explicitly selected contact fields', () => {
        const result = lookup(demo, request('recordId', 'demo-001'), {
            source: 'demo', maxMatches: 5, returnFields: ['email'],
        });
        assert.deepEqual(result.records, [{ recordId: 'demo-001', email: 'demo-a@example.com' }]);
    });
});
