package com.auramemo.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.ActivityManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Display;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import java.util.HashMap;
import java.util.ArrayList;
import java.util.Map;
import android.widget.ProgressBar;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;

/**
 * AuraMemo Android 壳。
 *
 * 设计目标：页面和视觉素材从 APK 内置 assets/www 读取，API / 音频仍走 HTTPS 隧道。
 * 这样万花筒 WebP、Three.js、CSS、JS 不依赖网络，避免隧道慢时首屏卡顿和动效缺图。
 */
public class MainActivity extends Activity {

    private static final String START_URL = "https://media.hc833a1c8.nyat.app:14791/";
    private static final String APP_HOST = "media.hc833a1c8.nyat.app";
    private static final String ASSET_ROOT = "www";
    private static final int BG = 0xFF050507;
    private static final int FILE_CHOOSER_REQUEST = 2001;

    private FrameLayout root;
    private WebView web;
    private ProgressBar progress;
    private LinearLayout errorPanel;
    private TextView errorDetail;
    private boolean showingError;
    private BroadcastReceiver playbackReceiver;
    private ValueCallback<Uri[]> fileChooserCallback;
    private volatile int chromeTopInsetPx = -1;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
        window.setStatusBarColor(BG);
        window.setNavigationBarColor(BG);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attrs = window.getAttributes();
            attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(attrs);
        }

        root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        web = new WebView(this);
        web.setBackgroundColor(BG);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setScrollBarStyle(View.SCROLLBARS_INSIDE_OVERLAY);
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(false);
        progress.setMax(100);
        progress.setProgressTintList(ColorStateList.valueOf(0xFFE7C98F));
        progress.setBackgroundColor(Color.TRANSPARENT);
        FrameLayout.LayoutParams progressLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(2), Gravity.TOP);
        root.addView(progress, progressLp);

        errorPanel = buildErrorPanel();
        root.addView(errorPanel, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        errorPanel.setVisibility(View.GONE);

        setContentView(root);
        /* 让 WebView 真正画到状态栏后面：发现页视频、播放页酒红渐变都能铺到屏幕最顶部。
           只让顶部延伸到状态栏，导航栏仍保持系统布局，底部按钮不会被手势条盖住。 */
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.setStatusBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                window.setStatusBarContrastEnforced(false);
            }
            View decor = window.getDecorView();
            int edgeFlags = decor.getSystemUiVisibility();
            edgeFlags |= View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN;
            decor.setSystemUiVisibility(edgeFlags);

            /* 记录真实的系统栏/刘海安全高度，供网页读取 --safe-top。 */
            root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    int top = insets.getSystemWindowInsetTop();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                            && insets.getDisplayCutout() != null) {
                        top = Math.max(top, insets.getDisplayCutout().getSafeInsetTop());
                    }
                    if (top > 0) chromeTopInsetPx = top;
                    return insets;
                }
            });
            root.requestApplyInsets();
        }
        enableHighRefreshRate(window);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        configureWebView();
        registerPlaybackReceiver();
        requestNotificationPermission();

        if (savedInstanceState != null && web.restoreState(savedInstanceState) != null) {
            // 恢复上次浏览位置，避免旋转/重建后重新从首页加载。
        } else {
            web.loadUrl(START_URL);
        }
    }

    /**
     * 让系统把窗口切到该屏支持的最高刷新率，避免 120/144Hz 手机被合成器
     * 默认锁回 60Hz。WebView 的 rAF 跟随窗口 vsync，因此这一步比单纯把
     * JS 的帧上限调到 144 更关键。
     */
    private void enableHighRefreshRate(Window window) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Display display = window.getWindowManager().getDefaultDisplay();
                Display.Mode current = display.getMode();
                Display.Mode best = null;
                for (Display.Mode mode : display.getSupportedModes()) {
                    /* 不切分辨率，只在同一块屏幕上选 120Hz 以内的最高档；
                       没有高刷档位就回退到 60Hz，避免 144Hz 被锁成半速。 */
                    if (mode.getPhysicalWidth() != current.getPhysicalWidth()
                            || mode.getPhysicalHeight() != current.getPhysicalHeight()) continue;
                    float rate = mode.getRefreshRate();
                    if (rate < 59.0f || rate > 120.5f) continue;
                    if (best == null || rate > best.getRefreshRate()) best = mode;
                }
                if (best == null) {
                    for (Display.Mode mode : display.getSupportedModes()) {
                        if (mode.getPhysicalWidth() != current.getPhysicalWidth()
                                || mode.getPhysicalHeight() != current.getPhysicalHeight()) continue;
                        if (Math.abs(mode.getRefreshRate() - 60.0f) <= 1.0f) { best = mode; break; }
                    }
                }
                WindowManager.LayoutParams attrs = window.getAttributes();
                if (best != null) {
                    attrs.preferredDisplayModeId = best.getModeId();
                    attrs.preferredRefreshRate = best.getRefreshRate();
                } else {
                    attrs.preferredRefreshRate = 60.0f;
                }
                window.setAttributes(attrs);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                WindowManager.LayoutParams attrs = window.getAttributes();
                attrs.preferredRefreshRate = 60f;
                window.setAttributes(attrs);
            }
        } catch (Exception ignored) {
            // 个别 ROM 不暴露 display mode，保持系统默认刷新率。
        }
    }

    private LinearLayout buildErrorPanel() {
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setPadding(dp(28), dp(28), dp(28), dp(28));
        panel.setBackgroundColor(BG);

        TextView title = new TextView(this);
        title.setText("暂时连不上声迹");
        title.setTextColor(0xFFF5EEE2);
        title.setTextSize(22);
        title.setGravity(Gravity.CENTER);
        panel.addView(title, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        errorDetail = new TextView(this);
        errorDetail.setText("请检查手机网络，或确认 HTTPS 隧道仍在运行。");
        errorDetail.setTextColor(0xFF9C98A3);
        errorDetail.setTextSize(13);
        errorDetail.setGravity(Gravity.CENTER);
        errorDetail.setPadding(0, dp(12), 0, dp(22));
        panel.addView(errorDetail, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Button retry = new Button(this);
        retry.setText("重新加载");
        retry.setAllCaps(false);
        retry.setTextColor(0xFF16100A);
        retry.setTextSize(15);
        retry.setBackgroundTintList(ColorStateList.valueOf(0xFFE7C98F));
        retry.setOnClickListener(v -> {
            hideError();
            web.loadUrl(START_URL);
        });
        LinearLayout.LayoutParams retryLp = new LinearLayout.LayoutParams(dp(180), dp(48));
        retryLp.gravity = Gravity.CENTER;
        panel.addView(retry, retryLp);

        TextView hint = new TextView(this);
        hint.setText("https://media.hc833a1c8.nyat.app:14791/");
        hint.setTextColor(0xFF6F6978);
        hint.setTextSize(10);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(0, dp(18), 0, 0);
        panel.addView(hint, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        return panel;
    }

    @SuppressLint({"SetJavaScriptEnabled", "ClickableViewAccessibility"})
    private void configureWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setGeolocationEnabled(false);
        s.setDefaultTextEncodingName("utf-8");
        s.setUserAgentString(s.getUserAgentString() + " AuraMemoAndroid/1.0.0");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            s.setOffscreenPreRaster(true);
        }

        web.addJavascriptInterface(new NativePlaybackBridge(), "AuraNative");

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileChooserCallback != null) {
                    fileChooserCallback.onReceiveValue(null);
                    fileChooserCallback = null;
                }
                fileChooserCallback = callback;
                String[] acceptTypes = params != null ? params.getAcceptTypes() : null;
                ArrayList<String> mimeTypes = new ArrayList<>();
                boolean allowAll = false;
                if (acceptTypes != null) {
                    for (String accept : acceptTypes) {
                        if (accept == null) continue;
                        for (String token : accept.split(",")) {
                            token = token.trim();
                            if (token.isEmpty()) continue;
                            String mime = mimeForAcceptToken(token);
                            if ("*/*".equals(mime)) {
                                allowAll = true;
                            } else if (!mimeTypes.contains(mime)) {
                                mimeTypes.add(mime);
                            }
                        }
                    }
                }
                if (mimeTypes.isEmpty()) allowAll = true;

                boolean imageOnly = !allowAll && !mimeTypes.isEmpty();
                if (imageOnly) {
                    for (String mime : mimeTypes) {
                        if (!mime.startsWith("image/")) {
                            imageOnly = false;
                            break;
                        }
                    }
                }
                /* 图片只选头像时用 GET_CONTENT，系统会直接给出相册/图片选择器；
                   其他文件用 OPEN_DOCUMENT，能安全拿到可长期读取的 content URI。 */
                Intent pick = new Intent(imageOnly ? Intent.ACTION_GET_CONTENT
                        : Intent.ACTION_OPEN_DOCUMENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                pick.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                if (allowAll) {
                    pick.setType("*/*");
                    if (!mimeTypes.isEmpty()) {
                        pick.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toArray(new String[0]));
                    }
                } else {
                    pick.setType(mimeTypes.get(0));
                    pick.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toArray(new String[0]));
                }
                if (params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                String title = "选择文件";
                if (!allowAll && !mimeTypes.isEmpty()) {
                    if (imageOnly) title = "选择图片";
                    else if (mimeTypes.get(0).startsWith("audio/")) title = "选择音频";
                }
                try {
                    startActivityForResult(Intent.createChooser(pick, title),
                            FILE_CHOOSER_REQUEST);
                    return true;
                } catch (ActivityNotFoundException e) {
                    fileChooserCallback = null;
                    return false;
                }
            }

            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (showingError) return;
                progress.setVisibility(View.VISIBLE);
                progress.setProgress(newProgress);
                if (newProgress >= 100) progress.setVisibility(View.GONE);
            }
        });

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUri(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUri(Uri.parse(url));
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                progress.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progress.setVisibility(View.GONE);
                hideError();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    showError(error != null ? error.getDescription().toString() : "网络请求失败");
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response != null
                        && (response.getStatusCode() == 501 || response.getStatusCode() >= 500)) {
                    showError("HTTP " + response.getStatusCode() + "：请使用 HTTPS 地址访问隧道。");
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, android.net.http.SslError error) {
                handler.cancel();
                showError("TLS 证书校验失败，请检查隧道证书。");
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                // 交给 Activity 处理，避免进程崩溃后界面白屏。
                finish();
                return true;
            }

            /**
             * 页面与视觉素材优先读 APK 内置副本；API、音频、数据库媒体仍回落到网络。
             * 路径不存在时返回 null，让 WebView 继续走原 HTTPS 请求，兼容后续新增页面。
             */
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request == null || !"GET".equalsIgnoreCase(request.getMethod())) return null;
                Uri uri = request.getUrl();
                if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())
                        || !APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    return null;
                }
                String path = uri.getPath();
                if (path == null || path.isEmpty()) path = "/";
                // 这些是动态内容，必须走服务端（登录态、QQ Cookie、用户媒体）。
                if (path.startsWith("/api/") || path.startsWith("/database/")
                        || path.startsWith("/QQMusicApi/")) {
                    return null;
                }
                if (path.endsWith("/")) path += "index.html";
                if (!path.startsWith("/")) path = "/" + path;

                try {
                    InputStream stream = getAssets().open(ASSET_ROOT + path);
                    String mime = mimeFor(path);
                    String encoding = isTextMime(mime) ? "UTF-8" : null;
                    WebResourceResponse response = new WebResourceResponse(mime, encoding, stream);
                    Map<String, String> headers = new HashMap<>();
                    /* HTML 用 no-cache 保证改版后能读到新页面；CSS/JS/字体/视频
                       全部带版本号，内置于 APK，允许 WebView 长缓存，避免每次
                       进页面都重新解压资产。 */
                    headers.put("Cache-Control",
                            "text/html".equals(mime) ? "no-cache" : "public, max-age=31536000, immutable");
                    response.setResponseHeaders(headers);
                    return response;
                } catch (IOException missing) {
                    return null;
                }
            }
        });
    }

    private void registerPlaybackReceiver() {
        playbackReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null || web == null) return;
                String command = intent.getStringExtra(AuraPlaybackService.EXTRA_COMMAND);
                if (command == null) return;
                double position = intent.getDoubleExtra(AuraPlaybackService.EXTRA_POSITION, -1);
                String js = "(function(){try{var p=window.AURA&&window.AURA.player;"
                        + "if(p&&p.nativeCommand)p.nativeCommand(" + JSONObject.quote(command) + ","
                        + position + ");"
                        + "}catch(e){}})();";
                try {
                    web.evaluateJavascript(js, null);
                } catch (Exception ignored) {
                }
            }
        };
        IntentFilter filter = new IntentFilter(AuraPlaybackService.ACTION_CONTROL);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(playbackReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(playbackReceiver, filter);
        }
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1001);
        }
    }

    /** 浅色模式的系统状态栏/导航栏用暖象牙，深色保持近黑；同时切换图标明暗。 */
    private void applySystemBars(boolean light) {
        applySystemBars(light, light ? 0xFFF9F6EE : BG);
    }

    /** 页面级系统栏颜色：状态栏保持透明让 WebView 背景透上来，导航栏贴合页面画布。 */
    private void applySystemBars(boolean light, int color) {
        Window window = getWindow();
        if (window == null) return;
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(color);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setStatusBarContrastEnforced(false);
        }
        View decor = window.getDecorView();
        if (decor == null) return;
        int flags = decor.getSystemUiVisibility();
        if (light) {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
        } else {
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
        }
        decor.setSystemUiVisibility(flags);
    }

    /**
     * WebView JS -> 原生播放保活。
     * 不传音频本身，只同步题录与播放状态，让系统知道这个进程正在输出音乐。
     */
    private class NativePlaybackBridge {
        /** 让原生系统栏跟随 WebView 的深浅色，避免浅色页顶部残留一条黑边。 */
        @JavascriptInterface
        public void setSystemBars(String mode) {
            final boolean light = "light".equalsIgnoreCase(mode);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    applySystemBars(light);
                }
            });
        }

        /** 页面级颜色：播放页/普通页各自贴合自己的顶部画布。 */
        @JavascriptInterface
        public void setSystemBarsForPage(final String mode, final String colorText) {
            final boolean light = "light".equalsIgnoreCase(mode);
            final int fallback = light ? 0xFFF9F6EE : BG;
            int parsed;
            try { parsed = Color.parseColor(colorText); }
            catch (Exception e) { parsed = fallback; }
            final int color = parsed;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    applySystemBars(light, color);
                }
            });
        }

        /**
         * WebView 进入 edge-to-edge 后，网页里的 env(safe-area-inset-top) 在部分机型
         * 会返回 0；这里直接返回原生状态栏高度（CSS px），由 theme-init.js 写入 --safe-top。
         */
        @JavascriptInterface
        public String getSafeTop() {
            int px = chromeTopInsetPx;
            if (px <= 0) {
                try {
                    int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
                    if (id > 0) px = getResources().getDimensionPixelSize(id);
                } catch (Exception ignored) {}
            }
            if (px <= 0) px = dp(24);
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;
            return String.valueOf(px / density);
        }

        @JavascriptInterface
        public void syncPlayback(String title, String artist, boolean playing,
                                 String cover, double durationSec, double positionSec) {
            AuraPlaybackService.sync(MainActivity.this, title, artist, playing,
                    cover, durationSec, positionSec);
        }

        @JavascriptInterface
        public void stopPlayback() {
            AuraPlaybackService.stop(MainActivity.this);
        }

        /** 让网页端按真实机型做性能分档，而不是只靠硬件参数猜测。 */
        @JavascriptInterface
        public String deviceProfile() {
            try {
                ActivityManager am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
                JSONObject o = new JSONObject();
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                if (am != null) am.getMemoryInfo(mi);
                o.put("lowRam", am != null && am.isLowRamDevice());
                o.put("memoryClass", am != null ? am.getMemoryClass() : 0);
                o.put("totalMem", mi.totalMem);
                o.put("cores", Runtime.getRuntime().availableProcessors());
                o.put("maxMemory", Runtime.getRuntime().maxMemory());
                o.put("dpr", getResources().getDisplayMetrics().density);
                o.put("refreshRate", getWindow() != null && getWindow().getDecorView() != null
                        ? getWindow().getDecorView().getDisplay() != null
                        ? getWindow().getDecorView().getDisplay().getRefreshRate() : 60f : 60f);
                o.put("manufacturer", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
                o.put("model", Build.MODEL == null ? "" : Build.MODEL);
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        /** 稳定的设备级收藏同步键：应用重装/覆盖安装后仍然存在，
            用来把 SQLite 里的个人歌单找回，不依赖一次性 localStorage。 */
        @JavascriptInterface
        public String deviceId() {
            try {
                String id = Settings.Secure.getString(getContentResolver(), Settings.Secure.ANDROID_ID);
                return id == null ? "" : id;
            } catch (Exception e) {
                return "";
            }
        }
    }

    private String mimeFor(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private boolean isTextMime(String mime) {
        return mime.startsWith("text/")
                || mime.contains("javascript")
                || mime.contains("json")
                || mime.contains("svg");
    }

    private boolean handleUri(Uri uri) {
        if (uri == null) return true;
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if ("https".equalsIgnoreCase(scheme) && APP_HOST.equalsIgnoreCase(host)) {
            return false;
        }
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (ActivityNotFoundException ignored) {
                showError("没有可以打开这个链接的应用。");
            }
            return true;
        }
        return true;
    }

    private void showError(String reason) {
        showingError = true;
        progress.setVisibility(View.GONE);
        errorDetail.setText(reason + "\n\n请检查手机网络，或确认 HTTPS 隧道仍在运行。");
        errorPanel.setVisibility(View.VISIBLE);
    }

    private void hideError() {
        showingError = false;
        errorPanel.setVisibility(View.GONE);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (fileChooserCallback != null) {
                Uri[] result = null;
                if (resultCode == RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        int count = data.getClipData().getItemCount();
                        result = new Uri[count];
                        for (int i = 0; i < count; i++) {
                            result[i] = data.getClipData().getItemAt(i).getUri();
                        }
                    } else if (data.getData() != null) {
                        result = new Uri[]{data.getData()};
                    }
                }
                if (result != null) {
                    for (Uri uri : result) {
                        try {
                            getContentResolver().takePersistableUriPermission(
                                    uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        } catch (SecurityException | IllegalArgumentException ignored) {
                            /* GET_CONTENT 只给临时授权，WebView 读完后不需要持久化。 */
                        }
                    }
                }
                fileChooserCallback.onReceiveValue(result);
                fileChooserCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onPause() {
        persistPlaybackState();
        super.onPause();
    }

    @Override
    protected void onStop() {
        persistPlaybackState();
        super.onStop();
    }

    /**
     * App 退到后台时补一次“最后进度”落盘。WebView 的 pagehide 在部分 ROM
     * 被切后台时不一定及时触发，所以由 Activity 主动调一次，保证冷启动能回到
     * 上一次的曲目、进度和播放/暂停状态。
     */
    private void persistPlaybackState() {
        if (web == null) return;
        try {
            web.evaluateJavascript(
                    "(function(){try{var p=window.AURA&&window.AURA.player;"
                            + "if(p&&p.beforePageLeave)p.beforePageLeave();}catch(e){}})();", null);
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (playbackReceiver != null) {
            try { unregisterReceiver(playbackReceiver); } catch (Exception ignored) { }
            playbackReceiver = null;
        }
        if (web != null) {
            web.stopLoading();
            web.setWebChromeClient(null);
            web.setWebViewClient(null);
            web.destroy();
            web = null;
        }
        if (fileChooserCallback != null) {
            fileChooserCallback.onReceiveValue(null);
            fileChooserCallback = null;
        }
        super.onDestroy();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    /**
     * WebView 的 accept 可能是 MIME（image/*、application/json），也可能是
     * 扩展名（.jpg、.mp3）。统一转成系统文件选择器能识别的 MIME。
     */
    private static String mimeForAcceptToken(String token) {
        String lower = token.toLowerCase(Locale.US);
        if ("*/*".equals(lower) || "*".equals(lower)) return "*/*";
        if (lower.startsWith(".")) {
            switch (lower) {
                case ".jpg":
                case ".jpeg":
                case ".png":
                case ".webp":
                case ".gif":
                case ".bmp":
                case ".heic":
                case ".heif":
                case ".avif":
                    return "image/*";
                case ".mp3":
                case ".wav":
                case ".m4a":
                case ".aac":
                case ".ogg":
                case ".flac":
                case ".opus":
                    return "audio/*";
                case ".mp4":
                case ".mov":
                case ".webm":
                case ".mkv":
                    return "video/*";
                case ".json":
                    return "application/json";
                case ".txt":
                case ".md":
                case ".csv":
                    return "text/plain";
                case ".pdf":
                    return "application/pdf";
                default:
                    return "*/*";
            }
        }
        return lower.contains("/") ? lower : "*/*";
    }
}


