package com.spoticontroller.companion.auth

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * RFC 7636 PKCE helper for Spotify OAuth 2.0 Authorization Code with PKCE.
 */
object PkceHelper {
    private const val VERIFIER_BYTE_LENGTH = 64
    private const val STATE_BYTE_LENGTH = 24
    private val secureRandom = SecureRandom()
    private val urlEncoder = Base64.getUrlEncoder().withoutPadding()

    /**
     * Generates a cryptographically random URL-safe unpadded code verifier (86 chars, RFC 7636 compliant).
     */
    fun generateCodeVerifier(): String {
        val bytes = ByteArray(VERIFIER_BYTE_LENGTH)
        secureRandom.nextBytes(bytes)
        return urlEncoder.encodeToString(bytes)
    }

    /**
     * Computes the S256 code challenge: BASE64URL(SHA256(ASCII(verifier))) without padding.
     */
    fun generateCodeChallenge(verifier: String): String {
        require(verifier.isNotBlank()) { "PKCE code verifier must not be blank" }
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(verifier.toByteArray(Charsets.US_ASCII))
        return urlEncoder.encodeToString(digest)
    }

    /**
     * Generates a random URL-safe OAuth `state` parameter for CSRF protection.
     */
    fun generateState(): String {
        val bytes = ByteArray(STATE_BYTE_LENGTH)
        secureRandom.nextBytes(bytes)
        return urlEncoder.encodeToString(bytes)
    }
}
