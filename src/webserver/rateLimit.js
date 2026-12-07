/*
    Copyright (C) 2026 Alexander Emanuelsson (alexemanuelol)

    Rate limits for WebUI endpoints, built on express-rate-limit (in-memory store).

    Requests are counted per guild and client address. IPv6 addresses are grouped by their /56
    network (ipKeyGenerator), so a client cannot slip past the limit by rotating through the many
    addresses of its own network. X-Forwarded-For is deliberately not trusted (it is set by the
    client unless a known proxy sets it); behind a reverse proxy every client shares the proxy's
    address, and the global failed-login cap in Auth.js still protects the password.
*/

const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

function createRateLimitMiddleware(maxRequests, windowMs, message) {
    return rateLimit({
        windowMs: windowMs,
        limit: maxRequests,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        keyGenerator: (req) => {
            const guildId = req.params.guildId || 'global';
            const address = req.ip || req.socket?.remoteAddress || 'unknown';
            return `${guildId}:${ipKeyGenerator(address)}`;
        },
        handler: (req, res, next, options) => {
            res.status(options.statusCode).json({ success: false, error: message });
        },
        /* Not trusting X-Forwarded-For is intended (see above): do not log it as a misconfiguration. */
        validate: { xForwardedForHeader: false }
    });
}

module.exports = { createRateLimitMiddleware };
