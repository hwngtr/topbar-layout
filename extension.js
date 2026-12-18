import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    BOX_NAMES,
    MAX_MARGIN,
    clampInt,
    computeBoxOrder,
    isPinned,
    parseConfigs,
    prettifyRole,
    stableKeyForRole,
    widgetNameForActor,
} from './lib/layout.js';

export default class TopBarLayoutExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._applying = false;
        this._debounceId = 0;
        this._originals = new Map();
        this._lastDetectedJson = null;
        this._boxSignals = [];
        this._settingsSignals = [];
        this._sessionSignal = 0;
        this._boxes = null;

        const panel = Main.panel;
        if (!panel?._leftBox || !panel?._centerBox || !panel?._rightBox) {
            console.warn('Top Bar Layout: GNOME Shell panel is unavailable');
            this._settings = null;
            return;
        }

        this._boxes = {
            left: panel._leftBox,
            center: panel._centerBox,
            right: panel._rightBox,
        };

        for (const boxName of BOX_NAMES) {
            const box = this._boxes[boxName];
            const addedId = box.connect('child-added', () => this._onPanelChanged());
            const removedId = box.connect('child-removed', () => this._onPanelChanged());
            this._boxSignals.push({box, id: addedId}, {box, id: removedId});
        }

        this._settingsSignals.push(
            this._settings.connect('changed::item-configs', () => this._scheduleApply(20)),
            this._settings.connect('changed::rescan-request', () => this._scheduleApply(0)),
        );

        if (Main.sessionMode?.connect) {
            this._sessionSignal = Main.sessionMode.connect('updated', () => {
                if (this._isLockedSession()) {
                    this._cancelScheduled();
                    this._restoreAll();
                } else {
                    this._scheduleApply(150);
                }
            });
        }

        // Let the rest of the session finish populating panel indicators first.
        if (!this._isLockedSession())
            this._scheduleApply(150);
    }

    disable() {
        this._cancelScheduled();

        for (const {box, id} of this._boxSignals) {
            if (box && id) {
                try {
                    box.disconnect(id);
                } catch {
                    // The box may already be gone during shell shutdown.
                }
            }
        }
        this._boxSignals = [];

        if (this._settings) {
            for (const id of this._settingsSignals) {
                if (id)
                    this._settings.disconnect(id);
            }
        }
        this._settingsSignals = [];

        if (this._sessionSignal && Main.sessionMode?.disconnect) {
            try {
                Main.sessionMode.disconnect(this._sessionSignal);
            } catch {
                // Session mode may already be torn down.
            }
            this._sessionSignal = 0;
        }

        this._restoreAll();
        this._originals.clear();
        this._boxes = null;
        this._settings = null;
        this._lastDetectedJson = null;
        this._applying = false;
    }

    _isLockedSession() {
        const mode = Main.sessionMode;
        if (!mode)
            return false;
        return Boolean(mode.isLocked) || mode.currentMode === 'unlock-dialog';
    }

    _cancelScheduled() {
        if (!this._debounceId)
            return;
        GLib.source_remove(this._debounceId);
        this._debounceId = 0;
    }

    _onPanelChanged() {
        if (this._applying)
            return;
        this._scheduleApply(120);
    }

    _scheduleApply(delayMs) {
        if (!this._settings || !this._boxes)
            return;

        this._cancelScheduled();
        this._debounceId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            Math.max(0, delayMs),
            () => {
                this._debounceId = 0;
                this._applyLayout();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _scanPanelItems() {
        const actorToMeta = new Map();
        for (const [role, indicator] of Object.entries(Main.panel.statusArea ?? {})) {
            if (indicator?.container)
                actorToMeta.set(indicator.container, {role, indicator});
        }

        const items = [];
        const seenKeys = new Map();

        for (const boxName of BOX_NAMES) {
            const box = this._boxes[boxName];
            if (!box)
                continue;

            box.get_children().forEach((actor, index) => {
                const meta = actorToMeta.get(actor);
                let role;
                let key;
                let label;

                if (meta) {
                    role = meta.role;
                    key = stableKeyForRole(meta.role, meta.indicator);
                    label = prettifyRole(meta.role, meta.indicator);
                } else {
                    const name = widgetNameForActor(actor);
                    role = `widget:${name}`;
                    key = `widget:${name}`;
                    label = prettifyRole(role);
                }

                const count = seenKeys.get(key) ?? 0;
                seenKeys.set(key, count + 1);
                if (count > 0) {
                    key = `${key}#${count + 1}`;
                    label = `${label} (${count + 1})`;
                }

                items.push({
                    key,
                    role,
                    label,
                    actor,
                    currentBox: boxName,
                    currentIndex: index,
                    visible: actor.visible,
                });
            });
        }

        return items;
    }

    _isInPanel(actor) {
        if (!actor || actor.is_finalized?.() || !this._boxes)
            return false;
        const parent = actor.get_parent?.();
        if (!parent)
            return false;
        return BOX_NAMES.some(boxName => this._boxes[boxName] === parent);
    }

    _applyMargins(actor, originalStyle, marginLeft, marginRight) {
        const left = clampInt(marginLeft, 0, MAX_MARGIN, 0);
        const right = clampInt(marginRight, 0, MAX_MARGIN, 0);

        if (left === 0 && right === 0) {
            actor.set_style(originalStyle || null);
            return;
        }

        const parts = [];
        const base = (originalStyle ?? '').trim();
        if (base)
            parts.push(base.replace(/;+\s*$/, ''));
        if (left > 0)
            parts.push(`margin-left: ${left}px`);
        if (right > 0)
            parts.push(`margin-right: ${right}px`);

        actor.set_style(`${parts.join('; ')};`);
    }

    _restoreBox(record) {
        const {actor, boxName, index} = record;
        if (!actor || actor.is_finalized?.() || !this._isInPanel(actor))
            return false;

        const targetBox = this._boxes?.[boxName];
        if (!targetBox)
            return false;

        const parent = actor.get_parent();
        if (parent !== targetBox) {
            parent.remove_child(actor);
            const position = Math.max(0, Math.min(index, targetBox.get_n_children()));
            targetBox.insert_child_at_index(actor, position);
            return true;
        }

        const currentIndex = targetBox.get_children().indexOf(actor);
        const maxIndex = Math.max(0, targetBox.get_n_children() - 1);
        const position = Math.max(0, Math.min(index, maxIndex));
        if (currentIndex !== -1 && currentIndex !== position)
            targetBox.set_child_at_index(actor, position);
        return true;
    }

    _restoreStyleAndVisibility(record) {
        const {actor} = record;
        if (!actor || actor.is_finalized?.())
            return;

        actor.set_style(record.style || null);
        if (record.hiddenByUs) {
            actor.show();
            record.hiddenByUs = false;
        }
    }

    _restoreRecord(key, liveActor = null) {
        const record = this._originals.get(key);
        if (!record)
            return;

        const {actor} = record;
        if (!actor || actor.is_finalized?.()) {
            this._originals.delete(key);
            return;
        }

        // A replacement actor for this key was never modified by us.
        if (liveActor && liveActor !== actor) {
            this._originals.delete(key);
            return;
        }

        if (record.boxPinned)
            this._restoreBox(record);
        this._restoreStyleAndVisibility(record);
        this._originals.delete(key);
    }

    _restoreAll() {
        if (!this._boxes)
            return;

        this._applying = true;
        try {
            // Restore in original panel order so relative ordering comes back correctly.
            const entries = Array.from(this._originals.entries()).sort((a, b) => {
                const boxOrder = String(a[1].boxName).localeCompare(String(b[1].boxName));
                return boxOrder || (a[1].index - b[1].index);
            });

            for (const [key, record] of entries) {
                if (!record.actor || record.actor.is_finalized?.()) {
                    this._originals.delete(key);
                    continue;
                }
                if (record.boxPinned)
                    this._restoreBox(record);
                this._restoreStyleAndVisibility(record);
            }
        } finally {
            this._originals.clear();
            this._applying = false;
        }
    }

    _applyLayout() {
        if (!this._settings || !this._boxes || this._applying)
            return;

        if (this._isLockedSession()) {
            this._restoreAll();
            return;
        }

        const configs = parseConfigs(this._settings.get_string('item-configs'));
        const items = this._scanPanelItems();
        const itemsByKey = new Map(items.map(item => [item.key, item]));

        this._applying = true;
        try {
            // Drop dead or replaced records and fully restore items whose config is gone.
            for (const [key, record] of Array.from(this._originals.entries())) {
                if (!record.actor || record.actor.is_finalized?.()) {
                    this._originals.delete(key);
                    continue;
                }

                const liveItem = itemsByKey.get(key);
                if (liveItem && liveItem.actor !== record.actor) {
                    this._restoreStyleAndVisibility(record);
                    this._originals.delete(key);
                    continue;
                }

                if (!configs[key])
                    this._restoreRecord(key, liveItem?.actor ?? null);
            }

            // Capture original state for newly configured live items.
            for (const item of items) {
                if (!configs[item.key] || this._originals.has(item.key))
                    continue;

                this._originals.set(item.key, {
                    actor: item.actor,
                    boxName: item.currentBox,
                    index: item.currentIndex,
                    style: item.actor.get_style?.() ?? '',
                    boxPinned: false,
                    hiddenByUs: false,
                });
            }

            // Apply per-item visibility and spacing.
            for (const item of items) {
                const config = configs[item.key];
                if (!config)
                    continue;

                const record = this._originals.get(item.key);
                if (!record)
                    continue;

                if (!isPinned(config) && record.boxPinned) {
                    this._restoreBox(record);
                    record.boxPinned = false;
                }

                this._applyMargins(
                    item.actor,
                    record.style,
                    config.marginLeft,
                    config.marginRight
                );

                if (config.hidden) {
                    if (!record.hiddenByUs) {
                        if (item.actor.visible) {
                            item.actor.hide();
                            record.hiddenByUs = true;
                        }
                    } else if (item.actor.visible) {
                        item.actor.hide();
                    }
                } else if (record.hiddenByUs) {
                    item.actor.show();
                    record.hiddenByUs = false;
                }
            }

            // Re-scan after restoring any pins so boxes reflect the real current state.
            const liveItems = this._scanPanelItems();
            const liveByKey = new Map(liveItems.map(item => [item.key, item]));
            const layoutItems = liveItems.map(item => {
                const record = this._originals.get(item.key);
                return {
                    key: item.key,
                    currentBox: item.currentBox,
                    currentIndex: item.currentIndex,
                    tieIndex: record ? record.index : item.currentIndex,
                };
            });
            const order = computeBoxOrder(layoutItems, configs);

            // Phase A: move every item into its target box.
            for (const boxName of BOX_NAMES) {
                const box = this._boxes[boxName];
                for (const key of order[boxName]) {
                    const actor = liveByKey.get(key)?.actor;
                    if (!actor || actor.is_finalized?.())
                        continue;
                    if (actor.get_parent() !== box) {
                        const parent = actor.get_parent();
                        if (parent)
                            parent.remove_child(actor);
                        box.insert_child_at_index(actor, box.get_n_children());
                    }
                }
            }

            // Phase B: sort each box into its computed final order.
            for (const boxName of BOX_NAMES) {
                const box = this._boxes[boxName];
                const desiredKeys = order[boxName];
                for (let index = 0; index < desiredKeys.length; index++) {
                    const actor = liveByKey.get(desiredKeys[index])?.actor;
                    if (!actor || actor.is_finalized?.())
                        continue;
                    const currentIndex = box.get_children().indexOf(actor);
                    if (currentIndex !== -1 && currentIndex !== index)
                        box.set_child_at_index(actor, index);
                }
            }

            for (const item of liveItems) {
                const record = this._originals.get(item.key);
                if (!record)
                    continue;
                record.boxPinned = isPinned(configs[item.key]);
            }
        } finally {
            this._applying = false;
        }

        this._publishDetectedItems();
    }

    _publishDetectedItems() {
        if (!this._settings || !this._boxes)
            return;

        const detected = this._scanPanelItems().map(item => ({
            key: item.key,
            role: item.role,
            label: item.label,
            currentBox: item.currentBox,
            currentIndex: item.currentIndex,
            visible: item.visible,
        }));
        const json = JSON.stringify(detected);
        if (json === this._lastDetectedJson && json === this._settings.get_string('detected-items'))
            return;

        this._lastDetectedJson = json;
        this._settings.set_string('detected-items', json);
    }
}
