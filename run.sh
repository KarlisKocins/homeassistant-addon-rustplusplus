#!/usr/bin/with-contenv bashio

# ==============================================================================
# RustPlusPlus Discord Bot Add-on for Home Assistant
# Starts the RustPlusPlus Discord bot
# ==============================================================================

# Set default log level
declare log_level

# ------------------------------------------------------------------------------
# Where the settings come from
#   Home Assistant: the add-on options, read through the Supervisor (bashio).
#   Standalone Docker (no Supervisor): environment variables named like the
#   options in upper case (DISCORD_TOKEN, MQTT_HOST, ...), or /data/options.json
#   with the same keys as the add-on options. See docs/docker.md.
# ------------------------------------------------------------------------------
STANDALONE=false
if [ -z "${SUPERVISOR_TOKEN:-}" ] && [ -z "${SUPERVISOR_API:-}" ]; then
    STANDALONE=true
fi

# Defaults for standalone mode (the add-on gets these from config.yaml)
declare -A STANDALONE_DEFAULTS=(
    [log_level]="info"
    [mqtt_port]="1883"
    [mqtt_discovery]="false"
    [webui_enabled]="true"
    [webui_port]="3001"
    [database_path]="/data/statistics.db"
    [positions_retention_days]="14"
    [rustplus_browser]="false"
)

opt() {
    local key="$1"
    if [ "${STANDALONE}" != "true" ]; then
        bashio::config "${key}"
        return
    fi
    local env_name="${key^^}"
    local value="${!env_name:-}"
    if [ -z "${value}" ] && [ -f /data/options.json ]; then
        value=$(jq -r --arg k "${key}" 'if .[$k] == null then empty else .[$k] | tostring end' /data/options.json 2>/dev/null)
    fi
    if [ -z "${value}" ]; then
        value="${STANDALONE_DEFAULTS[${key}]:-}"
    fi
    printf '%s' "${value}"
}

has_opt() {
    if [ "${STANDALONE}" != "true" ]; then
        bashio::config.has_value "$1"
        return
    fi
    [ -n "$(opt "$1")" ]
}

if [ "${STANDALONE}" = "true" ]; then
    export RPP_STANDALONE="true"
    bashio::log.info "No Home Assistant Supervisor found: running standalone, settings from environment variables or /data/options.json."
fi

# Get configuration
DISCORD_CLIENT_ID=$(opt 'discord_client_id')
DISCORD_TOKEN=$(opt 'discord_token')
LOG_LEVEL=$(opt 'log_level')

# Validate required configuration
if bashio::var.is_empty "${DISCORD_CLIENT_ID}"; then
    bashio::log.fatal "Discord Client ID is required but not provided!"
    bashio::exit.nok
fi

if bashio::var.is_empty "${DISCORD_TOKEN}"; then
    bashio::log.fatal "Discord Token is required but not provided!"
    bashio::exit.nok
fi

# Set environment variables
export RPP_DISCORD_CLIENT_ID="${DISCORD_CLIENT_ID}"
export RPP_DISCORD_TOKEN="${DISCORD_TOKEN}"
export RPP_LOG_LEVEL="${LOG_LEVEL}"

# MQTT Configuration
export RPP_MQTT_HOST=$(opt 'mqtt_host')
export RPP_MQTT_PORT=$(opt 'mqtt_port')
export RPP_MQTT_USERNAME=$(opt 'mqtt_username')
export RPP_MQTT_PASSWORD=$(opt 'mqtt_password')
export RPP_MQTT_DISCOVERY=$(opt 'mqtt_discovery')

# Player Tracking Configuration
if has_opt 'steam_api_key'; then
    export RPP_STEAM_API_KEY=$(opt 'steam_api_key')
fi
if has_opt 'battlemetrics_api_key'; then
    export RPP_BATTLEMETRICS_API_KEY=$(opt 'battlemetrics_api_key')
    bashio::log.info "BattleMetrics API key configured - player tracking enabled."
elif has_opt 'steam_api_key'; then
    bashio::log.info "No BattleMetrics API key - player trackers use Steam (who is playing Rust, not on which server). /players and the information channel player list need BattleMetrics."
else
    bashio::log.warning "No BattleMetrics or Steam API key set - player tracking, /players, /steam and the information channel player list will be unavailable."
fi

# Web UI & Database Configuration
if has_opt 'webui_enabled'; then
    export RPP_WEBUI_ENABLED=$(opt 'webui_enabled')
fi

if has_opt 'webui_port'; then
    export RPP_WEBUI_PORT=$(opt 'webui_port')
fi

if has_opt 'webui_password'; then
    export RPP_WEBUI_PASSWORD=$(opt 'webui_password')
else
    bashio::log.warning "webui_password is not set - the WebUI will generate a random access token; check the log below for it."
fi

if has_opt 'database_path'; then
    export RPP_DB_PATH=$(opt 'database_path')
fi

if has_opt 'positions_retention_days'; then
    export RPP_POSITIONS_RETENTION_DAYS=$(opt 'positions_retention_days')
fi

# Rust+ connection through the official web app in headless Chromium
if [ "$(opt 'rustplus_browser')" = "true" ]; then
    export RPP_RUSTPLUS_BROWSER="true"
    bashio::log.info "Rust+ connects through the official Rust+ web app (headless Chromium)."
fi

# Create target directories in persistent storage if they don't exist
mkdir -p /data/credentials /data/instances /data/logs /data/maps /data/icons

# Create symlinks to persistent storage
ln -sf /data/credentials /app/credentials
ln -sf /data/instances /app/instances
ln -sf /data/logs /app/logs
ln -sf /data/maps /app/maps
ln -sfn /data/icons /app/icons

# Set log level
bashio::log.info "Setting log level to: ${LOG_LEVEL}"

# Log startup information
bashio::log.info "Starting RustPlusPlus Discord Bot..."
bashio::log.info "Discord Client ID: ${DISCORD_CLIENT_ID}"
bashio::log.info "Data directory: /data"

# Change to app directory
cd /app || bashio::exit.nok

# Start the application
bashio::log.info "Launching RustPlusPlus..."
# --expose-gc: the memory log line runs a full GC and shows what is left (leak or not).
exec node --expose-gc /app/index.js