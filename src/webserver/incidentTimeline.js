/*
    The raid incident timeline for the WebUI (/api/incidents/:guildId): the open incident and the
    finished ones (server.incidentHistory), without Discord ids, plus the names of the lost items.
*/

function publicIncident(incident) {
    if (!incident) return null;
    return {
        id: incident.id,
        startedAt: incident.startedAt,
        lastTrigger: incident.lastTrigger,
        endedAt: incident.endedAt || null,
        alarms: Object.values(incident.alarms || {}).map(a => ({ name: a.name, location: a.location, triggers: a.triggers })),
        responders: (incident.responders || []).map(r => r.name),
        deaths: incident.deaths || [],
        lost: [],
        events: (incident.events || []).map(e => ({ at: e.at, type: e.type, text: e.text, items: e.items }))
    };
}

function itemNames(client, entries) {
    const names = {};
    for (const entry of entries) {
        for (const list of [entry.lost || [], entry.events || []]) {
            for (const item of list) {
                for (const id of Object.keys(item.items || {})) {
                    if (names[id]) continue;
                    try {
                        names[id] = client.items.getName(id) || id;
                    }
                    catch (e) {
                        names[id] = id;
                    }
                }
            }
        }
    }
    return names;
}

function build(client, server, serverId) {
    const active = server.incident && !server.incident.endedAt ? publicIncident(server.incident) : null;
    const history = Array.isArray(server.incidentHistory) ? server.incidentHistory : [];
    return {
        serverId: serverId,
        title: server.title,
        active: active,
        history: history,
        itemNames: itemNames(client, active ? [active, ...history] : history)
    };
}

module.exports = { build, publicIncident };
