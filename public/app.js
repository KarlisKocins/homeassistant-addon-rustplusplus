import { APIClient } from './js/api-client.js';
import { AuthManager } from './js/auth-manager.js';
import { LanguageManager } from './js/language_manager.js';
import { NotificationManager } from './js/notifications.js';
import { SwitchesModalManager } from './js/switches-modal.js';
import { DevicesModalManager } from './js/devices-modal.js';
import { HaModalManager } from './js/ha-modal.js';
import { CameraModalManager } from './js/camera-modal.js';
import { TrackersModalManager } from './js/trackers-modal.js';
import { MapReplay } from './js/map-replay.js';
import { AchievementManager } from './js/achievements.js';

export class RustPlusWebUI {
    constructor() {
        this.socket = null;
        this.currentGuildId = null;
        this.serverData = null;
        this.mapImage = null;

        // Initialize API client
        this.apiClient = new APIClient();

        // Initialize global authentication manager
        this.authManager = new AuthManager(this.apiClient);

        // Statistics manager
        this.statisticsManager = null;

        // Map replay system
        this.mapReplay = null;

        // Player colors (persistent across sessions)
        this.playerColors = {};
        this.playerColorRequestKey = '';

        // Trail duration setting (in milliseconds) - default 10 minutes
        this.trailDuration = parseInt(localStorage.getItem('trailDuration')) || 600000;

        // Monument display names (the map icons come from js/map/monument-icons.js)
        this.monumentNames = {
            // Base names
            'airfield': { name: 'Airfield' },
            'arctic_base': { name: 'Arctic Research Base' },
            'arctic_base_a': { name: 'Arctic Research Base' },
            'bandit_camp': { name: 'Bandit Camp' },
            'dome': { name: 'The Dome' },
            'excavator': { name: 'Giant Excavator Pit' },
            'gas_station': { name: 'Gas Station' },
            'harbor': { name: 'Harbor' },
            'junkyard': { name: 'Junkyard' },
            'large_oil_rig': { name: 'Large Oil Rig' },
            'launch_site': { name: 'Launch Site' },
            'launchsite': { name: 'Launch Site' },
            'lighthouse': { name: 'Lighthouse' },
            'military_tunnel': { name: 'Military Tunnels' },
            'military_tunnels': { name: 'Military Tunnels' },
            'missile_silo_monument': { name: 'Missile Silo' },
            'mining_outpost': { name: 'Mining Outpost' },
            'mining_quarry': { name: 'Mining Quarry' },
            'outpost': { name: 'Outpost' },
            'power_plant': { name: 'Power Plant' },
            'quarry': { name: 'Quarry' },
            'ranch': { name: 'Ranch' },
            'sewer_branch': { name: 'Sewer Branch' },
            'sewer': { name: 'Sewer Branch' },
            'small_oil_rig': { name: 'Small Oil Rig' },
            'oil_rig_small': { name: 'Small Oil Rig' },
            'supermarket': { name: 'Abandoned Supermarket' },
            'abandoned_supermarket': { name: 'Abandoned Supermarket' },
            'satellite': { name: 'Satellite Dish' },
            'satellite_dish': { name: 'Satellite Dish' },
            'train_tunnel': { name: 'Train Tunnel' },
            'train_yard': { name: 'Train Yard' },
            'trainyard': { name: 'Train Yard' },
            'underwater_lab': { name: 'Underwater Lab' },
            'water_treatment': { name: 'Water Treatment Plant' },
            'water_treatment_plant': { name: 'Water Treatment Plant' },
            'water_well': { name: 'Water Well' },
            'fishing_village': { name: 'Fishing Village' },
            'large_fishing_village': { name: 'Large Fishing Village' },
            'stable': { name: 'Stable' },
            'stables': { name: 'Stables' },
            'stables_a': { name: 'Ranch' },
            'stables_b': { name: 'Large Barn' },

            // Display name variants (with _display_name suffix)
            'airfield_display_name': { name: 'Airfield' },
            'arctic_base_display_name': { name: 'Arctic Research Base' },
            'arctic_base_a_display_name': { name: 'Arctic Research Base' },
            'bandit_camp_display_name': { name: 'Bandit Camp' },
            'dome_display_name': { name: 'The Dome' },
            'dome_monument_name': { name: 'The Dome' },
            'excavator_display_name': { name: 'Giant Excavator Pit' },
            'gas_station_display_name': { name: 'Gas Station' },
            'harbor_display_name': { name: 'Harbor' },
            'harbor_1_display_name': { name: 'Harbor' },
            'harbor_2_display_name': { name: 'Harbor' },
            'junkyard_display_name': { name: 'Junkyard' },
            'large_oil_rig_display_name': { name: 'Large Oil Rig' },
            'launch_site_display_name': { name: 'Launch Site' },
            'lighthouse_display_name': { name: 'Lighthouse' },
            'military_tunnel_display_name': { name: 'Military Tunnels' },
            'military_tunnels_display_name': { name: 'Military Tunnels' },
            'missile_silo_monument_display_name': { name: 'Missile Silo' },
            'mining_outpost_display_name': { name: 'Mining Outpost' },
            'mining_quarry_display_name': { name: 'Mining Quarry' },
            'outpost_display_name': { name: 'Outpost' },
            'power_plant_display_name': { name: 'Power Plant' },
            'quarry_display_name': { name: 'Quarry' },
            'ranch_display_name': { name: 'Ranch' },
            'sewer_branch_display_name': { name: 'Sewer Branch' },
            'sewer_display_name': { name: 'Sewer Branch' },
            'small_oil_rig_display_name': { name: 'Small Oil Rig' },
            'oil_rig_small_display_name': { name: 'Small Oil Rig' },
            'supermarket_display_name': { name: 'Abandoned Supermarket' },
            'abandoned_supermarket_display_name': { name: 'Abandoned Supermarket' },
            'satellite_display_name': { name: 'Satellite Dish' },
            'satellite_dish_display_name': { name: 'Satellite Dish' },
            'train_tunnel_display_name': { name: 'Train Tunnel' },
            'train_tunnel_link_display_name': { name: 'Train Tunnel' },
            'train_yard_display_name': { name: 'Train Yard' },
            'trainyard_display_name': { name: 'Train Yard' },
            'underwater_lab_display_name': { name: 'Underwater Lab' },
            'water_treatment_display_name': { name: 'Water Treatment Plant' },
            'water_treatment_plant_display_name': { name: 'Water Treatment Plant' },
            'water_well_display_name': { name: 'Water Well' },
            'fishing_village_display_name': { name: 'Fishing Village' },
            'large_fishing_village_display_name': { name: 'Large Fishing Village' },
            'stable_display_name': { name: 'Stable' },
            'stables_display_name': { name: 'Stables' },
            'oxums_gas_station_display_name': { name: 'Oxum\'s Gas Station' },
            'mining_quarry_a_display_name': { name: 'Mining Quarry' },
            'mining_quarry_b_display_name': { name: 'Mining Quarry' },
            'mining_quarry_c_display_name': { name: 'Mining Quarry' },
            'mining_quarry_sulfur_display_name': { name: 'Sulfur Quarry' },
            'mining_quarry_stone_display_name': { name: 'Stone Quarry' },
            'mining_quarry_hqm_display_name': { name: 'HQM Quarry' }
        };

        // Canvas layers
        this.backgroundCanvas = null;
        this.backgroundCtx = null;
        this.staticCanvas = null;
        this.staticCtx = null;
        this.dynamicCanvas = null;
        this.dynamicCtx = null;

        this.worldRect = null;

        // Pan and zoom state
        this.baseScale = 1;
        this.scale = 1;
        this.offsetX = 0;
        this.offsetY = 0;
        this.isDragging = false;
        this.lastX = 0;
        this.lastY = 0;

        // Chat messages
        this.chatMessages = [];

        // Control states
        this.controls = {
            showPlayers: true,
            showPlayerNames: true,
            showTrails: true,
            showMonuments: true,
            showGrid: true,
            showMarkers: false,
            showDeathMarkers: false,
            showHeatmap: false,
            showActivityHeatmap: false,
            showBlockedZones: false,
            showNightTint: true
        };

        // Annotation state
        this.isAnnotating = false;
        this.annotations = JSON.parse(localStorage.getItem('rustplus-annotations') || '[]');
        this.currentAnnotation = null;

        // Death markers data
        this.deathMarkersData = [];
        this.deathMarkersTimeRange = 24; // hours

        // Recent team deaths (always shown for 5 minutes, separate from death markers option)
        this.recentTeamDeaths = [];
        this.TEAM_DEATH_DURATION = 5 * 60 * 1000; // 5 minutes in milliseconds

        this.playerTrails = {};
        this.playerTrailStartTime = {}; // Track when player trails should start recording
        this.TRAIL_DELAY = 5000; // Wait 5 seconds before recording trails for new players

        // Living map: pins glide between updates (see js/map/living-math.js)
        this.playerMotion = {};      // steamId -> motion record
        this.playerDeadSince = {};   // steamId -> ms when the death was seen
        this.mapAnimating = false;
        const reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
        this.reduceMotion = Boolean(reduceQuery && reduceQuery.matches);
        reduceQuery?.addEventListener?.('change', (e) => { this.reduceMotion = e.matches; });
        this.needsRender = true;
        this.lastRenderTime = 0;
        this.dirtyStatic = true;
        this.dirtyDynamic = true;

        // Minimap properties
        this.minimapCanvas = null;
        this.minimapCtx = null;
        this.followedPlayerId = null;
        this.minimapSize = 300;
        this.minimapZoom = 10.0;
        this.minimapZoomMin = 0.2;
        this.minimapZoomMax = 16.0;
        this.minimapPanX = 0;
        this.minimapPanY = 0;
        this.minimapBaseCanvas = null;
        this.minimapBaseCtx = null;
        this.minimapBaseDirty = true;

        // Player avatars cache
        this.playerAvatars = {};
        this.loadAvatars = true;
        this.showMinimapGrid = true;
        this.showMinimapPlayerNames = true;

        // Language Manager
        this.languageManager = new LanguageManager();

        // Notification Manager
        this.notificationManager = new NotificationManager();
        this.switchesManager = new SwitchesModalManager(this);
        this.trackersManager = new TrackersModalManager(this);
        this.devicesManager = new DevicesModalManager(this);
        this.haManager = new HaModalManager();
        this.cameraManager = new CameraModalManager(this);

        // Achievement manager
        this.achievementManager = new AchievementManager(this.apiClient);

        // Expose to global scope for onclick handlers in HTML templates
        window.switchesModal = this.switchesManager;
        window.trackersModal = this.trackersManager;

        this.setupPlayerListModal(); // Initialize player list modal listeners

        // Setup custom confirm modal listeners
        this.setupConfirmModal();

        // Load persistend controls settings
        this.loadPersistentControls();

        this.init();
    }


    loadPersistentControls() {
        const savedControls = localStorage.getItem('rpp_controls');
        if (savedControls) {
            try {
                const parsed = JSON.parse(savedControls);
                // Merge saved controls with current ones to ensure we don't lose new keys
                this.controls = { ...this.controls, ...parsed };
            } catch (e) {
                console.error('Failed to load persistent controls', e);
            }
        }
    }

    savePersistentControls() {
        localStorage.setItem('rpp_controls', JSON.stringify(this.controls));
    }



    init() {
        this.backgroundCanvas = document.getElementById('map-background-canvas');
        this.backgroundCtx = this.backgroundCanvas.getContext('2d');
        this.staticCanvas = document.getElementById('map-static-canvas');
        this.staticCtx = this.staticCanvas.getContext('2d');
        this.dynamicCanvas = document.getElementById('map-dynamic-canvas');
        this.dynamicCtx = this.dynamicCanvas.getContext('2d');

        this.setupMinimap();
        this.setupSocketConnection();
        this.setupEventListeners();
        this.loadGuilds();
        this.startRenderLoop();

        // Initialize map replay system
        this.mapReplay = new MapReplay(this);

        // Setup statistics button (will be enabled when server is selected)
        this.setupStatisticsButton();

        // Make globally accessible for statistics panel
        window.rustplusUI = this;

        // Add window resize listener
        window.addEventListener('resize', () => this.handleResize());
        this.handleResize();

        // ?mode=wall: the wall display layout (js/wall.js)
        this.setupWallMode();
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
}

/*
    RustPlusWebUI is a thin class shell: state lives in the constructor and
    behavior is contributed by prototype-mixin modules (see js/main.js):

    js/map/      coords, renderer, markers, minimap, view, death-data
    js/core/     socket, events, assets
    js/panels/   guilds, ui
    js/map-tools chat, annotations, heatmap, coordinate tooltip

    Construction happens in js/main.js (module entry point).
*/
