package io.orbis.wrapped;

import android.app.Activity;
import android.content.*;
import android.net.Uri;
import android.os.*;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.*;
import android.widget.Toast;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;
import java.io.*;

public class MainActivity extends Activity {
    private static final int PICK = 1;
    private WebView web;
    private ValueCallback<Uri[]> picker;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(0xFF0B0B0D);
        setContentView(web);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.addJavascriptInterface(this, "Android");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if ("127.0.0.1".equals(r.getUrl().getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); }
                catch (ActivityNotFoundException e) { toast("No app can open this link"); }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picker != null) picker.onReceiveValue(null);
                picker = cb;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                startActivityForResult(i, PICK);
                return true;
            }
        });
        try {
            copyAssets("web");
            if (!Python.isStarted()) Python.start(new AndroidPlatform(this));
            web.loadUrl(Python.getInstance().getModule("mobile")
                    .callAttr("start", getFilesDir().getAbsolutePath()).toString());
        } catch (Exception e) {
            toast("Could not start: " + e.getMessage());
        }
    }

    private void copyAssets(String path) throws IOException {
        String[] children = getAssets().list(path);
        File out = new File(getFilesDir(), path);
        if (children.length > 0) {
            out.mkdirs();
            for (String c : children) copyAssets(path + "/" + c);
            return;
        }
        try (InputStream in = getAssets().open(path); OutputStream o = new FileOutputStream(out)) {
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) o.write(buf, 0, n);
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code != PICK || picker == null) return;
        Uri[] uris = null;
        if (result == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                uris = new Uri[clip.getItemCount()];
                for (int i = 0; i < uris.length; i++) uris[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) uris = new Uri[]{data.getData()};
        }
        picker.onReceiveValue(uris);
        picker = null;
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("window.androidBack ? window.androidBack() : false",
                handled -> { if (!"true".equals(handled)) moveTaskToBack(true); });
    }

    private void toast(String text) {
        runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show());
    }

    @JavascriptInterface public void copy(String text) {
        ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE))
                .setPrimaryClip(ClipData.newPlainText("caption", text));
    }

    /** Saves the poster to Pictures (then shares) or the data export to Downloads. */
    @JavascriptInterface public void save(String name, String base64) {
        boolean image = name.endsWith(".png");
        String mime = image ? "image/png" : "application/json";
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        Uri target = image ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                : MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        try {
            Uri uri = getContentResolver().insert(target, values);
            try (OutputStream o = getContentResolver().openOutputStream(uri)) {
                o.write(Base64.decode(base64, Base64.DEFAULT));
            }
            toast(image ? "Poster saved to Pictures" : "Data saved to Downloads");
            if (image) startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND)
                    .setType(mime).putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Share poster"));
        } catch (Exception e) {
            toast("Save failed: " + e.getMessage());
        }
    }
}
