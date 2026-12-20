/*
    WebUI module entry point.

    Import order matters only for side-effect modules:
    - map-tools.js augments RustPlusWebUI.prototype (must load before construction)
    - raid-planner.js self-instantiates window.raidPlanner
    - genetics-lab.js self-instantiates window.geneticsLab (three.js loads on first open)

    All other modules are pulled in transitively by app.js. Window globals are
    assigned inside the RustPlusWebUI constructor (rustplusUI, switchesModal,
    trackersModal) and by raid-planner, so the many inline onclick handlers in
    index.html and HTML template strings keep working unchanged.
*/

import { RustPlusWebUI } from '../app.js';

/* Prototype mixins - each module copies its method group onto
   RustPlusWebUI.prototype and must load before construction */
import './map/coords.js';
import './map/renderer.js';
import './map/markers.js';
import './map/minimap.js';
import './map/view.js';
import './map/death-data.js';
import './map/layers-overlay.js';
import './core/socket.js';
import './core/events.js';
import './core/assets.js';
import './panels/guilds.js';
import './panels/ui.js';
import './map-tools.js';
import './wall.js';

/* StatisticsManager prototype mixins (class defined via app.js import above) */
import './stats/pin.js';
import './stats/charts.js';
import './stats/views.js';
import './stats/export.js';
import './stats/activity.js';

/* Self-instantiating side-effect modules */
import './raid-planner.js';
import './genetics-lab.js';
import './relay-token.js';
import './raid-timeline.js';

/* Module scripts are deferred, so the DOM may already be ready */
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => new RustPlusWebUI());
} else {
    new RustPlusWebUI();
}
