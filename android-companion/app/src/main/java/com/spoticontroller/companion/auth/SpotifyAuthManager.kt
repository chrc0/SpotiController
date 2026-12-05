package com.spoticontroller.companion.auth

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Provides valid and refreshable Spotify OAuth access tokens.
 */
interface AccessTokenProvider {
    fun getValidAccessToken(): Result<String>
    fun refreshAccessToken(): Result<String>
}

/**
 * Manages Spotify OAuth 2.0 Authorization Code with PKCE and synchronized token refresh.
 */
class SpotifyAuthManager(
    private val clientId: String,
    private val redirectUri: String = DEFAULT_REDIRECT_URI,
    private val tokenStore: TokenStore,
    private val httpClient: OkHttpClient = defaultHttpClient(),
    private val tokenEndpointUrl: String = DEFAULT_TOKEN_ENDPOINT_URL,
    private val authEndpointUrl: String = DEFAULT_AUTH_ENDPOINT_URL,
    private val clock: () -> Long = System::currentTimeMillis,
    private val expirySkewMs: Long = DEFAULT_EXPIRY_SKEW_MS,
) : AccessTokenProvider {
    private val refreshLock = Any()
    private val json = Json { ignoreUnknownKeys = true }

    /**
     * Builds the Spotify OAuth 2.0 PKCE authorization URL for the browser/Custom Tab flow.
     */
    @JvmOverloads
    fun buildAuthUrl(
        clientId: String,
        redirectUri: String,
        challenge: String,
        state: String? = null,
    ): String {
        require(clientId.isNotBlank()) { "Spotify clientId must not be blank" }
        require(redirectUri.isNotBlank()) { "Spotify redirectUri must not be blank" }
        require(challenge.isNotBlank()) { "PKCE challenge must not be blank" }

        val builder = authEndpointUrl.toHttpUrl().newBuilder()
            .addQueryParameter("client_id", clientId)
            .addQueryParameter("response_type", "code")
            .addQueryParameter("redirect_uri", redirectUri)
            .addQueryParameter("code_challenge_method", "S256")
            .addQueryParameter("code_challenge", challenge)
            .addQueryParameter("scope", SCOPES)

        if (!state.isNullOrBlank()) {
            builder.addQueryParameter("state", state)
        }
        return builder.build().toString()
    }

    /**
     * Convenience overload using the configured [clientId] and [redirectUri].
     */
    @JvmOverloads
    fun buildAuthUrl(challenge: String, state: String? = null): String =
        buildAuthUrl(clientId, redirectUri, challenge, state)

    /**
     * Exchanges an authorization code and PKCE verifier for access and refresh tokens.
     */
    fun exchangeCode(code: String, verifier: String): Result<TokenSet> {
        if (clientId.isBlank()) {
            return Result.failure(IllegalStateException("Spotify clientId is not configured"))
        }
        if (code.isBlank() || verifier.isBlank()) {
            return Result.failure(IllegalArgumentException("Authorization code and verifier must not be blank"))
        }

        val formBody = FormBody.Builder()
            .add("grant_type", "authorization_code")
            .add("code", code)
            .add("redirect_uri", redirectUri)
            .add("client_id", clientId)
            .add("code_verifier", verifier)
            .build()

        return synchronized(refreshLock) {
            executeTokenRequest(formBody).mapCatching { payload ->
                val refreshToken = payload.refreshToken?.takeIf { it.isNotBlank() }
                    ?: throw IllegalStateException("Spotify token response missing refresh_token")
                val tokenSet = TokenSet(
                    accessToken = payload.accessToken,
                    refreshToken = refreshToken,
                    expiresAtEpochMs = clock() + payload.expiresIn * 1000L,
                )
                tokenStore.write(tokenSet)
                tokenSet
            }
        }
    }

    /**
     * Returns a valid access token, automatically refreshing if expired or within [expirySkewMs].
     */
    override fun getValidAccessToken(): Result<String> = synchronized(refreshLock) {
        val current = tokenStore.read()
            ?: return Result.failure(IllegalStateException("Not authenticated with Spotify"))
        val now = clock()
        if (current.expiresAtEpochMs - expirySkewMs > now && current.accessToken.isNotBlank()) {
            return Result.success(current.accessToken)
        }
        refreshAccessTokenLocked(current)
    }

    /**
     * Forces a token refresh using the stored refresh token (e.g., after an HTTP 401 response).
     */
    override fun refreshAccessToken(): Result<String> = synchronized(refreshLock) {
        val current = tokenStore.read()
            ?: return Result.failure(IllegalStateException("Not authenticated with Spotify"))
        refreshAccessTokenLocked(current)
    }

    fun isAuthenticated(): Boolean {
        val current = tokenStore.read() ?: return false
        return current.accessToken.isNotBlank() && current.refreshToken.isNotBlank()
    }

    fun logout() {
        synchronized(refreshLock) {
            tokenStore.clear()
        }
    }

    private fun refreshAccessTokenLocked(current: TokenSet): Result<String> {
        if (clientId.isBlank()) {
            return Result.failure(IllegalStateException("Spotify clientId is not configured"))
        }
        if (current.refreshToken.isBlank()) {
            return Result.failure(IllegalStateException("Missing Spotify refresh token"))
        }

        val formBody = FormBody.Builder()
            .add("grant_type", "refresh_token")
            .add("refresh_token", current.refreshToken)
            .add("client_id", clientId)
            .build()

        return executeTokenRequest(formBody).mapCatching { payload ->
            val rotatedRefresh = payload.refreshToken?.takeIf { it.isNotBlank() }
                ?: current.refreshToken
            val updated = TokenSet(
                accessToken = payload.accessToken,
                refreshToken = rotatedRefresh,
                expiresAtEpochMs = clock() + payload.expiresIn * 1000L,
            )
            tokenStore.write(updated)
            updated.accessToken
        }
    }

    private fun executeTokenRequest(formBody: FormBody): Result<SpotifyTokenResponse> {
        val request = Request.Builder()
            .url(tokenEndpointUrl)
            .post(formBody)
            .header("Accept", "application/json")
            .build()

        return runCatching {
            httpClient.newCall(request).execute().use { response ->
                val rawBody = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    val errorDetail = parseErrorMessage(rawBody)
                    throw SpotifyAuthException(
                        statusCode = response.code,
                        message = "Spotify token endpoint returned HTTP ${response.code}: $errorDetail",
                    )
                }
                val parsed = json.decodeFromString<SpotifyTokenResponse>(rawBody)
                if (parsed.accessToken.isBlank()) {
                    throw IllegalStateException("Spotify token response contained blank access_token")
                }
                parsed
            }
        }
    }

    private fun parseErrorMessage(rawBody: String): String {
        if (rawBody.isBlank()) return "empty response"
        return runCatching {
            val err = json.decodeFromString<SpotifyErrorResponse>(rawBody)
            listOfNotNull(err.error, err.errorDescription).joinToString(" - ").ifBlank { rawBody }
        }.getOrDefault(rawBody)
    }

    @Serializable
    private data class SpotifyTokenResponse(
        @SerialName("access_token") val accessToken: String,
        @SerialName("refresh_token") val refreshToken: String? = null,
        @SerialName("expires_in") val expiresIn: Long,
        @SerialName("token_type") val tokenType: String? = null,
        val scope: String? = null,
    )

    @Serializable
    private data class SpotifyErrorResponse(
        val error: String? = null,
        @SerialName("error_description") val errorDescription: String? = null,
    )

    companion object {
        const val SCOPES =
            "user-read-playback-state user-modify-playback-state user-read-recently-played user-library-read user-library-modify"
        const val DEFAULT_AUTH_ENDPOINT_URL = "https://accounts.spotify.com/authorize"
        const val DEFAULT_TOKEN_ENDPOINT_URL = "https://accounts.spotify.com/api/token"
        const val DEFAULT_REDIRECT_URI = "spoticontroller://callback"
        const val DEFAULT_EXPIRY_SKEW_MS = 30_000L

        internal fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(3, TimeUnit.SECONDS)
            .readTimeout(3, TimeUnit.SECONDS)
            .writeTimeout(3, TimeUnit.SECONDS)
            .callTimeout(4, TimeUnit.SECONDS)
            .build()
    }
}

class SpotifyAuthException(
    val statusCode: Int,
    override val message: String,
) : IOException(message)
