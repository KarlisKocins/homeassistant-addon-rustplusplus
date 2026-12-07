/*
    Copyright (C) 2022 Alexander Emanuelsson (alexemanuelol)

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <https://www.gnu.org/licenses/>.

    https://github.com/alexemanuelol/rustplusplus

*/

const Map = require('../util/map.js');

/*
    Map markers from Rust+. Since Facepunch's Power Trip update (6 August 2026) getMapMarkers only
    returns the team's own player markers: vending machines, Cargo Ship, Patrol Helicopter, CH47,
    crates and the Traveling Vendor are no longer sent, so only players are tracked here.
*/
class MapMarkers {
    constructor(mapMarkers, rustplus, client) {
        this._markers = mapMarkers.markers;

        this._rustplus = rustplus;
        this._client = client;

        this._types = {
            Player: 1
        };

        this._players = [];

        this.updateMapMarkers(mapMarkers);
    }

    /* Getters and Setters */
    get markers() { return this._markers; }
    set markers(markers) { this._markers = markers; }
    get rustplus() { return this._rustplus; }
    set rustplus(rustplus) { this._rustplus = rustplus; }
    get client() { return this._client; }
    set client(client) { this._client = client; }
    get types() { return this._types; }
    get players() { return this._players; }
    set players(players) { this._players = players; }

    getMarkerByTypeId(type, id) {
        return type === this.types.Player ? this.players.find(e => e.id === id) : undefined;
    }

    updateMapMarkers(mapMarkers) {
        this.updatePlayers(mapMarkers);
    }

    updatePlayers(mapMarkers) {
        const markers = (mapMarkers.markers || []).filter(e => e.type === this.types.Player);
        const mapSize = this.rustplus.info.correctedMapSize;
        const players = [];
        for (const marker of markers) {
            marker.location = Map.getPos(marker.x, marker.y, mapSize, this.rustplus);
            players.push(marker);
        }
        this.players = players;
    }

    reset() {
        this.players = [];
    }
}

module.exports = MapMarkers;
