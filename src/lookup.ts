/** Exact-match lookup over supplied, authorized records. No network scraping. */

export const LIMITS = { requests: 1000, records: 10000, matches: 100 } as const;
export const LOOKUP_TYPES = ['recordId', 'name', 'email', 'phone'] as const;
export const RETURN_FIELDS = ['name', 'email', 'phone', 'city', 'state', 'country'] as const;
export type LookupType = typeof LOOKUP_TYPES[number];
export type ReturnField = typeof RETURN_FIELDS[number];
export type Source = 'demo' | 'inline' | 'dataset';
export type LookupStatus = 'FOUND' | 'NOT_FOUND' | 'INVALID_QUERY';
export type Contact = { recordId: string } & Partial<Record<ReturnField, string>>;

export interface LookupRequest {
    requestId: string;
    type: LookupType;
    value: string;
}

export interface LookupInput {
    source: Source;
    requests: LookupRequest[];
    records: Contact[];
    sourceDatasetId?: string;
    maxMatches: number;
    returnFields: ReturnField[];
}

export interface LookupResult {
    schemaVersion: number;
    requestId: string;
    lookupType: LookupType;
    source: Source;
    synthetic: boolean;
    status: LookupStatus;
    matchCount: number;
    returnedCount: number;
    truncated: boolean;
    records: Contact[];
    errorCode?: string;
}

export class InputError extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

function requiredString(value: unknown, label: string, length: number): string {
    if (typeof value !== 'string' || !value.trim() || value.length > length) {
        throw new InputError(`${label} must be a non-empty string of at most ${length} characters.`);
    }
    return value.trim();
}

export function parseRecords(raw: unknown): Contact[] {
    if (!Array.isArray(raw) || raw.length > LIMITS.records) {
        throw new InputError(`records must be an array of at most ${LIMITS.records} items.`);
    }

    const ids = new Set<string>();
    return raw.map((item: unknown, i) => {
        if (!isObject(item)) throw new InputError(`Record ${i + 1} must be an object.`);
        const recordId = requiredString(item.recordId, `Record ${i + 1} recordId`, 128);
        if (ids.has(recordId)) throw new InputError(`Duplicate recordId at record ${i + 1}.`);
        ids.add(recordId);

        const record: Contact = { recordId };
        for (const key of RETURN_FIELDS) {
            const value = item[key];
            if (value === undefined || value === null || value === '') continue;
            if (typeof value !== 'string' || value.length > 512) {
                throw new InputError(`Record ${i + 1} field ${key} must be a string of at most 512 characters.`);
            }
            if (value.trim()) record[key] = value.trim();
        }
        return record;
    });
}

export const DEMO_RECORDS: Contact[] = [
    {
        recordId: 'demo-001', name: 'Demo Person A', email: 'demo-a@example.com',
        phone: '+1 202-555-0101', city: 'Example City', state: 'DC', country: 'US',
    },
    {
        recordId: 'demo-002', name: 'Demo Person B', email: 'demo-b@example.com',
        phone: '+1 202-555-0102', city: 'Example City', state: 'DC', country: 'US',
    },
    {
        recordId: 'demo-003', name: 'Demo Person A', email: 'demo-c@example.com',
        phone: '+1 202-555-0103', city: 'Example City', state: 'DC', country: 'US',
    },
];

export function parseInput(raw: unknown): LookupInput {
    if (!isObject(raw)) throw new InputError('Input must be a JSON object.');

    const source = raw.source ?? 'demo';
    if (source !== 'demo' && source !== 'inline' && source !== 'dataset') {
        throw new InputError('source must be demo, inline, or dataset.');
    }
    if (source !== 'demo' && raw.confirmAuthorized !== true) {
        throw new InputError('Authorized sources require confirmAuthorized=true.');
    }
    if (!Array.isArray(raw.lookupRequests) || raw.lookupRequests.length < 1 ||
        raw.lookupRequests.length > LIMITS.requests) {
        throw new InputError(`lookupRequests must contain 1–${LIMITS.requests} items.`);
    }

    const requestIds = new Set<string>();
    const requests: LookupRequest[] = raw.lookupRequests.map((item: unknown, i) => {
        if (!isObject(item)) throw new InputError(`Lookup request ${i + 1} must be an object.`);
        const requestId = requiredString(item.requestId, `Request ${i + 1} requestId`, 128);
        if (requestIds.has(requestId)) throw new InputError(`Duplicate requestId at request ${i + 1}.`);
        requestIds.add(requestId);
        const type = item.type;
        if (typeof type !== 'string' || !(LOOKUP_TYPES as readonly string[]).includes(type)) {
            throw new InputError(`Request ${i + 1} has an unsupported type.`);
        }
        if (typeof item.value !== 'string' || item.value.length > 512) {
            throw new InputError(`Request ${i + 1} value must be a string of at most 512 characters.`);
        }
        return { requestId, type: type as LookupType, value: item.value };
    });

    const maxMatches = raw.maxMatches ?? 10;
    if (typeof maxMatches !== 'number' || !Number.isInteger(maxMatches) ||
        maxMatches < 1 || maxMatches > LIMITS.matches) {
        throw new InputError(`maxMatches must be an integer between 1 and ${LIMITS.matches}.`);
    }

    const fields = raw.returnFields ?? ['name'];
    if (!Array.isArray(fields) || !fields.every((field: unknown) =>
        typeof field === 'string' && (RETURN_FIELDS as readonly string[]).includes(field))) {
        throw new InputError('returnFields contains an unsupported field.');
    }
    const returnFields = [...new Set(fields as ReturnField[])];

    const records = source === 'inline' ? parseRecords(raw.records) : [];
    const sourceDatasetId = source === 'dataset'
        ? requiredString(raw.sourceDatasetId, 'sourceDatasetId', 128)
        : undefined;
    if (sourceDatasetId && !/^[A-Za-z0-9_-]+$/.test(sourceDatasetId)) {
        throw new InputError('sourceDatasetId must be a dataset ID, not a URL.');
    }
    return { source, requests, records, ...(sourceDatasetId ? { sourceDatasetId } : {}), maxMatches, returnFields };
}

export function normalize(type: LookupType, value: string): string | null {
    const trimmed = (type === 'recordId' ? value : value.normalize('NFKC')).trim();
    if (!trimmed) return null;
    switch (type) {
        case 'recordId':
            return trimmed;
        case 'name':
            return trimmed.replace(/\s+/g, ' ').toLowerCase();
        case 'email': {
            const email = trimmed.toLowerCase();
            return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
        }
        case 'phone': {
            if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
            const digits = trimmed.replace(/\D/g, '');
            if (digits.length < 7 || digits.length > 15) return null;
            return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
        }
    }
}

const indexKey = (type: LookupType, normalized: string) => `${type}:\u0000${normalized}`;

export function buildIndex(records: Contact[]): Map<string, Contact[]> {
    const index = new Map<string, Contact[]>();
    for (const record of records) {
        for (const type of LOOKUP_TYPES) {
            const value = record[type];
            if (value === undefined) continue;
            const normalized = normalize(type, value);
            if (normalized === null) continue;
            const key = indexKey(type, normalized);
            const list = index.get(key);
            if (list) list.push(record);
            else index.set(key, [record]);
        }
    }
    return index;
}

export function lookup(
    index: Map<string, Contact[]>,
    request: LookupRequest,
    input: Pick<LookupInput, 'source' | 'returnFields' | 'maxMatches'>,
): LookupResult {
    const value = normalize(request.type, request.value);
    const matches = value === null ? [] : index.get(indexKey(request.type, value)) ?? [];
    const records = matches.slice(0, input.maxMatches).map((match) => {
        const result: Contact = { recordId: match.recordId };
        for (const field of input.returnFields) {
            if (match[field] !== undefined) result[field] = match[field];
        }
        return result;
    });
    const status = value === null ? 'INVALID_QUERY' : matches.length ? 'FOUND' : 'NOT_FOUND';
    return {
        schemaVersion: 1,
        requestId: request.requestId,
        lookupType: request.type,
        source: input.source,
        synthetic: input.source === 'demo',
        status,
        matchCount: matches.length,
        returnedCount: records.length,
        truncated: records.length < matches.length,
        records,
        ...(status === 'INVALID_QUERY' ? { errorCode: 'INVALID_QUERY_VALUE' } : {}),
    };
}
