package com.spoticontroller.companion.auth

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

data class TokenSet(
    val accessToken: String,
    val refreshToken: String,
    val expiresAtEpochMs: Long,
)

interface TokenStore {
    fun read(): TokenSet?
    fun write(tokenSet: TokenSet)
    fun clear()
    fun savePendingVerifier(state: String, verifier: String)
    fun consumePendingVerifier(state: String): String?
}

/**
 * Thread-safe in-memory [TokenStore] for deterministic JVM unit tests.
 */
class InMemoryTokenStore : TokenStore {
    private val lock = Any()
    private var tokenSet: TokenSet? = null
    private val pendingVerifiers = mutableMapOf<String, String>()

    override fun read(): TokenSet? = synchronized(lock) { tokenSet }

    override fun write(tokenSet: TokenSet) {
        synchronized(lock) {
            this.tokenSet = tokenSet
        }
    }

    override fun clear() {
        synchronized(lock) {
            tokenSet = null
            pendingVerifiers.clear()
        }
    }

    override fun savePendingVerifier(state: String, verifier: String) {
        synchronized(lock) {
            pendingVerifiers[state] = verifier
        }
    }

    override fun consumePendingVerifier(state: String): String? =
        synchronized(lock) {
            pendingVerifiers.remove(state)
        }
}

/**
 * Production [TokenStore] backed by AndroidX [EncryptedSharedPreferences].
 */
class EncryptedPrefsTokenStore(
    context: Context,
    prefsName: String = DEFAULT_PREFS_NAME,
) : TokenStore {

    private val lock = Any()
    private val prefs: SharedPreferences by lazy {
        val masterKey = MasterKey.Builder(context.applicationContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context.applicationContext,
            prefsName,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    override fun read(): TokenSet? = synchronized(lock) {
        val accessToken = prefs.getString(KEY_ACCESS_TOKEN, null)?.takeIf { it.isNotBlank() }
            ?: return null
        val refreshToken = prefs.getString(KEY_REFRESH_TOKEN, null)?.takeIf { it.isNotBlank() }
            ?: return null
        if (!prefs.contains(KEY_EXPIRES_AT_EPOCH_MS)) {
            return null
        }
        val expiresAt = prefs.getLong(KEY_EXPIRES_AT_EPOCH_MS, 0L)
        return TokenSet(
            accessToken = accessToken,
            refreshToken = refreshToken,
            expiresAtEpochMs = expiresAt,
        )
    }

    override fun write(tokenSet: TokenSet) {
        synchronized(lock) {
            prefs.edit()
                .putString(KEY_ACCESS_TOKEN, tokenSet.accessToken)
                .putString(KEY_REFRESH_TOKEN, tokenSet.refreshToken)
                .putLong(KEY_EXPIRES_AT_EPOCH_MS, tokenSet.expiresAtEpochMs)
                .apply()
        }
    }

    override fun clear() {
        synchronized(lock) {
            prefs.edit().clear().apply()
        }
    }

    override fun savePendingVerifier(state: String, verifier: String) {
        synchronized(lock) {
            prefs.edit()
                .putString(pendingKey(state), verifier)
                .apply()
        }
    }

    override fun consumePendingVerifier(state: String): String? = synchronized(lock) {
        val key = pendingKey(state)
        val verifier = prefs.getString(key, null)
        if (verifier != null) {
            prefs.edit().remove(key).apply()
        }
        verifier
    }

    private fun pendingKey(state: String): String = "$KEY_PENDING_VERIFIER_PREFIX$state"

    companion object {
        const val DEFAULT_PREFS_NAME = "spoticontroller_auth_prefs"
        private const val KEY_ACCESS_TOKEN = "access_token"
        private const val KEY_REFRESH_TOKEN = "refresh_token"
        private const val KEY_EXPIRES_AT_EPOCH_MS = "expires_at_epoch_ms"
        private const val KEY_PENDING_VERIFIER_PREFIX = "pkce_verifier_"
    }
}
