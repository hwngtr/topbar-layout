import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    BOX_NAMES,
    MAX_MARGIN,
    MAX_OFFSET,
    formatItemSubtitle,
    isEmptyConfig,
    isPinned,
    parseConfigs,
    parseDetectedItems,
    serializeConfigs,
} from './lib/layout.js';

const ZONE_OPTIONS = ['default', ...BOX_NAMES];
const ZONE_LABELS = ['Default', 'Left', 'Center', 'Right'];

function escapeMarkup(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function blankConfig() {
    return {
        box: 'default',
        offset: 0,
        marginLeft: 0,
        marginRight: 0,
        hidden: false,
    };
}

function structureSignature(items) {
    return items
        .map(item => [item.key, item.currentBox, item.label].join('\u0000'))
        .sort()
        .join('\u0001');
}

export default class TopBarLayoutPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(680, 760);

        const page = new Adw.PreferencesPage({
            title: 'Top Bar Layout',
            icon_name: 'view-grid-symbolic',
        });
        window.add(page);

        const expandedKeys = new Set();
        const rowUpdaters = new Map();
        let dynamicGroups = [];
        let currentDetected = [];
        let lastStructureSignature = '';
        let lastSavedJson = settings.get_string('item-configs');
        let rebuildId = 0;

        const overviewGroup = new Adw.PreferencesGroup({
            title: 'Overview',
            description: 'Move any indicator to Left, Center, or Right at an exact slot, add horizontal spacing, or hide it. Changes apply live.',
        });
        page.add(overviewGroup);

        const statusRow = new Adw.ActionRow({
            title: 'Detected top bar items',
            subtitle: 'Waiting for GNOME Shell extension…',
        });

        const refreshButton = new Gtk.Button({
            label: 'Refresh',
            valign: Gtk.Align.CENTER,
        });
        refreshButton.set_tooltip_text('Ask the extension to rescan the top bar');
        statusRow.add_suffix(refreshButton);

        const resetAllButton = new Gtk.Button({
            label: 'Reset All',
            valign: Gtk.Align.CENTER,
        });
        resetAllButton.add_css_class('destructive-action');
        statusRow.add_suffix(resetAllButton);
        overviewGroup.add(statusRow);

        overviewGroup.add(new Adw.ActionRow({
            title: 'Just Perfection users',
            subtitle: escapeMarkup('If you pin Clock & Calendar here, set Just Perfection’s Clock Menu Position to Center (default) so the two extensions do not compete.'),
        }));

        const loadConfigs = () => parseConfigs(settings.get_string('item-configs'));

        const saveConfigs = configs => {
            const json = serializeConfigs(configs);
            lastSavedJson = json;
            settings.set_string('item-configs', json);
        };

        const updateStatus = () => {
            const overrideCount = Object.keys(loadConfigs()).length;
            statusRow.subtitle = currentDetected.length > 0
                ? `${currentDetected.length} live indicators · ${overrideCount} customized`
                : 'No items detected yet. Enable Top Bar Layout, then log out and back in after installing.';
        };

        const updateItemConfig = (key, updater) => {
            const configs = loadConfigs();
            const current = configs[key] ?? blankConfig();
            const next = updater({...current});
            const stored = isEmptyConfig(next) ? null : next;

            if (stored)
                configs[key] = stored;
            else
                delete configs[key];

            saveConfigs(configs);
            updateStatus();
            return stored;
        };

        const clearDynamicGroups = () => {
            for (const group of dynamicGroups)
                page.remove(group);
            dynamicGroups = [];
            rowUpdaters.clear();
        };

        const buildItemRow = (item, key, configs) => {
            let currentItem = item;
            let currentCfg = configs[key] ?? null;
            const initial = currentCfg ?? blankConfig();

            const row = new Adw.ExpanderRow({
                title: escapeMarkup(item ? item.label : key),
                subtitle: escapeMarkup(formatItemSubtitle(currentItem, currentCfg, key)),
                expanded: expandedKeys.has(key),
            });

            row.connect('notify::expanded', () => {
                if (row.expanded)
                    expandedKeys.add(key);
                else
                    expandedKeys.delete(key);
            });

            const zoneRow = new Adw.ComboRow({
                title: 'Zone',
                subtitle: 'Which top bar section holds this item',
                model: Gtk.StringList.new(ZONE_LABELS),
                selected: Math.max(0, ZONE_OPTIONS.indexOf(initial.box)),
            });
            row.add_row(zoneRow);

            const offsetRow = new Adw.SpinRow({
                title: 'Position in zone',
                subtitle: 'Final slot: 0 is first (leftmost). Used when Zone is not Default.',
                adjustment: new Gtk.Adjustment({
                    lower: 0,
                    upper: MAX_OFFSET,
                    step_increment: 1,
                    page_increment: 5,
                    value: initial.offset,
                }),
                sensitive: isPinned(initial),
            });
            row.add_row(offsetRow);

            const marginLeftRow = new Adw.SpinRow({
                title: 'Left spacing (px)',
                subtitle: 'Extra horizontal space on the left of this item',
                adjustment: new Gtk.Adjustment({
                    lower: 0,
                    upper: MAX_MARGIN,
                    step_increment: 2,
                    page_increment: 8,
                    value: initial.marginLeft,
                }),
            });
            row.add_row(marginLeftRow);

            const marginRightRow = new Adw.SpinRow({
                title: 'Right spacing (px)',
                subtitle: 'Extra horizontal space on the right of this item',
                adjustment: new Gtk.Adjustment({
                    lower: 0,
                    upper: MAX_MARGIN,
                    step_increment: 2,
                    page_increment: 8,
                    value: initial.marginRight,
                }),
            });
            row.add_row(marginRightRow);

            const hideRow = new Adw.SwitchRow({
                title: 'Hide from top bar',
                active: Boolean(initial.hidden),
            });
            row.add_row(hideRow);

            const resetRow = new Adw.ActionRow({
                title: 'Reset this item',
                subtitle: 'Restore original zone, slot, spacing, and visibility',
            });
            const resetButton = new Gtk.Button({
                label: 'Reset',
                valign: Gtk.Align.CENTER,
            });
            resetRow.add_suffix(resetButton);
            row.add_row(resetRow);

            let syncing = false;
            const refreshSubtitle = () => {
                row.subtitle = escapeMarkup(formatItemSubtitle(currentItem, currentCfg, key));
            };

            rowUpdaters.set(key, (latestItem, latestCfg) => {
                currentItem = latestItem;
                currentCfg = latestCfg;
                refreshSubtitle();
            });

            zoneRow.connect('notify::selected', () => {
                if (syncing)
                    return;

                const box = ZONE_OPTIONS[zoneRow.selected] ?? 'default';
                offsetRow.sensitive = isPinned({box});
                currentCfg = updateItemConfig(key, config => ({
                    ...config,
                    box,
                    offset: Math.round(offsetRow.value),
                }));
                refreshSubtitle();
            });

            offsetRow.connect('notify::value', () => {
                if (syncing)
                    return;

                currentCfg = updateItemConfig(key, config => ({
                    ...config,
                    offset: Math.round(offsetRow.value),
                }));
                refreshSubtitle();
            });

            marginLeftRow.connect('notify::value', () => {
                if (syncing)
                    return;

                currentCfg = updateItemConfig(key, config => ({
                    ...config,
                    marginLeft: Math.round(marginLeftRow.value),
                }));
                refreshSubtitle();
            });

            marginRightRow.connect('notify::value', () => {
                if (syncing)
                    return;

                currentCfg = updateItemConfig(key, config => ({
                    ...config,
                    marginRight: Math.round(marginRightRow.value),
                }));
                refreshSubtitle();
            });

            hideRow.connect('notify::active', () => {
                if (syncing)
                    return;

                currentCfg = updateItemConfig(key, config => ({
                    ...config,
                    hidden: hideRow.active,
                }));
                refreshSubtitle();
            });

            resetButton.connect('clicked', () => {
                syncing = true;
                try {
                    zoneRow.selected = 0;
                    offsetRow.sensitive = false;
                    offsetRow.value = 0;
                    marginLeftRow.value = 0;
                    marginRightRow.value = 0;
                    hideRow.active = false;
                } finally {
                    syncing = false;
                }

                currentCfg = updateItemConfig(key, () => blankConfig());
                refreshSubtitle();
                if (!currentItem) {
                    if (!rebuildId) {
                        rebuildId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                            rebuildId = 0;
                            rebuild();
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                }
            });

            return row;
        };

        const rebuild = () => {
            clearDynamicGroups();
            currentDetected = parseDetectedItems(settings.get_string('detected-items'));
            const configs = loadConfigs();
            updateStatus();

            const byZone = {left: [], center: [], right: []};
            const liveKeys = new Set();

            for (const item of currentDetected) {
                liveKeys.add(item.key);
                const zone = BOX_NAMES.includes(item.currentBox) ? item.currentBox : 'right';
                byZone[zone].push(item);
            }

            const zoneSpecs = [
                {id: 'left', title: 'Left Zone'},
                {id: 'center', title: 'Center Zone'},
                {id: 'right', title: 'Right Zone'},
            ];

            for (const spec of zoneSpecs) {
                const list = byZone[spec.id].sort((a, b) => a.currentIndex - b.currentIndex);
                const group = new Adw.PreferencesGroup({
                    title: `${spec.title} (${list.length})`,
                });

                if (list.length === 0) {
                    group.add(new Adw.ActionRow({
                        title: 'Empty',
                        subtitle: `Move any indicator to ${spec.title} to populate this section.`,
                    }));
                } else {
                    for (const item of list)
                        group.add(buildItemRow(item, item.key, configs));
                }

                page.add(group);
                dynamicGroups.push(group);
            }

            const offlineKeys = Object.keys(configs).filter(key => !liveKeys.has(key));
            if (offlineKeys.length > 0) {
                const offlineGroup = new Adw.PreferencesGroup({
                    title: `Saved Overrides (${offlineKeys.length} not currently on the top bar)`,
                });
                for (const key of offlineKeys)
                    offlineGroup.add(buildItemRow(null, key, configs));
                page.add(offlineGroup);
                dynamicGroups.push(offlineGroup);
            }

            lastStructureSignature = structureSignature(currentDetected);
        };

        const updateDetected = items => {
            currentDetected = items;
            const itemsByKey = new Map(items.map(item => [item.key, item]));
            const configs = loadConfigs();

            for (const [key, updater] of rowUpdaters)
                updater(itemsByKey.get(key) ?? null, configs[key] ?? null);

            updateStatus();
        };

        const bumpRescan = () => {
            settings.set_int('rescan-request', settings.get_int('rescan-request') + 1);
        };

        refreshButton.connect('clicked', bumpRescan);

        resetAllButton.connect('clicked', () => {
            saveConfigs({});
            rebuild();
        });

        const detectedSignal = settings.connect('changed::detected-items', () => {
            const items = parseDetectedItems(settings.get_string('detected-items'));
            if (structureSignature(items) !== lastStructureSignature)
                rebuild();
            else
                updateDetected(items);
        });

        const configsSignal = settings.connect('changed::item-configs', () => {
            const raw = settings.get_string('item-configs');
            if (raw === lastSavedJson)
                return;
            lastSavedJson = raw;
            rebuild();
        });

        window.connect('close-request', () => {
            settings.disconnect(detectedSignal);
            settings.disconnect(configsSignal);
            if (rebuildId) {
                GLib.source_remove(rebuildId);
                rebuildId = 0;
            }
            return false;
        });

        lastSavedJson = settings.get_string('item-configs');
        rebuild();
        bumpRescan();
    }
}
