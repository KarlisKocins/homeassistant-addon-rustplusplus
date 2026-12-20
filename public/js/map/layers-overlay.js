/*
    WebUI map layers from RustPlusDesktop v13's list, drawn with our own code: team activity
    heatmap (where the team spent time, from the stored positions) and building-blocked zones
    around monuments (approximate radii, see map-layers.js). Neither asks Rust+ for anything.
*/
import { RustPlusWebUI } from '../../app.js';
import { buildingBlockedZones, heatStrength, heatColour } from './map-layers.js';

const ACTIVITY_REFRESH_MS = 5 * 60 * 1000;

const Methods = class {
    async fetchActivityHeatmap() {
        const mapSize = this.serverData?.info?.mapSize;
        if (!this.currentGuildId || !mapSize) return;
        const hours = this.deathMarkersTimeRange || 24;
        try {
            const url = `${window.RPP_BASE}/api/statistics/activity/${this.currentGuildId}` +
                `?serverId=${encodeURIComponent(this.serverData.serverId)}&hours=${hours}&mapSize=${mapSize}`;
            const response = await fetch(url);
            this.activityHeat = response.ok ? await response.json() : null;
        }
        catch (error) {
            console.error('[WebUI] Error fetching team activity:', error);
            this.activityHeat = null;
        }
        this.activityHeatFetchedAt = Date.now();
        this._activityCanvas = null;
        this.dirtyDynamic = true;
        this.needsRender = true;
    }

    buildActivityCache() {
        if (!this._activityCanvas) this._activityCanvas = document.createElement('canvas');
        const c = this._activityCanvas;
        c.width = this.mapImage.width;
        c.height = this.mapImage.height;
        const hctx = c.getContext('2d');
        const { bins, max, cell } = this.activityHeat;
        const origin = this.worldToCanvas(0, 0);
        const edge = this.worldToCanvas(cell, 0);
        const radius = Math.max(4, Math.abs(edge.x - origin.x) * 1.2);
        for (const bin of bins) {
            const strength = heatStrength(bin.count, max);
            const [r, g, b] = heatColour('activity', strength);
            const pt = this.worldToCanvas(bin.x, bin.y);
            const gradient = hctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, radius);
            gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${0.25 + 0.5 * strength})`);
            gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
            hctx.fillStyle = gradient;
            hctx.fillRect(pt.x - radius, pt.y - radius, radius * 2, radius * 2);
        }
        this._activitySize = `${c.width}x${c.height}`;
    }

    drawActivityHeatmap(ctx) {
        if (!this.worldRect || !this.mapImage) return;
        if (!this.activityHeatFetchedAt || Date.now() - this.activityHeatFetchedAt > ACTIVITY_REFRESH_MS) {
            this.activityHeatFetchedAt = Date.now();
            this.fetchActivityHeatmap();
        }
        if (!this.activityHeat?.bins?.length) return;
        if (!this._activityCanvas || this._activitySize !== `${this.mapImage.width}x${this.mapImage.height}`) {
            this.buildActivityCache();
        }
        ctx.save();
        ctx.globalAlpha = 0.6;
        ctx.drawImage(this._activityCanvas, 0, 0);
        ctx.restore();
    }

    drawBlockedZones(ctx) {
        const monuments = this.serverData?.map?.monuments;
        if (!monuments || !this.worldRect) return;
        const zones = buildingBlockedZones(monuments);
        const origin = this.worldToCanvas(0, 0);
        ctx.save();
        for (const zone of zones) {
            const pt = this.worldToCanvas(zone.x, zone.y);
            const edge = this.worldToCanvas(zone.radius, 0);
            const r = Math.abs(edge.x - origin.x);
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(220, 40, 40, 0.14)';
            ctx.fill();
            ctx.setLineDash([6 / this.scale, 4 / this.scale]);
            ctx.lineWidth = 1.5 / this.scale;
            ctx.strokeStyle = 'rgba(255, 90, 90, 0.85)';
            ctx.stroke();
        }
        ctx.restore();
    }
};

const descriptors = Object.getOwnPropertyDescriptors(Methods.prototype);
delete descriptors.constructor;
Object.defineProperties(RustPlusWebUI.prototype, descriptors);
