/* Extracted from app.js - methods are verbatim; they are copied onto RustPlusWebUI.prototype below. */
import { RustPlusWebUI } from '../../app.js';

const Methods = class {
    cleanExpiredTeamDeaths() {
        if (!this.recentTeamDeaths?.length) return;

        const now = Date.now();
        const before = this.recentTeamDeaths.length;
        this.recentTeamDeaths = this.recentTeamDeaths.filter(d => d.expiresAt > now);

        if (this.recentTeamDeaths.length !== before) {
            console.log(`[WebUI] Cleaned ${before - this.recentTeamDeaths.length} expired team deaths`);
            this.dirtyDynamic = true;
            this.needsRender = true;
        }
    }

    startDeathMarkerAutoRefresh() {
        this.stopDeathMarkerAutoRefresh();
        this.deathMarkerRefreshInterval = setInterval(() => {
            if (this.controls.showDeathMarkers) {
                this.fetchDeathMarkers();
            }
        }, 60000); // Auto-refresh every 60 seconds
    }

    stopDeathMarkerAutoRefresh() {
        if (this.deathMarkerRefreshInterval) {
            clearInterval(this.deathMarkerRefreshInterval);
            this.deathMarkerRefreshInterval = null;
        }
    }

    async fetchDeathMarkers() {
        if (!this.currentGuildId) return;

        try {
            const hoursAgo = this.deathMarkersTimeRange;
            const startTime = Math.floor(Date.now() / 1000) - (hoursAgo * 3600);

            const response = await fetch(`${window.RPP_BASE}/api/statistics/deaths/${this.currentGuildId}?startTime=${startTime}&serverId=${this.serverData.serverId}`);
            if (response.ok) {
                const deaths = await response.json();

                this.deathMarkersData = deaths.map(death => ({
                    ...death,
                    fetchedAt: Date.now()
                }));

                console.log(`[WebUI] Loaded ${this.deathMarkersData.length} death markers (last ${hoursAgo}h, auto-refresh)`);
                this.dirtyDynamic = true;
                this.needsRender = true;
            } else {
                console.error('[WebUI] Failed to fetch death markers:', response.statusText);
                this.deathMarkersData = [];
            }
        } catch (error) {
            console.error('[WebUI] Error fetching death markers:', error);
            this.deathMarkersData = [];
        }
    }
};

const descriptors = Object.getOwnPropertyDescriptors(Methods.prototype);
delete descriptors.constructor;
Object.defineProperties(RustPlusWebUI.prototype, descriptors);
