package io.github.tatsuyapan.landisplay;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.net.Uri;
import android.database.Cursor;
import android.provider.OpenableColumns;
import java.io.*;
import java.util.concurrent.*;
import android.content.Intent;
import android.graphics.Outline;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.view.ViewOutlineProvider;
import android.net.nsd.NsdManager;
import android.os.Bundle;
import android.text.InputType;
import android.view.KeyEvent;
import android.view.View;
import android.widget.*;
import java.net.URI;
import java.util.Map;
import static io.github.tatsuyapan.landisplay.Actions.Style.*;

public class MainActivity extends Activity {
    private static final int SCAN_ROOM = 3;
    private final Actions buttons = new Actions(this);
    private Switch requireCode;
    private Discovery discovery;
    private TextView status;
    private LinearLayout list, results, manual;
    private boolean resumed, searching, waited, joining;
    private final Runnable noResults = () -> {
        waited = true;
        if (list.getChildCount() == 0 && status.getText().toString().startsWith("正在搜索"))
            status.setText("还没找到房间。请确认在同一网络，并在播放设备上创建房间。");
    };
    private EditText address;

    private TextView current;
    private Button reopen, select, enable, clear, checkRelease;
    private boolean busy;
    private static final ExecutorService imports = Executors.newSingleThreadExecutor();

    private File directory() { return new File(getNoBackupFilesDir(), "shows"); }

    private String selected() {
        String id = getPreferences(MODE_PRIVATE).getString("show", "");
        return !id.isEmpty() && new File(directory(), id).isDirectory() ? id : "";
    }

    private void refreshShow() {
        boolean available = !selected().isEmpty();
        current.setText(busy ? "正在导入，请稍候…" : available
            ? "当前文件 · " + getPreferences(MODE_PRIVATE).getString("name", "")
            : "只在本机打开，稍后也能创建房间。");
        for (Button button : new Button[]{select, enable, reopen, clear}) {
            button.setEnabled(!busy);
            button.setAlpha(busy ? 0.45f : 1f);
        }
        reopen.setVisibility(available ? View.VISIBLE : View.GONE);
        clear.setVisibility(available ? View.VISIBLE : View.GONE);
    }

    private void chooseSource() {
        if (!selected().isEmpty()) { openShow(true); return; }
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(20), dp(8), dp(20), dp(4));
        ScrollView scroll = new ScrollView(this);
        scroll.addView(panel);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("选择被控内容")
            .setView(scroll).setNegativeButton("取消", null).create();
        panel.addView(buttons.make("打开 ZIP 或 HTML", R.drawable.ic_folder, SOURCE, () -> {
            dialog.dismiss();
            pick(true);
        }));
        panel.addView(buttons.make("打开在线网页", R.drawable.ic_globe, SOURCE, () -> {
            dialog.dismiss();
            openWebsite();
        }));
        buttons.showDialog(dialog);
    }

    private void openWebsite() {
        EditText url = new EditText(this);
        url.setSingleLine();
        url.setHint("https://example.com");
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        url.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(20), dp(8), dp(20), 0);
        panel.addView(url);
        TextView hint = label(requireCode.isChecked() ? "加入房间需要控制码。"
            : "开房后，同一局域网的设备可直接观看和操作网页。", 14);
        hint.setPadding(0, dp(10), 0, dp(16));
        panel.addView(hint);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(panel);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("打开在线网页")
            .setView(scroll).setNegativeButton("取消", null).create();
        panel.addView(buttons.make("打开并创建房间", R.drawable.ic_room, PRIMARY,
                () -> launchWebsite(dialog, url, true)));
        panel.addView(buttons.make("仅本机打开", R.drawable.ic_globe, SOURCE,
                () -> launchWebsite(dialog, url, false)));
        buttons.showDialog(dialog);
        url.requestFocus();
        dialog.getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE
                | android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
    }

    private void launchWebsite(AlertDialog dialog, EditText url, boolean allow) {
        URI target = Address.parse(url.getText().toString());
        if (target == null) {
            url.setError("请输入有效的 HTTP 或 HTTPS 网页地址");
            return;
        }
        dialog.dismiss();
        startActivity(new Intent(this, ControllerActivity.class)
            .putExtra("url", target.toASCIIString()).putExtra("online", true).putExtra("allow", allow));
    }

    private void openShow(boolean allow) {
        String id = selected();
        if (id.isEmpty()) { pick(allow); return; }
        startActivity(new Intent(this, ControllerActivity.class)
                .putExtra("show", id).putExtra("allow", allow));
    }

    private void pick(boolean allow) {
        Intent request = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                "text/html", "application/zip", "application/x-zip-compressed", "application/octet-stream"
            });
        try { startActivityForResult(request, allow ? 2 : 1); }
        catch (ActivityNotFoundException error) { current.setText("未找到系统文件选择器"); }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == SCAN_ROOM) {
            if (result == RESULT_OK && data != null) {
                URI room = Address.invitation(data.getStringExtra("room"));
                if (room != null) connect(room.toString());
            }
            return;
        }
        if (result != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        busy = true;
        refreshShow();
        imports.execute(() -> {
            try {
                String name;
                try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                    if (cursor == null || !cursor.moveToFirst()) throw new IOException("文件不可用");
                    name = cursor.getString(0);
                }
                LocalShow show;
                try (InputStream in = getContentResolver().openInputStream(uri)) {
                    show = LocalShow.read(directory(), name, in);
                }
                String previous = selected();
                getPreferences(MODE_PRIVATE).edit().putString("show", show.root.getName()).putString("name", name).apply();
                if (!previous.isEmpty()) LocalShow.remove(new File(directory(), previous));
                runOnUiThread(() -> {
                    busy = false;
                    if (isDestroyed() || isFinishing()) return;
                    refreshShow();
                    if (resumed) openShow(request == 2);
                });
            } catch (IOException | RuntimeException error) {
                runOnUiThread(() -> {
                    busy = false;
                    if (isDestroyed() || isFinishing()) return;
                    refreshShow();
                    new AlertDialog.Builder(this).setTitle("无法打开文件")
                        .setMessage(error instanceof IOException ? error.getMessage() : "请检查文件权限和压缩包格式")
                        .setPositiveButton("知道了", null).show();
                });
            }
        });
    }

    private void clearShow() {
        new AlertDialog.Builder(this).setTitle("移除本机展示？")
            .setMessage("仅移除应用内的副本，原文件不受影响。")
            .setNegativeButton("取消", null).setPositiveButton("移除", (d, i) -> {
                String id = selected();
                getPreferences(MODE_PRIVATE).edit().clear().apply();
                refreshShow();
                if (!id.isEmpty()) imports.execute(() -> LocalShow.remove(new File(directory(), id)));
            }).show();
    }

    static void inset(View root) {
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
    }

    private TextView label(String text, int size) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(size > 16 ? 0xff192e48 : 0xff55677e);
        if (size > 16) view.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        view.setPadding(0, size > 16 ? 0 : dp(7), 0, dp(5));
        return view;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private LinearLayout card(LinearLayout body) {
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(16), dp(16), dp(16), dp(12));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.WHITE);
        bg.setCornerRadius(dp(18));
        panel.setBackground(bg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.bottomMargin = dp(16);
        body.addView(panel, lp);
        return panel;
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        ScrollView root = new ScrollView(this);
        inset(root);
        root.setBackgroundColor(0xfff2f5fa);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        int pad = (int)(20 * getResources().getDisplayMetrics().density);
        body.setPadding(pad, pad, pad, pad);
        root.addView(body);
        LinearLayout brand = new LinearLayout(this);
        brand.setGravity(android.view.Gravity.CENTER_VERTICAL);
        ImageView icon = new ImageView(this);
        icon.setImageResource(R.drawable.player);
        icon.setOutlineProvider(new ViewOutlineProvider() {
            @Override public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), dp(11));
            }
        });
        icon.setClipToOutline(true);
        brand.addView(icon, dp(46), dp(46));
        TextView title = label("展示台远控", 24);
        title.setPadding(dp(12), 0, 0, 0);
        brand.addView(title);
        brand.setPadding(0,0,0,dp(20));
        body.addView(brand);
        enable = buttons.make("创建被控房间", R.drawable.ic_room, PRIMARY, this::chooseSource);
        LinearLayout host = card(body);
        host.addView(enable);
        requireCode = buttons.toggle("需要控制码");
        host.addView(requireCode);
        TextView accessHint = label("同一局域网内的设备可直接观看和操作。", 15);
        accessHint.setPadding(0, 0, 0, dp(4));
        host.addView(accessHint);
        requireCode.setOnCheckedChangeListener((button, checked) -> {
            getSharedPreferences("rooms", MODE_PRIVATE).edit().putBoolean("requireCode", checked).apply();
            accessHint.setText(checked ? "加入房间时需要 8 位控制码。" : "同一局域网内的设备可直接观看和操作。");
        });
        LinearLayout controller = card(body);
        controller.addView(buttons.make("搜索可控房间", R.drawable.ic_search, SECONDARY, () -> { searching = true; search(); }));
        controller.addView(buttons.make("扫码加入房间", R.drawable.ic_scan, SOURCE,
                () -> startActivityForResult(new Intent(this, ScanActivity.class), SCAN_ROOM)));
        status = label("遥控同一网络的播放设备。", 15);
        controller.addView(status);
        results = new LinearLayout(this);
        results.setOrientation(LinearLayout.VERTICAL);
        results.setVisibility(View.GONE);
        controller.addView(results);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        results.addView(list);
        manual = new LinearLayout(this);
        manual.setOrientation(LinearLayout.VERTICAL);
        manual.setVisibility(View.GONE);
        results.addView(buttons.make("手动输入 URL", R.drawable.ic_link, SOURCE, () -> {
            boolean open = manual.getVisibility() != View.VISIBLE;
            manual.setVisibility(open ? View.VISIBLE : View.GONE);
            if (open) {
                address.requestFocus();
                address.post(() -> getSystemService(android.view.inputmethod.InputMethodManager.class)
                    .showSoftInput(address, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT));
            } else hideKeyboard();
        }));
        address = new EditText(this);
        address.setHint("http://192.168.1.10:12316");
        address.setSingleLine();
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setOnEditorActionListener((v, action, event) -> {
            // Hardware keyboards can deliver both down and up for one Enter.
            if (event == null || (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0))
                connect(address.getText().toString());
            return true;
        });
        manual.addView(address);
        manual.addView(buttons.make("连接", R.drawable.ic_forward, UTILITY, () -> connect(address.getText().toString())));
        results.addView(manual);
        results.addView(buttons.make("收起搜索", R.drawable.ic_up, QUIET, this::collapse));
        LinearLayout files = card(body);
        files.addView(label("本机展示", 18));
        current = label("", 15);
        files.addView(current);
        select = buttons.make("打开 ZIP 或 HTML", R.drawable.ic_folder, SOURCE, () -> pick(false));
        files.addView(select);
        files.addView(buttons.make("打开在线网页", R.drawable.ic_globe, SOURCE, this::openWebsite));
        reopen = buttons.make("继续展示", R.drawable.ic_room, UTILITY, () -> openShow(false));
        clear = buttons.make("移除副本", R.drawable.ic_trash, DANGER, this::clearShow);
        files.addView(reopen);
        files.addView(clear);
        refreshShow();
        addVersionCard(body);
        setContentView(root);
    }

    private void addVersionCard(LinearLayout body) {
        LinearLayout panel = card(body);
        panel.addView(label("当前版本 v" + BuildConfig.VERSION_NAME, 16));
        TextView message = label("", 15);
        message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        message.setVisibility(View.GONE);
        Button page = buttons.make("前往发布页", R.drawable.ic_external, SOURCE, () -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(ReleaseCheck.PAGE)));
            } catch (ActivityNotFoundException | SecurityException e) {
                message.setText("无法打开发布页，请检查默认浏览器");
            }
        });
        page.setVisibility(View.GONE);
        checkRelease = buttons.make("检查更新", R.drawable.ic_refresh, UTILITY, () -> {
            checkRelease.setEnabled(false);
            page.setVisibility(View.GONE);
            message.setVisibility(View.VISIBLE);
            message.setText("正在检查…");
            new Thread(() -> {
                String result;
                try {
                    AppVersion latest = ReleaseCheck.latest();
                    result = latest.compareTo(new AppVersion(BuildConfig.VERSION_NAME)) > 0
                            ? "发现新版本 " + latest : "当前已是最新版本";
                } catch (IOException | org.json.JSONException | IllegalArgumentException e) {
                    result = "检查失败，请稍后重试或查看发布页";
                }
                String text = result;
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    checkRelease.setEnabled(true);
                    message.setText(text);
                    page.setVisibility(View.VISIBLE);
                    if (resumed) page.post(() -> page.requestRectangleOnScreen(
                            new android.graphics.Rect(0, 0, page.getWidth(), page.getHeight())));
                });
            }, "check-release").start();
        });
        panel.addView(checkRelease);
        panel.addView(message);
        panel.addView(page);
    }

    @Override protected void onResume() {
        super.onResume();
        joining = false;
    }

    @Override protected void onStart() {
        super.onStart();
        requireCode.setChecked(getSharedPreferences("rooms", MODE_PRIVATE).getBoolean("requireCode", false));
        resumed = true;
        refreshShow();
        if (searching) search();
    }
    @Override protected void onStop() {
        resumed = false;
        stopSearch();
        super.onStop();
    }

    private void stopSearch() {
        status.removeCallbacks(noResults);
        if (discovery != null) discovery.stop();
        discovery = null;
    }

    private void hideKeyboard() {
        address.clearFocus();
        address.setError(null);
        getSystemService(android.view.inputmethod.InputMethodManager.class)
            .hideSoftInputFromWindow(address.getWindowToken(), 0);
    }

    private void collapse() {
        hideKeyboard();
        searching = false;
        stopSearch();
        results.setVisibility(View.GONE);
        manual.setVisibility(View.GONE);
        status.setText("遥控同一网络的播放设备。");
    }

    private void search() {
        stopSearch();
        waited = false;
        results.setVisibility(View.VISIBLE);
        discovery = new Discovery(getSystemService(NsdManager.class), this::render);
        discovery.start();
        status.postDelayed(noResults, 5000);
    }

    private void render(Map<String, String> devices, String error) {
        list.removeAllViews();
        status.setText(!error.isEmpty() ? error : devices.isEmpty() ?
                (waited ? "还没找到房间。请确认在同一网络，并在播放设备上创建房间。" : "正在搜索同一网络…") :
                "找到 " + devices.size() + " 台设备");
        for (boolean rooms : new boolean[]{true, false}) {
            devices.forEach((name, url) -> {
                if (url.endsWith("/remote") != rooms) return;
                Button row = buttons.make(name + (rooms ? "   加入房间" : "   直接观看") + "\n" +
                        URI.create(url).getAuthority(), R.drawable.ic_room, UTILITY, () -> connect(url));
                row.setMinHeight(dp(60));
                list.addView(row);
            });
        }
    }

    private void connect(String value) {
        if (joining) return;
        URI uri = Address.parse(value);
        if (uri == null) {
            address.setError("请输入有效的 HTTP 或 HTTPS 地址");
            return;
        }
        joining = true;
        startActivity(new Intent(this, ControllerActivity.class).putExtra("url", uri.toString()));
    }
}
