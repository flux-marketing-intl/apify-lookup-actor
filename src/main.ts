import { Actor, log } from 'apify';
import { gotScraping } from 'got-scraping';

await Actor.init();

try {
    const proxyConfiguration =
        await Actor.createProxyConfiguration({
            groups: ['UNBLOCKER'],
        });

    const proxyUrl = await proxyConfiguration?.newUrl();

    if (!proxyUrl) {
        throw new Error('Proxy unavailable');
    }

    const started = Date.now();

    // Fixed, non-sensitive connectivity test only.
    const response = await gotScraping({
        url: 'https://example.com/',
        proxyUrl,
        https: {
            rejectUnauthorized: false,
        },
        timeout: {
            request: 30000,
        },
        retry: {
            limit: 0,
        },
        throwHttpErrors: false,
        followRedirect: false,
    });

    const result = {
        provider: 'UNBLOCKER',
        success: response.statusCode === 200,
        statusCode: response.statusCode,
        expectedContent: response.body.includes('Example Domain'),
        unblockerUnits:
            response.headers['x-apify-unblocker-units'] ?? null,
        durationMs: Date.now() - started,
        tlsVerification: false,
    };

    log.info('Diagnostic result', result);
    await Actor.pushData(result);

} catch (error: unknown) {
    const err = error as { code?: string };

    await Actor.pushData({
        provider: 'UNBLOCKER',
        success: false,
        errorCode: err.code ?? 'UNKNOWN',
    });
}

await Actor.exit();