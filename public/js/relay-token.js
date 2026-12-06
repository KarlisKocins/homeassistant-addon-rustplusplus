/*
    Rust+ relay token panel (Settings view).

    Lists the registered Steam accounts with the state of their Rust+ auth token, gets a new token
    through a Steam QR login run by the add-on, links to the Facepunch login where a token comes
    from, lets the user paste one, and offers a per-account
    userscript that saves the token automatically after every login. The token is write-only: the server never sends it back. The page is
    built with textContent only, never innerHTML, since guild names come from Discord.
*/

const PANEL_ID = 'relayTokenPanel';
const REFRESH_MS = 60_000;

const STATUS_LABELS = {
    ok: 'Valid',
    expiring: 'Expires soon',
    expired: 'Expired',
    missing: 'No token',
    invalid: 'Invalid token',
    rejected: 'Rejected by the relay'
};

function url(path) {
    return (window.RPP_BASE || '') + path;
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function describe(account) {
    const key = account.rejected ? 'rejected' : account.status;
    let text = STATUS_LABELS[key] || key;
    if (account.expiresAt && key !== 'rejected') {
        const date = new Date(account.expiresAt * 1000);
        text += key === 'expired' ? ` on ${date.toLocaleString()}` : ` until ${date.toLocaleString()}`;
    }
    return { text, problem: account.rejected || ['expired', 'missing', 'invalid'].includes(account.status) };
}

const LOGIN_POLL_MS = 2000;
const LOGIN_STATES = {
    waiting: 'Scan the QR code with the Steam mobile app (Steam Guard tab, QR icon) and approve the login.',
    scanned: 'Scanned. Approve the login in the Steam app.',
    'signing-in': 'Approved. Getting the Rust+ token from Facepunch...'
};

async function api(method, path, body) {
    const response = await fetch(url(path), {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
    });
    if (response.status === 401) {
        window.location.href = 'login.html';
        throw new Error('Authentication required');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || response.statusText);
    return data;
}

/*
    A Steam QR login run by the add-on. base is the steam-login route; getBody() returns the
    request body for starting it (or throws with a message for the user); done(status) returns the
    text shown when it succeeds.
*/
function buildQrLogin({ base, label, getBody, done, refresh }) {
    const box = element('div', 'relay-token-steamlogin');
    const start = element('button', 'relay-token-save', label);
    start.type = 'button';
    const qr = element('div', 'relay-token-qr');
    qr.hidden = true;
    const image = element('img');
    image.alt = 'Steam login QR code';
    image.width = 220;
    image.height = 220;
    const link = element('a', null, 'On your phone? Tap here to open it in the Steam app');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const cancel = element('button', 'relay-token-cancel', 'Cancel');
    cancel.type = 'button';
    qr.append(image, link, cancel);
    const message = element('div', 'relay-token-message');
    message.setAttribute('role', 'status');

    let loginId = null;
    let timer = null;
    const stop = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        loginId = null;
        qr.hidden = true;
        start.disabled = false;
    };
    const show = (text, problem) => {
        message.className = problem ? 'relay-token-message relay-token-problem' : 'relay-token-message';
        message.textContent = text;
    };

    const poll = async () => {
        if (!loginId) return;
        try {
            const status = await api('GET', `${base}/${encodeURIComponent(loginId)}`);
            if (status.state === 'done') {
                stop();
                show(done(status), false);
                await refresh();
                return;
            }
            if (status.state === 'error') {
                stop();
                show(status.error || 'Login failed.', true);
                return;
            }
            show(LOGIN_STATES[status.state] || status.state, false);
            if (status.state !== 'waiting') qr.hidden = true;
        }
        catch (error) {
            show(error.message, true);
        }
        timer = setTimeout(poll, LOGIN_POLL_MS);
    };

    start.addEventListener('click', async () => {
        start.disabled = true;
        show('Starting the login...', false);
        try {
            const login = await api('POST', base, getBody ? getBody() : undefined);
            loginId = login.loginId;
            if (login.qrImage) image.src = login.qrImage;
            image.hidden = !login.qrImage;
            link.href = login.qrUrl;
            qr.hidden = false;
            show(LOGIN_STATES.waiting, false);
            timer = setTimeout(poll, LOGIN_POLL_MS);
        }
        catch (error) {
            start.disabled = false;
            show(error.message, true);
        }
    });
    cancel.addEventListener('click', async () => {
        const id = loginId;
        stop();
        show('', false);
        if (id) await api('DELETE', `${base}/${encodeURIComponent(id)}`).catch(() => { /* gone anyway */ });
    });

    box.append(start, qr, message);
    return box;
}

function validUntil(status) {
    return status.expiresAt ? ` The token is valid until ${new Date(status.expiresAt * 1000).toLocaleString()}.` : '';
}

/* "Get token with the Steam app" for an account that is already registered. */
function buildSteamLogin(guildId, account, refresh) {
    return buildQrLogin({
        base: `/api/credentials/${encodeURIComponent(guildId)}/${encodeURIComponent(account.steamId)}/steam-login`,
        label: 'Get token with the Steam app',
        done: (status) => `Token saved.${validUntil(status)}`,
        refresh
    });
}

/*
    "Add account with the Steam app": the add-on logs in with the QR code, registers for Rust+
    notifications like the credential application does, and stores the account. The Discord member
    it belongs to gets the expiry messages; the bot drops accounts whose member left the server.
*/
function buildAddAccount(guildId, refresh) {
    const box = element('div', 'relay-token-add');
    box.append(element('p', 'relay-token-help',
        'Log in with the Steam account you play Rust on. No credential application is needed.'));

    const label = element('label', 'relay-token-help', 'Discord member this account belongs to');
    const select = element('select', 'relay-token-input');
    select.setAttribute('aria-label', 'Discord member this account belongs to');
    select.append(element('option', null, 'Loading members...'));
    select.disabled = true;
    label.append(select);

    api('GET', `/api/accounts/${encodeURIComponent(guildId)}/members`)
        .then(({ members }) => {
            select.replaceChildren();
            for (const member of members) {
                const option = element('option', null, member.owner ? `${member.name} (server owner)` : member.name);
                option.value = member.id;
                select.append(option);
            }
            select.disabled = members.length === 0;
            if (members.length === 0) select.append(element('option', null, 'No members found'));
        })
        .catch((error) => {
            select.replaceChildren(element('option', null, error.message));
        });

    box.append(label, buildQrLogin({
        base: `/api/accounts/${encodeURIComponent(guildId)}/steam-login`,
        label: 'Add account with the Steam app',
        getBody: () => {
            if (!select.value || select.disabled) throw new Error('Choose a Discord member first.');
            return { discordUserId: select.value };
        },
        done: (status) => (status.created
            ? `Account ${status.steamId} added.${validUntil(status)} Now pair your server in game (Rust+ menu, pair).`
            : `Account ${status.steamId} was already registered; its token was saved.${validUntil(status)}`),
        refresh
    }));
    return box;
}

async function saveToken(guildId, steamId, token) {
    const response = await fetch(url(`/api/credentials/${encodeURIComponent(guildId)}/${encodeURIComponent(steamId)}/token`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token })
    });
    if (response.status === 401) {
        window.location.href = 'login.html';
        throw new Error('Authentication required');
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || response.statusText);
    return body;
}

async function downloadUserscript(guildId, steamId, baseUrl) {
    const response = await fetch(url(`/api/credentials/${encodeURIComponent(guildId)}/${encodeURIComponent(steamId)}/userscript`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl })
    });
    if (response.status === 401) {
        window.location.href = 'login.html';
        throw new Error('Authentication required');
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || response.statusText);

    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([body.script], { type: 'text/javascript' }));
    link.download = body.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

function buildAccount(guildId, account, refresh, webuiPort, webuiLoginUrl) {
    const row = element('div', 'relay-token-account');
    const status = describe(account);

    const head = element('div', 'relay-token-head');
    head.append(
        element('span', 'relay-token-steam', account.steamId + (account.hoster ? ' (hoster)' : '')),
        element('span', status.problem ? 'relay-token-state relay-token-problem' : 'relay-token-state', status.text));

    const input = element('input', 'relay-token-input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.placeholder = 'Paste Rust+ auth token';
    input.setAttribute('aria-label', `Rust+ auth token for ${account.steamId}`);

    const button = element('button', 'relay-token-save', 'Save token');
    button.type = 'button';
    const message = element('div', 'relay-token-message');
    message.setAttribute('role', 'status');

    const submit = async () => {
        if (!input.value.trim()) return;
        button.disabled = true;
        message.className = 'relay-token-message';
        message.textContent = 'Saving...';
        try {
            await saveToken(guildId, account.steamId, input.value);
            input.value = '';
            message.textContent = 'Token saved.';
            await refresh();
        }
        catch (error) {
            message.className = 'relay-token-message relay-token-problem';
            message.textContent = error.message;
        }
        finally {
            button.disabled = false;
        }
    };
    button.addEventListener('click', submit);
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') submit(); });

    /* Automatic saving: a userscript with this account's push key. It talks to the add-on's own
       port directly, since the Facepunch page cannot reach Home Assistant ingress. */
    const auto = element('details', 'relay-token-auto');
    auto.append(element('summary', null, account.autoPush ? 'Automatic saving (installed)' : 'Automatic saving'));
    auto.append(element('p', 'relay-token-help',
        'Install Tampermonkey or Violentmonkey, then download and open this script. After that, logging in ' +
        'at the Facepunch login page saves the token here by itself. Downloading a new script replaces the old one.'));
    const facepunch = element('a', null, 'Facepunch login page');
    facepunch.href = webuiLoginUrl;
    facepunch.target = '_blank';
    facepunch.rel = 'noopener noreferrer';
    auto.append(facepunch);
    const address = element('input', 'relay-token-input');
    address.type = 'url';
    address.value = `http://${location.hostname}:${webuiPort}`;
    address.setAttribute('aria-label', 'Address of Rust++ as reachable from your browser');
    const download = element('button', 'relay-token-save', 'Download userscript');
    download.type = 'button';
    const autoMessage = element('div', 'relay-token-message');
    autoMessage.setAttribute('role', 'status');
    download.addEventListener('click', async () => {
        download.disabled = true;
        autoMessage.className = 'relay-token-message';
        autoMessage.textContent = '';
        try {
            await downloadUserscript(guildId, account.steamId, address.value);
            autoMessage.textContent = 'Downloaded. Open the file with your userscript manager to install it.';
            await refresh();
        }
        catch (error) {
            autoMessage.className = 'relay-token-message relay-token-problem';
            autoMessage.textContent = error.message;
        }
        finally {
            download.disabled = false;
        }
    });
    auto.append(address, download, autoMessage);

    row.append(head, buildSteamLogin(guildId, account, refresh), input, button, message, auto);
    return row;
}

async function render(panel) {
    const response = await fetch(url('/api/credentials'));
    if (response.status === 401) return;
    if (!response.ok) throw new Error(response.statusText);
    const data = await response.json();
    const guilds = data.guilds;

    /* Do not redraw while the user is typing a token. */
    if (panel.contains(document.activeElement) && ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (panel.querySelector('details[open]')) return;
    if (panel.querySelector('.relay-token-qr:not([hidden])') || panel.querySelector('.relay-token-steamlogin button:disabled')) return;


    const list = panel.querySelector('.relay-token-list');
    list.replaceChildren();

    if (guilds.length === 0) {
        list.append(element('p', 'relay-token-empty', 'The bot is not in any Discord server yet.'));
        return;
    }
    const refresh = () => render(panel);
    for (const guild of guilds) {
        const section = element('div', 'relay-token-guild');
        if (guilds.length > 1) section.append(element('h4', null, guild.guildName));
        for (const account of guild.accounts) {
            section.append(buildAccount(guild.guildId, account, refresh, data.webuiPort, data.loginUrl));
        }
        if (guild.accounts.length === 0) {
            section.append(element('p', 'relay-token-empty', 'No Rust+ account is registered yet.'));
            section.append(buildAddAccount(guild.guildId, refresh));
        }
        else {
            const more = element('details', 'relay-token-auto');
            more.append(element('summary', null, 'Add another Rust+ account'));
            more.append(buildAddAccount(guild.guildId, refresh));
            section.append(more);
        }
        list.append(section);
    }
}

function init() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;

    const refresh = () => render(panel).catch(() => { /* panel stays as it was */ });
    refresh();
    setInterval(refresh, REFRESH_MS);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
