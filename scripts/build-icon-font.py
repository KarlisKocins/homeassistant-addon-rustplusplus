#!/usr/bin/env python3
"""
Builds public/look/icons.woff2, the icon font of the new WebUI look.

The WebUI uses emoji as icons. This font draws those emoji as line icons in the text colour, so the
new look gets one icon style without changing the code (or the old look, which does not use the font).
Icons without an emoji sit in the private use area; public/look/look.css uses them by code.

Not part of any build. Run it by hand after changing ICONS:

    pip install fonttools brotli picosvg skia-pathops
    npm pack lucide-static@1.96.0 && tar xzf lucide-static-*.tgz
    python3 scripts/build-icon-font.py package/icons
"""

import os
import sys

from fontTools.colorLib.builder import buildCOLR, buildCPAL
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path
from picosvg.svg import SVG

OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'look', 'icons.woff2')

# Lucide icon -> the characters it replaces
ICONS = {
    'skull': '💀', 'lock': '🔒', 'lock-open': '🔓', 'map-pin': '📍', 'circle-x': '❌', 'circle-check': '✅',
    'trending-up': '📈', 'moon': '🌙', 'users': '👥', 'triangle-alert': '⚠', 'info': 'ℹ', 'lightbulb': '💡',
    'trash-2': '🗑', 'package': '📦', 'timer': '⏱', 'x': '✕', 'flame': '🔥', 'check': '✓',
    'helicopter': '🚁', 'picture-in-picture-2': '📺', 'refresh-cw': '🔄', 'sun': '☀', 'party-popper': '🎉',
    'play': '▶', 'drill': '🏗', 'door-closed': '🚪', 'save': '💾', 'trophy': '🏆', 'chart-column': '📊',
    'search': '🔍', 'maximize': '⛶', 'pencil': '✏', 'message-square': '💬', 'chevron-up': '▲',
    'chevron-down': '▼', 'chevron-left': '◀', 'bomb': '💣', 'siren': '🚨', 'hand': '🙋', 'zap': '💥',
    'plug': '🔌', 'clapperboard': '🎬', 'ship': '🚢', 'truck': '🚚', 'store': '🏪', 'megaphone': '📢',
    'gamepad-2': '🎮', 'clock': '🕐', 'map': '🗺', 'settings': '⚙', 'menu': '☰', 'sprout': '🧬',
    'volume-x': '🔇', 'volume-2': '🔊', 'bell-off': '🔕', 'square': '⏹', 'pause': '⏸', 'hourglass': '⏳⌛',
    'target': '🎯', 'shield': '🛡', 'download': '📥', 'calendar': '📅', 'alarm-clock': '⏰',
    'satellite-dish': '📡', 'undo-2': '↶', 'rotate-ccw': '⟲', 'brick-wall': '🧱', 'house': '🏠',
    'castle': '🏰', 'building-2': '🏢', 'rocket': '🚀', 'backpack': '🎒', 'tree-pine': '🌲', 'gem': '💎',
    # no emoji: used by code in look.css
    'plus': '\ue001', 'minus': '\ue002', 'power': '\ue003', 'cpu': '\ue004', 'user-search': '\ue005',
    'cctv': '\ue006', 'monitor': '\ue007', 'bell': '\ue008', 'sun-moon': '\ue009', 'layout-dashboard': '\ue00a',
    'sparkles': '\ue00b',
}

# Status dots keep their colour: character -> CPAL entry
DOTS = {'🟢': 0, '🔴': 1, '🟡': 2}
PALETTE = [(0.24, 0.70, 0.44, 1), (0.88, 0.25, 0.20, 1), (0.95, 0.68, 0.20, 1)]

UPM = 1000
ADVANCE = 1160
SCALE = 1120 / 24  # a 24 px icon is 1.12 em wide and centred on the capitals
TOP = 920


def draw(path_data, transform):
    pen = TTGlyphPen(None)
    parse_path(path_data, TransformPen(Cu2QuPen(pen, 1.0, reverse_direction=True), transform))
    return pen.glyph()


def main(source):
    transform = (SCALE, 0, 0, -SCALE, (ADVANCE - 24 * SCALE) / 2, TOP)
    glyphs = {'.notdef': TTGlyphPen(None).glyph()}
    cmap = {}
    for name, characters in ICONS.items():
        svg = SVG.parse(os.path.join(source, name + '.svg')).topicosvg()  # strokes become outlines
        glyphs[name] = draw(' '.join(shape.d for shape in svg.shapes()), transform)
        for character in characters:
            cmap[ord(character)] = name
    dot = 'M12 5.5A6.5 6.5 0 0 1 12 18.5A6.5 6.5 0 0 1 12 5.5Z'
    layers = {}
    for character, colour in DOTS.items():
        name = f'dot{colour}'
        glyphs[name] = draw(dot, transform)
        cmap[ord(character)] = name
        layers[name] = [(name, colour)]
    # 0xFFFF is the text colour. A colour font is what browsers want for characters shown as emoji.
    layers.update({name: [(name, 0xFFFF)] for name in ICONS})

    font = FontBuilder(UPM, isTTF=True)
    font.setupGlyphOrder(list(glyphs))
    font.setupCharacterMap(cmap)
    font.setupGlyf(glyphs)
    font.setupHorizontalMetrics({name: (ADVANCE, 0) for name in glyphs})
    font.setupHorizontalHeader(ascent=TOP, descent=TOP - 1120)
    font.setupNameTable({'familyName': 'RPP Icons', 'styleName': 'Regular',
                         'licenseDescription': 'Icons from Lucide (https://lucide.dev), ISC License'})
    font.setupOS2(sTypoAscender=TOP, sTypoDescender=TOP - 1120, usWinAscent=TOP, usWinDescent=1120 - TOP)
    font.setupPost()
    font.font['COLR'] = buildCOLR(layers, version=0)
    font.font['CPAL'] = buildCPAL([PALETTE])
    font.font.flavor = 'woff2'
    font.font.recalcTimestamp = False
    font.save(OUT)
    print(f'{len(ICONS) + len(DOTS)} icons, {os.path.getsize(OUT)} bytes')


if __name__ == '__main__':
    main(sys.argv[1])
