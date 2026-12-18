import test from 'node:test';
import assert from 'node:assert/strict';

import {
    BOX_NAMES,
    MAX_MARGIN,
    MAX_OFFSET,
    computeBoxOrder,
    formatItemSubtitle,
    isEmptyConfig,
    isPinned,
    parseConfigs,
    parseDetectedItems,
    prettifyRole,
    sanitizeConfig,
    serializeConfigs,
    stableKeyForRole,
    widgetNameForActor,
} from '../lib/layout.js';

const cfg = (box, offset = 0, extra = {}) => ({
    box,
    offset,
    marginLeft: 0,
    marginRight: 0,
    hidden: false,
    ...extra,
});

const items = (entries) => entries.map(([key, currentBox, currentIndex = 0, tieIndex = undefined]) => ({
    key,
    currentBox,
    currentIndex,
    ...(tieIndex === undefined ? {} : {tieIndex}),
}));

test('BOX_NAMES covers the three panel boxes', () => {
    assert.deepEqual(BOX_NAMES, ['left', 'center', 'right']);
});

test('sanitizeConfig normalizes and clamps values', () => {
    assert.deepEqual(sanitizeConfig({
        box: 'right',
        offset: '999',
        marginLeft: -5,
        marginRight: '12.6',
        hidden: 1,
    }), {
        box: 'right',
        offset: MAX_OFFSET,
        marginLeft: 0,
        marginRight: 13,
        hidden: true,
    });

    assert.equal(sanitizeConfig({box: 'bogus', offset: 3}), null);
    assert.equal(sanitizeConfig({box: 'default', marginLeft: 0, hidden: false}), null);
    assert.equal(sanitizeConfig(null), null);
    assert.equal(sanitizeConfig([]), null);
    assert.equal(sanitizeConfig({box: 'default', marginLeft: MAX_MARGIN + 50}).marginLeft, MAX_MARGIN);
});

test('isEmptyConfig and isPinned agree on what is an active override', () => {
    assert.equal(isEmptyConfig(null), true);
    assert.equal(isEmptyConfig(cfg('default')), true);
    assert.equal(isEmptyConfig(cfg('left')), false);
    assert.equal(isEmptyConfig(cfg('default', 0, {marginLeft: 4})), false);
    assert.equal(isEmptyConfig(cfg('default', 0, {hidden: true})), false);
    assert.equal(isPinned(cfg('left')), true);
    assert.equal(isPinned(cfg('bogus')), false);
});

test('parseConfigs tolerates bad data and preserves valid overrides', () => {
    assert.deepEqual(parseConfigs('not json'), {});
    assert.deepEqual(parseConfigs('null'), {});
    assert.deepEqual(parseConfigs('[]'), {});

    const parsed = parseConfigs(JSON.stringify({
        __proto__: {polluted: true},
        constructor: {box: 'left'},
        ArchUpdateIndicator: {
            box: 'left',
            offset: 3,
            marginLeft: 0,
            marginRight: 0,
            hidden: false,
        },
        'runcat-indicator': {
            box: 'right',
            offset: 2,
            marginLeft: 4,
            marginRight: 0,
            hidden: true,
            extra: 'ignored',
        },
        empty: {box: 'default', offset: 0, marginLeft: 0, marginRight: 0, hidden: false},
    }));

    assert.deepEqual(Object.keys(parsed).sort(), ['ArchUpdateIndicator', 'runcat-indicator']);
    assert.equal(parsed.ArchUpdateIndicator.box, 'left');
    assert.equal(parsed['runcat-indicator'].hidden, true);
    assert.equal('extra' in parsed['runcat-indicator'], false);
});

test('parseConfigs ignores prototype-pollution keys from JSON text', () => {
    const raw = '{"__proto__":{"box":"left"},"constructor":{"box":"right"},"ok":{"box":"left","offset":1}}';
    const parsed = parseConfigs(raw);
    assert.deepEqual(Object.keys(parsed), ['ok']);
    assert.equal({}.polluted, undefined);
});

test('serializeConfigs is deterministic and round-trips', () => {
    const configs = {
        zebra: cfg('right', 2, {hidden: true}),
        alpha: cfg('left', 1, {marginLeft: 7}),
    };
    const json = serializeConfigs(configs);
    assert.equal(
        json,
        '{"alpha":{"box":"left","offset":1,"marginLeft":7,"marginRight":0,"hidden":false},' +
        '"zebra":{"box":"right","offset":2,"marginLeft":0,"marginRight":0,"hidden":true}}'
    );
    assert.deepEqual(parseConfigs(json), configs);
    assert.equal(serializeConfigs({}), '{}');
    assert.equal(serializeConfigs({empty: cfg('default')}), '{}');
});

test('parseDetectedItems validates snapshot entries', () => {
    const parsed = parseDetectedItems(JSON.stringify([
        {key: 'dateMenu', role: 'dateMenu', label: 'Clock', currentBox: 'right', currentIndex: 8, visible: true},
        {key: 'badbox', currentBox: 'nope', currentIndex: -3},
        {role: 'missing-key'},
        null,
    ]));

    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].key, 'dateMenu');
    assert.equal(parsed[1].currentBox, 'right');
    assert.equal(parsed[1].currentIndex, 0);
    assert.equal(parsed[1].label, 'badbox');
    assert.deepEqual(parseDetectedItems('broken'), []);
});

test('prettifyRole produces readable labels', () => {
    assert.equal(prettifyRole('dateMenu'), 'Clock & Calendar');
    assert.equal(prettifyRole('quickSettings'), 'Quick Settings');
    assert.equal(prettifyRole('runcat-indicator'), 'Runcat Indicator');
    assert.equal(prettifyRole('city-clock-weather@hwngtr.github.io'), 'City Clock Weather');
    assert.equal(prettifyRole('appindicator-:1.2@/StatusNotifierItem', {_indicator: {id: 'NetBird'}}), 'Tray: NetBird');
    assert.equal(prettifyRole('appindicator-:1.2@/org/ayatana/NotificationItem/foo'), 'Tray: 1 2 Org Ayatana Notification Item Foo');
    assert.equal(prettifyRole('widget:PanelItem'), 'Widget: Panel Item');
});

test('stableKeyForRole keeps appindicator keys stable and non-colliding', () => {
    assert.equal(stableKeyForRole('dateMenu'), 'dateMenu');
    assert.equal(
        stableKeyForRole('appindicator-:1.2@/StatusNotifierItem', {_indicator: {id: 'NetBird'}}),
        'appindicator:NetBird'
    );
    const a = stableKeyForRole('appindicator-:1.2@/StatusNotifierItem');
    const b = stableKeyForRole('appindicator-:1.9@/StatusNotifierItem');
    assert.notEqual(a, b);
    assert.equal(a, stableKeyForRole('appindicator-:1.2@/StatusNotifierItem'));
});

test('widgetNameForActor falls back through name, GType, and constructor', () => {
    assert.equal(widgetNameForActor({name: 'panel-widget'}), 'panel-widget');
    assert.equal(widgetNameForActor({constructor: {$gtype: {name: 'GtkWidget'}}}), 'GtkWidget');
    assert.equal(widgetNameForActor({constructor: {name: 'CustomWidget'}}), 'CustomWidget');
    assert.equal(widgetNameForActor({}), 'panel-item');
});

test('computeBoxOrder keeps current order when nothing is configured', () => {
    const current = items([
        ['a', 'left', 0],
        ['b', 'left', 1],
        ['clock', 'center', 0],
        ['r1', 'right', 0],
        ['r2', 'right', 1],
    ]);
    assert.deepEqual(computeBoxOrder(current, {}), {
        left: ['a', 'b'],
        center: ['clock'],
        right: ['r1', 'r2'],
    });
});

test('computeBoxOrder moves a pinned item to the requested zone and slot', () => {
    const current = items([
        ['a', 'left', 0],
        ['b', 'left', 1],
        ['clock', 'center', 0],
        ['r1', 'right', 0],
        ['r2', 'right', 1],
    ]);
    const order = computeBoxOrder(current, {
        b: cfg('right', 1),
        clock: cfg('center', 0),
    });
    assert.deepEqual(order, {
        left: ['a'],
        center: ['clock'],
        right: ['r1', 'b', 'r2'],
    });
});

test('computeBoxOrder gives colliding offsets deterministic consecutive slots', () => {
    const current = items([
        ['x', 'left', 5],
        ['y', 'left', 6],
        ['b0', 'right', 0],
        ['b1', 'right', 1],
        ['b2', 'right', 2],
        ['b3', 'right', 3],
        ['b4', 'right', 4],
        ['b5', 'right', 5],
    ]);
    const configs = {x: cfg('right', 5), y: cfg('right', 5)};
    const order = computeBoxOrder(current, configs);

    assert.deepEqual(order.right, ['b0', 'b1', 'b2', 'b3', 'b4', 'x', 'y', 'b5']);
    assert.equal(order.left.length, 0);
});

test('computeBoxOrder honors distinct final offsets while filling gaps with unpinned items', () => {
    const current = items([
        ['x', 'left', 0],
        ['y', 'left', 1],
        ['b0', 'right', 0],
        ['b1', 'right', 1],
        ['b2', 'right', 2],
        ['b3', 'right', 3],
        ['b4', 'right', 4],
        ['b5', 'right', 5],
    ]);
    const order = computeBoxOrder(current, {
        x: cfg('right', 3),
        y: cfg('right', 5),
    });
    assert.deepEqual(order.right, ['b0', 'b1', 'b2', 'x', 'b3', 'y', 'b4', 'b5']);
});

test('computeBoxOrder clamps oversized offsets to the end without losing items', () => {
    const current = items([
        ['a', 'left', 0],
        ['b', 'left', 1],
        ['c', 'left', 2],
    ]);
    const order = computeBoxOrder(current, {
        a: cfg('right', 50),
        b: cfg('right', 50),
    });
    assert.deepEqual(order.left, ['c']);
    assert.deepEqual(order.right, ['a', 'b']);
});

test('computeBoxOrder handles a full zone with no unpinned items', () => {
    const current = items([
        ['c', 'left', 0],
        ['a', 'left', 1],
        ['b', 'left', 2],
    ]);
    const order = computeBoxOrder(current, {
        a: cfg('left', 0),
        b: cfg('left', 1),
        c: cfg('left', 2),
    });
    assert.deepEqual(order.left, ['a', 'b', 'c']);
});

test('computeBoxOrder keeps unpinned items in relative order when pins move out and in', () => {
    const current = items([
        ['left0', 'left', 0],
        ['left1', 'left', 1],
        ['left2', 'left', 2],
        ['right0', 'right', 0],
        ['right1', 'right', 1],
    ]);
    const order = computeBoxOrder(current, {
        left1: cfg('right', 0),
        right0: cfg('left', 1),
    });
    assert.deepEqual(order.left, ['left0', 'right0', 'left2']);
    assert.deepEqual(order.right, ['left1', 'right1']);
});

test('computeBoxOrder tie-breaks equal offsets by original index then key', () => {
    const current = items([
        ['b', 'left', 3, 1],
        ['a', 'left', 4, 1],
        ['x', 'right', 0, 0],
    ]);
    const order = computeBoxOrder(current, {
        b: cfg('right', 0),
        a: cfg('right', 0),
    });
    assert.deepEqual(order.right, ['a', 'b', 'x']);
});

test('computeBoxOrder ignores unused offset on unpinned items', () => {
    const current = items([
        ['a', 'left', 0],
        ['b', 'left', 1],
    ]);
    const order = computeBoxOrder(current, {
        a: cfg('default', 10, {marginLeft: 8}),
    });
    assert.deepEqual(order.left, ['a', 'b']);
});

test('formatItemSubtitle describes pinned, default, spacing, hidden, and offline states', () => {
    const item = {
        key: 'dateMenu',
        currentBox: 'right',
        currentIndex: 8,
        visible: true,
    };

    assert.equal(
        formatItemSubtitle(item, cfg('left', 3, {marginLeft: 4, marginRight: 2}), 'dateMenu'),
        'Pinned: Left · slot 3 · spacing 4/2px  [dateMenu]'
    );
    assert.equal(
        formatItemSubtitle(item, null, 'dateMenu'),
        'Default · currently Right #8  [dateMenu]'
    );
    assert.equal(
        formatItemSubtitle({...item, visible: false}, cfg('default', 0, {hidden: true}), 'dateMenu'),
        'Default · currently Right #8 · Hidden  [dateMenu]'
    );
    assert.equal(
        formatItemSubtitle({...item, visible: false}, null, 'dateMenu'),
        'Default · currently Right #8 · Hidden by GNOME/another extension  [dateMenu]'
    );
    assert.equal(
        formatItemSubtitle(null, cfg('default', 0, {marginRight: 6}), 'missing'),
        'Saved · item not currently on top bar · spacing 0/6px  [missing]'
    );
});
