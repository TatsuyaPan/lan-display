package io.github.tatsuyapan.landisplay;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.common.BitMatrix;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import android.window.OnBackInvokedDispatcher;
import java.io.*;
import java.net.*;
import java.util.Collections;
import java.util.concurrent.*;
import org.json.JSONTokener;
import static io.github.tatsuyapan.landisplay.Actions.Style.*;

public class ControllerActivity extends Activity {
    private WebView web;
    private LocalPages local;
    private boolean online;
    private FrameLayout root;
    private HorizontalScrollView toolbar;
    private URI target;
    private boolean failed;
    private final Actions buttons = new Actions(this);
    private Button exit, allow;

    private void updateToolbarLabels() {
        String title = server == null ? "创建被控房间" : "房间信息";
        String shortTitle = server == null ? "创建" : "房间";
        int space = toolbar.getWidth() - buttons.dp(3 * 48 + 16 + 24 + 28);
        if (allow.getPaint().measureText(title) > space) {
            title = allow.getPaint().measureText(shortTitle) > space ? "" : shortTitle;
        }
        allow.setText(title);
        allow.setContentDescription(server == null ? "创建被控房间" : "房间信息");
        allow.setTooltipText(allow.getContentDescription());
        android.graphics.drawable.Drawable icon = getDrawable(server == null ?
                R.drawable.ic_room : R.drawable.ic_info).mutate();
        icon.setTint(Color.WHITE);
        allow.setCompoundDrawablesRelativeWithIntrinsicBounds(icon, null, null, null);
        allow.setCompoundDrawablePadding(title.isEmpty() ? 0 : buttons.dp(6));
    }

    private View custom;
    private WebChromeClient.CustomViewCallback callback;
    private boolean fullscreen;
    private RemoteServer server;
    private Cast cast;
    private MotionEvent cornerDown;
    private void clearCorner() {
        root.removeCallbacks(revealExit);
        if (cornerDown != null) { cornerDown.recycle(); cornerDown = null; }
    }
    private final Runnable hideExit = () -> exit.setVisibility(View.GONE);
    private final Runnable revealExit = () -> {
        if (!fullscreen) return;
        clearCorner();
        exit.setVisibility(View.VISIBLE);
        exit.bringToFront();
        exit.removeCallbacks(hideExit);
        exit.postDelayed(hideExit, 3200);
    };

    // Delay only the corner press. Replay a tap or drag on the page, but
    // consume a long hold before WebView can open its selection menu.
    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (fullscreen && exit.getVisibility() != View.VISIBLE) {
            float density = getResources().getDisplayMetrics().density;
            int action = event.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN && event.getX() >= root.getWidth() - 90 * density &&
                    event.getY() < 90 * density) {
                clearCorner();
                cornerDown = MotionEvent.obtain(event);
                root.postDelayed(revealExit, 700);
                return true;
            }
            if (cornerDown != null) {
                if (action == MotionEvent.ACTION_MOVE && Math.hypot(event.getX() - cornerDown.getX(),
                        event.getY() - cornerDown.getY()) < 12 * density) return true;
                if (action != MotionEvent.ACTION_CANCEL) super.dispatchTouchEvent(cornerDown);
                clearCorner();
            }
        }
        return super.dispatchTouchEvent(event);
    }
    private NsdManager.RegistrationListener registration;
    private int generation;
    private String script;
    private AlertDialog dialog;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        String id = getIntent().getStringExtra("show");
        if (id != null) {
            try { local = new LocalPages(new File(getNoBackupFilesDir(), "shows/" + id)); }
            catch (IOException e) { toast("无法打开本机内容，请重新选择文件"); finish(); return; }
        }
        target = Address.parse(local == null ? getIntent().getStringExtra("url")
            : local.url(local.show.pages.get(0)));
        if (target == null) { toast("网页地址无效"); finish(); return; }
        online = local == null && getIntent().getBooleanExtra("online", false);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        root = new FrameLayout(this);
        root.setOnApplyWindowInsetsListener((v, i) -> {
            if (fullscreen) v.setPadding(0, 0, 0, 0);
            else v.setPadding(i.getSystemWindowInsetLeft(), i.getSystemWindowInsetTop(),
                    i.getSystemWindowInsetRight(), i.getSystemWindowInsetBottom());
            return i;
        });
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        toolbar = new HorizontalScrollView(this);
        LinearLayout bar = new LinearLayout(this);
        toolbar.setFillViewport(true);
        toolbar.setBackgroundColor(Color.WHITE);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        int inset = buttons.dp(8);
        bar.setPadding(inset, buttons.dp(4), inset, buttons.dp(4));
        toolbar.addView(bar);
        bar.addView(buttons.make("返回", R.drawable.ic_back, TOOL, this::finish));
        bar.addView(new Space(this), new LinearLayout.LayoutParams(0, 0, 1));
        Button expand = buttons.make("全屏", R.drawable.ic_expand, TOOL, () -> setFullscreen(true));
        bar.addView(expand);
        if (local != null) {
            if (local.show.pages.size() > 1) bar.addView(buttons.make("选择页面", R.drawable.ic_pages, TOOL, () -> new AlertDialog.Builder(this).setTitle("选择页面")
                .setItems(local.show.pages.toArray(new String[0]), (d, index) ->
                    web.loadUrl(local.url(local.show.pages.get(index)))).show()));
        } else if (online) {
            bar.addView(buttons.make("刷新", R.drawable.ic_refresh, TOOL, () -> { if (failed) loadTarget(); else web.reload(); }));
        } else {
            Button browser = buttons.make("浏览器打开", R.drawable.ic_external, TOOL, () -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(target.toString())));
                } catch (ActivityNotFoundException error) {
                    toast("未找到浏览器");
                }
            });
            bar.addView(browser);
        }
        allow = buttons.make("创建被控房间", R.drawable.ic_room, ROOM, this::toggleControl);
        allow.setSingleLine();
        if (online || local != null || !"/remote".equals(target.getPath())) bar.addView(allow);
        toolbar.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
            if (r - l != oldR - oldL) updateToolbarLabels();
        });
        body.addView(toolbar, new LinearLayout.LayoutParams(-1, -2));
        web = new WebView(this);
        if (!online && local == null && (target.getPath().isEmpty() || "/".equals(target.getPath()) ||
                "/remote".equals(target.getPath()) || "/view".equals(target.getPath()))) {
            web.setBackgroundColor(Color.BLACK);
        }
        body.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        ScrollView errorPanel = new ScrollView(this);
        errorPanel.setFillViewport(true);
        LinearLayout errorBody = new LinearLayout(this);
        errorBody.setGravity(Gravity.CENTER);
        errorBody.setOrientation(LinearLayout.VERTICAL);
        errorBody.addView(info(online ? "网页加载失败，请检查网址和网络。" : "连接失败，请检查房间地址和网络。", 17));
        Button retry = buttons.make("重试", R.drawable.ic_refresh, UTILITY, this::loadTarget);
        errorBody.addView(retry, -2, -2);
        errorPanel.addView(errorBody);
        errorPanel.setVisibility(View.GONE);
        body.addView(errorPanel, new LinearLayout.LayoutParams(-1, 0, 1));
        root.addView(body);
        exit = buttons.make("退出全屏", R.drawable.ic_shrink, FLOATING, () -> setFullscreen(false));
        exit.setVisibility(View.GONE);
        FrameLayout.LayoutParams floating = new FrameLayout.LayoutParams(-2, -2, Gravity.END | Gravity.TOP);
        floating.setMargins(inset, inset, inset, inset);
        root.addView(exit, floating);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        WebSettings settings = web.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onShowCustomView(View view, CustomViewCallback hidden) {
                if (custom != null) { hidden.onCustomViewHidden(); return; }
                custom = view;
                callback = hidden;
                root.addView(view, new FrameLayout.LayoutParams(-1, -1));
                exit.bringToFront();
                setFullscreen(true);
            }
            @Override public void onHideCustomView() {
                if (custom != null) root.removeView(custom);
                custom = null;
                callback = null;
                setFullscreen(false);
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
                if (!failed) return;
                failed = false;
                errorPanel.setVisibility(View.GONE);
                web.setVisibility(View.VISIBLE);
                expand.setVisibility(View.VISIBLE);
                allow.setVisibility(View.VISIBLE);
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (!online && local == null && !failed && server == null)
                    allow.setVisibility("/remote".equals(Uri.parse(url).getPath()) ? View.GONE : View.VISIBLE);
                if (fullscreen) updateFullscreenStyle();
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return local == null ? null : local.serve(request);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !Address.allowsNavigation(target, request.getUrl().toString(), online);
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame() || local != null || isFinishing() || isDestroyed()) return;
                failed = true;
                if (fullscreen) setFullscreen(false);
                web.setVisibility(View.GONE);
                errorPanel.setVisibility(View.VISIBLE);
                expand.setVisibility(View.GONE);
                if (server == null) allow.setVisibility(View.GONE);
            }
        });
        updateWakeLock();
        loadTarget();
        if (state == null && (online || local != null) && getIntent().getBooleanExtra("allow", false)) toggleControl();
    }

    private void loadTarget() {
        if (!online && local == null && (target.getPath().isEmpty() || "/".equals(target.getPath()))) {
            web.loadUrl(target.toASCIIString(), Collections.singletonMap("X-Display-Client", "app"));
        } else web.loadUrl(target.toASCIIString());
    }

    // Insert before the page's CSS so its own body margins still take priority.
    // Older hosts also need the focus-ring fix on the remote input surface.
    private void updateFullscreenStyle() {
        String rule = online || local != null ? "body{margin:0}"
                : "#stage.video-stage{outline:none;-webkit-tap-highlight-color:transparent}";
        // Native fullscreen already fills the display. Avoid opening a second fullscreen layer.
        if (!online && local == null && custom == null)
            rule += "#manager-menu #fullscreen{display:none}#manager-menu #view-mode{grid-column:1/-1}";
        web.evaluateJavascript("(function(full){" +
                "const head=document.head;if(!head)return;" +
                "const prev=head.querySelector('style[data-unidt-fullscreen]');" +
                "if(!full){if(prev)prev.remove();return;}" +
                "if(prev)return;" +
                "const css=document.createElement('style');" +
                "css.setAttribute('data-unidt-fullscreen','');" +
                "css.textContent=" + org.json.JSONObject.quote(rule) + ";" +
                "head.insertBefore(css,head.firstChild);" +
                "})(" + fullscreen + ")", null);
    }

    @SuppressWarnings("deprecation")
    private void setFullscreen(boolean value) {
        fullscreen = value;
        updateWakeLock();
        if (!value && callback != null) {
            WebChromeClient.CustomViewCallback current = callback;
            callback = null;
            current.onCustomViewHidden();
        }
        toolbar.setVisibility(value ? View.GONE : View.VISIBLE);
        root.setBackgroundColor(value ? Color.BLACK : Color.TRANSPARENT);
        if (value) root.setPadding(0, 0, 0, 0);
        web.setVerticalScrollBarEnabled(!value);
        web.setHorizontalScrollBarEnabled(!value);
        web.setOverScrollMode(value ? View.OVER_SCROLL_NEVER : View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        updateFullscreenStyle();
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams params = getWindow().getAttributes();
            params.layoutInDisplayCutoutMode = !value
                    ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT
                    : Build.VERSION.SDK_INT >= 30 ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                    : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(params);
        }
        clearCorner();
        exit.removeCallbacks(hideExit);
        exit.setVisibility(View.GONE);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                if (value) c.hide(WindowInsets.Type.systemBars());
                else c.show(WindowInsets.Type.systemBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(value ?
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN |
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION : View.SYSTEM_UI_FLAG_VISIBLE);
        }
        root.requestApplyInsets();
    }

    private void back() {
        if (fullscreen) setFullscreen(false);
        else if (online && web.canGoBack()) web.goBack();
        else finish();
    }

    // Android 13+ uses the OnBackInvokedDispatcher registered in onCreate.
    @android.annotation.SuppressLint("GestureBackNavigation")
    @Override public void onBackPressed() { back(); }

    private void toast(String text) { Toast.makeText(this, text, Toast.LENGTH_SHORT).show(); }

    private byte[] asset(String name) throws IOException {
        try (InputStream in = getAssets().open(name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private void updateWakeLock() {
        if (root != null) root.setKeepScreenOn(online || local != null || server != null || fullscreen);
    }

    private void toggleControl() {
        if (server != null) {
            showRoom();
            return;
        }
        try {
            int session = ++generation;
            script = new String(asset("action.js"), java.nio.charset.StandardCharsets.UTF_8);
            java.util.Map<String,byte[]> assets = new java.util.HashMap<>();
            for (String name : new String[]{"shell.js","shell.css","quality.js","recovery.js"})
                assets.put("/app/" + name,asset(name));
            boolean required = getSharedPreferences("rooms", MODE_PRIVATE).getBoolean("requireCode", false);
            server = new RemoteServer(asset("control.html"), asset("player.svg"), online || local != null, assets, newAccess(required));
            updateToolbarLabels();
            advertise(session);
            updateWakeLock();
            showRoom();
        } catch (Exception ex) {
            stopControl();
            toast("无法启动房间服务，请检查网络");
        }
    }

    private RemoteServer.Access newAccess(boolean required) throws IOException {
        if (cast != null) cast.close();
        cast = new Cast(getWindow(), web, new String(asset("touch.js"), java.nio.charset.StandardCharsets.UTF_8));
        Cast active = cast;
        return new RemoteServer.Access(required, action -> {
            CompletableFuture<String> result = new CompletableFuture<>();
            runOnUiThread(() -> {
                if (cast != active || server == null) result.cancel(false);
                else perform(action, result);
            });
            return result.get(4, TimeUnit.SECONDS);
        }, active::offer);
    }

    private TextView info(String text, int size) {
        TextView label = new TextView(this);
        label.setText(text);
        label.setTextSize(size);
        label.setGravity(Gravity.CENTER);
        label.setTextColor(0xff183353);
        int pad = Math.round(8 * getResources().getDisplayMetrics().density);
        label.setPadding(pad, pad, pad, pad);
        return label;
    }

    private void showRoom() {
        ScrollView scroll = new ScrollView(this);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER_HORIZONTAL);
        content.setPadding(buttons.dp(18), 0, buttons.dp(18), buttons.dp(18));
        scroll.addView(content);
        content.addView(info("在另一台设备搜索 Android-" + server.port(), 15));
        RemoteServer.Access access = server.access;
        Switch requireCode = buttons.toggle("需要控制码");
        requireCode.setChecked(access.required);
        content.addView(requireCode);
        requireCode.setOnCheckedChangeListener((button, checked) -> {
            if (server == null || server.access != access) return;
            try {
                server.access = newAccess(checked);
                getSharedPreferences("rooms", MODE_PRIVATE).edit().putBoolean("requireCode", checked).apply();
                dialog.dismiss();
                showRoom();
            } catch (Exception error) {
                stopControl();
                toast("无法切换房间设置，已关闭房间");
            }
        });
        if (access.required) {
            TextView pin = info("控制码  " + access.code, 25);
            pin.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
            content.addView(pin);
        } else content.addView(info("同一局域网内的设备可直接观看和操作。", 15));
        java.util.List<String> urls = new java.util.ArrayList<>();
        try {
            for (NetworkInterface net : Collections.list(NetworkInterface.getNetworkInterfaces()))
                for (InetAddress address : Collections.list(net.getInetAddresses()))
                    if (address instanceof Inet4Address && address.isSiteLocalAddress()) {
                        String url = "http://" + address.getHostAddress() + ":" + server.port() + "/remote";
                        if (net.getName().startsWith("wlan")) urls.add(0,url); else urls.add(url);
                    }
        } catch (SocketException ignored) {}
        if (urls.isEmpty()) content.addView(info("请连接局域网后重新打开房间信息。", 15));
        else {
            ImageView image = new ImageView(this);
            image.setContentDescription("房间地址二维码");
            int size = Math.round(184 * getResources().getDisplayMetrics().density);
            content.addView(image, size, size);
            Switch includeCode = buttons.toggle("二维码包含控制码");
            includeCode.setChecked(getPreferences(MODE_PRIVATE).getBoolean("includeRoomCode", true));
            if (access.required) content.addView(includeCode);
            TextView hint = info("", 14);
            content.addView(hint);
            Spinner picker = new Spinner(this);
            ArrayAdapter<String> choices = new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, urls);
            picker.setAdapter(choices);
            if (urls.size() > 1) content.addView(picker);
            else content.addView(info(urls.get(0), 13));
            Runnable refresh = () -> {
                try {
                    String address = (String)picker.getSelectedItem();
                    if (server == null || address == null) return;
                    boolean autoJoin = access.required && includeCode.isChecked();
                    hint.setText(!access.required ? "扫码直接加入" : autoJoin ? "扫码即可控制本机，请仅向可信人员展示" : "扫码后需手动输入控制码");
                    BitMatrix matrix = new QRCodeWriter().encode(autoJoin ? address + "#code=" + access.code : address,
                            BarcodeFormat.QR_CODE, size, size);
                    int[] pixels = new int[size * size];
                    for (int y = 0; y < size; y++)
                        for (int x = 0; x < size; x++)
                            pixels[y * size + x] = matrix.get(x, y) ? Color.BLACK : Color.WHITE;
                    image.setImageBitmap(Bitmap.createBitmap(pixels, size, size, Bitmap.Config.ARGB_8888));
                    image.setVisibility(View.VISIBLE);
                } catch (com.google.zxing.WriterException failure) { image.setVisibility(View.GONE); }
            };
            refresh.run();
            includeCode.setOnCheckedChangeListener((button, checked) -> {
                getPreferences(MODE_PRIVATE).edit().putBoolean("includeRoomCode", checked).apply();
                refresh.run();
            });
            picker.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
                public void onNothingSelected(AdapterView<?> parent) {}
                public void onItemSelected(AdapterView<?> parent, View view, int position, long id) { refresh.run(); }
            });
            content.addView(buttons.make("复制房间地址", R.drawable.ic_pages, UTILITY, () -> {
                getSystemService(ClipboardManager.class).setPrimaryClip(
                        ClipData.newPlainText("房间地址", (String)picker.getSelectedItem()));
                if (Build.VERSION.SDK_INT < 33) toast("已复制房间地址");
            }));
        }
        content.addView(buttons.make("关闭房间", R.drawable.ic_power, DANGER, this::stopControl));
        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(buttons.dp(12), buttons.dp(12), buttons.dp(14), buttons.dp(4));
        TextView heading = info("房间信息", 20);
        heading.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        heading.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        header.addView(heading, new LinearLayout.LayoutParams(0, -2, 1));
        header.addView(buttons.make("知道了", R.drawable.ic_check, ROOM, () -> dialog.dismiss()));
        dialog = new AlertDialog.Builder(this).setCustomTitle(header).setView(scroll).create();
        buttons.showDialog(dialog);
    }

    private void advertise(int session) {
        NsdServiceInfo info = new NsdServiceInfo();
        info.setServiceName("Android-" + server.port());
        info.setServiceType("_unidt-display._tcp");
        info.setPort(server.port());
        info.setAttribute("v","1");
        info.setAttribute("room","1");
        registration = new NsdManager.RegistrationListener() {
            public void onRegistrationFailed(NsdServiceInfo i, int error) {
                runOnUiThread(() -> { if (generation == session) toast("自动发现不可用，请手动连接"); });
            }
            public void onServiceRegistered(NsdServiceInfo i) {}
            public void onServiceUnregistered(NsdServiceInfo i) {}
            public void onUnregistrationFailed(NsdServiceInfo i, int error) {}
        };
        try {
            getSystemService(NsdManager.class).registerService(info, NsdManager.PROTOCOL_DNS_SD, registration);
        } catch (RuntimeException denied) {
            registration = null;
            toast("自动发现不可用，请手动连接");
        }
    }

    private void perform(String action, CompletableFuture<String> result) {
        if (failed) {
            result.complete("网页加载失败，请在播放设备上重试");
        } else if (action.equals("fullscreen") || action.equals("exit")) {
            setFullscreen(action.equals("fullscreen"));
            result.complete(fullscreen ? "已进入全屏" : "已退出全屏");
        } else if (action.equals("previous") && web.canGoBack()) {
            web.goBack();
            result.complete("已返回上一页");
        } else if (action.equals("next") && web.canGoForward()) {
            web.goForward();
            result.complete("已进入下一页");
        } else {
            web.evaluateJavascript("(" + script + ")('" + action + "')", value -> {
                try { result.complete(String.valueOf(new JSONTokener(value).nextValue())); }
                catch (Exception ignored) { result.complete("已请求切换"); }
            });
        }
    }

    private void stopControl() {
        generation++;
        if (dialog != null) { dialog.dismiss(); dialog = null; }
        if (server != null) { server.close(); server = null; }
        if (cast != null) { cast.close(); cast = null; }
        if (registration != null) {
            try { getSystemService(NsdManager.class).unregisterService(registration); }
            catch (RuntimeException ignored) {}
            registration = null;
        }
        if (allow != null) {
            updateToolbarLabels();
            if (failed) allow.setVisibility(View.GONE);
        }
        updateWakeLock();
    }

    @Override protected void onStop() { stopControl(); super.onStop(); }

    @Override protected void onDestroy() {
        if (web != null) {
            ((LinearLayout)web.getParent()).removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }
}
