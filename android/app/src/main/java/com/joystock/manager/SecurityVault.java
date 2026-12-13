package com.joystock.manager;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Android Keystore-backed AES-256-GCM encryption helper for protecting
 * device backup keys and OAuth tokens without storing plaintext secrets.
 */
public final class SecurityVault {
    private static final String KEY_ALIAS = "joy_stock_master_aes_v4";
    private static final String PREFS_NAME = "joy_stock_secure_vault_v4";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;

    private final SharedPreferences prefs;

    public SecurityVault(Context context) {
        this.prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private SecretKey getOrCreateMasterKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        kg.init(spec);
        return kg.generateKey();
    }

    public String encryptString(String plaintext) throws Exception {
        SecretKey key = getOrCreateMasterKey();
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal((plaintext != null ? plaintext : "").getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(encrypted, Base64.NO_WRAP);
    }

    public String decryptString(String packed) throws Exception {
        if (packed == null || !packed.contains(":")) return null;
        String[] parts = packed.split(":", 2);
        byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
        byte[] ciphertext = Base64.decode(parts[1], Base64.NO_WRAP);
        SecretKey key = getOrCreateMasterKey();
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] plain = cipher.doFinal(ciphertext);
        return new String(plain, StandardCharsets.UTF_8);
    }

    public void putSecret(String alias, String value) throws Exception {
        if (alias == null || alias.trim().isEmpty()) return;
        String safeAlias = alias.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (value == null || value.isEmpty()) {
            prefs.edit().remove(safeAlias).apply();
            return;
        }
        prefs.edit().putString(safeAlias, encryptString(value)).apply();
    }

    public String getSecret(String alias) {
        if (alias == null || alias.trim().isEmpty()) return null;
        String safeAlias = alias.replaceAll("[^a-zA-Z0-9._-]", "_");
        String packed = prefs.getString(safeAlias, null);
        if (packed == null) return null;
        try {
            return decryptString(packed);
        } catch (Exception e) {
            return null;
        }
    }

    public boolean hasSecret(String alias) {
        if (alias == null || alias.trim().isEmpty()) return false;
        String safeAlias = alias.replaceAll("[^a-zA-Z0-9._-]", "_");
        return prefs.contains(safeAlias);
    }

    public void removeSecret(String alias) {
        if (alias == null || alias.trim().isEmpty()) return;
        String safeAlias = alias.replaceAll("[^a-zA-Z0-9._-]", "_");
        prefs.edit().remove(safeAlias).apply();
    }
}
