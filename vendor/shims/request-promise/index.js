/*
    rustplusplus shim for request-promise, on Node's built-in fetch.

    @liamcottle/push-receiver calls it with { url, method, headers, body | form, encoding } only, and
    expects the body back: a string, or a Buffer when encoding is null. Like request-promise it
    rejects on a status outside 2xx. Redirects are not followed, which closes the SSRF in request.
*/

class StatusCodeError extends Error {
    constructor(statusCode, body) {
        super(`${statusCode} - ${typeof body === 'string' ? body.slice(0, 200) : ''}`);
        this.name = 'StatusCodeError';
        this.statusCode = statusCode;
        this.error = body;
    }
}

async function requestPromise(options) {
    if (typeof options === 'string') options = { url: options };
    const headers = { ...(options.headers || {}) };
    let body = options.body;
    if (options.form !== undefined) {
        body = new URLSearchParams(options.form).toString();
        if (!Object.keys(headers).some(h => h.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
        }
    }
    const response = await fetch(options.url || options.uri, {
        method: options.method || 'GET',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeout || 30000)
    });
    const result = options.encoding === null
        ? Buffer.from(await response.arrayBuffer())
        : await response.text();
    if (response.status < 200 || response.status >= 300) throw new StatusCodeError(response.status, result);
    return result;
}

module.exports = requestPromise;
module.exports.StatusCodeError = StatusCodeError;
