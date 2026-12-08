/* Extracted from app.js - methods are verbatim; they are copied onto RustPlusWebUI.prototype below. */
import { RustPlusWebUI } from '../../app.js';

const Methods = class {
    setupEventListeners() {
        document.getElementById('serverSelect').addEventListener('change', (e) => this.selectServer(e.target.value));

        Object.keys(this.controls).forEach(key => {
            const checkbox = document.getElementById(key);
            if (checkbox) {
                // Restore state from persistence
                checkbox.checked = this.controls[key];

                checkbox.addEventListener('change', (e) => {
                    this.controls[key] = e.target.checked;
                    this.savePersistentControls(); // Save on change

                    this.needsRender = true;
                    const staticControls = ['showGrid', 'showMonuments'];
                    if (staticControls.includes(key)) {
                        this.dirtyStatic = true;
                    }
                    this.dirtyDynamic = true;

                    // Show/hide death markers config and fetch data
                    if (key === 'showDeathMarkers') {
                        const config = document.getElementById('deathMarkersConfig');
                        if (config) {
                            config.style.display = e.target.checked ? 'block' : 'none';
                        }
                        if (e.target.checked) {
                            this.fetchDeathMarkers();
                            this.startDeathMarkerAutoRefresh();
                        } else {
                            this.stopDeathMarkerAutoRefresh();
                        }
                    }

                    // Heatmap needs death markers data
                    if (key === 'showHeatmap' && e.target.checked) {
                        if (!this.deathMarkersData?.length) this.fetchDeathMarkers();
                    }
                });

                // Trigger initial visibility for special controls
                if (key === 'showDeathMarkers') {
                    const config = document.getElementById('deathMarkersConfig');
                    if (config) {
                        config.style.display = this.controls[key] ? 'block' : 'none';
                    }
                }
            }
        });

        // Death markers time range selector
        const timeRangeSelect = document.getElementById('deathMarkersTimeRange');
        if (timeRangeSelect) {
            timeRangeSelect.addEventListener('change', (e) => {
                this.deathMarkersTimeRange = parseInt(e.target.value);
                if (this.controls.showDeathMarkers) {
                    this.fetchDeathMarkers();
                }
            });
        }

        // Refresh death markers button
        const refreshBtn = document.getElementById('refreshDeathMarkers');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', () => {
                if (this.controls.showDeathMarkers) {
                    this.fetchDeathMarkers();
                }
            });
        }

        // Trail duration slider
        const trailSlider = document.getElementById('trailDurationSlider');
        const trailValue = document.getElementById('trailDurationValue');
        if (trailSlider && trailValue) {
            // Initialize slider with current value
            const currentMinutes = Math.round(this.trailDuration / 60000);
            trailSlider.value = currentMinutes;
            trailValue.textContent = currentMinutes;

            trailSlider.addEventListener('input', (e) => {
                const minutes = parseInt(e.target.value);
                trailValue.textContent = minutes;
                this.trailDuration = minutes * 60000; // Convert to milliseconds
                localStorage.setItem('trailDuration', this.trailDuration.toString());

                // Clear existing trails to apply new duration immediately
                Object.keys(this.playerTrails).forEach(steamId => {
                    const trails = this.playerTrails[steamId] || [];
                    this.playerTrails[steamId] = trails.filter(t => t.time > Date.now() - this.trailDuration);
                });

                this.dirtyDynamic = true;
                this.needsRender = true;
            });
        }

        document.getElementById('zoomIn').addEventListener('click', () => this.zoom(1.2));
        document.getElementById('zoomOut').addEventListener('click', () => this.zoom(0.8));
        document.getElementById('resetZoom').addEventListener('click', () => this.resetView());
        document.getElementById('toggleFullscreen').addEventListener('click', () => this.toggleFullscreen());

        // Annotation button
        document.getElementById('annotateBtn')?.addEventListener('click', () => this.toggleAnnotating());
        document.getElementById('undoAnnotationBtn')?.addEventListener('click', () => this.undoLastAnnotation());
        document.getElementById('clearAnnotationsBtn')?.addEventListener('click', () => this.clearAnnotations());

        this.setupMapPointerGestures(this.dynamicCanvas);

        document.getElementById('mapWrapper').addEventListener('wheel', (e) => {
            e.preventDefault();
            const zoomFactor = e.deltaY > 0 ? 0.9 : 1.1;
            this.zoomAt(e.clientX, e.clientY, zoomFactor);
        });

        document.getElementById('pipButton')?.addEventListener('click', () => this.enterPictureInPicture());
        document.getElementById('followPlayer')?.addEventListener('change', (e) => {
            this.followedPlayerId = e.target.value || null;
            this.dirtyDynamic = true;
            this.needsRender = true;
        });

        document.getElementById('minimapZoomIn')?.addEventListener('click', () => {
            this.minimapZoom = Math.min(this.minimapZoomMax, this.minimapZoom * 1.2);
            this.dirtyDynamic = true;
            this.needsRender = true;
        });

        document.getElementById('minimapZoomOut')?.addEventListener('click', () => {
            this.minimapZoom = Math.max(this.minimapZoomMin, this.minimapZoom / 1.2);
            this.dirtyDynamic = true;
            this.needsRender = true;
        });

        document.getElementById('minimapReset')?.addEventListener('click', () => {
            this.minimapZoom = 1.0;
            this.minimapPanX = 0;
            this.minimapPanY = 0;
            this.dirtyDynamic = true;
            this.needsRender = true;
        });

        // Wall display: the same page with ?mode=wall (keeps the HA ingress path)
        document.getElementById('wallModeNavBtn')?.addEventListener('click', () => {
            const url = new URL(window.location.href);
            url.searchParams.set('mode', 'wall');
            window.location.href = url.toString();
        });

        // Raid Planner nav button
        document.getElementById('raidPlannerNavBtn')?.addEventListener('click', () => {
            if (window.raidPlanner) {
                window.raidPlanner.show();
            }
        });

        document.getElementById('geneticsNavBtn')?.addEventListener('click', () => {
            window.geneticsLab?.show();
        });

        document.getElementById('hideMainMap')?.addEventListener('change', (e) => {
            const mapContainer = document.querySelector('.map-container');
            if (mapContainer) mapContainer.style.display = e.target.checked ? 'none' : 'flex';
        });

        // Keyboard shortcuts
        document.addEventListener('keydown', (e) => {
            // Don't trigger shortcuts when typing in inputs
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;

            switch (e.key) {
                case 'Escape':
                    // Close any open modal
                    document.querySelectorAll('.modal-overlay.open, .edit-modal-overlay.open').forEach(m => m.classList.remove('open'));
                    if (this.isAnnotating) this.toggleAnnotating();
                    // Close mobile nav
                    document.querySelector('.header-nav')?.classList.remove('mobile-open');
                    break;
                case 'f':
                case 'F':
                    if (!e.ctrlKey && !e.metaKey) this.toggleFullscreen();
                    break;
                case 'g':
                case 'G':
                    if (!e.ctrlKey && !e.metaKey) {
                        const gridCb = document.getElementById('showGrid');
                        if (gridCb) { gridCb.checked = !gridCb.checked; gridCb.dispatchEvent(new Event('change')); }
                    }
                    break;
                case 'm':
                case 'M':
                    if (!e.ctrlKey && !e.metaKey) {
                        const monCb = document.getElementById('showMonuments');
                        if (monCb) { monCb.checked = !monCb.checked; monCb.dispatchEvent(new Event('change')); }
                    }
                    break;
                case 't':
                case 'T':
                    if (!e.ctrlKey && !e.metaKey) this.toggleTheme();
                    break;
                case 'a':
                case 'A':
                    if (!e.ctrlKey && !e.metaKey) this.toggleAnnotating();
                    break;
            }
        });

        // Theme toggle button
        document.getElementById('themeToggleBtn')?.addEventListener('click', () => this.toggleTheme());
        this.initTheme();

        // Hamburger menu
        document.getElementById('hamburgerBtn')?.addEventListener('click', () => this.toggleMobileNav());

        this.setupMobileTabBar();
    }

    /*
        One Pointer Events path for mouse, touch and pen: drag to pan, pinch to zoom (with
        two-finger pan), double-tap to zoom in. Annotation drawing uses one pointer.
    */
    setupMapPointerGestures(canvas) {
        const pointers = new Map();
        let pinch = null;
        let lastTap = { time: 0, x: 0, y: 0 };

        const pan = (dx, dy) => {
            this.offsetX += dx / this.scale;
            this.offsetY += dy / this.scale;
            /* Pan moves the whole view: the static map layer must redraw too */
            this.dirtyStatic = true;
            this.dirtyDynamic = true;
            this.needsRender = true;
        };
        const pinchState = () => {
            const [a, b] = [...pointers.values()];
            return {
                distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
                midX: (a.x + b.x) / 2,
                midY: (a.y + b.y) / 2
            };
        };

        canvas.addEventListener('pointerdown', (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            canvas.setPointerCapture?.(e.pointerId);
            pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

            if (this.isAnnotating) {
                if (pointers.size === 1) this.handleAnnotateMouseDown(e);
                return;
            }

            if (pointers.size === 1) {
                if (e.pointerType !== 'mouse') {
                    const now = performance.now();
                    if (now - lastTap.time < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
                        this.zoomAt(e.clientX, e.clientY, 2);
                        lastTap = { time: 0, x: 0, y: 0 };
                        return;
                    }
                    lastTap = { time: now, x: e.clientX, y: e.clientY };
                }
                this.isDragging = true;
                this.lastX = e.clientX;
                this.lastY = e.clientY;
            } else if (pointers.size === 2) {
                this.isDragging = false;
                pinch = pinchState();
            }
        });

        canvas.addEventListener('pointermove', (e) => {
            const tracked = pointers.get(e.pointerId);
            if (tracked) {
                tracked.x = e.clientX;
                tracked.y = e.clientY;
            }
            if (this.isAnnotating) {
                if (tracked) this.handleAnnotateMouseMove(e);
            } else if (pointers.size === 2 && pinch) {
                const next = pinchState();
                pan(next.midX - pinch.midX, next.midY - pinch.midY);
                this.zoomAt(next.midX, next.midY, next.distance / pinch.distance);
                pinch = next;
            } else if (this.isDragging && tracked) {
                pan(e.clientX - this.lastX, e.clientY - this.lastY);
                this.lastX = e.clientX;
                this.lastY = e.clientY;
            }
            if (e.pointerType === 'mouse') this.updateCoordinateTooltip(e);
        });

        const release = (e) => {
            if (!pointers.has(e.pointerId)) return;
            pointers.delete(e.pointerId);
            if (this.isAnnotating) {
                if (pointers.size === 0) this.handleAnnotateMouseUp();
                return;
            }
            pinch = null;
            if (pointers.size === 1) {
                /* One finger lifted from a pinch: keep panning with the other one. */
                const [rest] = pointers.values();
                this.isDragging = true;
                this.lastX = rest.x;
                this.lastY = rest.y;
            } else if (pointers.size === 0) {
                this.isDragging = false;
            }
        };
        canvas.addEventListener('pointerup', release);
        canvas.addEventListener('pointercancel', release);
        canvas.addEventListener('pointerleave', (e) => {
            if (e.pointerType === 'mouse') this.hideCoordinateTooltip();
        });
    }

    /*
        Phones (under 768 px): a bottom tab bar. Map closes the drawer; Squad, Chat and
        Settings open the sidebar drawer on that view; More opens the header menu.
    */
    setupMobileTabBar() {
        const bar = document.getElementById('mobileTabBar');
        const sidebar = document.querySelector('.sidebar');
        const overlay = document.getElementById('sidebarOverlay');
        if (!bar || !sidebar) return;

        const setActive = (tab) => {
            bar.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === tab));
        };
        const closeDrawer = () => {
            sidebar.classList.remove('mobile-open');
            overlay?.classList.remove('active');
        };
        const mapTab = bar.querySelector('[data-tab="map"]');

        bar.addEventListener('click', (e) => {
            const tab = e.target.closest('button');
            if (!tab) return;
            const name = tab.dataset.tab;
            document.querySelector('.header-nav')?.classList.remove('mobile-open');

            if (name === 'map') {
                closeDrawer();
                setActive(tab);
            } else if (name === 'more') {
                closeDrawer();
                this.toggleMobileNav();
                setActive(mapTab);
            } else {
                const already = sidebar.classList.contains('mobile-open') && tab.classList.contains('active');
                if (already) {
                    closeDrawer();
                    setActive(mapTab);
                    return;
                }
                document.querySelector(`.nav-btn[data-view="${tab.dataset.view}"]`)?.click();
                sidebar.classList.add('mobile-open');
                overlay?.classList.add('active');
                setActive(tab);
            }
        });
        overlay?.addEventListener('click', () => {
            closeDrawer();
            setActive(mapTab);
        });
        /* Leaving the phone layout (rotation, resize): drop the drawer state. */
        window.matchMedia?.('(max-width: 768px)').addEventListener?.('change', (e) => {
            if (!e.matches) {
                closeDrawer();
                setActive(mapTab);
            }
            this.handleResize();
        });
    }
};

const descriptors = Object.getOwnPropertyDescriptors(Methods.prototype);
delete descriptors.constructor;
Object.defineProperties(RustPlusWebUI.prototype, descriptors);
