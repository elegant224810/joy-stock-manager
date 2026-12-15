package com.joystock.manager;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.annotation.RequiresApi;
import androidx.appcompat.app.AppCompatActivity;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;

public class MainActivity extends AppCompatActivity {
    private static final int CAMERA_REQ_CODE = 1001;
    private static final String APP_ORIGIN = "https://appassets.androidplatform.net";
    private static final String APP_ENTRY = APP_ORIGIN + "/assets/www/index.html";
    private static final String DOWNLOAD_SUBDIR = "JOY-STOCK-MANAGER";
    private static final int MAX_EXPORT_BYTES = 25 * 1024 * 1024;
    private static final String WORK_NAME = "joy_stock_daily_backup_v4";

    private static final String SECRET_BACKUP_KEY = "backup_master_key_v4";
    private static final String SECRET_DRIVE_TOKEN = "drive_access_token_v4";
    private static final String SECRET_DRIVE_REFRESH = "drive_refresh_token_v4";
    private static final String SECRET_DRIVE_EXPIRY = "drive_token_expiry_v4";
    private static final String SECRET_DRIVE_CLIENT_ID = "drive_client_id_v4";

    private static final Set<String> ALLOWED_MIME_TYPES = new HashSet<>(Arrays.asList(
        "application/json",
        "text/csv",
        "application/vnd.ms-excel",
        "text/html",
        "text/plain"
    ));

    private WebView webView;
    private SecurityVault vault;
    private volatile boolean trustedOriginActive = false;
    private PermissionRequest pendingWebPermission;
    private ValueCallback<Uri[]> filePathCallback;
    private String pendingSaveContent;
    private String pendingSaveFilename;
    private File pendingCameraFile;
    private Uri pendingCameraUri;
    private boolean pendingBridgeCamera = false;
    private boolean pendingChooserCamera = false;
    private ServerSocket activeOAuthServer;

    private final ActivityResultLauncher<String> cameraPermissionLauncher =
        registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            boolean fromBridge = pendingBridgeCamera;
            boolean fromChooser = pendingChooserCamera;
            pendingBridgeCamera = false;
            pendingChooserCamera = false;
            if (Boolean.TRUE.equals(granted)) {
                if (fromBridge) launchBridgeCameraIntent();
                else if (fromChooser) launchChooserCameraIntent();
            } else {
                if (fromBridge) {
                    dispatchJsEvent("onAndroidPhotoCaptured", buildResultJson(false, null, "Camera permission denied"));
                }
                if (fromChooser && filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                    filePathCallback = null;
                }
            }
        });

    private final ActivityResultLauncher<Intent> productCameraLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            File photoFile = pendingCameraFile;
            pendingCameraFile = null;
            pendingCameraUri = null;
            if (result.getResultCode() == RESULT_OK) {
                Intent data = result.getData();
                new Thread(() -> {
                    try {
                        String dataUrl = encodeCapturedPhotoToDataUrl(photoFile, data);
                        if (dataUrl == null || dataUrl.isEmpty()) {
                            dispatchJsEvent("onAndroidPhotoCaptured", buildResultJson(false, null, "No photo captured"));
                            return;
                        }
                        JSONObject obj = new JSONObject();
                        obj.put("ok", true);
                        obj.put("dataUrl", dataUrl);
                        dispatchJsEvent("onAndroidPhotoCaptured", obj.toString());
                    } catch (Exception e) {
                        dispatchJsEvent("onAndroidPhotoCaptured", buildResultJson(false, null, e.getMessage()));
                    } finally {
                        deleteQuietly(photoFile);
                    }
                }).start();
            } else {
                deleteQuietly(photoFile);
                dispatchJsEvent("onAndroidPhotoCaptured", "{\"ok\":false,\"cancelled\":true}");
            }
        });

    private final ActivityResultLauncher<Intent> chooserCameraLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            File photoFile = pendingCameraFile;
            Uri photoUri = pendingCameraUri;
            pendingCameraFile = null;
            pendingCameraUri = null;
            if (filePathCallback == null) {
                deleteQuietly(photoFile);
                return;
            }
            Uri[] results = null;
            if (result.getResultCode() == RESULT_OK) {
                if (photoFile != null && photoFile.exists() && photoFile.length() > 0 && photoUri != null) {
                    results = new Uri[]{photoUri};
                } else {
                    Intent data = result.getData();
                    if (data != null && data.getData() != null) {
                        results = new Uri[]{data.getData()};
                        deleteQuietly(photoFile);
                    } else if (data != null && data.getExtras() != null && photoFile != null && photoUri != null) {
                        Object extra = data.getExtras().get("data");
                        if (extra instanceof Bitmap) {
                            try (FileOutputStream fos = new FileOutputStream(photoFile)) {
                                ((Bitmap) extra).compress(Bitmap.CompressFormat.JPEG, 85, fos);
                                fos.flush();
                                results = new Uri[]{photoUri};
                            } catch (Exception ignored) {
                                deleteQuietly(photoFile);
                            }
                        }
                    }
                }
            } else {
                deleteQuietly(photoFile);
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        });

    private final ActivityResultLauncher<Intent> fileChooserLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            if (filePathCallback == null) return;
            Uri[] results = null;
            Intent data = result.getData();
            if (result.getResultCode() == RESULT_OK && data != null) {
                Uri dataUri = data.getData();
                if (dataUri != null) {
                    results = new Uri[]{dataUri};
                } else if (data.getClipData() != null) {
                    ClipData clip = data.getClipData();
                    results = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        results[i] = clip.getItemAt(i).getUri();
                    }
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        });

    private final ActivityResultLauncher<Intent> createDocLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            String content = pendingSaveContent;
            String filename = pendingSaveFilename;
            pendingSaveContent = null;
            pendingSaveFilename = null;
            if (result.getResultCode() == RESULT_OK && result.getData() != null && result.getData().getData() != null) {
                Uri uri = result.getData().getData();
                try (OutputStream os = getContentResolver().openOutputStream(uri, "wt")) {
                    if (os != null && content != null) {
                        os.write(content.getBytes(StandardCharsets.UTF_8));
                        os.flush();
                    }
                    dispatchJsEvent("onAndroidSavePickerResult", buildResultJson(true, filename, null));
                } catch (Exception e) {
                    dispatchJsEvent("onAndroidSavePickerResult", buildResultJson(false, filename, e.getMessage()));
                }
            } else {
                dispatchJsEvent("onAndroidSavePickerResult", buildResultJson(false, filename, "Cancelled"));
            }
        });

    private final ActivityResultLauncher<Intent> openDocLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            if (result.getResultCode() == RESULT_OK && result.getData() != null && result.getData().getData() != null) {
                Uri uri = result.getData().getData();
                try {
                    String name = queryDisplayName(uri);
                    String text = readTextFromUri(uri);
                    JSONObject obj = new JSONObject();
                    obj.put("ok", true);
                    obj.put("name", name != null ? name : "backup.json");
                    obj.put("content", text);
                    dispatchJsEvent("onAndroidFilePicked", obj.toString());
                } catch (Exception e) {
                    dispatchJsEvent("onAndroidFilePicked", buildResultJson(false, null, e.getMessage()));
                }
            }
        });

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        vault = new SecurityVault(this);

        // Disable WebView debugging in distributed builds
        WebView.setWebContentsDebuggingEnabled(false);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        webView.addJavascriptInterface(new JoyAndroidBridge(), "JoyAndroid");

        WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                trustedOriginActive = url != null && url.startsWith(APP_ORIGIN + "/assets/www/");
                super.onPageStarted(view, url, favicon);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                trustedOriginActive = url != null && url.startsWith(APP_ORIGIN + "/assets/www/");
                super.onPageFinished(view, url);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if ("appassets.androidplatform.net".equals(url.getHost())) {
                    return assetLoader.shouldInterceptRequest(url);
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (url == null) return true;
                String str = url.toString();
                if (str.startsWith(APP_ORIGIN + "/assets/www/")) {
                    return false;
                }
                // Block untrusted navigations inside the privileged bridge WebView
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (!trustedOriginActive) {
                        request.deny();
                        return;
                    }
                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA)
                            == PackageManager.PERMISSION_GRANTED) {
                        request.grant(request.getResources());
                    } else {
                        pendingWebPermission = request;
                        ActivityCompat.requestPermissions(
                            MainActivity.this,
                            new String[]{Manifest.permission.CAMERA},
                            CAMERA_REQ_CODE
                        );
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!trustedOriginActive) {
                    callback.onReceiveValue(null);
                    return false;
                }
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;

                if (params != null && params.isCaptureEnabled()) {
                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA)
                            == PackageManager.PERMISSION_GRANTED) {
                        launchChooserCameraIntent();
                    } else {
                        pendingChooserCamera = true;
                        cameraPermissionLauncher.launch(Manifest.permission.CAMERA);
                    }
                    return true;
                }

                Intent intent = params.createIntent();
                String[] acceptTypes = params.getAcceptTypes();
                boolean wantsJsonOrCsv = false;
                if (acceptTypes != null) {
                    for (String t : acceptTypes) {
                        if (t != null && (t.contains("json") || t.contains("csv") || t.contains("text"))) {
                            wantsJsonOrCsv = true;
                            break;
                        }
                    }
                }
                if (wantsJsonOrCsv) {
                    intent.setType("*/*");
                    intent.removeExtra(Intent.EXTRA_MIME_TYPES);
                }
                if (params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    fileChooserLauncher.launch(intent);
                } catch (Exception e) {
                    if (filePathCallback != null) {
                        filePathCallback.onReceiveValue(null);
                        filePathCallback = null;
                    }
                    return false;
                }
                return true;
            }
        });

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView == null) {
                    finish();
                    return;
                }
                webView.evaluateJavascript(
                    "(function(){ return window.handleAndroidBack ? window.handleAndroidBack() : false; })()",
                    value -> {
                        if ("true".equals(value)) return;
                        if (webView.canGoBack()) webView.goBack();
                        else finish();
                    }
                );
            }
        });

        scheduleDailyBackupWork();
        webView.loadUrl(APP_ENTRY);
    }

    @Override
    protected void onDestroy() {
        closeActiveOAuthServer();
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == CAMERA_REQ_CODE && pendingWebPermission != null) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                pendingWebPermission.grant(pendingWebPermission.getResources());
            } else {
                pendingWebPermission.deny();
            }
            pendingWebPermission = null;
        }
    }

    private void scheduleDailyBackupWork() {
        try {
            PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(DailyBackupWorker.class, 24, TimeUnit.HOURS).build();
            WorkManager.getInstance(getApplicationContext())
                .enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, req);
        } catch (Exception ignored) {}
    }

    private boolean isCallerTrusted() {
        return trustedOriginActive;
    }

    private void deleteQuietly(File file) {
        if (file != null && file.exists()) {
            try { file.delete(); } catch (Exception ignored) {}
        }
    }

    private Intent createCameraCaptureIntent() throws Exception {
        File camDir = new File(getCacheDir(), "camera");
        if (!camDir.exists()) camDir.mkdirs();
        File[] old = camDir.listFiles();
        if (old != null) {
            long cutoff = System.currentTimeMillis() - 3600_000L;
            for (File f : old) {
                if (f.lastModified() < cutoff) deleteQuietly(f);
            }
        }
        File photoFile = new File(camDir, "product_" + System.currentTimeMillis() + ".jpg");
        Uri photoUri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", photoFile);
        pendingCameraFile = photoFile;
        pendingCameraUri = photoUri;

        Intent camIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        camIntent.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
        camIntent.setClipData(ClipData.newRawUri("", photoUri));
        camIntent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return camIntent;
    }

    private void launchBridgeCameraIntent() {
        try {
            Intent camIntent = createCameraCaptureIntent();
            productCameraLauncher.launch(camIntent);
        } catch (Exception e) {
            deleteQuietly(pendingCameraFile);
            pendingCameraFile = null;
            pendingCameraUri = null;
            dispatchJsEvent("onAndroidPhotoCaptured", buildResultJson(false, null, "Camera unavailable: " + e.getMessage()));
        }
    }

    private void launchChooserCameraIntent() {
        try {
            Intent camIntent = createCameraCaptureIntent();
            chooserCameraLauncher.launch(camIntent);
        } catch (Exception e) {
            deleteQuietly(pendingCameraFile);
            pendingCameraFile = null;
            pendingCameraUri = null;
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
                filePathCallback = null;
            }
        }
    }

    private String encodeCapturedPhotoToDataUrl(File photoFile, Intent data) throws Exception {
        final int maxDim = 360;
        Bitmap bmp = null;
        int rot = 0;
        boolean flipX = false;

        if (photoFile != null && photoFile.exists() && photoFile.length() > 0) {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(photoFile.getAbsolutePath(), opts);
            int sample = 1;
            while ((opts.outWidth / (sample * 2)) >= maxDim && (opts.outHeight / (sample * 2)) >= maxDim) {
                sample *= 2;
            }
            opts.inJustDecodeBounds = false;
            opts.inSampleSize = sample;
            bmp = BitmapFactory.decodeFile(photoFile.getAbsolutePath(), opts);

            try {
                ExifInterface exif = new ExifInterface(photoFile.getAbsolutePath());
                int orient = exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                if (orient == ExifInterface.ORIENTATION_ROTATE_90) rot = 90;
                else if (orient == ExifInterface.ORIENTATION_ROTATE_180) rot = 180;
                else if (orient == ExifInterface.ORIENTATION_ROTATE_270) rot = 270;
                else if (orient == ExifInterface.ORIENTATION_TRANSPOSE) { rot = 90; flipX = true; }
                else if (orient == ExifInterface.ORIENTATION_TRANSVERSE) { rot = 270; flipX = true; }
                else if (orient == ExifInterface.ORIENTATION_FLIP_HORIZONTAL) flipX = true;
                else if (orient == ExifInterface.ORIENTATION_FLIP_VERTICAL) { rot = 180; flipX = true; }
            } catch (Exception ignored) {}
        } else if (data != null && data.getData() != null) {
            Uri uri = data.getData();
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            try (InputStream is = getContentResolver().openInputStream(uri)) {
                if (is != null) BitmapFactory.decodeStream(is, null, opts);
            }
            int sample = 1;
            while ((opts.outWidth / (sample * 2)) >= maxDim && (opts.outHeight / (sample * 2)) >= maxDim) {
                sample *= 2;
            }
            opts.inJustDecodeBounds = false;
            opts.inSampleSize = sample;
            try (InputStream is = getContentResolver().openInputStream(uri)) {
                if (is != null) bmp = BitmapFactory.decodeStream(is, null, opts);
            }
        } else if (data != null && data.getExtras() != null) {
            Object extra = data.getExtras().get("data");
            if (extra instanceof Bitmap) bmp = (Bitmap) extra;
        }

        if (bmp == null) return "";
        float scale = Math.min(1.0f, (float) maxDim / Math.max(bmp.getWidth(), bmp.getHeight()));
        if (scale < 1.0f || rot != 0 || flipX) {
            Matrix m = new Matrix();
            if (flipX) m.postScale(-1f, 1f);
            if (rot != 0) m.postRotate(rot);
            if (scale < 1.0f) m.postScale(scale, scale);
            Bitmap processed = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
            if (processed != bmp) bmp.recycle();
            bmp = processed;
        }

        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.JPEG, 82, bos);
        bmp.recycle();
        return "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
    }

    private void closeActiveOAuthServer() {
        if (activeOAuthServer != null) {
            try { activeOAuthServer.close(); } catch (Exception ignored) {}
            activeOAuthServer = null;
        }
    }

    private void dispatchJsEvent(String fnName, String jsonPayload) {
        if (webView == null) return;
        runOnUiThread(() -> {
            if (!trustedOriginActive) return;
            String safeJson = JSONObject.quote(jsonPayload != null ? jsonPayload : "{}");
            webView.evaluateJavascript(
                "if (typeof window." + fnName + " === 'function') { window." + fnName + "(JSON.parse(" + safeJson + ")); }",
                null
            );
        });
    }

    private String buildResultJson(boolean ok, String detail, String error) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ok", ok);
            if (detail != null) obj.put("path", detail);
            if (error != null) obj.put("error", error);
            return obj.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"JSON error\"}";
        }
    }

    private String sanitizeFilename(String name) {
        if (name == null || name.trim().isEmpty()) return "joy-stock-file.json";
        String safe = name.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        while (safe.startsWith(".")) safe = safe.substring(1);
        if (safe.length() > 100) safe = safe.substring(0, 100);
        return safe.isEmpty() ? "joy-stock-file.json" : safe;
    }

    private String sanitizeMime(String mime) {
        if (mime != null && ALLOWED_MIME_TYPES.contains(mime)) return mime;
        return "application/json";
    }

    private String queryDisplayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) return cursor.getString(idx);
            }
        } catch (Exception ignored) {}
        return null;
    }

    private String readTextFromUri(Uri uri) throws Exception {
        try (InputStream is = getContentResolver().openInputStream(uri);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            if (is == null) throw new IllegalStateException("Cannot open selected file");
            byte[] buf = new byte[8192];
            int total = 0;
            int n;
            while ((n = is.read(buf)) != -1) {
                total += n;
                if (total > MAX_EXPORT_BYTES) throw new IllegalStateException("File exceeds 25MB limit");
                bos.write(buf, 0, n);
            }
            return bos.toString("UTF-8");
        }
    }

    @RequiresApi(api = Build.VERSION_CODES.Q)
    private String saveViaMediaStore(String safeName, String mimeType, byte[] bytes, boolean overwrite) throws Exception {
        ContentResolver resolver = getContentResolver();
        String relPath = Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOAD_SUBDIR;
        Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;

        if (overwrite) {
            try {
                String sel = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?";
                resolver.delete(collection, sel, new String[]{safeName, "%" + DOWNLOAD_SUBDIR + "%"});
            } catch (Exception ignored) {}
        }

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relPath);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

        Uri itemUri = resolver.insert(collection, values);
        if (itemUri == null) throw new IllegalStateException("MediaStore failed to create file");
        try (OutputStream os = resolver.openOutputStream(itemUri, "wt")) {
            if (os == null) throw new IllegalStateException("Cannot write output stream");
            os.write(bytes);
            os.flush();
        }
        values.clear();
        values.put(MediaStore.MediaColumns.IS_PENDING, 0);
        resolver.update(itemUri, values, null, null);
        return "Downloads/" + DOWNLOAD_SUBDIR + "/" + safeName;
    }

    private String saveLegacyFile(String safeName, byte[] bytes, boolean overwrite) throws Exception {
        File dir;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) {
            dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), DOWNLOAD_SUBDIR);
        } else {
            dir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), DOWNLOAD_SUBDIR);
        }
        if (!dir.exists() && !dir.mkdirs()) {
            dir = new File(getFilesDir(), "backups");
            if (!dir.exists()) dir.mkdirs();
        }
        File target = new File(dir, safeName);
        if (!overwrite && target.exists()) {
            String base = safeName;
            String ext = "";
            int dot = safeName.lastIndexOf('.');
            if (dot > 0) {
                base = safeName.substring(0, dot);
                ext = safeName.substring(dot);
            }
            target = new File(dir, base + "-" + System.currentTimeMillis() + ext);
        }
        try (FileOutputStream fos = new FileOutputStream(target, false)) {
            fos.write(bytes);
            fos.flush();
        }
        return target.getAbsolutePath();
    }

    private Map<String, String> parseQuery(String query) {
        Map<String, String> map = new HashMap<>();
        if (query == null) return map;
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                try {
                    String k = URLDecoder.decode(pair.substring(0, eq), "UTF-8");
                    String v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                    map.put(k, v);
                } catch (Exception ignored) {}
            }
        }
        return map;
    }

    private String httpFormPost(String targetUrl, Map<String, String> form) throws Exception {
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : form.entrySet()) {
            if (sb.length() > 0) sb.append('&');
            sb.append(URLEncoder.encode(e.getKey(), "UTF-8")).append('=').append(URLEncoder.encode(e.getValue(), "UTF-8"));
        }
        byte[] body = sb.toString().getBytes(StandardCharsets.UTF_8);
        HttpURLConnection conn = (HttpURLConnection) new URL(targetUrl).openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(20000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        try (OutputStream os = conn.getOutputStream()) { os.write(body); }
        int code = conn.getResponseCode();
        InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String resp = readAllUtf8(is);
        if (code >= 400) throw new IllegalStateException("HTTP " + code + ": " + resp);
        return resp;
    }

    private String readAllUtf8(InputStream is) throws Exception {
        if (is == null) return "";
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
        return bos.toString("UTF-8");
    }

    private String ensureFreshDriveToken() throws Exception {
        String token = vault.getSecret(SECRET_DRIVE_TOKEN);
        String expStr = vault.getSecret(SECRET_DRIVE_EXPIRY);
        long exp = 0;
        try { if (expStr != null) exp = Long.parseLong(expStr); } catch (Exception ignored) {}

        if (token != null && !token.isEmpty() && System.currentTimeMillis() < exp - 30000L) {
            return token;
        }
        String refresh = vault.getSecret(SECRET_DRIVE_REFRESH);
        String clientId = vault.getSecret(SECRET_DRIVE_CLIENT_ID);
        if (refresh == null || refresh.isEmpty() || clientId == null || clientId.isEmpty()) {
            throw new IllegalStateException("Google Drive authorization required");
        }
        Map<String, String> form = new HashMap<>();
        form.put("client_id", clientId);
        form.put("refresh_token", refresh);
        form.put("grant_type", "refresh_token");
        String tokJson = httpFormPost("https://oauth2.googleapis.com/token", form);
        JSONObject obj = new JSONObject(tokJson);
        String nextTok = obj.optString("access_token", "");
        if (nextTok.isEmpty()) throw new IllegalStateException("Failed to refresh Drive token");
        long expiresIn = obj.optLong("expires_in", 3500L);
        vault.putSecret(SECRET_DRIVE_TOKEN, nextTok);
        vault.putSecret(SECRET_DRIVE_EXPIRY, String.valueOf(System.currentTimeMillis() + expiresIn * 1000L));
        return nextTok;
    }

    public class JoyAndroidBridge {
        @JavascriptInterface
        public boolean isAndroid() {
            return isCallerTrusted();
        }

        @JavascriptInterface
        public String getAppVersion() {
            return isCallerTrusted() ? "5.0" : "";
        }

        @JavascriptInterface
        public void notifyBackupFailure(String title, String message) {
            if (!isCallerTrusted()) return;
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm == null) return;
                String channelId = "joy_stock_alerts";
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    nm.createNotificationChannel(new NotificationChannel(channelId, "JOY STOCK Backup & Alerts", NotificationManager.IMPORTANCE_DEFAULT));
                }
                Intent launch = new Intent(MainActivity.this, MainActivity.class);
                launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE : PendingIntent.FLAG_UPDATE_CURRENT;
                PendingIntent pi = PendingIntent.getActivity(MainActivity.this, 102, launch, flags);
                NotificationCompat.Builder b = new NotificationCompat.Builder(MainActivity.this, channelId)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title != null && !title.isEmpty() ? title : "JOY STOCK Backup Alert")
                    .setContentText(message != null ? message : "Automatic backup failed.")
                    .setAutoCancel(true)
                    .setContentIntent(pi);
                nm.notify(4002, b.build());
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void captureProductPhoto() {
            if (!isCallerTrusted()) return;
            runOnUiThread(() -> {
                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA)
                        == PackageManager.PERMISSION_GRANTED) {
                    launchBridgeCameraIntent();
                } else {
                    pendingBridgeCamera = true;
                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA);
                }
            });
        }

        @JavascriptInterface
        public String getOrCreateBackupKey() {
            if (!isCallerTrusted()) return "";
            try {
                String existing = vault.getSecret(SECRET_BACKUP_KEY);
                if (existing != null && existing.length() >= 32) return existing;
                byte[] rnd = new byte[32];
                new SecureRandom().nextBytes(rnd);
                StringBuilder hex = new StringBuilder();
                for (byte b : rnd) hex.append(String.format("%02x", b));
                String key = hex.toString();
                vault.putSecret(SECRET_BACKUP_KEY, key);
                return key;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean isBiometricAvailable() {
            if (!isCallerTrusted()) return false;
            try {
                int res = BiometricManager.from(MainActivity.this)
                    .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL);
                return res == BiometricManager.BIOMETRIC_SUCCESS;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void authenticateBiometric(String title, String subtitle) {
            if (!isCallerTrusted()) return;
            runOnUiThread(() -> {
                try {
                    BiometricPrompt prompt = new BiometricPrompt(
                        MainActivity.this,
                        ContextCompat.getMainExecutor(MainActivity.this),
                        new BiometricPrompt.AuthenticationCallback() {
                            @Override
                            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                                dispatchJsEvent("onAndroidBiometricResult", "{\"ok\":true}");
                            }

                            @Override
                            public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                                dispatchJsEvent("onAndroidBiometricResult", buildResultJson(false, null, String.valueOf(errString)));
                            }

                            @Override
                            public void onAuthenticationFailed() {
                                // Prompt stays open until cancelled or locked
                            }
                        }
                    );
                    BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                        .setTitle(title != null && !title.isEmpty() ? title : "Unlock JOY STOCK MANAGER")
                        .setSubtitle(subtitle != null ? subtitle : "Verify identity to access shop records")
                        .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                        .build();
                    prompt.authenticate(info);
                } catch (Exception e) {
                    dispatchJsEvent("onAndroidBiometricResult", buildResultJson(false, null, e.getMessage()));
                }
            });
        }

        @JavascriptInterface
        public void markBackupCompleted(String dateIso) {
            if (!isCallerTrusted()) return;
            String cleanDate = (dateIso != null && dateIso.matches("\\d{4}-\\d{2}-\\d{2}")) ? dateIso : "";
            SharedPreferences prefs = getSharedPreferences(DailyBackupWorker.PREFS_WORKER, Context.MODE_PRIVATE);
            prefs.edit()
                .putString(DailyBackupWorker.KEY_LAST_BACKUP_DATE, cleanDate)
                .putBoolean(DailyBackupWorker.KEY_BACKUP_NEEDED, false)
                .apply();
        }

        @JavascriptInterface
        public String getWorkerStatus() {
            if (!isCallerTrusted()) return "{}";
            SharedPreferences prefs = getSharedPreferences(DailyBackupWorker.PREFS_WORKER, Context.MODE_PRIVATE);
            try {
                JSONObject obj = new JSONObject();
                obj.put("lastCheckDate", prefs.getString(DailyBackupWorker.KEY_LAST_CHECK_DATE, ""));
                obj.put("lastBackupDate", prefs.getString(DailyBackupWorker.KEY_LAST_BACKUP_DATE, ""));
                obj.put("backupNeeded", prefs.getBoolean(DailyBackupWorker.KEY_BACKUP_NEEDED, false));
                return obj.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public String saveFile(String filename, String mimeType, String content) {
            return saveFileMode(filename, mimeType, content, false);
        }

        @JavascriptInterface
        public String saveFileMode(String filename, String mimeType, String content, boolean overwrite) {
            if (!isCallerTrusted()) return buildResultJson(false, null, "Untrusted origin");
            try {
                String safeName = sanitizeFilename(filename);
                String safeMime = sanitizeMime(mimeType);
                byte[] bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
                if (bytes.length > MAX_EXPORT_BYTES) {
                    return buildResultJson(false, null, "File size exceeds 25MB limit");
                }
                String savedPath;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    savedPath = saveViaMediaStore(safeName, safeMime, bytes, overwrite);
                } else {
                    savedPath = saveLegacyFile(safeName, bytes, overwrite);
                }
                return buildResultJson(true, savedPath, null);
            } catch (Exception e) {
                return buildResultJson(false, null, e.getMessage());
            }
        }

        @JavascriptInterface
        public void saveFileWithPicker(String filename, String mimeType, String content) {
            if (!isCallerTrusted()) return;
            if (content != null && content.length() > MAX_EXPORT_BYTES) return;
            runOnUiThread(() -> {
                pendingSaveFilename = sanitizeFilename(filename);
                pendingSaveContent = content != null ? content : "";
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(sanitizeMime(mimeType));
                intent.putExtra(Intent.EXTRA_TITLE, pendingSaveFilename);
                createDocLauncher.launch(intent);
            });
        }

        @JavascriptInterface
        public void openFileWithPicker() {
            if (!isCallerTrusted()) return;
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                openDocLauncher.launch(intent);
            });
        }

        @JavascriptInterface
        public String shareFile(String filename, String mimeType, String content) {
            if (!isCallerTrusted()) return buildResultJson(false, null, "Untrusted origin");
            try {
                String safeName = sanitizeFilename(filename);
                String safeMime = sanitizeMime(mimeType);
                byte[] bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
                if (bytes.length > MAX_EXPORT_BYTES) return buildResultJson(false, null, "File too large");
                File exportDir = new File(getCacheDir(), "exports");
                if (!exportDir.exists()) exportDir.mkdirs();
                File file = new File(exportDir, safeName);
                try (FileOutputStream fos = new FileOutputStream(file, false)) {
                    fos.write(bytes);
                    fos.flush();
                }
                Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", file);
                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                shareIntent.setType(safeMime);
                shareIntent.putExtra(Intent.EXTRA_STREAM, uri);
                shareIntent.putExtra(Intent.EXTRA_SUBJECT, safeName);
                shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> startActivity(Intent.createChooser(shareIntent, "Share " + safeName)));
                return buildResultJson(true, safeName, null);
            } catch (Exception e) {
                return buildResultJson(false, null, e.getMessage());
            }
        }

        @JavascriptInterface
        public void printCurrentPage(String jobName) {
            if (!isCallerTrusted()) return;
            runOnUiThread(() -> {
                PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                if (printManager == null || webView == null) return;
                String safeJob = (jobName != null && !jobName.trim().isEmpty())
                    ? jobName.trim().replaceAll("[^a-zA-Z0-9._ -]", "")
                    : "JOY-STOCK-PRINT";
                printManager.print(
                    safeJob,
                    webView.createPrintDocumentAdapter(safeJob),
                    new PrintAttributes.Builder().build()
                );
            });
        }

        @JavascriptInterface
        public void openExternalShareText(String text) {
            if (!isCallerTrusted() || text == null || text.length() > 8000) return;
            runOnUiThread(() -> {
                try {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType("text/plain");
                    sendIntent.putExtra(Intent.EXTRA_TEXT, text);
                    startActivity(Intent.createChooser(sendIntent, "Share"));
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public boolean isDriveConnected() {
            if (!isCallerTrusted()) return false;
            return vault.hasSecret(SECRET_DRIVE_TOKEN) || vault.hasSecret(SECRET_DRIVE_REFRESH);
        }

        @JavascriptInterface
        public void disconnectDrive() {
            if (!isCallerTrusted()) return;
            vault.removeSecret(SECRET_DRIVE_TOKEN);
            vault.removeSecret(SECRET_DRIVE_REFRESH);
            vault.removeSecret(SECRET_DRIVE_EXPIRY);
        }

        @JavascriptInterface
        public String startPkceOAuth(String clientId, String scope, String codeChallenge, String codeVerifier, String expectedState) {
            if (!isCallerTrusted()) return buildResultJson(false, null, "Untrusted origin");
            if (clientId == null || !clientId.endsWith(".apps.googleusercontent.com")) {
                return buildResultJson(false, null, "Invalid Google OAuth Client ID");
            }
            try {
                closeActiveOAuthServer();
                ServerSocket server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
                server.setSoTimeout(180000);
                activeOAuthServer = server;
                int port = server.getLocalPort();
                String redirectUri = "http://127.0.0.1:" + port + "/oauth2callback";
                String fullUrl = "https://accounts.google.com/o/oauth2/v2/auth"
                    + "?client_id=" + URLEncoder.encode(clientId, "UTF-8")
                    + "&response_type=code"
                    + "&scope=" + URLEncoder.encode(scope, "UTF-8")
                    + "&code_challenge=" + URLEncoder.encode(codeChallenge, "UTF-8")
                    + "&code_challenge_method=S256"
                    + "&access_type=offline"
                    + "&prompt=consent"
                    + "&state=" + URLEncoder.encode(expectedState, "UTF-8")
                    + "&redirect_uri=" + URLEncoder.encode(redirectUri, "UTF-8");

                new Thread(() -> {
                    try (Socket socket = server.accept()) {
                        BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                        String requestLine = reader.readLine();
                        String query = "";
                        if (requestLine != null && requestLine.contains(" ")) {
                            String[] parts = requestLine.split(" ");
                            if (parts.length >= 2 && parts[1].contains("?")) {
                                query = parts[1].substring(parts[1].indexOf('?') + 1);
                            }
                        }
                        Map<String, String> params = parseQuery(query);
                        String html = "<!doctype html><html><body style='font-family:sans-serif;background:#0b0b0d;color:#f5f3ed;display:grid;place-items:center;height:100vh;margin:0;text-align:center'><div><h2 style='color:#d4af37'>JOY STOCK MANAGER</h2><p>Google sign-in completed. Return to the app.</p></div></body></html>";
                        String httpResp = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n" + html;
                        socket.getOutputStream().write(httpResp.getBytes(StandardCharsets.UTF_8));
                        socket.getOutputStream().flush();

                        String code = params.getOrDefault("code", "");
                        String st = params.getOrDefault("state", "");
                        if (code.isEmpty() || !expectedState.equals(st)) {
                            dispatchJsEvent("onAndroidOAuthResult", buildResultJson(false, null, params.getOrDefault("error", "Authorization denied")));
                            return;
                        }
                        // Exchange code for token natively inside Java & store encrypted in Keystore!
                        Map<String, String> form = new HashMap<>();
                        form.put("code", code);
                        form.put("client_id", clientId);
                        form.put("code_verifier", codeVerifier);
                        form.put("redirect_uri", redirectUri);
                        form.put("grant_type", "authorization_code");
                        String tokResp = httpFormPost("https://oauth2.googleapis.com/token", form);
                        JSONObject tokObj = new JSONObject(tokResp);
                        String access = tokObj.optString("access_token", "");
                        String refresh = tokObj.optString("refresh_token", "");
                        long expiresIn = tokObj.optLong("expires_in", 3500L);
                        if (access.isEmpty()) throw new IllegalStateException("No access token returned");
                        vault.putSecret(SECRET_DRIVE_CLIENT_ID, clientId);
                        vault.putSecret(SECRET_DRIVE_TOKEN, access);
                        if (!refresh.isEmpty()) vault.putSecret(SECRET_DRIVE_REFRESH, refresh);
                        vault.putSecret(SECRET_DRIVE_EXPIRY, String.valueOf(System.currentTimeMillis() + expiresIn * 1000L));
                        dispatchJsEvent("onAndroidOAuthResult", "{\"ok\":true}");
                    } catch (Exception e) {
                        dispatchJsEvent("onAndroidOAuthResult", buildResultJson(false, null, e.getMessage()));
                    } finally {
                        closeActiveOAuthServer();
                    }
                }).start();

                runOnUiThread(() -> startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(fullUrl))));
                return "{\"ok\":true}";
            } catch (Exception e) {
                return buildResultJson(false, null, e.getMessage());
            }
        }

        @JavascriptInterface
        public void driveApiRequestAsync(String reqId, String method, String url, String headersJson, String body) {
            if (!isCallerTrusted()) {
                dispatchJsEvent("onAndroidDriveResponse", "{\"reqId\":" + JSONObject.quote(reqId != null ? reqId : "") + ",\"ok\":false,\"error\":\"Untrusted origin\"}");
                return;
            }
            new Thread(() -> {
                String res = driveApiRequest(method, url, headersJson, body);
                try {
                    JSONObject obj = new JSONObject(res);
                    obj.put("reqId", reqId != null ? reqId : "");
                    dispatchJsEvent("onAndroidDriveResponse", obj.toString());
                } catch (Exception e) {
                    dispatchJsEvent("onAndroidDriveResponse", "{\"reqId\":" + JSONObject.quote(reqId != null ? reqId : "") + ",\"ok\":false,\"error\":\"JSON error\"}");
                }
            }).start();
        }

        @JavascriptInterface
        public String driveApiRequest(String method, String url, String headersJson, String body) {
            if (!isCallerTrusted()) return buildResultJson(false, null, "Untrusted origin");
            if (url == null || (!url.startsWith("https://www.googleapis.com/drive/v3/") && !url.startsWith("https://www.googleapis.com/upload/drive/v3/"))) {
                return buildResultJson(false, null, "Disallowed URL");
            }
            try {
                String token = ensureFreshDriveToken();
                HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                String upperMethod = method != null ? method.toUpperCase() : "GET";
                conn.setRequestMethod(upperMethod);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.setRequestProperty("Authorization", "Bearer " + token);
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject hdrs = new JSONObject(headersJson);
                    Iterator<String> keys = hdrs.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        if (!"Authorization".equalsIgnoreCase(k)) {
                            conn.setRequestProperty(k, hdrs.getString(k));
                        }
                    }
                }
                if (body != null && ("POST".equals(upperMethod) || "PATCH".equals(upperMethod) || "PUT".equals(upperMethod))) {
                    conn.setDoOutput(true);
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    try (OutputStream os = conn.getOutputStream()) { os.write(bytes); }
                }
                int status = conn.getResponseCode();
                InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String respBody = readAllUtf8(is);
                JSONObject out = new JSONObject();
                out.put("ok", status >= 200 && status < 300);
                out.put("status", status);
                out.put("body", respBody);
                return out.toString();
            } catch (Exception e) {
                return buildResultJson(false, null, e.getMessage());
            }
        }
    }
}
