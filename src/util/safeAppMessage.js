/*
    Copyright (C) 2026 rustplusplus contributors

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

/*
    A Rust+ frame that does not decode must never throw out of the websocket 'message' handler.
    When it does, ws never finishes that write: the socket stays open but no later frame is read,
    so every request times out until a restart.

    guard(AppMessage) returns an object whose decode() never throws:
      1. the normal decode;
      2. a lenient decode that keeps AppCameraRays.entities as raw bytes, so a camera frame with
         an entity we cannot read still delivers its rays;
      3. an empty AppMessage (no response, no broadcast), which every handler ignores.
*/

const protobuf = require('protobufjs');

function lenientType(type) {
    const root = protobuf.Root.fromJSON(type.root.toJSON());
    const rays = root.lookupType('rustplus.AppCameraRays');
    const entities = rays.fields.entities;
    if (entities) {
        rays.remove(entities);
        rays.add(new protobuf.Field('entitiesRaw', entities.id, 'bytes', 'repeated'));
    }
    return root.lookupType(type.fullName.replace(/^\./, ''));
}

function guard(type, onError) {
    if (!type || type.isGuarded) return type;
    let lenient = null;

    return {
        isGuarded: true,
        type,
        create: (...args) => type.create(...args),
        encode: (...args) => type.encode(...args),
        toObject: (...args) => type.toObject(...args),
        decode(data) {
            try {
                return type.decode(data);
            }
            catch (error) {
                let message = null;
                try {
                    if (!lenient) lenient = lenientType(type);
                    message = lenient.decode(data);
                    if (message.broadcast && message.broadcast.cameraRays) {
                        message.broadcast.cameraRays.entities = [];
                    }
                }
                catch (e) {
                    message = null;
                }
                if (typeof onError === 'function') {
                    try {
                        onError(error, data, message !== null);
                    }
                    catch (e) {
                        /* reporting must not break decoding */
                    }
                }
                return message || type.create({});
            }
        }
    };
}

/* Makes instance.AppMessage guarded whenever it is assigned (the library assigns it in connect()). */
function install(instance, onError) {
    let current = null;
    Object.defineProperty(instance, 'AppMessage', {
        configurable: true,
        enumerable: true,
        get() { return current; },
        set(value) { current = guard(value, onError); }
    });
}

module.exports = { guard, install, lenientType };
