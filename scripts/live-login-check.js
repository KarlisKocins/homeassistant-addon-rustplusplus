#!/usr/bin/env node
/*
    Live check of the Facepunch + Steam login that /credentials login and the WebUI use
    (src/util/rustLogin.js). It needs no account and no secrets: it walks the logged-out part of the
    flow against the real sites and checks that each step still answers the way the code expects.
    Run by .github/workflows/live-login-check.yml every day, or by hand: node scripts/live-login-check.js

    Exit code 0 = every check passed, 1 = something changed (details on stdout and in the job summary).
*/

const Fs = require('fs');
const Axios = require('axios');

const RustLogin = require('../src/util/rustLogin.js');

/* Text for a Markdown table cell: backslashes and pipes escaped, line breaks flattened. */
function markdownCell(text) {
    return `${text || ''}`.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

const { request, beginFacepunchLogin, STEAM_ORIGIN, APP_RETURN_URL } = RustLogin._live;
const STEAM_OPENID = `${STEAM_ORIGIN}/openid/login`;

const results = [];

async function check(name, run) {
    try {
        const detail = await run();
        results.push({ name, ok: true, detail: detail || '' });
    }
    catch (e) {
        results.push({ name, ok: false, detail: e.message });
    }
}

function expect(condition, message) {
    if (!condition) throw new Error(message);
}

function loginformPath(location) {
    return !!location && /\/openid\/loginform\b/.test(new URL(location, STEAM_ORIGIN).pathname);
}

async function main() {
    let openIdUrl = null;

    await check('Facepunch /login form (with returnUrl) hands the login to Steam OpenID', async () => {
        openIdUrl = await beginFacepunchLogin(Axios, new Map());
        const url = new URL(openIdUrl);
        expect(url.origin === STEAM_ORIGIN && url.pathname === '/openid/login',
            `Expected Steam /openid/login, got ${url.origin}${url.pathname}`);
        const returnTo = url.searchParams.get('openid.return_to') || '';
        expect(returnTo.startsWith(`${RustLogin.ORIGIN}/signin-steam`),
            `openid.return_to is not Facepunch /signin-steam: ${returnTo.slice(0, 80)}`);
        return `return_to ${returnTo.split('?')[0]}`;
    });

    await check('Steam OpenID sends a logged-out visitor to its login form', async () => {
        expect(openIdUrl, 'skipped: no OpenID address from the previous step');
        const page = await request(Axios, new Map(), 'GET', openIdUrl);
        expect(page.status >= 300 && page.status < 400 && loginformPath(page.headers.location),
            `Expected a redirect to /openid/loginform, got ${page.status} ${page.headers.location || ''}`);
        return `${page.status} to /openid/loginform`;
    });

    const fields = () => new URLSearchParams({
        action: 'steam_openid_login',
        'openid.mode': 'checkid_setup',
        openidparams: Buffer.from(JSON.stringify(openIdUrl
            ? Object.fromEntries(new URL(openIdUrl).searchParams) : {})).toString('base64'),
        nonce: '0'.repeat(16)
    });

    await check('Steam accepts the sign-in form as multipart/form-data', async () => {
        const post = await request(Axios, new Map(), 'POST', STEAM_OPENID, fields(), openIdUrl || STEAM_OPENID, true);
        expect(!/Invalid Params/i.test(post.data || ''), 'Steam answered "Invalid Params" to the multipart form');
        expect(post.status >= 300 && post.status < 400,
            `Expected a redirect (to the login form, as we are logged out), got ${post.status}`);
        return `${post.status} ${loginformPath(post.headers.location) ? 'to /openid/loginform' : post.headers.location || ''}`;
    });

    await check('Steam still rejects the same form URL-encoded (why multipart is used)', async () => {
        const post = await request(Axios, new Map(), 'POST', STEAM_OPENID, fields(), openIdUrl || STEAM_OPENID, false);
        expect(post.status === 200 && /Invalid Params/i.test(post.data || ''),
            `Expected 200 "Invalid Params", got ${post.status}. Not a failure of the login itself, but the ` +
            'Steam form handling changed: check that multipart is still needed.');
        return '200 Invalid Params';
    });

    await check('Facepunch /app answers the Linux user agent with a rust-plus:// redirect', async () => {
        const page = await request(Axios, new Map(), 'GET', `${RustLogin.ORIGIN}${APP_RETURN_URL}`);
        const location = page.headers.location || '';
        expect(page.status >= 300 && page.status < 400 && /^rust-plus:\/\/rust-auth-session/i.test(location),
            `Expected a redirect to rust-plus://rust-auth-session, got ${page.status} ${location}`);
        return `${page.status} ${location}`;
    });

    const failed = results.filter(r => !r.ok);
    const lines = results.map(r => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n      ${r.detail}` : ''}`);
    console.log(lines.join('\n'));

    if (process.env.GITHUB_STEP_SUMMARY) {
        const rows = results.map(r => `| ${r.ok ? '✅' : '❌'} | ${r.name} | ${markdownCell(r.detail)} |`);
        Fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
            `## Live Facepunch/Steam login check\n\n| | Step | Result |\n|---|---|---|\n${rows.join('\n')}\n`);
    }

    if (failed.length > 0) {
        console.log(`\n${failed.length} of ${results.length} checks failed: the Facepunch or Steam login changed.`);
        process.exitCode = 1;
    }
}

main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
