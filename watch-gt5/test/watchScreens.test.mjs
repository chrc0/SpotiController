import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import indexPage from '../entry/src/main/js/MainAbility/pages/index/index.js';
import recentPage from '../entry/src/main/js/MainAbility/pages/recent/recent.js';
import albumsPage from '../entry/src/main/js/MainAbility/pages/albums/albums.js';
import albumTracksPage from '../entry/src/main/js/MainAbility/pages/albumTracks/albumTracks.js';
import { createP2pClient } from '../entry/src/main/js/MainAbility/common/wearengine.js';
import { createP2pBridge } from '../entry/src/main/js/MainAbility/common/p2pBridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainAbilityDir = path.resolve(__dirname, '../entry/src/main/js/MainAbility');

function mountPage(pageDef, deps = {}, params = {}) {
    const clonedData = {};
    for (const key of Object.keys(pageDef.data)) {
        const val = pageDef.data[key];
        clonedData[key] = Array.isArray(val) ? val.slice() : val;
    }
    const instance = {
        ...pageDef,
        data: { ...clonedData, ...params }
    };
    for (const key of Object.keys(instance.data)) {
        Object.defineProperty(instance, key, {
            get() {
                return instance.data[key];
            },
            set(value) {
                instance.data[key] = value;
            },
            enumerable: true,
            configurable: true
        });
    }
    if (typeof instance.onInit === 'function') {
        instance.onInit(deps);
    }
    return instance;
}

function createFakeBridge(handler) {
    const calls = [];
    return {
        calls,
        init() {
            return true;
        },
        getClient() {
            return null;
        },
        sendCommand(action, payload) {
            calls.push({ action, payload });
            return Promise.resolve(handler(action, payload || {}, calls.length));
        }
    };
}

function createFakeRouter() {
    const calls = [];
    return {
        calls,
        replace(options) {
            calls.push({ op: 'replace', options });
        }
    };
}

function flushPromises() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

test('all Watch GT 5 JS, HML, and CSS files obey Lite Wearable / JerryScript constraints', () => {
    const jsFiles = [
        'common/navigation.js',
        'common/errorBanner.js',
        'common/pageHelpers.js',
        'common/p2pBridge.js',
        'common/wearengine.js',
        'app.js',
        'pages/index/index.js',
        'pages/recent/recent.js',
        'pages/albums/albums.js',
        'pages/albumTracks/albumTracks.js'
    ];
    for (const rel of jsFiles) {
        const fullPath = path.join(mainAbilityDir, rel);
        assert.equal(fs.existsSync(fullPath), true, `${rel} must exist`);
        const src = fs.readFileSync(fullPath, 'utf8');
        assert.equal(src.includes('globalThis'), false, `${rel} must not use globalThis`);
        assert.equal(src.includes('FeatureAbility'), false, `${rel} must not use FeatureAbility`);
        assert.equal(src.includes('?.'), false, `${rel} must not use ?.`);
        assert.equal(src.includes('??'), false, `${rel} must not use ??`);
        assert.equal(/\basync\b/.test(src), false, `${rel} must not use async`);
        assert.equal(/\bawait\b/.test(src), false, `${rel} must not use await`);
    }

    const cssFiles = [
        'pages/index/index.css',
        'pages/recent/recent.css',
        'pages/albums/albums.css',
        'pages/albumTracks/albumTracks.css'
    ];
    for (const rel of cssFiles) {
        const fullPath = path.join(mainAbilityDir, rel);
        const css = fs.readFileSync(fullPath, 'utf8');
        assert.equal(css.includes('rgba('), false, `${rel} must not use rgba()`);
        assert.equal(/\bgrid\b/.test(css), false, `${rel} must not use CSS grid`);
        assert.equal(/\bgap\s*:/.test(css), false, `${rel} must not use gap`);
        assert.equal(css.includes('box-shadow'), false, `${rel} must not use box-shadow`);
        assert.equal(/\d+(vh|vw|rem)\b/.test(css), false, `${rel} must not use vh/vw/rem`);
        assert.equal(css.includes('var(--'), false, `${rel} must not use CSS variables`);
    }
});

test('index: onShow fetches GET_STATE and populates playback fields', async () => {
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_STATE') {
            return {
                ok: true,
                data: {
                    isPlaying: true,
                    track: 'Bohemian Rhapsody',
                    artist: 'Queen',
                    volume: 70,
                    shuffle: true,
                    repeat: 'context',
                    uri: 'spotify:track:123'
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });
    const router = createFakeRouter();
    const page = mountPage(indexPage, { p2pBridge: bridge, router, pollIntervalMs: 60000 });

    page.onShow();
    await flushPromises();

    assert.equal(bridge.calls.length, 1);
    assert.equal(bridge.calls[0].action, 'GET_STATE');
    assert.equal(page.isPlaying, true);
    assert.equal(page.track, 'Bohemian Rhapsody');
    assert.equal(page.artist, 'Queen');
    assert.equal(page.volume, 70);
    assert.equal(page.shuffle, true);
    assert.equal(page.repeat, 'context');
    assert.equal(page.hasError, false);
    assert.equal(page.errorBanner, '');

    page.onDestroy();
});

test('index: Play/Pause, Prev, Next, Volume -/+ clamping 0..100, Shuffle, Repeat cycle', async () => {
    const bridge = createFakeBridge((action, payload) => {
        if (action === 'GET_STATE') {
            return {
                ok: true,
                data: {
                    isPlaying: false,
                    track: 'Track 1',
                    artist: 'Artist 1',
                    volume: 95,
                    shuffle: false,
                    repeat: 'off',
                    uri: 'spotify:track:1'
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });
    const page = mountPage(indexPage, { p2pBridge: bridge, router: createFakeRouter(), pollIntervalMs: 60000 });

    page.onShow();
    await flushPromises();

    // Play/Pause
    page.onPlayPauseTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[1], { action: 'CMD_PLAY_PAUSE', payload: { currentlyPlaying: false } });
    assert.equal(page.isPlaying, true);

    // Next & Prev (each triggers a fresh GET_STATE refresh on success)
    page.onNextTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[2], { action: 'CMD_NEXT', payload: {} });
    assert.deepEqual(bridge.calls[3], { action: 'GET_STATE', payload: {} });

    page.onPrevTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[4], { action: 'CMD_PREV', payload: {} });
    assert.deepEqual(bridge.calls[5], { action: 'GET_STATE', payload: {} });

    // Volume Up clamps at 100
    page.onVolumeUpTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[6], { action: 'CMD_VOLUME', payload: { percent: 100 } });
    assert.equal(page.volume, 100);

    // Volume Down steps by 10 and clamps at 0
    page.volume = 5;
    page.onVolumeDownTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[7], { action: 'CMD_VOLUME', payload: { percent: 0 } });
    assert.equal(page.volume, 0);

    // Shuffle toggle
    page.onShuffleTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[8], { action: 'CMD_SHUFFLE', payload: { enabled: true } });
    assert.equal(page.shuffle, true);

    // Repeat cycle: off -> context -> track -> off
    page.onRepeatTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[9], { action: 'CMD_REPEAT', payload: { mode: 'context' } });
    assert.equal(page.repeat, 'context');

    page.onRepeatTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[10], { action: 'CMD_REPEAT', payload: { mode: 'track' } });
    assert.equal(page.repeat, 'track');

    page.onRepeatTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[11], { action: 'CMD_REPEAT', payload: { mode: 'off' } });
    assert.equal(page.repeat, 'off');

    page.onDestroy();
});

test('index: maps error codes to Portuguese banners and ignores BUSY on background polls', async () => {
    let nextReply = { ok: false, data: null, error: 'NO_ACTIVE_DEVICE' };
    const bridge = createFakeBridge(() => nextReply);
    const page = mountPage(indexPage, { p2pBridge: bridge, router: createFakeRouter(), pollIntervalMs: 60000 });

    page.onShow();
    await flushPromises();
    assert.equal(page.hasError, true);
    assert.equal(page.errorBanner, 'Nenhum dispositivo ativo');
    assert.equal(page.errorHint, 'Abra o Spotify no celular');

    // Background poll returning BUSY must not overwrite existing banner
    nextReply = { ok: false, data: null, error: 'BUSY' };
    page.refreshState(true);
    await flushPromises();
    assert.equal(page.hasError, true);
    assert.equal(page.errorBanner, 'Nenhum dispositivo ativo');

    nextReply = { ok: false, data: null, error: 'PHONE_DISCONNECTED' };
    page.refreshState(true);
    await flushPromises();
    assert.equal(page.errorBanner, 'Celular desconectado');

    nextReply = { ok: false, data: null, error: 'NOT_AUTHENTICATED' };
    page.refreshState(true);
    await flushPromises();
    assert.equal(page.errorBanner, 'Conecte o Spotify no celular');

    nextReply = { ok: false, data: null, error: 'NETWORK_ERROR' };
    page.refreshState(true);
    await flushPromises();
    assert.equal(page.errorBanner, 'Sem internet no celular');

    page.onDestroy();
});

test('index: guards rapid button taps with inFlight flag', async () => {
    let resolveFirst = null;
    const calls = [];
    const bridge = {
        init() { return true; },
        getClient() { return null; },
        sendCommand(action, payload) {
            calls.push({ action, payload });
            return new Promise((resolve) => {
                resolveFirst = resolve;
            });
        }
    };
    const page = mountPage(indexPage, { p2pBridge: bridge, router: createFakeRouter(), pollIntervalMs: 60000 });

    page.onNextTap();
    page.onNextTap();
    page.onPrevTap();
    assert.equal(calls.length, 1);
    assert.equal(page.inFlight, true);

    resolveFirst({ ok: true, data: {}, error: null });
    await flushPromises();
    assert.equal(page.inFlight, false);
    assert.deepEqual(calls.map((c) => c.action), ['CMD_NEXT', 'GET_STATE']);
    resolveFirst({ ok: true, data: {}, error: null });
    await flushPromises();

    page.onPrevTap();
    assert.deepEqual(calls.map((c) => c.action), ['CMD_NEXT', 'GET_STATE', 'CMD_PREV']);
    resolveFirst({ ok: true, data: {}, error: null });
    await flushPromises();
    resolveFirst({ ok: true, data: {}, error: null });
    await flushPromises();
    page.onDestroy();
});

test('index: starts polling on onShow (idempotent) and stops on onHide and onDestroy', async () => {
    let pollCount = 0;
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_STATE') {
            pollCount += 1;
            return {
                ok: true,
                data: { isPlaying: true, track: 'T', artist: 'A', volume: 50, shuffle: false, repeat: 'off', uri: '' },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });
    const page = mountPage(indexPage, { p2pBridge: bridge, router: createFakeRouter(), pollIntervalMs: 25 });

    page.onShow();
    page.onShow(); // idempotent: should not duplicate intervals
    await new Promise((r) => setTimeout(r, 70));
    const countBeforeHide = pollCount;
    assert.ok(countBeforeHide >= 2 && countBeforeHide <= 4, `expected 2-4 polls, got ${countBeforeHide}`);

    page.onHide();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(pollCount, countBeforeHide, 'polling must stop on onHide');

    page.onShow();
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(pollCount > countBeforeHide, 'polling must resume on onShow');
    const countBeforeDestroy = pollCount;

    page.onDestroy();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(pollCount, countBeforeDestroy, 'polling must stop on onDestroy');
});

test('index: navigates to recent and albums using router.replace', () => {
    const router = createFakeRouter();
    const bridge = createFakeBridge(() => ({ ok: true, data: {}, error: null }));
    const page = mountPage(indexPage, { p2pBridge: bridge, router });

    page.onRecentTap();
    page.onAlbumsTap();

    assert.equal(router.calls.length, 2);
    assert.deepEqual(router.calls[0], { op: 'replace', options: { uri: 'pages/recent/recent', params: {} } });
    assert.deepEqual(router.calls[1], { op: 'replace', options: { uri: 'pages/albums/albums', params: { offset: 0 } } });
    page.onDestroy();
});

test('recent: loads GET_RECENT, plays selected track without contextUri, and navigates to index', async () => {
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_RECENT') {
            return {
                ok: true,
                data: {
                    items: [
                        { id: 't1', name: 'Track One', artist: 'Artist One', uri: 'spotify:track:t1' },
                        { id: 't2', name: 'Track Two', artist: 'Artist Two', uri: 'spotify:track:t2' }
                    ]
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });
    const router = createFakeRouter();
    const page = mountPage(recentPage, { p2pBridge: bridge, router });

    page.onShow();
    await flushPromises();
    assert.deepEqual(bridge.calls[0], { action: 'GET_RECENT', payload: { limit: 8 } });
    assert.equal(page.items.length, 2);

    page.onTrackTap(1);
    await flushPromises();
    assert.equal(bridge.calls[1].action, 'PLAY_ITEM');
    assert.equal(bridge.calls[1].payload.uri, 'spotify:track:t2');
    assert.equal(bridge.calls[1].payload.contextUri === undefined || bridge.calls[1].payload.contextUri === null, true);
    assert.deepEqual(router.calls[0], { op: 'replace', options: { uri: 'pages/index/index', params: {} } });

    page.onBackTap();
    assert.deepEqual(router.calls[1], { op: 'replace', options: { uri: 'pages/index/index', params: {} } });
    page.onDestroy();
});

test('albums: supports variable-size pagination (Next/Prev) and navigates to albumTracks with params', async () => {
    const bridge = createFakeBridge((action, payload) => {
        if (action === 'GET_ALBUMS') {
            if (payload.offset === 0) {
                // Simulate Android trimming oversized page from 8 down to 5
                return {
                    ok: true,
                    data: {
                        items: [
                            { id: 'a1', name: 'Album 1', artist: 'Art 1', uri: 'spotify:album:a1' },
                            { id: 'a2', name: 'Album 2', artist: 'Art 2', uri: 'spotify:album:a2' },
                            { id: 'a3', name: 'Album 3', artist: 'Art 3', uri: 'spotify:album:a3' },
                            { id: 'a4', name: 'Album 4', artist: 'Art 4', uri: 'spotify:album:a4' },
                            { id: 'a5', name: 'Album 5', artist: 'Art 5', uri: 'spotify:album:a5' }
                        ],
                        hasMore: true
                    },
                    error: null
                };
            }
            if (payload.offset === 5) {
                return {
                    ok: true,
                    data: {
                        items: [
                            { id: 'a6', name: 'Album 6', artist: 'Art 6', uri: 'spotify:album:a6' }
                        ],
                        hasMore: false
                    },
                    error: null
                };
            }
        }
        return { ok: true, data: {}, error: null };
    });
    const router = createFakeRouter();
    const page = mountPage(albumsPage, { p2pBridge: bridge, router });

    page.onShow();
    await flushPromises();
    assert.deepEqual(bridge.calls[0], { action: 'GET_ALBUMS', payload: { limit: 8, offset: 0 } });
    assert.equal(page.items.length, 5);
    assert.equal(page.hasMore, true);
    assert.equal(page.hasPrev, false);

    // Next advances offset by items.length (5), not hardcoded 8!
    page.onNextPageTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[1], { action: 'GET_ALBUMS', payload: { limit: 8, offset: 5 } });
    assert.equal(page.offset, 5);
    assert.equal(page.items.length, 1);
    assert.equal(page.hasMore, false);
    assert.equal(page.hasPrev, true);

    // Tap album passes albumId, albumUri, albumName, and albumsOffset
    page.onAlbumTap(0);
    assert.deepEqual(router.calls[0], {
        op: 'replace',
        options: {
            uri: 'pages/albumTracks/albumTracks',
            params: {
                albumId: 'a6',
                albumUri: 'spotify:album:a6',
                albumName: 'Album 6',
                albumsOffset: 5,
                offset: 0
            }
        }
    });

    // Prev pops previous offset (0)
    page.onPrevPageTap();
    await flushPromises();
    assert.deepEqual(bridge.calls[2], { action: 'GET_ALBUMS', payload: { limit: 8, offset: 0 } });
    assert.equal(page.offset, 0);
    assert.equal(page.hasPrev, false);

    page.onDestroy();
});

test('albumTracks: loads GET_ALBUM_TRACKS, plays track with album contextUri, and Back preserves albumsOffset', async () => {
    const bridge = createFakeBridge((action, payload) => {
        if (action === 'GET_ALBUM_TRACKS') {
            return {
                ok: true,
                data: {
                    items: [
                        { id: 'tr1', name: 'Opening', artist: 'Band', uri: 'spotify:track:tr1' },
                        { id: 'tr2', name: 'Finale', artist: 'Band', uri: 'spotify:track:tr2' }
                    ],
                    hasMore: false
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });
    const router = createFakeRouter();
    const page = mountPage(
        albumTracksPage,
        { p2pBridge: bridge, router },
        {
            albumId: 'alb-9',
            albumUri: 'spotify:album:alb-9',
            albumName: 'Greatest Hits',
            albumsOffset: 16,
            offset: 0
        }
    );

    page.onShow();
    await flushPromises();
    assert.deepEqual(bridge.calls[0], {
        action: 'GET_ALBUM_TRACKS',
        payload: { albumId: 'alb-9', limit: 8, offset: 0 }
    });
    assert.equal(page.items.length, 2);

    page.onTrackTap(1);
    await flushPromises();
    assert.deepEqual(bridge.calls[1], {
        action: 'PLAY_ITEM',
        payload: { uri: 'spotify:track:tr2', contextUri: 'spotify:album:alb-9' }
    });
    assert.deepEqual(router.calls[0], {
        op: 'replace',
        options: { uri: 'pages/index/index', params: {} }
    });

    page.onBackTap();
    assert.deepEqual(router.calls[1], {
        op: 'replace',
        options: { uri: 'pages/albums/albums', params: { offset: 16 } }
    });

    page.onDestroy();
});

test('albumTracks: supports Next/Prev variable-size pagination and error banner rollback', async () => {
    let failSecondPage = false;
    const bridge = createFakeBridge((action, payload) => {
        if (action === 'GET_ALBUM_TRACKS') {
            if (payload.offset === 0) {
                return {
                    ok: true,
                    data: {
                        items: [
                            { id: 'tr1', name: 'Track 1', artist: 'Band', uri: 'spotify:track:tr1' },
                            { id: 'tr2', name: 'Track 2', artist: 'Band', uri: 'spotify:track:tr2' },
                            { id: 'tr3', name: 'Track 3', artist: 'Band', uri: 'spotify:track:tr3' }
                        ],
                        hasMore: true
                    },
                    error: null
                };
            }
            if (failSecondPage) {
                return { ok: false, data: null, error: 'NETWORK_ERROR' };
            }
            return {
                ok: true,
                data: {
                    items: [
                        { id: 'tr4', name: 'Track 4', artist: 'Band', uri: 'spotify:track:tr4' }
                    ],
                    hasMore: false
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountPage(
        albumTracksPage,
        { p2pBridge: bridge, router: createFakeRouter() },
        { albumId: 'alb-1', albumUri: 'spotify:album:alb-1', albumName: 'Test Album', albumsOffset: 0, offset: 0 }
    );

    page.onShow();
    await flushPromises();
    assert.equal(page.headerTitle, 'Test Album');
    assert.equal(page.hasMore, true);
    assert.equal(page.hasPrev, false);

    // Failed Next rolls back offset cleanly and displays banner
    failSecondPage = true;
    page.onNextPageTap();
    await flushPromises();
    assert.equal(page.offset, 0);
    assert.equal(page.hasError, true);
    assert.equal(page.errorBanner, 'Sem internet no celular');

    // Retry Next succeeds and advances offset by 3
    failSecondPage = false;
    page.onNextPageTap();
    await flushPromises();
    assert.equal(page.offset, 3);
    assert.equal(page.hasError, false);
    assert.equal(page.hasPrev, true);
    assert.equal(page.hasMore, false);

    // Prev returns to 0
    page.onPrevPageTap();
    await flushPromises();
    assert.equal(page.offset, 0);
    assert.equal(page.hasPrev, false);

    page.onDestroy();
});

test('albums: onRetryTap and click-event arg on loadAlbums preserve offset and prevOffsets on failure', async () => {
    let shouldFail = false;
    const bridge = createFakeBridge((action, payload) => {
        if (action === 'GET_ALBUMS') {
            if (shouldFail) {
                return { ok: false, data: null, error: 'PHONE_DISCONNECTED' };
            }
            if (payload.offset === 0) {
                return {
                    ok: true,
                    data: {
                        items: [
                            { id: 'a1', name: 'Album 1', artist: 'Art 1', uri: 'spotify:album:a1' },
                            { id: 'a2', name: 'Album 2', artist: 'Art 2', uri: 'spotify:album:a2' }
                        ],
                        hasMore: true
                    },
                    error: null
                };
            }
            return {
                ok: true,
                data: {
                    items: [{ id: 'a3', name: 'Album 3', artist: 'Art 3', uri: 'spotify:album:a3' }],
                    hasMore: false
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });
    const page = mountPage(albumsPage, { p2pBridge: bridge, router: createFakeRouter() });

    page.onShow();
    await flushPromises();

    // Advance to page 2 (offset=2, prevOffsets=[0])
    page.onNextPageTap();
    await flushPromises();
    assert.equal(page.offset, 2);
    assert.deepEqual(page.prevOffsets, [0]);

    // Simulate failed retry via onRetryTap({ type: 'click' }) and direct loadAlbums({ type: 'click' })
    shouldFail = true;
    page.onRetryTap({ type: 'click' });
    await flushPromises();
    assert.equal(page.offset, 2);
    assert.deepEqual(page.prevOffsets, [0]);
    assert.equal(page.hasPrev, true);
    assert.equal(page.errorBanner, 'Celular desconectado');

    page.loadAlbums({ type: 'click' });
    await flushPromises();
    assert.equal(page.offset, 2);
    assert.deepEqual(page.prevOffsets, [0]);
    assert.equal(page.hasPrev, true);

    page.onDestroy();
});

test('albumTracks: onRetryTap and click-event arg on loadTracks preserve offset and prevOffsets on failure', async () => {
    let shouldFail = false;
    const bridge = createFakeBridge((action, payload) => {
        if (action === 'GET_ALBUM_TRACKS') {
            if (shouldFail) {
                return { ok: false, data: null, error: 'NETWORK_ERROR' };
            }
            if (payload.offset === 0) {
                return {
                    ok: true,
                    data: {
                        items: [
                            { id: 't1', name: 'Track 1', artist: 'Band', uri: 'spotify:track:t1' },
                            { id: 't2', name: 'Track 2', artist: 'Band', uri: 'spotify:track:t2' }
                        ],
                        hasMore: true
                    },
                    error: null
                };
            }
            return {
                ok: true,
                data: {
                    items: [{ id: 't3', name: 'Track 3', artist: 'Band', uri: 'spotify:track:t3' }],
                    hasMore: false
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });
    const page = mountPage(
        albumTracksPage,
        { p2pBridge: bridge, router: createFakeRouter() },
        { albumId: 'alb-1', albumUri: 'spotify:album:alb-1', albumName: 'Album', albumsOffset: 4, offset: 0 }
    );

    page.onShow();
    await flushPromises();

    // Advance to page 2 (offset=2, prevOffsets=[0])
    page.onNextPageTap();
    await flushPromises();
    assert.equal(page.offset, 2);
    assert.deepEqual(page.prevOffsets, [0]);

    // Simulate failed retry via onRetryTap({ type: 'click' }) and direct loadTracks({ type: 'click' })
    shouldFail = true;
    page.onRetryTap({ type: 'click' });
    await flushPromises();
    assert.equal(page.offset, 2);
    assert.deepEqual(page.prevOffsets, [0]);
    assert.equal(page.hasPrev, true);
    assert.equal(page.errorBanner, 'Sem internet no celular');

    page.loadTracks({ type: 'click' });
    await flushPromises();
    assert.equal(page.offset, 2);
    assert.deepEqual(page.prevOffsets, [0]);
    assert.equal(page.hasPrev, true);

    page.onDestroy();
});

test('recent: onRetryTap reloads GET_RECENT cleanly', async () => {
    let shouldFail = true;
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_RECENT') {
            if (shouldFail) {
                return { ok: false, data: null, error: 'PHONE_DISCONNECTED' };
            }
            return {
                ok: true,
                data: {
                    items: [{ id: 't1', name: 'Track One', artist: 'Artist One', uri: 'spotify:track:t1' }]
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });
    const page = mountPage(recentPage, { p2pBridge: bridge, router: createFakeRouter() });

    page.onShow();
    await flushPromises();
    assert.equal(page.hasError, true);

    shouldFail = false;
    page.onRetryTap({ type: 'click' });
    await flushPromises();
    assert.equal(page.hasError, false);
    assert.equal(page.items.length, 1);

    page.onDestroy();
});

test('index & list screens: foreground taps and page navigation queue behind active background GET_STATE poll', async () => {
    let receiver = null;
    const sentRequests = [];
    const nativeEngine = {
        registerReceiver(opts) {
            receiver = opts.onReceiveMessage;
            if (opts.success) opts.success({ code: 0 });
        },
        send(opts) {
            sentRequests.push(JSON.parse(opts.message));
            if (opts.success) opts.success({ code: 207 });
        },
        unregisterReceiver() {
            receiver = null;
        }
    };
    const bridge = createP2pBridge({
        timeoutMs: 500,
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    // 1) Start background poll on index, then tap Play/Pause while poll is still in flight
    const indexVm = mountPage(indexPage, { p2pBridge: bridge, router: createFakeRouter(), pollIntervalMs: 60000 });
    indexVm.isPlaying = false;
    indexVm.onShow();
    assert.equal(sentRequests.length, 1);
    assert.equal(sentRequests[0].action, 'GET_STATE');

    indexVm.onPlayPauseTap();
    assert.equal(sentRequests.length, 1); // queued behind active GET_STATE

    // Stale GET_STATE returns isPlaying=false, must not prevent CMD_PLAY_PAUSE from running & setting isPlaying=true
    receiver({
        data: JSON.stringify({
            id: sentRequests[0].id,
            ok: true,
            data: { isPlaying: false, track: 'Old Track', artist: 'Old Artist', volume: 50, shuffle: false, repeat: 'off', uri: '' }
        })
    });
    await flushPromises();
    assert.equal(sentRequests.length, 2);
    assert.equal(sentRequests[1].action, 'CMD_PLAY_PAUSE');

    receiver({ data: JSON.stringify({ id: sentRequests[1].id, ok: true, data: {} }) });
    await flushPromises();
    assert.equal(indexVm.isPlaying, true);
    assert.equal(indexVm.inFlight, false);

    // 2) Navigate to recent while a background poll on index is in flight -> GET_RECENT queues & populates
    indexVm.refreshState(true);
    assert.equal(sentRequests.length, 3);
    assert.equal(sentRequests[2].action, 'GET_STATE');
    indexVm.onHide();

    const recentVm = mountPage(recentPage, { p2pBridge: bridge, router: createFakeRouter() });
    recentVm.onShow();
    assert.equal(recentVm.loading, true);
    assert.equal(sentRequests.length, 3); // queued behind GET_STATE

    receiver({ data: JSON.stringify({ id: sentRequests[2].id, ok: true, data: { isPlaying: true, track: 'X', artist: 'Y', volume: 50, shuffle: false, repeat: 'off', uri: '' } }) });
    await flushPromises();
    assert.equal(sentRequests.length, 4);
    assert.equal(sentRequests[3].action, 'GET_RECENT');

    receiver({
        data: JSON.stringify({
            id: sentRequests[3].id,
            ok: true,
            data: { items: [{ id: 't1', name: 'Song', artist: 'Band', uri: 'spotify:track:t1' }] }
        })
    });
    await flushPromises();
    assert.equal(recentVm.loading, false);
    assert.equal(recentVm.hasError, false);
    assert.equal(recentVm.items.length, 1);

    indexVm.onDestroy();
    recentVm.onDestroy();
    bridge.destroy();
});

test('recent, albums, and albumTracks never settle into a blank dead state if BUSY occurs', async () => {
    const busyBridge = createFakeBridge(() => ({ ok: false, data: null, error: 'BUSY' }));

    const recentVm = mountPage(recentPage, { p2pBridge: busyBridge, router: createFakeRouter() });
    recentVm.onShow();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(recentVm.loading, false);
    assert.equal(recentVm.hasError, true);
    assert.equal(busyBridge.calls.filter((c) => c.action === 'GET_RECENT').length, 2);
    recentVm.onDestroy();

    const albumsVm = mountPage(albumsPage, { p2pBridge: busyBridge, router: createFakeRouter() });
    albumsVm.onShow();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(albumsVm.loading, false);
    assert.equal(albumsVm.hasError, true);
    assert.equal(busyBridge.calls.filter((c) => c.action === 'GET_ALBUMS').length, 2);
    albumsVm.onDestroy();

    const tracksVm = mountPage(
        albumTracksPage,
        { p2pBridge: busyBridge, router: createFakeRouter() },
        { albumId: 'a1', albumUri: 'spotify:album:a1', albumName: 'Album', albumsOffset: 0, offset: 0 }
    );
    tracksVm.onShow();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(tracksVm.loading, false);
    assert.equal(tracksVm.hasError, true);
    assert.equal(busyBridge.calls.filter((c) => c.action === 'GET_ALBUM_TRACKS').length, 2);
    tracksVm.onDestroy();
});

test('recent assigns unique rowKey for duplicate track IDs and templates obey layout constraints', async () => {
    const bridge = createFakeBridge(() => ({
        ok: true,
        data: {
            items: [
                { id: 'dup1', name: 'Repeat Song', artist: 'Artist', uri: 'spotify:track:dup1' },
                { id: 'dup1', name: 'Repeat Song', artist: 'Artist', uri: 'spotify:track:dup1' }
            ]
        },
        error: null
    }));
    const page = mountPage(recentPage, { p2pBridge: bridge, router: createFakeRouter() });
    page.onShow();
    await flushPromises();
    assert.equal(page.items.length, 2);
    assert.notEqual(page.items[0].rowKey, page.items[1].rowKey);
    assert.equal(page.items[0].rowKey, '0_dup1');
    assert.equal(page.items[1].rowKey, '1_dup1');
    page.onDestroy();

    const recentHml = fs.readFileSync(path.join(mainAbilityDir, 'pages/recent/recent.hml'), 'utf8');
    assert.equal(recentHml.includes('tid="id"'), false);
    assert.equal(recentHml.includes('tid="rowKey"'), true);

    const albumsHml = fs.readFileSync(path.join(mainAbilityDir, 'pages/albums/albums.hml'), 'utf8');
    assert.equal(albumsHml.includes('class="pager-row" if="{{ !loading && !hasError }}"'), true);

    const albumTracksHml = fs.readFileSync(path.join(mainAbilityDir, 'pages/albumTracks/albumTracks.hml'), 'utf8');
    assert.equal(albumTracksHml.includes('class="pager-row" if="{{ !loading && !hasError }}"'), true);
});
