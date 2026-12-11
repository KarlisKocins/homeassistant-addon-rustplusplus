/*
    Home Assistant MQTT Discovery Integration
*/

const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const mqtt = require('mqtt');
const Path = require('path');

const HaLive = require('../util/haLive.js');

/* Kept small: the map goes over MQTT as one retained JPEG. */
const MAP_IMAGE_SIZE = 1024;

class HomeAssistant {
    constructor(client) {
        this.client = client;
        this.mqttClient = null;
        this.connected = false;
        this.discoveredEntities = new Set();

        /* Last payload per state topic, so a poll only publishes what changed. Cleared on every
           broker connect so retained values are written again. */
        this.lastPayloads = new Map();
        /* serverId -> Set of teammate steamIds with a published discovery config. */
        this.teamMembers = new Map();
        /* serverId -> Set of storage monitor entityIds with a "protected until" sensor. */
        this.toolCupboards = new Map();

        // Supervisor token for REST API
        this.supervisorToken = process.env.SUPERVISOR_TOKEN;
        this.baseUrl = 'http://supervisor/core/api';

        // MQTT Configuration
        this.mqttHost = process.env.RPP_MQTT_HOST || 'core-mosquitto';
        this.mqttPort = parseInt(process.env.RPP_MQTT_PORT) || 1883;
        this.mqttUsername = process.env.RPP_MQTT_USERNAME || '';
        this.mqttPassword = process.env.RPP_MQTT_PASSWORD || '';
        this.mqttDiscovery = process.env.RPP_MQTT_DISCOVERY !== 'false';

        // Discovery prefix
        this.discoveryPrefix = 'homeassistant';
        this.devicePrefix = 'rustplus';

        /* Bridge-wide availability. The broker publishes 'offline' here as our Last Will if the
           add-on dies without a clean disconnect, so entities stop showing stale state. */
        this.bridgeAvailabilityTopic = `${this.devicePrefix}/bridge/availability`;

        if (this.mqttDiscovery) {
            this.connectMqtt();
        } else {
            console.log('[HA] MQTT Discovery disabled.');
        }

        if (this.supervisorToken) {
            console.log('[HA] REST API integration enabled.');
        }

        console.log(`[HA] Home Assistant integration initialized. MQTT: ${this.mqttDiscovery ? 'Enabled' : 'Disabled'}`);
    }

    buildConnectOptions() {
        const options = {
            clientId: `rustplusplus_${Date.now()}`,
            clean: true,
            connectTimeout: 10000,
            reconnectPeriod: 5000,
            will: {
                topic: this.bridgeAvailabilityTopic,
                payload: 'offline',
                qos: 1,
                retain: true
            }
        };

        if (this.mqttUsername) {
            options.username = this.mqttUsername;
            options.password = this.mqttPassword;
        }

        return options;
    }

    connectMqtt() {
        const url = `mqtt://${this.mqttHost}:${this.mqttPort}`;
        console.log(`[HA] Connecting to MQTT broker at ${url}...`);

        this.mqttClient = mqtt.connect(url, this.buildConnectOptions());

        this.mqttClient.on('connect', () => {
            console.log('[HA] Connected to MQTT broker.');
            this.connected = true;
            this.lastPayloads.clear();
            this.teamMembers.clear();
            this.toolCupboards.clear();

            this.mqttClient.publish(this.bridgeAvailabilityTopic, 'online', { qos: 1, retain: true });

            // Subscribe to command topics for switches
            this.mqttClient.subscribe(`${this.devicePrefix}/+/+/set`, (err) => {
                if (err) {
                    console.error('[HA] Failed to subscribe to command topics:', err);
                } else {
                    console.log('[HA] Subscribed to switch command topics.');
                }
            });

            this.republishAllKnownEntities();
        });

        this.mqttClient.on('error', (err) => {
            console.error('[HA] MQTT error:', err.message);
        });

        this.mqttClient.on('close', () => {
            console.log('[HA] MQTT connection closed.');
            this.connected = false;
        });

        this.mqttClient.on('message', (topic, message) => {
            this.handleCommand(topic, message.toString());
        });
    }

    sanitizeServerId(serverId) {
        return `${serverId}`.replace(/[.:-]/g, '_');
    }

    getDeviceIdentifier(serverId) {
        return `rustplus_${this.sanitizeServerId(serverId)}`;
    }

    getEntityUniqueId(serverId, entityId) {
        const serverIdSanitized = `${serverId}`.replace(/\./g, '_');
        return `rustplus_${serverIdSanitized}_${entityId}`;
    }

    getServerAvailabilityTopic(serverId) {
        return `${this.devicePrefix}/${serverId}/availability`;
    }

    /**
     * Availability block shared by every discovery config. An entity is only available when both
     * the add-on itself and the Rust+ connection to its server are up ('all' mode), so entities go
     * unavailable in HA instead of keeping their last state forever.
     */
    getAvailabilityConfig(serverId) {
        return {
            availability: [
                { topic: this.bridgeAvailabilityTopic, payload_available: 'online', payload_not_available: 'offline' },
                {
                    topic: this.getServerAvailabilityTopic(serverId),
                    payload_available: 'online',
                    payload_not_available: 'offline'
                }
            ],
            availability_mode: 'all'
        };
    }

    /**
     * Mark a server's Rust+ connection as up or down. Every entity belonging to that server
     * follows it in Home Assistant.
     */
    publishServerAvailability(serverId, available) {
        if (!this.connected) return;

        this.mqttClient.publish(
            this.getServerAvailabilityTopic(serverId),
            available ? 'online' : 'offline',
            { qos: 1, retain: true }
        );
    }

    republishAllKnownEntities() {
        for (const [guildId, instance] of Object.entries(this.client.instances || {})) {
            if (!instance || !instance.serverList) continue;

            for (const serverId of Object.keys(instance.serverList)) {
                this.publishAllDevices(guildId, serverId, instance);
            }

            /* Required here, not at the top: authTokens needs the bot entry point, which is
               still loading when this module is first required. */
            const AuthTokens = require('../util/authTokens.js');
            for (const account of AuthTokens.listAccounts(guildId)) {
                AuthTokens.publishAccountHealth(guildId, account.steamId);
            }
        }
    }

    getAccountDeviceIdentifier(steamId) {
        return `rustplus_account_${steamId}`;
    }

    getAccountTokenStateTopic(steamId) {
        return `${this.devicePrefix}/account/${steamId}/token`;
    }

    /**
     * Rust+ auth token health of one Steam account: when the token expires, its status and a
     * problem flag that turns on once the token is expired, missing or was rejected by the relay.
     * These follow the bridge availability only; a token problem is exactly when no server is
     * connected, so tying them to a server connection would hide the problem they report.
     * health is { status, expiresAt (unix seconds or null), problem } from authTokens.
     */
    publishAccountHealth(steamId, health) {
        if (!this.connected) return;

        const deviceId = this.getAccountDeviceIdentifier(steamId);
        const stateTopic = this.getAccountTokenStateTopic(steamId);
        const device = {
            identifiers: [deviceId],
            name: `Rust+ account ${steamId}`,
            manufacturer: 'RustPlusPlus',
            model: 'Rust+ account'
        };
        const common = {
            state_topic: stateTopic,
            availability_topic: this.bridgeAvailabilityTopic,
            payload_available: 'online',
            payload_not_available: 'offline',
            device: device
        };

        const expiryId = `${deviceId}_token_expiry`;
        this.mqttClient.publish(`${this.discoveryPrefix}/sensor/${expiryId}/config`, JSON.stringify({
            ...common,
            name: 'Token expires',
            unique_id: expiryId,
            device_class: 'timestamp',
            entity_category: 'diagnostic',
            value_template: '{{ value_json.expires_at if value_json.expires_at else none }}'
        }), { retain: true });

        const statusId = `${deviceId}_token_status`;
        this.mqttClient.publish(`${this.discoveryPrefix}/sensor/${statusId}/config`, JSON.stringify({
            ...common,
            name: 'Token status',
            unique_id: statusId,
            icon: 'mdi:key-chain',
            entity_category: 'diagnostic',
            value_template: '{{ value_json.status }}'
        }), { retain: true });

        const problemId = `${deviceId}_token_problem`;
        this.mqttClient.publish(`${this.discoveryPrefix}/binary_sensor/${problemId}/config`, JSON.stringify({
            ...common,
            name: 'Token needs attention',
            unique_id: problemId,
            device_class: 'problem',
            payload_on: 'ON',
            payload_off: 'OFF',
            value_template: '{{ value_json.problem }}'
        }), { retain: true });

        const status = health.rejected ? 'rejected' : health.status;
        this.mqttClient.publish(stateTopic, JSON.stringify({
            expires_at: health.expiresAt ? new Date(health.expiresAt * 1000).toISOString() : null,
            status: status,
            problem: health.problem ? 'ON' : 'OFF'
        }), { retain: true });
    }

    removeAccountDiscovery(steamId) {
        if (!this.connected) return;

        const deviceId = this.getAccountDeviceIdentifier(steamId);
        for (const [component, name] of [
            ['sensor', 'token_expiry'], ['sensor', 'token_status'], ['binary_sensor', 'token_problem']]) {
            this.mqttClient.publish(
                `${this.discoveryPrefix}/${component}/${deviceId}_${name}/config`, '', { retain: true });
        }
        this.mqttClient.publish(this.getAccountTokenStateTopic(steamId), '', { retain: true });
    }

    /**
     * Handle incoming commands from Home Assistant
     */
    async handleCommand(topic, payload) {
        // Topic format: rustplus/{serverId}/{entityId}/set
        const parts = topic.split('/');
        if (parts.length !== 4 || parts[3] !== 'set') return;

        const serverId = parts[1];
        const entityId = parts[2];

        if (entityId === HaLive.TEAM_CHAT_ID) {
            this.sendTeamChat(serverId, payload);
            return;
        }

        const command = payload.toUpperCase();

        console.log(`[HA] Received command for ${serverId}/${entityId}: ${command}`);

        // Find the rustplus instance and toggle the switch
        for (const rustplus of Object.values(this.client.rustplusInstances || {})) {
            if (rustplus && rustplus.serverId === serverId && rustplus.isOperational) {
                const value = command === 'ON';
                try {
                    const response = await rustplus.turnSmartSwitchAsync(entityId, value);
                    if (await rustplus.isResponseValid(response)) {
                        console.log(`[HA] Switch ${entityId} turned ${command}`);
                        // State will be updated via the normal event flow
                    } else {
                        console.error(`[HA] Failed to turn switch ${entityId} ${command}`);
                    }
                } catch (error) {
                    /* An MQTT message callback must never produce an unhandled rejection */
                    console.error(`[HA] Error toggling switch ${entityId}: ${error.message}`);
                }
                return;
            }
        }

        console.warn(`[HA] No active server found for ${serverId}`);
    }

    /**
     * Publish discovery config for a Smart Switch
     */
    publishSwitchDiscovery(serverId, entityId, name, guildId) {
        if (!this.connected) return;

        const uniqueId = this.getEntityUniqueId(serverId, entityId);
        const topic = `${this.discoveryPrefix}/switch/${uniqueId}/config`;

        const config = {
            name: name,
            unique_id: uniqueId,
            command_topic: `${this.devicePrefix}/${serverId}/${entityId}/set`,
            state_topic: `${this.devicePrefix}/${serverId}/${entityId}/state`,
            payload_on: 'ON',
            payload_off: 'OFF',
            ...this.getAvailabilityConfig(serverId),
            device: {
                identifiers: [this.getDeviceIdentifier(serverId)],
                name: `Rust Server ${serverId}`,
                manufacturer: 'RustPlusPlus',
                model: 'Smart Switch'
            }
        };

        this.mqttClient.publish(topic, JSON.stringify(config), { retain: true });
        this.discoveredEntities.add(uniqueId);
        console.log(`[HA] Published discovery for switch: ${name} (${entityId})`);
    }

    /**
     * Publish discovery config for a Smart Alarm
     */
    publishAlarmDiscovery(serverId, entityId, name, guildId, deviceClass = 'safety') {
        if (!this.connected) return;

        const uniqueId = this.getEntityUniqueId(serverId, entityId);
        const topic = `${this.discoveryPrefix}/binary_sensor/${uniqueId}/config`;

        const config = {
            name: name,
            unique_id: uniqueId,
            state_topic: `${this.devicePrefix}/${serverId}/${entityId}/state`,
            payload_on: 'ON',
            payload_off: 'OFF',
            /* 'power' for an alarm in power-sensor mode (it stays ON while powered), else 'safety'. */
            device_class: deviceClass,
            ...this.getAvailabilityConfig(serverId),
            device: {
                identifiers: [this.getDeviceIdentifier(serverId)],
                name: `Rust Server ${serverId}`,
                manufacturer: 'RustPlusPlus',
                model: 'Smart Alarm'
            }
        };

        this.mqttClient.publish(topic, JSON.stringify(config), { retain: true });
        this.discoveredEntities.add(uniqueId);
        console.log(`[HA] Published discovery for alarm: ${name} (${entityId})`);
    }

    /**
     * Publish discovery config for a Storage Monitor
     */
    publishStorageMonitorDiscovery(serverId, entityId, name, guildId) {
        if (!this.connected) return;

        const uniqueId = this.getEntityUniqueId(serverId, entityId);
        const topic = `${this.discoveryPrefix}/sensor/${uniqueId}/config`;

        const config = {
            name: name,
            unique_id: uniqueId,
            state_topic: `${this.devicePrefix}/${serverId}/${entityId}/state`,
            /* value_json.items would be the dict's items() method in Jinja, not the list. */
            value_template: '{{ value_json.total if value_json.total is defined else none }}',
            unit_of_measurement: 'items',
            icon: 'mdi:package-variant-closed',
            json_attributes_topic: `${this.devicePrefix}/${serverId}/${entityId}/state`,
            ...this.getAvailabilityConfig(serverId),
            device: {
                identifiers: [this.getDeviceIdentifier(serverId)],
                name: `Rust Server ${serverId}`,
                manufacturer: 'RustPlusPlus',
                model: 'Storage Monitor'
            }
        };

        this.mqttClient.publish(topic, JSON.stringify(config), { retain: true });
        this.discoveredEntities.add(uniqueId);
        console.log(`[HA] Published discovery for storage monitor: ${name} (${entityId})`);
    }

    /**
     * Publish discovery config for the Server itself (Sensor for player count, name, etc)
     */
    publishServerDiscovery(serverId, serverName) {
        if (!this.connected) return;

        const deviceId = this.getDeviceIdentifier(serverId);

        const device = {
            identifiers: [deviceId],
            name: serverName || `Rust Server ${serverId}`,
            manufacturer: 'RustPlusPlus',
            model: 'Rust Server'
        };

        const availability = this.getAvailabilityConfig(serverId);

        // Player Count Sensor
        const playersUniqueId = `${deviceId}_players`;
        const playersTopic = `${this.discoveryPrefix}/sensor/${playersUniqueId}/config`;
        const playersConfig = {
            name: `Player Count`,
            unique_id: playersUniqueId,
            state_topic: `${this.devicePrefix}/${serverId}/info/state`,
            value_template: '{{ value_json.players }}',
            unit_of_measurement: 'players',
            icon: 'mdi:account-group',
            ...availability,
            device: device
        };
        this.mqttClient.publish(playersTopic, JSON.stringify(playersConfig), { retain: true });

        // Max Players Sensor
        const maxPlayersUniqueId = `${deviceId}_max_players`;
        const maxPlayersTopic = `${this.discoveryPrefix}/sensor/${maxPlayersUniqueId}/config`;
        const maxPlayersConfig = {
            name: `Max Players`,
            unique_id: maxPlayersUniqueId,
            state_topic: `${this.devicePrefix}/${serverId}/info/state`,
            value_template: '{{ value_json.maxPlayers }}',
            unit_of_measurement: 'players',
            icon: 'mdi:account-multiple-plus',
            ...availability,
            device: device
        };
        this.mqttClient.publish(maxPlayersTopic, JSON.stringify(maxPlayersConfig), { retain: true });

        // Queued Players Sensor
        const queuedUniqueId = `${deviceId}_queued`;
        const queuedTopic = `${this.discoveryPrefix}/sensor/${queuedUniqueId}/config`;
        const queuedConfig = {
            name: `Queued Players`,
            unique_id: queuedUniqueId,
            state_topic: `${this.devicePrefix}/${serverId}/info/state`,
            value_template: '{{ value_json.queuedPlayers }}',
            unit_of_measurement: 'players',
            icon: 'mdi:human-queue',
            ...availability,
            device: device
        };
        this.mqttClient.publish(queuedTopic, JSON.stringify(queuedConfig), { retain: true });

        console.log(`[HA] Published discovery for server info: ${serverName}`);
    }

    /**
     * Update server info via MQTT
     */
    publishServerInfo(serverId, info) {
        if (!this.connected) return;

        const topic = `${this.devicePrefix}/${serverId}/info/state`;
        const payload = JSON.stringify({
            name: info.name,
            players: info.players,
            maxPlayers: info.maxPlayers,
            queuedPlayers: info.queuedPlayers
        });

        this.mqttClient.publish(topic, payload, { retain: true });
    }

    /**
     * Update entity state via MQTT
     */
    publishState(serverId, entityId, state) {
        if (!this.connected) return;

        const topic = `${this.devicePrefix}/${serverId}/${entityId}/state`;
        const payload = typeof state === 'object' ? JSON.stringify(state) : state;

        this.mqttClient.publish(topic, payload, { retain: true });
    }

    /**
     * Remove entity discovery (when device is deleted)
     */
    removeDiscovery(serverId, entityId, type = 'switch') {
        if (!this.connected) return;

        const uniqueId = this.getEntityUniqueId(serverId, entityId);
        const topic = `${this.discoveryPrefix}/${type}/${uniqueId}/config`;

        this.mqttClient.publish(topic, '', { retain: true }); // Empty payload removes
        this.mqttClient.publish(`${this.devicePrefix}/${serverId}/${entityId}/state`, '', { retain: true });
        this.discoveredEntities.delete(uniqueId);
        this.lastPayloads.delete(`${this.devicePrefix}/${serverId}/${entityId}/state`);
        if (type === 'sensor') this.removeToolCupboard(serverId, entityId);
        console.log(`[HA] Removed discovery for ${type}: ${entityId}`);
    }

    removeServerDiscovery(serverId) {
        if (!this.connected) return;

        const deviceId = this.getDeviceIdentifier(serverId);
        const topicBase = `${this.discoveryPrefix}/sensor`;

        this.mqttClient.publish(`${topicBase}/${deviceId}_players/config`, '', { retain: true });
        this.mqttClient.publish(`${topicBase}/${deviceId}_max_players/config`, '', { retain: true });
        this.mqttClient.publish(`${topicBase}/${deviceId}_queued/config`, '', { retain: true });
        this.mqttClient.publish(`${this.devicePrefix}/${serverId}/info/state`, '', { retain: true });
        this.mqttClient.publish(this.getServerAvailabilityTopic(serverId), '', { retain: true });
        this.removeLiveDiscovery(serverId);

        console.log(`[HA] Removed discovery for server info: ${serverId}`);
    }

    /**
     * Publish all devices for a server (called on connect)
     */
    publishAllDevices(guildId, serverId, instance) {
        if (!this.connected) {
            console.log(`[HA] Cannot publish devices: MQTT not connected.`);
            return;
        }
        if (!instance.serverList[serverId]) {
            console.log(`[HA] Cannot publish devices: Server ${serverId} not found in instance.`);
            return;
        }

        console.log(`[HA] Publishing all devices for server ${serverId}`);

        const server = instance.serverList[serverId];
        const rustplus = this.client.rustplusInstances[guildId];
        const serverConnected = !!(rustplus && rustplus.serverId === serverId && rustplus.isOperational);

        /* Publish availability before the discovery configs so HA never sees an entity whose
           availability topic has no retained value yet. */
        this.publishServerAvailability(serverId, serverConnected);

        // Publish server info
        this.publishServerDiscovery(serverId, server.title);
        if (rustplus && rustplus.serverId === serverId && rustplus.info) {
            this.publishServerInfo(serverId, rustplus.info);
        }

        // Clock, team, events, team chat and map
        this.publishLiveDiscovery(serverId, server.title);
        if (serverConnected) {
            this.publishLive(rustplus);
            this.publishMapImage(serverId, guildId);
        }

        // Publish switches
        for (const [entityId, data] of Object.entries(server.switches || {})) {
            this.publishSwitchDiscovery(serverId, entityId, data.name, guildId);
            this.publishState(serverId, entityId, data.active ? 'ON' : 'OFF');
        }

        // Publish alarms
        for (const [entityId, data] of Object.entries(server.alarms || {})) {
            this.publishAlarmDiscovery(serverId, entityId, data.name, guildId,
                require('../util/alarmModes.js').haDeviceClass(data));
            this.publishState(serverId, entityId, data.active ? 'ON' : 'OFF');
        }

        // Publish storage monitors
        for (const [entityId, data] of Object.entries(server.storageMonitors || {})) {
            this.publishStorageMonitorDiscovery(serverId, entityId, data.name, guildId);
            if (rustplus && rustplus.serverId === serverId && rustplus.storageMonitors?.[entityId]) {
                this.publishState(serverId, entityId, HaLive.storageState(rustplus.storageMonitors[entityId]));
            }
        }

        console.log(`[HA] Published all devices for server ${serverId}`);
    }

    /* ------------------------------------------------------------ live entities */

    getLiveTopic(serverId, name) {
        return `${this.devicePrefix}/${serverId}/${name}`;
    }

    getServerDevice(serverId, serverName) {
        return {
            identifiers: [this.getDeviceIdentifier(serverId)],
            name: serverName || `Rust Server ${serverId}`,
            manufacturer: 'RustPlusPlus',
            model: 'Rust Server'
        };
    }

    /* Publish only when the payload differs from the last one on that topic. */
    publishIfChanged(topic, payload, options = { retain: true }) {
        const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
        if (this.lastPayloads.get(topic) === text) return false;
        this.lastPayloads.set(topic, text);
        this.mqttClient.publish(topic, text, options);
        return true;
    }

    /* The per-server entities that are not smart devices, as [component, objectId, config]. */
    liveDiscoveryConfigs(serverId, serverName) {
        const deviceId = this.getDeviceIdentifier(serverId);
        const device = this.getServerDevice(serverId, serverName);
        const availability = this.getAvailabilityConfig(serverId);
        const liveTopic = this.getLiveTopic(serverId, 'live/state');
        const live = { state_topic: liveTopic, ...availability, device: device };

        return [
            ['sensor', `${deviceId}_ingame_time`, {
                ...live, name: 'In-game time', icon: 'mdi:clock-outline',
                value_template: '{{ value_json.time }}',
                json_attributes_topic: liveTopic,
                json_attributes_template: '{{ {"sunrise": value_json.sunrise, "sunset": value_json.sunset} | tojson }}'
            }],
            ['binary_sensor', `${deviceId}_night`, {
                ...live, name: 'Night', icon: 'mdi:weather-night',
                payload_on: 'ON', payload_off: 'OFF',
                value_template: '{{ value_json.night }}'
            }],
            ['sensor', `${deviceId}_next_day_night`, {
                ...live, name: 'Next sunrise or sunset', device_class: 'timestamp',
                value_template: '{{ value_json.next_change if value_json.next_change else none }}',
                json_attributes_topic: liveTopic,
                json_attributes_template: '{{ {"next_phase": value_json.next_phase} | tojson }}'
            }],
            ['sensor', `${deviceId}_wipe_started`, {
                ...live, name: 'Wipe started', device_class: 'timestamp', icon: 'mdi:calendar-refresh',
                value_template: '{{ value_json.wipe_started if value_json.wipe_started else none }}'
            }],
            ['sensor', `${deviceId}_team_online`, {
                ...live, name: 'Teammates online', icon: 'mdi:account-group-outline',
                state_class: 'measurement',
                value_template: '{{ value_json.team_online }}',
                json_attributes_topic: liveTopic,
                json_attributes_template: '{{ {"team_size": value_json.team_size} | tojson }}'
            }],
            /* Follows the add-on only, not the server: it is how a dashboard shows the server is down. */
            ['binary_sensor', `${deviceId}_connected`, {
                name: 'Rust+ connected', device_class: 'connectivity', entity_category: 'diagnostic',
                state_topic: this.getServerAvailabilityTopic(serverId),
                payload_on: 'online', payload_off: 'offline',
                availability_topic: this.bridgeAvailabilityTopic,
                payload_available: 'online', payload_not_available: 'offline',
                device: device
            }],
            ['event', `${deviceId}_raid`, {
                name: 'Raid', icon: 'mdi:alarm-light',
                state_topic: this.getLiveTopic(serverId, 'events/raid'),
                event_types: HaLive.RAID_EVENT_TYPES, ...availability, device: device
            }],
            ['event', `${deviceId}_team_event`, {
                name: 'Team', icon: 'mdi:account-group',
                state_topic: this.getLiveTopic(serverId, 'events/team'),
                event_types: HaLive.TEAM_EVENT_TYPES, ...availability, device: device
            }],
            ['event', `${deviceId}_team_message`, {
                name: 'Team chat message', icon: 'mdi:message-text',
                state_topic: this.getLiveTopic(serverId, 'events/chat'),
                event_types: HaLive.CHAT_EVENT_TYPES, ...availability, device: device
            }],
            ['event', `${deviceId}_camera_player`, {
                name: 'Camera player spotted', icon: 'mdi:cctv',
                state_topic: this.getLiveTopic(serverId, 'events/camera'),
                event_types: HaLive.CAMERA_EVENT_TYPES, ...availability, device: device
            }],
            ['image', `${deviceId}_camera_alert`, {
                name: 'Camera alert picture', icon: 'mdi:cctv',
                image_topic: this.getLiveTopic(serverId, 'camera/image'),
                content_type: 'image/png', ...availability, device: device
            }],
            ['notify', `${deviceId}_team_chat`, {
                name: 'Team chat', icon: 'mdi:message-arrow-right',
                command_topic: `${this.devicePrefix}/${serverId}/${HaLive.TEAM_CHAT_ID}/set`,
                ...availability, device: device
            }],
            ['image', `${deviceId}_map`, {
                name: 'Map', icon: 'mdi:map',
                image_topic: this.getLiveTopic(serverId, 'map/image'),
                content_type: 'image/jpeg', ...availability, device: device
            }]
        ];
    }

    publishLiveDiscovery(serverId, serverName) {
        if (!this.connected) return;
        for (const [component, objectId, config] of this.liveDiscoveryConfigs(serverId, serverName)) {
            this.publishIfChanged(`${this.discoveryPrefix}/${component}/${objectId}/config`,
                { ...config, unique_id: objectId });
        }
    }

    removeLiveDiscovery(serverId) {
        if (!this.connected) return;
        for (const [component, objectId] of this.liveDiscoveryConfigs(serverId, null)) {
            const topic = `${this.discoveryPrefix}/${component}/${objectId}/config`;
            this.lastPayloads.delete(topic);
            this.mqttClient.publish(topic, '', { retain: true });
        }
        for (const name of ['live/state', 'map/image', 'camera/image']) {
            const topic = this.getLiveTopic(serverId, name);
            this.lastPayloads.delete(topic);
            this.mqttClient.publish(topic, '', { retain: true });
        }
        for (const steamId of this.teamMembers.get(serverId) || []) this.removeTeamMember(serverId, steamId);
        for (const entityId of this.toolCupboards.get(serverId) || []) this.removeToolCupboard(serverId, entityId);
        this.publishBasePower(serverId, null, null);
    }

    getBasePowerIds(serverId) {
        const objectId = `${this.getDeviceIdentifier(serverId)}_base_power`;
        return {
            objectId: objectId,
            configTopic: `${this.discoveryPrefix}/binary_sensor/${objectId}/config`,
            stateTopic: this.getLiveTopic(serverId, 'power/state')
        };
    }

    /**
     * The "Base power" binary sensor (util/basePower.js). `payload` is BasePower.haPayload(), or null
     * while the sensor is turned off, which removes the entity. Unknown (state null) while no counted
     * device answers; unavailable with the server, like every server entity.
     */
    publishBasePower(serverId, serverName, payload) {
        if (!this.connected || !serverId) return;
        const ids = this.getBasePowerIds(serverId);
        if (!payload) {
            if (this.publishIfChanged(ids.configTopic, '')) this.mqttClient.publish(ids.stateTopic, '', { retain: true });
            this.lastPayloads.delete(ids.stateTopic);
            return;
        }
        this.publishIfChanged(ids.configTopic, {
            name: 'Base power', unique_id: ids.objectId, device_class: 'power',
            state_topic: ids.stateTopic,
            value_template: '{{ value_json.state if value_json.state else none }}',
            payload_on: 'ON', payload_off: 'OFF',
            json_attributes_topic: ids.stateTopic,
            ...this.getAvailabilityConfig(serverId),
            device: this.getServerDevice(serverId, serverName)
        });
        this.publishIfChanged(ids.stateTopic, payload);
    }

    getTeamMemberIds(serverId, steamId) {
        const objectId = `${this.getDeviceIdentifier(serverId)}_team_${steamId}`;
        return {
            objectId: objectId,
            configTopic: `${this.discoveryPrefix}/sensor/${objectId}/config`,
            stateTopic: this.getLiveTopic(serverId, `team/${steamId}/state`)
        };
    }

    publishTeamMember(serverId, serverName, player, leaderSteamId, now = Date.now()) {
        const ids = this.getTeamMemberIds(serverId, player.steamId);
        this.publishIfChanged(ids.configTopic, {
            name: player.name,
            unique_id: ids.objectId,
            icon: 'mdi:account',
            device_class: 'enum',
            options: HaLive.TEAM_STATES,
            state_topic: ids.stateTopic,
            value_template: '{{ value_json.state }}',
            json_attributes_topic: ids.stateTopic,
            ...this.getAvailabilityConfig(serverId),
            device: this.getServerDevice(serverId, serverName)
        });
        /* `updated` changes every poll; leave it out of the comparison. */
        const state = HaLive.teamMemberState(player, leaderSteamId, now);
        const { updated, ...compare } = state;
        const key = JSON.stringify(compare);
        if (this.lastPayloads.get(`${ids.stateTopic}#cmp`) === key) return;
        this.lastPayloads.set(`${ids.stateTopic}#cmp`, key);
        this.mqttClient.publish(ids.stateTopic, JSON.stringify(state), { retain: true });

        if (!this.teamMembers.has(serverId)) this.teamMembers.set(serverId, new Set());
        this.teamMembers.get(serverId).add(`${player.steamId}`);
    }

    removeTeamMember(serverId, steamId) {
        const ids = this.getTeamMemberIds(serverId, steamId);
        for (const topic of [ids.configTopic, ids.stateTopic]) {
            this.lastPayloads.delete(topic);
            this.mqttClient.publish(topic, '', { retain: true });
        }
        this.lastPayloads.delete(`${ids.stateTopic}#cmp`);
        if (this.teamMembers.has(serverId)) this.teamMembers.get(serverId).delete(`${steamId}`);
    }

    getToolCupboardIds(serverId, entityId) {
        const objectId = `${this.getEntityUniqueId(serverId, entityId)}_protected_until`;
        return {
            objectId: objectId,
            configTopic: `${this.discoveryPrefix}/sensor/${objectId}/config`,
            stateTopic: `${this.devicePrefix}/${serverId}/${entityId}/upkeep`
        };
    }

    publishToolCupboard(serverId, serverName, entityId, entity, state, now = Date.now()) {
        const upkeep = HaLive.toolCupboardState(entity, state, now);
        if (!upkeep) return;
        const ids = this.getToolCupboardIds(serverId, entityId);
        this.publishIfChanged(ids.configTopic, {
            name: `${entity.name} protected until`,
            unique_id: ids.objectId,
            device_class: 'timestamp',
            icon: 'mdi:shield-home',
            state_topic: ids.stateTopic,
            value_template: '{{ value_json.protected_until if value_json.protected_until else none }}',
            json_attributes_topic: ids.stateTopic,
            ...this.getAvailabilityConfig(serverId),
            device: this.getServerDevice(serverId, serverName)
        });
        this.publishIfChanged(ids.stateTopic, upkeep);

        if (!this.toolCupboards.has(serverId)) this.toolCupboards.set(serverId, new Set());
        this.toolCupboards.get(serverId).add(`${entityId}`);
    }

    removeToolCupboard(serverId, entityId) {
        const ids = this.getToolCupboardIds(serverId, entityId);
        for (const topic of [ids.configTopic, ids.stateTopic]) {
            this.lastPayloads.delete(topic);
            this.mqttClient.publish(topic, '', { retain: true });
        }
        if (this.toolCupboards.has(serverId)) this.toolCupboards.get(serverId).delete(`${entityId}`);
    }

    /**
     * Everything that changes while connected: clock, team, Tool Cupboards and storage totals.
     * Called after every poll; only changed payloads go out.
     */
    publishLive(rustplus, now = Date.now()) {
        if (!this.connected || !rustplus || !rustplus.serverId) return;
        const serverId = rustplus.serverId;
        const instance = this.client.getInstance ? this.client.getInstance(rustplus.guildId) :
            (this.client.instances || {})[rustplus.guildId];
        const server = instance && instance.serverList ? instance.serverList[serverId] : null;
        if (!server) return;
        const serverName = server.title;

        this.publishLiveDiscovery(serverId, serverName);

        let secondsTillChange = null;
        try {
            secondsTillChange = rustplus.time ? rustplus.time.getSecondsTillDayOrNight() : null;
        }
        catch (e) {
            secondsTillChange = null;
        }
        const live = HaLive.serverState(rustplus.time, secondsTillChange, rustplus.info, rustplus.team, now);
        /* next_change moves by a few seconds every poll; round it so the topic is not rewritten each time. */
        if (live.next_change) {
            live.next_change = new Date(Math.round(Date.parse(live.next_change) / 60000) * 60000).toISOString();
        }
        this.publishIfChanged(this.getLiveTopic(serverId, 'live/state'), live);

        if (rustplus.team && Array.isArray(rustplus.team.players)) {
            const current = new Set();
            for (const player of rustplus.team.players) {
                current.add(`${player.steamId}`);
                this.publishTeamMember(serverId, serverName, player, rustplus.team.leaderSteamId, now);
            }
            for (const steamId of [...(this.teamMembers.get(serverId) || [])]) {
                if (!current.has(steamId)) this.removeTeamMember(serverId, steamId);
            }
        }

        for (const [entityId, entity] of Object.entries(server.storageMonitors || {})) {
            const state = rustplus.storageMonitors ? rustplus.storageMonitors[entityId] : null;
            if (!state) continue;
            this.publishIfChanged(`${this.devicePrefix}/${serverId}/${entityId}/state`, HaLive.storageState(state));
            if (HaLive.isToolCupboard(entity, state)) {
                this.publishToolCupboard(serverId, serverName, entityId, entity, state, now);
            }
        }
    }

    publishLiveEvent(serverId, kind, eventType, attrs = {}) {
        if (!this.connected || !serverId) return;
        this.mqttClient.publish(this.getLiveTopic(serverId, `events/${kind}`),
            JSON.stringify(HaLive.eventPayload(eventType, attrs)), { retain: false });
    }

    /* kind 'raid' (started, ended), 'team' (died, came_online, ...) or 'chat' (message). */
    publishRaidEvent(serverId, eventType, attrs) { this.publishLiveEvent(serverId, 'raid', eventType, attrs); }
    publishTeamEvent(serverId, eventType, attrs) { this.publishLiveEvent(serverId, 'team', eventType, attrs); }
    publishChatEvent(serverId, attrs) { this.publishLiveEvent(serverId, 'chat', 'message', attrs); }

    /* Camera alerts: the picture first (image entity), then the event. */
    publishCameraAlert(serverId, png, attrs) {
        if (!this.connected || !serverId) return;
        if (png) this.mqttClient.publish(this.getLiveTopic(serverId, 'camera/image'), png, { retain: true });
        this.publishLiveEvent(serverId, 'camera', 'player_spotted', attrs);
    }

    /* The server map (with monument icons, as on Discord) as a small JPEG for the image entity. */
    async publishMapImage(serverId, guildId) {
        if (!this.connected) return;
        const file = Path.join(__dirname, '..', '..', 'maps', `${guildId}_map_full.png`);
        if (!fs.existsSync(file)) return;
        try {
            const { Jimp } = require('jimp');
            const image = await Jimp.read(file);
            if (image.bitmap.width > MAP_IMAGE_SIZE) image.resize({ w: MAP_IMAGE_SIZE });
            const buffer = await image.getBuffer('image/jpeg', { quality: 80 });
            const topic = this.getLiveTopic(serverId, 'map/image');
            const hash = crypto.createHash('sha1').update(buffer).digest('hex');
            if (this.lastPayloads.get(topic) === hash) return;
            this.lastPayloads.set(topic, hash);
            this.mqttClient.publish(topic, buffer, { retain: true });
        }
        catch (e) {
            console.error(`[HA] Could not publish the map image: ${e.message}`);
        }
    }

    /* A message from the Home Assistant "Team chat" notify entity, sent to the in-game team chat. */
    sendTeamChat(serverId, text) {
        const message = `${text}`.trim();
        if (!message) return;
        for (const rustplus of Object.values(this.client.rustplusInstances || {})) {
            if (rustplus && rustplus.serverId === serverId && rustplus.isOperational) {
                rustplus.sendInGameMessage(message);
                console.log(`[HA] Team chat message sent from Home Assistant to ${serverId}`);
                return;
            }
        }
        console.warn(`[HA] Team chat message dropped, ${serverId} is not connected`);
    }

    /**
     * Announce 'offline' and close the broker connection cleanly. A clean DISCONNECT suppresses
     * the Last Will, so the payload has to be published explicitly here.
     */
    async shutdown() {
        if (!this.mqttClient) return;

        if (this.connected) {
            await new Promise(resolve => {
                this.mqttClient.publish(
                    this.bridgeAvailabilityTopic,
                    'offline',
                    { qos: 1, retain: true },
                    () => resolve()
                );
            });
        }

        this.connected = false;
        await new Promise(resolve => this.mqttClient.end(false, {}, () => resolve()));
        console.log('[HA] MQTT connection closed cleanly.');
    }

    /**
     * Fires an event to Home Assistant via REST API (legacy, kept for compatibility)
     */
    async publishEvent(eventType, data) {
        if (this.supervisorToken) {
            try {
                await axios.post(
                    `${this.baseUrl}/events/rustplus_${eventType}`,
                    data,
                    {
                        headers: {
                            'Authorization': `Bearer ${this.supervisorToken}`,
                            'Content-Type': 'application/json'
                        }
                    }
                );
            } catch (error) {
                // Silently fail for events, MQTT is primary
            }
        }

        // Also publish state via MQTT if applicable
        if (data.entityId && data.value !== undefined) {
            const hasServerParts = data.serverIp && data.port !== undefined && data.port !== null;
            const serverId = data.serverId || (hasServerParts ? `${data.serverIp}-${data.port}` : null);
            if (!serverId) return;
            let stateValue = typeof data.value === 'boolean' ? (data.value ? 'ON' : 'OFF') : data.value;
            if (data.type === 'storage_monitor') stateValue = HaLive.storageState(data.value);
            this.publishState(serverId, data.entityId, stateValue);
        }
    }
}

module.exports = HomeAssistant;
