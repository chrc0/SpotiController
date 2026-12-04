// JerryScript-safe Lite Wearable router wrapper (system.router only supports replace on Lite Wearable).

export const ROUTES = {
    INDEX: 'pages/index/index',
    RECENT: 'pages/recent/recent',
    ALBUMS: 'pages/albums/albums',
    ALBUM_TRACKS: 'pages/albumTracks/albumTracks'
};

function resolveNativeRouter() {
    if (typeof requireNative !== 'function') {
        return null;
    }
    try {
        const mod = requireNative('system.router');
        if (mod) {
            return mod;
        }
    } catch (_err) {
        // Fall through to @system.router fallback
    }
    try {
        return requireNative('@system.router') || null;
    } catch (_err2) {
        return null;
    }
}

export function createNavigator(routerOverride) {
    function getRouter() {
        return routerOverride || resolveNativeRouter();
    }

    function replace(uri, params) {
        const router = getRouter();
        if (!router || typeof router.replace !== 'function') {
            return false;
        }
        router.replace({
            uri: uri,
            params: params || {}
        });
        return true;
    }

    return {
        replace: replace,
        goIndex: function () {
            return replace(ROUTES.INDEX, {});
        },
        goRecent: function () {
            return replace(ROUTES.RECENT, {});
        },
        goAlbums: function (offset) {
            const safeOffset = typeof offset === 'number' && offset >= 0 ? offset : 0;
            return replace(ROUTES.ALBUMS, { offset: safeOffset });
        },
        goAlbumTracks: function (album, albumsOffset) {
            const item = album || {};
            const safeAlbumsOffset = typeof albumsOffset === 'number' && albumsOffset >= 0 ? albumsOffset : 0;
            return replace(ROUTES.ALBUM_TRACKS, {
                albumId: item.id || '',
                albumUri: item.uri || '',
                albumName: item.name || '',
                albumsOffset: safeAlbumsOffset,
                offset: 0
            });
        }
    };
}

export const navigation = createNavigator();
