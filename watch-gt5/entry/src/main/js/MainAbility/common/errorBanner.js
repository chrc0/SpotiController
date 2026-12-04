// Maps Watch GT 5 / companion error codes to Portuguese banner text and optional hint.

export function mapErrorBanner(errorCode) {
    if (errorCode === 'NO_ACTIVE_DEVICE') {
        return {
            code: 'NO_ACTIVE_DEVICE',
            text: 'Nenhum dispositivo ativo',
            hint: 'Abra o Spotify no celular'
        };
    }
    if (errorCode === 'PHONE_DISCONNECTED') {
        return {
            code: 'PHONE_DISCONNECTED',
            text: 'Celular desconectado',
            hint: ''
        };
    }
    if (errorCode === 'NOT_AUTHENTICATED') {
        return {
            code: 'NOT_AUTHENTICATED',
            text: 'Conecte o Spotify no celular',
            hint: ''
        };
    }
    if (errorCode === 'NETWORK_ERROR') {
        return {
            code: 'NETWORK_ERROR',
            text: 'Sem internet no celular',
            hint: ''
        };
    }
    if (errorCode === 'SPOTIFY_ERROR') {
        return {
            code: 'SPOTIFY_ERROR',
            text: 'Erro no Spotify',
            hint: ''
        };
    }
    return {
        code: errorCode || 'UNKNOWN',
        text: 'Erro de comunicação',
        hint: ''
    };
}
