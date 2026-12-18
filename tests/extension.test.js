import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'topbar-layout-test-'));

fs.writeFileSync(path.join(TEMP_DIR, 'glib.mjs'), `
export default {
    PRIORITY_DEFAULT: 0,
    SOURCE_REMOVE: false,
    timeout_add(_priority, delay, callback) {
        const state = globalThis.__TBL_STUBS__;
        const id = ++state.nextTimerId;
        state.timers.set(id, {delay, callback});
        return id;
    },
    source_remove(id) {
        globalThis.__TBL_STUBS__.timers.delete(id);
    },
};
`);

fs.writeFileSync(path.join(TEMP_DIR, 'main.mjs'), `
export const panel = {
    get _leftBox() { return globalThis.__TBL_STUBS__.panel._leftBox; },
    get _centerBox() { return globalThis.__TBL_STUBS__.panel._centerBox; },
    get _rightBox() { return globalThis.__TBL_STUBS__.panel._rightBox; },
    get statusArea() { return globalThis.__TBL_STUBS__.panel.statusArea; },
};

export const sessionMode = {
    connect(_signal, callback) {
        const state = globalThis.__TBL_STUBS__;
        const id = ++state.nextSessionId;
        state.sessionHandlers.set(id, callback);
        return id;
    },
    disconnect(id) {
        globalThis.__TBL_STUBS__.sessionHandlers.delete(id);
    },
    get isLocked() { return globalThis.__TBL_STUBS__.sessionMode.isLocked; },
    get currentMode() { return globalThis.__TBL_STUBS__.sessionMode.currentMode; },
};
`);

fs.writeFileSync(path.join(TEMP_DIR, 'extension-stub.mjs'), `
export class Extension {
    getSettings() {
        return globalThis.__TBL_STUBS__.settings;
    }
}
`);

const extensionSource = fs.readFileSync(path.join(ROOT, 'extension.js'), 'utf8')
    .replace("'gi://GLib'", "'./glib.mjs'")
    .replace("'resource:///org/gnome/shell/ui/main.js'", "'./main.mjs'")
    .replace("'resource:///org/gnome/shell/extensions/extension.js'", "'./extension-stub.mjs'")
    .replace("'./lib/layout.js'", `'${pathToFileURL(path.join(ROOT, 'lib/layout.js')).href}'`);

const extensionModulePath = path.join(TEMP_DIR, 'extension.mjs');
fs.writeFileSync(extensionModulePath, extensionSource);

let importCounter = 0;

class FakeActor {
    constructor(name = '') {
        this.name = name;
        this.visible = true;
        this.style = null;
        this.parent = null;
        this._finalized = false;
    }

    get_parent() {
        return this.parent;
    }

    is_finalized() {
        return this._finalized;
    }

    get_style() {
        this._assertAlive();
        return this.style;
    }

    set_style(style) {
        this._assertAlive();
        this.style = style;
    }

    show() {
        this._assertAlive();
        this.visible = true;
    }

    hide() {
        this._assertAlive();
        this.visible = false;
    }

    _assertAlive() {
        if (this._finalized)
            throw new Error('Actor has been disposed');
    }
}

class FakeBox {
    constructor(name) {
        this.name = name;
        this.children = [];
        this.signals = new Map();
        this.nextSignalId = 0;
    }

    connect(signal, callback) {
        const id = ++this.nextSignalId;
        this.signals.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this.signals.delete(id);
    }

    emit(signal, ...args) {
        for (const {signal: name, callback} of this.signals.values()) {
            if (name === signal)
                callback(this, ...args);
        }
    }

    get_children() {
        return [...this.children];
    }

    get_n_children() {
        return this.children.length;
    }

    insert_child_at_index(actor, index) {
        actor._assertAlive();
        if (actor.parent)
            throw new Error('Actor already has a parent');
        const position = Math.max(0, Math.min(index, this.children.length));
        this.children.splice(position, 0, actor);
        actor.parent = this;
        this.emit('child-added', actor);
    }

    remove_child(actor) {
        const index = this.children.indexOf(actor);
        if (index === -1)
            throw new Error('Actor is not a child of this box');
        this.children.splice(index, 1);
        actor.parent = null;
        this.emit('child-removed', actor);
    }

    set_child_at_index(actor, index) {
        actor._assertAlive();
        const current = this.children.indexOf(actor);
        if (current === -1)
            throw new Error('Actor is not a child of this box');
        const position = Math.max(0, Math.min(index, this.children.length - 1));
        this.children.splice(current, 1);
        this.children.splice(position, 0, actor);
    }
}

class FakeSettings {
    constructor(values = {}) {
        this.values = {...values};
        this.listeners = new Map();
        this.nextSignalId = 0;
    }

    get_string(key) {
        return this.values[key] ?? '';
    }

    set_string(key, value) {
        this.values[key] = String(value);
        this._emit(key);
    }

    get_int(key) {
        return Number(this.values[key] ?? 0);
    }

    set_int(key, value) {
        this.values[key] = Number(value);
        this._emit(key);
    }

    connect(signal, callback) {
        const id = ++this.nextSignalId;
        this.listeners.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this.listeners.delete(id);
    }

    _emit(key) {
        for (const {signal, callback} of [...this.listeners.values()]) {
            if (signal === `changed::${key}`)
                callback(this, key);
        }
    }
}

function createHarness({itemConfigs = {}, enabled = {}} = {}) {
    const boxes = {
        left: new FakeBox('left'),
        center: new FakeBox('center'),
        right: new FakeBox('right'),
    };
    const panel = {
        _leftBox: boxes.left,
        _centerBox: boxes.center,
        _rightBox: boxes.right,
        statusArea: {},
    };
    const settings = new FakeSettings({
        'item-configs': JSON.stringify(itemConfigs),
        'detected-items': '[]',
        'rescan-request': 0,
    });
    const state = {
        panel,
        settings,
        timers: new Map(),
        nextTimerId: 0,
        nextSessionId: 0,
        sessionHandlers: new Map(),
        sessionMode: {isLocked: false, currentMode: 'user'},
        enabled,
    };
    globalThis.__TBL_STUBS__ = state;

    for (const spec of enabled.left ?? [])
        addIndicator(boxes.left, panel, spec.role, spec, spec.index);
    for (const spec of enabled.center ?? [])
        addIndicator(boxes.center, panel, spec.role, spec, spec.index);
    for (const spec of enabled.right ?? [])
        addIndicator(boxes.right, panel, spec.role, spec, spec.index);

    const flushTimers = () => {
        const entries = [...state.timers.entries()].sort((a, b) => a[1].delay - b[1].delay);
        state.timers.clear();
        for (const [, timer] of entries)
            timer.callback();
    };

    const makeExtension = async () => {
        const mod = await import(`${pathToFileURL(extensionModulePath).href}?v=${++importCounter}`);
        const ext = new mod.default();
        ext.enable();
        return ext;
    };

    const setConfigs = configs => {
        settings.set_string('item-configs', JSON.stringify(configs));
    };

    const detected = () => JSON.parse(settings.get_string('detected-items'));

    const keysIn = box => boxes[box].get_children().map(actor => {
        const entry = Object.entries(panel.statusArea).find(([, ind]) => ind.container === actor);
        return entry ? entry[0] : `widget:${actor.name}`;
    });

    return {
        boxes,
        panel,
        settings,
        state,
        flushTimers,
        makeExtension,
        setConfigs,
        detected,
        keysIn,
    };
}

function addIndicator(box, panel, role, spec = {}, index = undefined) {
    const actor = new FakeActor(role);
    actor.visible = spec.visible ?? true;
    const indicator = {
        container: actor,
        _indicator: spec.appId ? {id: spec.appId} : undefined,
    };
    panel.statusArea[role] = indicator;
    const pos = index ?? box.get_n_children();
    box.insert_child_at_index(actor, pos);
    return actor;
}

function addWidget(box, panel, name, index = undefined, visible = true) {
    const actor = new FakeActor(name);
    actor.visible = visible;
    const pos = index ?? box.get_n_children();
    box.insert_child_at_index(actor, pos);
    return actor;
}

function standardPanel() {
    return {
        left: [
            {role: 'media', index: 0},
            {role: 'appindicator-:1.10@/StatusNotifierItem', index: 1, appId: 'hex'},
            {role: 'runcat-indicator', index: 2},
            {role: 'Clipboard History Indicator', index: 3},
            {role: 'activities', index: 4, visible: false},
        ],
        center: [
            {role: 'city-clock-weather@hwngtr.github.io', index: 0},
        ],
        right: [
            {role: 'quickSettings', index: 0},
            {role: 'a11y', index: 1, visible: false},
            {role: 'dateMenu', index: 2},
        ],
    };
}

test('applies pinned zones, colliding offsets, spacing, and hide state', async () => {
    const harness = createHarness({
        itemConfigs: {
            'runcat-indicator': {box: 'left', offset: 1, marginLeft: 4, marginRight: 2, hidden: false},
            'Clipboard History Indicator': {box: 'left', offset: 1, marginLeft: 0, marginRight: 0, hidden: true},
            'dateMenu': {box: 'center', offset: 0, marginLeft: 0, marginRight: 0, hidden: false},
        },
        enabled: standardPanel(),
    });
    const ext = await harness.makeExtension();
    harness.flushTimers();

    assert.deepEqual(harness.keysIn('left'), [
        'media',
        'runcat-indicator',
        'Clipboard History Indicator',
        'appindicator-:1.10@/StatusNotifierItem',
        'activities',
    ]);
    assert.deepEqual(harness.keysIn('center'), ['dateMenu', 'city-clock-weather@hwngtr.github.io']);
    assert.deepEqual(harness.keysIn('right'), ['quickSettings', 'a11y']);

    const runcat = harness.panel.statusArea['runcat-indicator'].container;
    const clipboard = harness.panel.statusArea['Clipboard History Indicator'].container;
    assert.match(runcat.style, /margin-left: 4px/);
    assert.match(runcat.style, /margin-right: 2px/);
    assert.equal(clipboard.visible, false);

    const detected = harness.detected();
    assert.equal(detected.length, 9);
    assert.equal(detected.find(item => item.key === 'quickSettings').label, 'Quick Settings');
    assert.equal(detected.find(item => item.key === 'appindicator:hex').currentBox, 'left');

    ext.disable();
});

test('unpinning to default with spacing restores the original box, and reset restores style', async () => {
    const harness = createHarness({enabled: standardPanel()});
    const ext = await harness.makeExtension();
    harness.flushTimers();

    const hexActor = harness.panel.statusArea['appindicator-:1.10@/StatusNotifierItem'].container;
    hexActor.style = 'color: red;';

    // Pin hex to the right zone, slot 1.
    harness.setConfigs({
        'appindicator:hex': {box: 'right', offset: 1, marginLeft: 0, marginRight: 0, hidden: false},
    });
    harness.flushTimers();
    assert.deepEqual(harness.keysIn('right'), [
        'quickSettings',
        'appindicator-:1.10@/StatusNotifierItem',
        'a11y',
        'dateMenu',
    ]);

    // Change only Zone back to Default while keeping a margin override.
    harness.setConfigs({
        'appindicator:hex': {box: 'default', offset: 0, marginLeft: 6, marginRight: 0, hidden: false},
    });
    harness.flushTimers();
    assert.deepEqual(harness.keysIn('left'), [
        'media',
        'appindicator-:1.10@/StatusNotifierItem',
        'runcat-indicator',
        'Clipboard History Indicator',
        'activities',
    ]);
    assert.match(hexActor.style, /^color: red/);
    assert.match(hexActor.style, /margin-left: 6px/);

    // Remove the override entirely: original style returns.
    harness.setConfigs({});
    harness.flushTimers();
    assert.equal(hexActor.style, 'color: red;');
    assert.deepEqual(harness.keysIn('left'), [
        'media',
        'appindicator-:1.10@/StatusNotifierItem',
        'runcat-indicator',
        'Clipboard History Indicator',
        'activities',
    ]);

    ext.disable();
});

test('widget keys stay stable when unregistered panel widgets move', async () => {
    const harness = createHarness({
        enabled: {
            left: [{role: 'media', index: 0}],
            center: [],
            right: [{role: 'dateMenu', index: 0}],
        },
    });
    const widget = addWidget(harness.boxes.left, harness.panel, 'custom-panel-widget', 1);
    const ext = await harness.makeExtension();
    harness.flushTimers();

    harness.setConfigs({
        'widget:custom-panel-widget': {box: 'right', offset: 0, marginLeft: 3, marginRight: 0, hidden: false},
    });
    harness.flushTimers();

    assert.deepEqual(harness.keysIn('right'), ['widget:custom-panel-widget', 'dateMenu']);
    assert.deepEqual(harness.keysIn('left'), ['media']);
    assert.match(widget.style, /margin-left: 3px/);
    assert.equal(harness.detected().find(item => item.key === 'widget:custom-panel-widget').currentBox, 'right');

    // A later unrelated panel change must not bounce the widget back or orphan the override.
    addIndicator(harness.boxes.right, harness.panel, 'late-right', {}, 1);
    harness.flushTimers();
    assert.equal(widget.parent, harness.boxes.right);

    ext.disable();
    assert.deepEqual(harness.keysIn('left'), ['media', 'widget:custom-panel-widget']);
    assert.equal(widget.style, null);
});

test('already hidden items stay hidden after removing our hide override', async () => {
    const harness = createHarness({enabled: standardPanel()});
    const ext = await harness.makeExtension();
    harness.flushTimers();

    const a11y = harness.panel.statusArea.a11y.container;
    assert.equal(a11y.visible, false);

    harness.setConfigs({
        a11y: {box: 'default', offset: 0, marginLeft: 0, marginRight: 0, hidden: true},
    });
    harness.flushTimers();
    assert.equal(a11y.visible, false);

    harness.setConfigs({});
    harness.flushTimers();
    assert.equal(a11y.visible, false);

    ext.disable();
    assert.equal(a11y.visible, false);
});

test('hidden items are shown again when our hide override is removed', async () => {
    const harness = createHarness({enabled: standardPanel()});
    const ext = await harness.makeExtension();
    harness.flushTimers();

    const media = harness.panel.statusArea.media.container;
    harness.setConfigs({
        media: {box: 'default', offset: 0, marginLeft: 0, marginRight: 0, hidden: true},
    });
    harness.flushTimers();
    assert.equal(media.visible, false);

    harness.setConfigs({});
    harness.flushTimers();
    assert.equal(media.visible, true);
    ext.disable();
});

test('replacement indicator actors receive active overrides safely', async () => {
    const harness = createHarness({
        itemConfigs: {
            'runcat-indicator': {box: 'right', offset: 0, marginLeft: 5, marginRight: 0, hidden: false},
        },
        enabled: standardPanel(),
    });
    const ext = await harness.makeExtension();
    harness.flushTimers();

    const oldActor = harness.panel.statusArea['runcat-indicator'].container;
    assert.equal(oldActor.parent, harness.boxes.right);
    assert.match(oldActor.style, /margin-left: 5px/);

    // Simulate the providing extension replacing its indicator.
    oldActor.get_parent().remove_child(oldActor);
    oldActor._finalized = true;
    const newActor = new FakeActor('runcat-indicator');
    const newIndicator = {container: newActor};
    harness.panel.statusArea['runcat-indicator'] = newIndicator;
    harness.boxes.left.insert_child_at_index(newActor, 1);
    harness.flushTimers();

    assert.equal(newActor.parent, harness.boxes.right);
    assert.match(newActor.style, /margin-left: 5px/);

    harness.setConfigs({});
    harness.flushTimers();
    assert.equal(newActor.parent, harness.boxes.left);
    assert.equal(newActor.style, null);

    ext.disable();
});

test('disable restores layout even when a tracked actor was disposed', async () => {
    const harness = createHarness({
        itemConfigs: {
            'runcat-indicator': {box: 'right', offset: 0, marginLeft: 5, marginRight: 0, hidden: true},
            'appindicator:hex': {box: 'center', offset: 0, marginLeft: 0, marginRight: 0, hidden: false},
        },
        enabled: standardPanel(),
    });
    const ext = await harness.makeExtension();
    harness.flushTimers();

    const runcat = harness.panel.statusArea['runcat-indicator'].container;
    runcat._finalized = true;

    assert.doesNotThrow(() => ext.disable());
    assert.equal(harness.panel.statusArea['appindicator-:1.10@/StatusNotifierItem'].container.parent, harness.boxes.left);
    assert.deepEqual(harness.keysIn('center'), ['city-clock-weather@hwngtr.github.io']);
});

test('session lock restores the panel and unlock reapplies the layout', async () => {
    const harness = createHarness({
        itemConfigs: {
            dateMenu: {box: 'left', offset: 0, marginLeft: 0, marginRight: 0, hidden: false},
        },
        enabled: standardPanel(),
    });
    const ext = await harness.makeExtension();
    harness.flushTimers();
    assert.equal(harness.panel.statusArea.dateMenu.container.parent, harness.boxes.left);

    harness.state.sessionMode.isLocked = true;
    for (const handler of harness.state.sessionHandlers.values())
        handler();
    assert.equal(harness.panel.statusArea.dateMenu.container.parent, harness.boxes.right);

    // Panel churn while locked must not reapply the layout.
    addIndicator(harness.boxes.right, harness.panel, 'screenRecording', {}, 0);
    harness.flushTimers();
    assert.equal(harness.panel.statusArea.dateMenu.container.parent, harness.boxes.right);

    harness.state.sessionMode.isLocked = false;
    for (const handler of harness.state.sessionHandlers.values())
        handler();
    harness.flushTimers();
    assert.equal(harness.panel.statusArea.dateMenu.container.parent, harness.boxes.left);

    ext.disable();
});

test('rescan-request triggers a fresh detected-items snapshot', async () => {
    const harness = createHarness({enabled: standardPanel()});
    const ext = await harness.makeExtension();
    harness.flushTimers();

    harness.settings.set_string('detected-items', '[]');
    addWidget(harness.boxes.right, harness.panel, 'late-widget', 0);
    harness.flushTimers();
    // Panel signal scheduling runs the apply and publishes the new item.
    assert.ok(harness.detected().some(item => item.key === 'widget:late-widget'));

    harness.settings.set_string('detected-items', '[]');
    harness.settings.set_int('rescan-request', 1);
    harness.flushTimers();
    assert.ok(harness.detected().some(item => item.key === 'widget:late-widget'));

    ext.disable();
});

test('panel without expected boxes fails gracefully', async () => {
    const harness = createHarness();
    harness.state.panel._leftBox = null;
    const ext = await harness.makeExtension();
    harness.flushTimers();
    assert.doesNotThrow(() => ext.disable());
});
