// Pure layout, parsing, and labelling helpers shared by the extension and prefs.
// This module intentionally has no GNOME imports so it can be unit-tested with Node.

export const BOX_NAMES = ['left', 'center', 'right'];
export const MAX_OFFSET = 50;
export const MAX_MARGIN = 128;

const BUILTIN_LABELS = {
    activities: 'Activities',
    dateMenu: 'Clock & Calendar',
    quickSettings: 'Quick Settings',
    a11y: 'Accessibility',
    keyboard: 'Keyboard Layout',
    dwellClick: 'Dwell Click',
    screenRecording: 'Screen Recording',
    screenSharing: 'Screen Sharing',
    aggregateMenu: 'System Menu',
};

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Clamp a value to an integer in [min, max], returning fallback for invalid numbers. */
export function clampInt(value, min, max, fallback = 0) {
    const number = Number(value);
    if (!Number.isFinite(number))
        return fallback;
    return Math.max(min, Math.min(max, Math.round(number)));
}

/** Parse a JSON string without throwing, returning fallback on malformed input. */
export function safeParseJson(raw, fallback) {
    if (typeof raw !== 'string')
        return fallback;
    try {
        const parsed = JSON.parse(raw);
        return parsed ?? fallback;
    } catch {
        return fallback;
    }
}

/** True when a normalized config has no active override. */
export function isEmptyConfig(config) {
    if (!config || typeof config !== 'object')
        return true;
    return !isPinned(config) &&
        clampInt(config.marginLeft, 0, MAX_MARGIN, 0) === 0 &&
        clampInt(config.marginRight, 0, MAX_MARGIN, 0) === 0 &&
        !config.hidden;
}

/** True when a config pins the item to an explicit top bar zone. */
export function isPinned(config) {
    return Boolean(config && BOX_NAMES.includes(config.box));
}

/** Validate and normalize one stored item config. Returns null for a no-op config. */
export function sanitizeConfig(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;

    const config = {
        box: BOX_NAMES.includes(raw.box) ? raw.box : 'default',
        offset: clampInt(raw.offset, 0, MAX_OFFSET, 0),
        marginLeft: clampInt(raw.marginLeft, 0, MAX_MARGIN, 0),
        marginRight: clampInt(raw.marginRight, 0, MAX_MARGIN, 0),
        hidden: Boolean(raw.hidden),
    };

    return isEmptyConfig(config) ? null : config;
}

/** Parse the GSettings item-configs value into a plain, sanitized config map. */
export function parseConfigs(raw) {
    const parsed = typeof raw === 'string' ? safeParseJson(raw, {}) : raw;
    const configs = {};

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return configs;

    for (const [key, value] of Object.entries(parsed)) {
        if (!key || UNSAFE_KEYS.has(key))
            continue;
        const config = sanitizeConfig(value);
        if (config)
            configs[key] = config;
    }

    return configs;
}

/** Serialize a config map deterministically (sorted keys, sanitized values). */
export function serializeConfigs(configs) {
    const ordered = {};
    if (!configs || typeof configs !== 'object' || Array.isArray(configs))
        return '{}';

    for (const key of Object.keys(configs).sort()) {
        if (!key || UNSAFE_KEYS.has(key))
            continue;
        const config = sanitizeConfig(configs[key]);
        if (config)
            ordered[key] = config;
    }

    return JSON.stringify(ordered);
}

/** Parse the detected-items snapshot written by the extension into safe records. */
export function parseDetectedItems(raw) {
    const parsed = typeof raw === 'string' ? safeParseJson(raw, []) : raw;
    if (!Array.isArray(parsed))
        return [];

    const items = [];
    for (const entry of parsed) {
        if (!entry || typeof entry !== 'object')
            continue;
        if (typeof entry.key !== 'string' || !entry.key)
            continue;

        items.push({
            key: entry.key,
            role: typeof entry.role === 'string' ? entry.role : entry.key,
            label: typeof entry.label === 'string' && entry.label
                ? entry.label
                : entry.key,
            currentBox: BOX_NAMES.includes(entry.currentBox) ? entry.currentBox : 'right',
            currentIndex: clampInt(entry.currentIndex, 0, Number.MAX_SAFE_INTEGER, 0),
            visible: Boolean(entry.visible),
        });
    }

    return items;
}

function humanize(text) {
    return String(text)
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[-_.:/@]+/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map(word => word[0].toUpperCase() + word.slice(1))
        .join(' ');
}

/** Return a human-friendly label for a panel role or widget role. */
export function prettifyRole(role, indicator = null) {
    if (typeof role !== 'string' || !role)
        return '';

    if (BUILTIN_LABELS[role])
        return BUILTIN_LABELS[role];

    if (role.startsWith('appindicator-')) {
        const appId = indicator?._indicator?.id;
        if (appId)
            return `Tray: ${appId}`;
        return `Tray: ${humanize(role.slice('appindicator-'.length))}`;
    }

    if (role.startsWith('widget:'))
        return `Widget: ${humanize(role.slice('widget:'.length))}`;

    const base = role.includes('@') ? role.split('@')[0] : role;
    return humanize(base) || role;
}

/**
 * Return the persistent key for a status-area role. AppIndicator keys use the
 * tray application id when available so they survive D-Bus name churn.
 */
export function stableKeyForRole(role, indicator = null) {
    if (typeof role !== 'string' || !role)
        return 'unknown';

    if (!role.startsWith('appindicator-'))
        return role;

    const appId = indicator?._indicator?.id;
    if (appId)
        return `appindicator:${appId}`;

    const suffix = role.slice('appindicator-'.length)
        .replace(/[^A-Za-z0-9._@/-]+/g, '_')
        .replace(/^_+/, '');
    return `appindicator:${suffix || 'unknown'}`;
}

/** Derive a stable-ish name for a panel widget that is not in statusArea. */
export function widgetNameForActor(actor) {
    if (actor?.name)
        return actor.name;
    if (actor?.constructor?.$gtype?.name)
        return actor.constructor.$gtype.name;
    const constructorName = actor?.constructor?.name;
    if (constructorName && constructorName !== 'Object')
        return constructorName;
    return 'panel-item';
}

/**
 * Compute the final desired order of keys for each top bar box.
 *
 * Unpinned items keep their current relative order inside their current box.
 * Pinned items target an explicit final slot in their chosen box (0 = first /
 * leftmost). Colliding or out-of-range offsets are resolved deterministically:
 * pins are sorted by (offset, original index, key), forced to strictly
 * increasing slots, and clamped so no item is lost.
 *
 * @param {Array<{key: string, currentBox: string, currentIndex: number, tieIndex?: number}>} items
 * @param {Record<string, object>} configs
 * @returns {{left: string[], center: string[], right: string[]}}
 */
export function computeBoxOrder(items, configs) {
    const order = {};

    for (const boxName of BOX_NAMES) {
        const base = [];
        const pins = [];

        for (const item of items) {
            const config = configs[item.key];

            if (item.currentBox === boxName && !isPinned(config))
                base.push(item);

            if (isPinned(config) && config.box === boxName) {
                const tieNumber = Number(item.tieIndex ?? item.currentIndex ?? 0);
                pins.push({
                    item,
                    offset: clampInt(config.offset, 0, MAX_OFFSET, 0),
                    tie: Number.isFinite(tieNumber) ? tieNumber : 0,
                    key: item.key,
                });
            }
        }

        pins.sort((a, b) =>
            (a.offset - b.offset) ||
            (a.tie - b.tie) ||
            a.key.localeCompare(b.key));

        const baseCount = base.length;
        const pinCount = pins.length;

        if (pinCount === 0) {
            order[boxName] = base.map(item => item.key);
            continue;
        }

        // Resolve requested slots into strictly increasing final indices.
        const slots = [];
        let previous = -1;
        pins.forEach((pin, index) => {
            const requested = Math.max(pin.offset, previous + 1);
            const bounded = Math.min(requested, baseCount + index);
            slots.push(bounded);
            previous = bounded;
        });

        const merged = [];
        let baseIndex = 0;
        let pinIndex = 0;
        const total = baseCount + pinCount;

        for (let position = 0; position < total; position++) {
            if (pinIndex < pinCount && slots[pinIndex] === position) {
                merged.push(pins[pinIndex].item.key);
                pinIndex++;
            } else {
                merged.push(base[baseIndex++].key);
            }
        }

        order[boxName] = merged;
    }

    return order;
}

/** Format the subtitle shown in preferences for an item and its active config. */
export function formatItemSubtitle(item, config, key = '') {
    const parts = [];

    if (isPinned(config)) {
        const zone = config.box[0].toUpperCase() + config.box.slice(1);
        parts.push(`Pinned: ${zone} · slot ${clampInt(config.offset, 0, MAX_OFFSET, 0)}`);
    } else if (item) {
        const zone = item.currentBox[0].toUpperCase() + item.currentBox.slice(1);
        parts.push(`Default · currently ${zone} #${item.currentIndex}`);
    } else {
        parts.push('Saved · item not currently on top bar');
    }

    const marginLeft = clampInt(config?.marginLeft, 0, MAX_MARGIN, 0);
    const marginRight = clampInt(config?.marginRight, 0, MAX_MARGIN, 0);
    if (marginLeft > 0 || marginRight > 0)
        parts.push(`spacing ${marginLeft}/${marginRight}px`);

    if (config?.hidden)
        parts.push('Hidden');
    else if (item && !item.visible)
        parts.push('Hidden by GNOME/another extension');

    const identifier = item ? item.key : key;
    return identifier ? `${parts.join(' · ')}  [${identifier}]` : parts.join(' · ');
}
