import { jest } from '@jest/globals';
import { bucket } from '../index.js';

const wikiResponse = (name: string, value = 42) => Response.json({ bucketQuery: 'query', bucket: [{ name, value }] });

describe('query response caching', () => {
    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    test('leaves query output unchanged and fetches without caching by default', async () => {
        const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => wikiResponse('uncached'));
        const query = bucket('exchange').select('name', 'value').where('name', 'uncached');
        const url = query.toUrl();
        const lua = query.run({ encodeURI: false });

        expect((await query.fetch()).first()?.value).toBe(42);
        expect((await query.fetch()).first()?.name).toBe('uncached');
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fetch).toHaveBeenCalledWith(`${url}&origin=*`, { credentials: 'omit' });
        expect(query.cache(1000).toUrl()).toBe(url);
        expect(query.run({ encodeURI: false })).toBe(lua);
    });

    test('shares identical responses, keeps query variants separate, and protects cached rows from mutation', async () => {
        const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => wikiResponse('shared'));
        const query = bucket('exchange').select('name', 'value').where('name', 'shared').cache();
        const equivalent = bucket('exchange').select('name', 'value').where('name', 'shared').cache();
        const [first, second] = await Promise.all([query.fetch(), equivalent.fetch()]);
        expect(fetch).toHaveBeenCalledTimes(1);

        const row = first.first();
        if (!row) throw new Error('Expected a result row');
        row.value = 123;
        expect(second.first()?.value).toBe(42);
        expect((await query.clone().fetch()).first()?.value).toBe(42);
        expect(fetch).toHaveBeenCalledTimes(1);

        await query.clone().limit(1).fetch();
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    test('refreshes at the TTL boundary and lets the caller change or disable caching', async () => {
        jest.useFakeTimers();
        const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => wikiResponse('expire'));
        const query = bucket('exchange').select('name').where('name', 'expire').cache(1000);

        await query.fetch();
        jest.advanceTimersByTime(999);
        await query.fetch();
        expect(fetch).toHaveBeenCalledTimes(1);

        await query.cache(999).fetch();
        expect(fetch).toHaveBeenCalledTimes(2);

        await query.cache(0).fetch();
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(() => query.cache(-1)).toThrow(RangeError);
        expect(() => query.cache(Infinity)).toThrow(RangeError);
    });

    test('does not cache API errors or failed HTTP requests', async () => {
        const fetch = jest
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(new Response(null, { status: 429 }))
            .mockResolvedValueOnce(Response.json({ bucketQuery: 'query', error: 'Try again' }))
            .mockResolvedValueOnce(Response.json({ bucketQuery: 'query', bucket: [] }));
        const query = bucket('exchange').select('name').where('name', 'retry').cache();

        await expect(query.fetch()).rejects.toThrow('HTTP 429');
        expect((await query.fetch()).error).toBe('Try again');
        expect((await query.fetch()).results).toEqual([]);
        expect((await query.fetch()).results).toEqual([]);
        expect(fetch).toHaveBeenCalledTimes(3);
    });
});
