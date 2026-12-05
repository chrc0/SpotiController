// Pure JerryScript-safe UI state helpers for Watch GT 5 SpotiController.

function padTwoDigits(num) {
    const safe = typeof num === 'number' && !isNaN(num) ? Math.floor(Math.abs(num)) : 0;
    return safe < 10 ? '0' + String(safe) : String(safe);
}

export function formatClockHHMM(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date();
    return padTwoDigits(d.getHours()) + ':' + padTwoDigits(d.getMinutes());
}

export function computeProgressPercent(progressMs, durationMs) {
    if (typeof durationMs !== 'number' || isNaN(durationMs) || durationMs <= 0) {
        return 0;
    }
    const rawProgress = typeof progressMs === 'number' && !isNaN(progressMs) ? progressMs : 0;
    const clamped = Math.max(0, Math.min(durationMs, rawProgress));
    const pct = Math.round((clamped / durationMs) * 100);
    if (pct < 0) {
        return 0;
    }
    if (pct > 100) {
        return 100;
    }
    return pct;
}

export function stepPlaybackProgress(progressMs, durationMs, deltaMs) {
    if (typeof durationMs !== 'number' || isNaN(durationMs) || durationMs <= 0) {
        return 0;
    }
    const base = typeof progressMs === 'number' && !isNaN(progressMs) && progressMs > 0 ? progressMs : 0;
    const step = typeof deltaMs === 'number' && !isNaN(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    return Math.min(durationMs, base + step);
}

export function decorateMediaItems(items, activeUri) {
    if (!Array.isArray(items)) {
        return [];
    }
    const targetUri = activeUri ? String(activeUri) : '';
    const decorated = [];
    for (let i = 0; i < items.length; i += 1) {
        const raw = items[i] || {};
        const itemId = raw.id ? String(raw.id) : '';
        const itemUri = raw.uri ? String(raw.uri) : '';
        decorated.push({
            id: itemId,
            name: raw.name ? String(raw.name) : '',
            artist: raw.artist ? String(raw.artist) : '',
            uri: itemUri,
            rowKey: String(i) + '_' + (itemId || String(i)),
            isActive: Boolean(targetUri && itemUri && itemUri === targetUri)
        });
    }
    return decorated;
}
