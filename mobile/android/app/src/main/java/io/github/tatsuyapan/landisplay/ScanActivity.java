package io.github.tatsuyapan.landisplay;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ImageView;
import android.widget.TextView;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import com.journeyapps.barcodescanner.BarcodeView;
import com.journeyapps.barcodescanner.CameraPreview;
import com.journeyapps.barcodescanner.DefaultDecoderFactory;
import java.io.InputStream;
import java.net.URI;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import static io.github.tatsuyapan.landisplay.Actions.Style.*;

public final class ScanActivity extends Activity {
    private static final int CAMERA = 1, IMAGE = 2;
    private static final String GUIDE = "将播放设备上的房间二维码对准画面中央";
    private final ExecutorService reader = Executors.newSingleThreadExecutor();
    private BarcodeView camera;
    private TextView hint;
    private Button settings, photo;
    private ImageView placeholder;
    private boolean active, reading, scanning, requesting;
    private static final String UNAVAILABLE = "相机不可用，请从图片识别或返回手动输入地址。";

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Actions actions = new Actions(this);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setBackgroundColor(Color.WHITE);
        MainActivity.inset(body);
        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.addView(actions.make("返回", R.drawable.ic_back, TOOL, this::finish));
        TextView title = new TextView(this);
        title.setText("扫码加入房间");
        title.setTextSize(18);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(0xff192e48);
        header.addView(title);
        body.addView(header);
        FrameLayout preview = new FrameLayout(this);
        preview.setBackgroundColor(0xff101b30);
        camera = new BarcodeView(this);
        camera.setDecoderFactory(new DefaultDecoderFactory(Collections.singleton(BarcodeFormat.QR_CODE)));
        camera.setMarginFraction(0.02);
        camera.addStateListener(new CameraPreview.StateListener() {
            public void previewSized() {}
            public void previewStarted() {}
            public void previewStopped() {}
            public void cameraClosed() {}
            public void cameraError(Exception error) {
                if (active && scanning) {
                    placeholder.setVisibility(View.VISIBLE);
                    hint.setText(UNAVAILABLE);
                }
            }
        });
        preview.addView(camera);
        placeholder = new ImageView(this);
        placeholder.setImageResource(R.drawable.ic_scan);
        placeholder.setColorFilter(Color.WHITE);
        preview.addView(placeholder, new FrameLayout.LayoutParams(actions.dp(64), actions.dp(64), Gravity.CENTER));
        hint = new TextView(this);
        hint.setGravity(Gravity.CENTER);
        hint.setTextColor(Color.WHITE);
        hint.setTextSize(16);
        hint.setBackgroundColor(0xcc101b30);
        int pad = actions.dp(16);
        hint.setPadding(pad, pad, pad, pad);
        preview.addView(hint, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        body.addView(preview, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout footer = new LinearLayout(this);
        footer.setOrientation(LinearLayout.VERTICAL);
        footer.setPadding(pad, 0, pad, pad);
        settings = actions.make("前往设置", R.drawable.ic_external, SOURCE, () ->
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))));
        settings.setVisibility(View.GONE);
        footer.addView(settings);
        photo = actions.make("从图片识别", R.drawable.ic_photo, UTILITY, () -> {
            try {
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("image/*"), IMAGE);
            } catch (ActivityNotFoundException error) { hint.setText("未找到系统图片选择器"); }
        });
        footer.addView(photo);
        body.addView(footer);
        setContentView(body);
        if (state == null && hasCamera() && !permitted()) {
            requesting = true;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA);
        }
    }

    private boolean hasCamera() {
        return getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY);
    }

    private boolean permitted() {
        return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == CAMERA) {
            requesting = false;
            startPreview();
        }
    }

    @Override protected void onResume() {
        super.onResume();
        active = true;
        startPreview();
    }

    private void startPreview() {
        if (!active || reading || scanning || requesting || isFinishing()) return;
        if (!hasCamera()) {
            hint.setText(UNAVAILABLE);
            return;
        }
        boolean allowed = permitted();
        settings.setVisibility(allowed ? View.GONE : View.VISIBLE);
        hint.setText(allowed ? GUIDE : "未授权相机。可在设置中开启，也可以从图片识别房间二维码。");
        if (!allowed) return;
        placeholder.setVisibility(View.GONE);
        scanning = true;
        camera.decodeContinuous(result -> {
            if (active && scanning && !reading) receive(Address.invitation(result.getText()));
        });
        camera.resume();
    }

    private void receive(URI room) {
        if (isFinishing() || isDestroyed()) return;
        if (room == null) {
            hint.setText("未识别到房间二维码，请对准房间信息中的二维码或重新选择图片。");
            return;
        }
        camera.stopDecoding();
        setResult(RESULT_OK, new Intent().putExtra("room", room.toString()));
        finish();
    }

    @Override protected void onPause() {
        active = scanning = false;
        camera.pause();
        super.onPause();
    }

    @Override protected void onDestroy() {
        reader.shutdownNow();
        super.onDestroy();
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != IMAGE || result != RESULT_OK || data == null || data.getData() == null) return;
        reading = true;
        hint.setText("正在识别图片…");
        photo.setEnabled(false);
        Uri image = data.getData();
        reader.execute(() -> {
            URI room = Address.invitation(decode(image));
            runOnUiThread(() -> {
                if (isDestroyed() || isFinishing()) return;
                reading = false;
                photo.setEnabled(true);
                if (room == null) startPreview();
                receive(room);
            });
        });
    }

    private String decode(Uri image) {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        try {
            try (InputStream in = getContentResolver().openInputStream(image)) {
                BitmapFactory.decodeStream(in, null, options);
            }
            options.inJustDecodeBounds = false;
            options.inSampleSize = 1;
            while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize > 2048)
                options.inSampleSize *= 2;
            Bitmap bitmap;
            try (InputStream in = getContentResolver().openInputStream(image)) {
                bitmap = BitmapFactory.decodeStream(in, null, options);
            }
            if (bitmap == null) return null;
            int width = bitmap.getWidth(), height = bitmap.getHeight();
            int[] pixels = new int[width * height];
            bitmap.getPixels(pixels, 0, width, 0, 0, width, height);
            bitmap.recycle();
            RGBLuminanceSource source = new RGBLuminanceSource(width, height, pixels);
            return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(source))).getText();
        } catch (Exception error) { return null; }
    }
}
