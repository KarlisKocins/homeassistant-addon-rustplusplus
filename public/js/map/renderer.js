/* Extracted from app.js - methods are verbatim; they are copied onto RustPlusWebUI.prototype below. */
import { RustPlusWebUI } from '../../app.js';
import { nightAlpha } from './living-math.js';
import { MONUMENT_ICONS, iconKeyForToken, monumentSvg } from './monument-icons.js';

const Methods = class {
    startRenderLoop() {
        const render = (timestamp) => {
            this._rafId = null;
            const elapsed = timestamp - this.lastRenderTime;

            // Only render at most 60fps (30fps while only gliding pins move)
            const minFrame = this.mapAnimating && !this.dirtyDynamic ? 33 : 16;
            if (elapsed < minFrame && !this.dirtyStatic && !this.dirtyDynamic) {
                this._rafId = requestAnimationFrame(render);
                return;
            }

            if (this.dirtyStatic) {
                this.drawStaticLayers();
                this.dirtyStatic = false;
            }

            if (this.needsRender || this.dirtyDynamic) {
                this.drawDynamicLayers();
                this.renderMinimap();
                this.needsRender = false;
                this.dirtyDynamic = false;
                this.lastRenderTime = timestamp;
                // Keep drawing while pins glide or a death fades
                if (this.mapAnimating) this.needsRender = true;
            }

            this._rafId = requestAnimationFrame(render);
        };

        /* Pause rendering entirely while the tab is hidden; redraw fresh on return */
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                if (this._rafId) {
                    cancelAnimationFrame(this._rafId);
                    this._rafId = null;
                }
            } else if (!this._rafId) {
                this.dirtyStatic = true;
                this.dirtyDynamic = true;
                this._rafId = requestAnimationFrame(render);
            }
        });

        this._rafId = requestAnimationFrame(render);
    }

    drawStaticLayers() {
        if (!this.mapImage) return;

        this.backgroundCtx.clearRect(0, 0, this.backgroundCanvas.width, this.backgroundCanvas.height);

        // Save context state
        this.backgroundCtx.save();

        // Apply zoom and pan transforms
        this.backgroundCtx.translate(this.backgroundCanvas.width / 2, this.backgroundCanvas.height / 2);
        this.backgroundCtx.scale(this.scale, this.scale);
        this.backgroundCtx.translate(this.offsetX - this.mapImage.width / 2, this.offsetY - this.mapImage.height / 2);

        // Use high quality image rendering
        this.backgroundCtx.imageSmoothingEnabled = true;
        this.backgroundCtx.imageSmoothingQuality = 'high';
        this.backgroundCtx.drawImage(this.mapImage, 0, 0);

        this.backgroundCtx.restore();

        this.staticCtx.clearRect(0, 0, this.staticCanvas.width, this.staticCanvas.height);

        this.staticCtx.save();
        this.staticCtx.translate(this.staticCanvas.width / 2, this.staticCanvas.height / 2);
        this.staticCtx.scale(this.scale, this.scale);
        this.staticCtx.translate(this.offsetX - this.mapImage.width / 2, this.offsetY - this.mapImage.height / 2);

        if (this.serverData) {
            if (this.controls.showGrid) this.drawGrid(this.staticCtx);
            if (this.controls.showMonuments) this.drawMonuments(this.staticCtx);
        }

        this.staticCtx.restore();
    }

    drawDynamicLayers() {
        this.dynamicCtx.clearRect(0, 0, this.dynamicCanvas.width, this.dynamicCanvas.height);
        if (!this.serverData || !this.mapImage) return;

        const ctx = this.dynamicCtx;

        // Apply zoom and pan transforms
        ctx.save();
        ctx.translate(this.dynamicCanvas.width / 2, this.dynamicCanvas.height / 2);
        ctx.scale(this.scale, this.scale);
        ctx.translate(this.offsetX - this.mapImage.width / 2, this.offsetY - this.mapImage.height / 2);

        // Check if replay mode should handle rendering
        if (this.mapReplay?.isReplayMode && this.serverData.map) {
            const rendered = this.mapReplay.render(ctx, this.serverData.map);
            if (rendered) {
                ctx.restore();
                return; // Replay handled all rendering
            }
        }

        // Normal rendering
        this.mapAnimating = false;
        if (this.controls.showNightTint) this.drawNightTint(ctx);
        // Draw recent team deaths (always visible for 5 minutes)
        if (!this.mapReplay?.isReplayMode) this.drawRecentTeamDeaths(ctx);
        // Draw historical death markers (only when enabled)
        if (this.controls.showDeathMarkers && !this.mapReplay?.isReplayMode) this.drawDeathMarkers(ctx);
        // Draw heatmap overlay
        if (this.controls.showBlockedZones && !this.mapReplay?.isReplayMode) this.drawBlockedZones(ctx);
        if (this.controls.showActivityHeatmap && !this.mapReplay?.isReplayMode) this.drawActivityHeatmap(ctx);
        if (this.controls.showHeatmap && !this.mapReplay?.isReplayMode) this.drawHeatmap(ctx);
        if (this.controls.showMarkers && this.serverData.markers) this.drawCustomMarkers(ctx);

        // Render live trails with colors
        if (this.controls.showTrails && !this.mapReplay?.isReplayMode) {
            this.drawPlayerTrails(ctx);
        }

        if (this.controls.showPlayers && this.serverData.team?.players) this.drawPlayers(ctx);

        // Draw annotations on top
        if (this.annotations.length > 0) this.drawAnnotations(ctx);
        if (this.currentAnnotation && this.currentAnnotation.points.length > 0) this.drawAnnotationPath(ctx, this.currentAnnotation);

        ctx.restore();
    }

    drawGrid(ctx) {
        if (!this.worldRect || !this.serverData?.info?.mapSize) return;

        const worldSize = this.serverData.info.mapSize;
        const gridSize = 150;
        const numCells = Math.ceil(worldSize / gridSize);
        const cellSize = this.worldRect.width / numCells;

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.lineWidth = 1 / this.scale;

        for (let i = 0; i <= numCells; i++) {
            const x = this.worldRect.x + i * cellSize;
            ctx.beginPath();
            ctx.moveTo(x, this.worldRect.y);
            ctx.lineTo(x, this.worldRect.y + this.worldRect.height);
            ctx.stroke();
        }

        for (let i = 0; i <= numCells; i++) {
            const y = this.worldRect.y + i * cellSize;
            ctx.beginPath();
            ctx.moveTo(this.worldRect.x, y);
            ctx.lineTo(this.worldRect.x + this.worldRect.width, y);
            ctx.stroke();
        }

        if (this.scale < 0.8) return; // Hide labels when zoomed out

        ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
        ctx.font = `${14 / this.scale}px Arial`;
        ctx.textAlign = 'center';

        for (let i = 0; i < numCells; i++) {
            const col = this.columnLabel(i);
            for (let j = 0; j < numCells; j++) {
                const x = this.worldRect.x + i * cellSize + cellSize / 2;
                const y = this.worldRect.y + j * cellSize + cellSize / 2;
                ctx.fillText(`${col}${j}`, x, y);
            }
        }
    }

    drawMonuments(ctx) {
        const monuments = this.serverData.map?.monuments;
        if (!monuments) return;

        monuments.forEach(m => {
            const { x, y } = this.worldToCanvas(m.x, m.y);

            // Get formatted monument info
            let token = (m.token || '').toLowerCase();

            // Handle prefab paths - extract the key part
            if (token.includes('/')) {
                // Extract filename from path
                const parts = token.split('/');
                const filename = parts[parts.length - 1].replace('.prefab', '');

                // Map common prefab patterns
                if (token.includes('underwater')) {
                    token = 'underwater_lab';
                } else if (token.includes('moonpool')) {
                    token = 'underwater_lab';
                } else {
                    token = filename.replace(/[-_]/g, '_');
                }
            }

            token = token.replace(/\s+/g, '_');

            const iconKey = iconKeyForToken(m.token);
            const monumentInfo = this.monumentNames[token] || {
                name: iconKey !== 'monument' ? MONUMENT_ICONS[iconKey].name : (m.token || 'Monument')
            };

            const r = 11 / this.scale;
            const icon = this.monumentIcon(iconKey);
            if (icon) {
                ctx.drawImage(icon, x - r, y - r, r * 2, r * 2);
            } else {
                /* Until the icon has loaded: a plain disc in the icon colour */
                ctx.beginPath();
                ctx.arc(x, y, r, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(196, 64, 47, 0.9)';
                ctx.fill();
            }

            // Rounded label pill above the icon
            if (this.scale > 0.8) {
                const name = monumentInfo.name;
                ctx.font = `bold ${11 / this.scale}px Arial`;
                const padX = 5 / this.scale;
                const pillH = 16 / this.scale;
                const pillW = ctx.measureText(name).width + padX * 2;
                const pillX = x - pillW / 2;
                const pillY = y - r - pillH - 3 / this.scale;
                ctx.textAlign = 'center';

                this.roundRectPath(ctx, pillX, pillY, pillW, pillH, 4 / this.scale);
                ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
                ctx.fill();

                ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
                ctx.textBaseline = 'middle';
                ctx.fillText(name, x, pillY + pillH / 2 + 0.5 / this.scale);
            }
        });
    }

    /* The monument icon as an Image, loaded once per icon from its SVG; null until it has loaded. */
    monumentIcon(key) {
        this.monumentIconImages ??= {};
        const cached = this.monumentIconImages[key];
        if (cached !== undefined) return cached;
        this.monumentIconImages[key] = null;
        const img = new Image();
        img.onload = () => {
            this.monumentIconImages[key] = img;
            this.dirtyStatic = true;
            this.minimapBaseDirty = true;
            this.needsRender = true;
        };
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(monumentSvg(key, 64))}`;
        return null;
    }

    /* Darken the map at in-game night (fades over an in-game hour at dusk and dawn). */
    drawNightTint(ctx) {
        const alpha = nightAlpha(this.serverData.time);
        if (alpha <= 0) return;
        ctx.fillStyle = `rgba(8, 14, 40, ${alpha.toFixed(3)})`;
        ctx.fillRect(0, 0, this.mapImage.width, this.mapImage.height);
    }

    drawCustomMarkers(ctx) {
        // Implementation for custom markers can be added here
    }

    roundRectPath(ctx, x, y, w, h, radius) {
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(x, y, w, h, radius);
            return;
        }
        const r = Math.min(radius, w / 2, h / 2);
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }
};

const descriptors = Object.getOwnPropertyDescriptors(Methods.prototype);
delete descriptors.constructor;
Object.defineProperties(RustPlusWebUI.prototype, descriptors);
