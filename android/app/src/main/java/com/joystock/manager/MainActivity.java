package com.joystock.manager;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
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
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends AppCompatActivity {
    private static final int CAMERA_REQ_CODE = 1001;
    private static final String DOWNLOAD_SUBDIR = "JOY-STOCK-MANAGER";

    private WebView webView;
    private PermissionRequest pendingWebPermission;
    private ValueCallback<Uri[]> filePathCallback;

    private String pendingSaveContent;
    private String pendingSaveFilename;

    private ServerSocket activeOAuthServer;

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
        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);

        webView.addJavascriptInterface(new JoyAndroidBridge(), "JoyAndroid");

        WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if ("appassets.androidplatform.net".equals(url.getHost())) {
                    return assetLoader.shouldInterceptRequest(url);
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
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
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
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
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                fileChooserLauncher.launch(intent);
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
                        if (webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            finish();
                        }
                    }
                );
            }
        });

        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html");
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

    private void closeActiveOAuthServer() {
        if (activeOAuthServer != null) {
            try { activeOAuthServer.close(); } catch (Exception ignored) {}
            activeOAuthServer = null;
        }
    }

    private void dispatchJsEvent(String fnName, String jsonPayload) {
        if (webView == null) return;
        runOnUiThread(() -> {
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
        return name.replaceAll("[^a-zA-Z0-9._-]", "_");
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
            int n;
            while ((n = is.read(buf)) != -1) {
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
        values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream");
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

    public class JoyAndroidBridge {
        @JavascriptInterface
        public boolean isAndroid() {
            return true;
        }

        @JavascriptInterface
        public String getAppVersion() {
            return "3.0";
        }

        @JavascriptInterface
        public String saveFile(String filename, String mimeType, String content) {
            return saveFileMode(filename, mimeType, content, false);
        }

        @JavascriptInterface
        public String saveFileMode(String filename, String mimeType, String content, boolean overwrite) {
            try {
                String safeName = sanitizeFilename(filename);
                byte[] bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
                String savedPath;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    savedPath = saveViaMediaStore(safeName, mimeType, bytes, overwrite);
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
            runOnUiThread(() -> {
                pendingSaveFilename = sanitizeFilename(filename);
                pendingSaveContent = content != null ? content : "";
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "application/json");
                intent.putExtra(Intent.EXTRA_TITLE, pendingSaveFilename);
                createDocLauncher.launch(intent);
            });
        }

        @JavascriptInterface
        public void openFileWithPicker() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                openDocLauncher.launch(intent);
            });
        }

        @JavascriptInterface
        public String shareFile(String filename, String mimeType, String content) {
            try {
                String safeName = sanitizeFilename(filename);
                File exportDir = new File(getCacheDir(), "exports");
                if (!exportDir.exists()) exportDir.mkdirs();
                File file = new File(exportDir, safeName);
                try (FileOutputStream fos = new FileOutputStream(file, false)) {
                    fos.write((content != null ? content : "").getBytes(StandardCharsets.UTF_8));
                    fos.flush();
                }
                Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", file);
                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                shareIntent.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "*/*");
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
            runOnUiThread(() -> {
                PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                if (printManager == null || webView == null) return;
                String safeJob = jobName != null && !jobName.trim().isEmpty() ? jobName.trim() : "JOY-STOCK-PRINT";
                printManager.print(
                    safeJob,
                    webView.createPrintDocumentAdapter(safeJob),
                    new PrintAttributes.Builder().build()
                );
            });
        }

        @JavascriptInterface
        public void openExternalUrl(String url) {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public String startOAuthLoopback(String authUrlWithoutRedirect, String expectedState) {
            try {
                closeActiveOAuthServer();
                ServerSocket server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
                server.setSoTimeout(180000);
                activeOAuthServer = server;
                int port = server.getLocalPort();
                String redirectUri = "http://127.0.0.1:" + port + "/oauth2callback";
                String sep = authUrlWithoutRedirect.contains("?") ? "&" : "?";
                String fullUrl = authUrlWithoutRedirect + sep + "redirect_uri=" + URLEncoder.encode(redirectUri, "UTF-8");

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
                        String html = "<!doctype html><html><body style='font-family:sans-serif;background:#0b0b0d;color:#f5f3ed;display:grid;place-items:center;height:100vh;margin:0;text-align:center'><div><h2 style='color:#d4af37'>JOY STOCK MANAGER</h2><p>Authorization response received. Return to the app.</p></div></body></html>";
                        String httpResp = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n" + html;
                        socket.getOutputStream().write(httpResp.getBytes(StandardCharsets.UTF_8));
                        socket.getOutputStream().flush();

                        JSONObject res = new JSONObject();
                        res.put("ok", params.containsKey("code") && (expectedState == null || expectedState.isEmpty() || expectedState.equals(params.get("state"))));
                        res.put("code", params.getOrDefault("code", ""));
                        res.put("state", params.getOrDefault("state", ""));
                        res.put("error", params.getOrDefault("error", ""));
                        res.put("redirectUri", redirectUri);
                        dispatchJsEvent("onAndroidOAuthCallback", res.toString());
                    } catch (Exception e) {
                        dispatchJsEvent("onAndroidOAuthCallback", buildResultJson(false, null, e.getMessage()));
                    } finally {
                        closeActiveOAuthServer();
                    }
                }).start();

                runOnUiThread(() -> startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(fullUrl))));
                JSONObject started = new JSONObject();
                started.put("ok", true);
                started.put("redirectUri", redirectUri);
                return started.toString();
            } catch (Exception e) {
                return buildResultJson(false, null, e.getMessage());
            }
        }
    }
}
