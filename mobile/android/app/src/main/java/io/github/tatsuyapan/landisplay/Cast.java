package io.github.tatsuyapan.landisplay;

import android.graphics.Bitmap;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.*;
import android.webkit.WebView;
import org.json.JSONObject;
import org.webrtc.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/** One video source per foreground presentation. All peer state lives on the UI thread. */
final class Cast {
    private static PeerConnectionFactory factory;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Set<Peer> peers = new HashSet<>();
    private final Window window;
    private final WebView web;
    private final VideoSource source;
    private final VideoTrack track;
    private final String inputScript;
    private boolean closed, capturing;
    private Bitmap bitmap;
    private ByteBuffer rgba;
    private Peer finger;
    private long down;

    Cast(Window window, WebView web, String inputScript) {
        this.window = window;
        this.web = web;
        this.inputScript = inputScript;
        if (factory == null) {
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions
                    .builder(web.getContext().getApplicationContext()).createInitializationOptions());
            factory = PeerConnectionFactory.builder()
                    .setVideoEncoderFactory(new DefaultVideoEncoderFactory(null, true, true))
                    .setVideoDecoderFactory(new SoftwareVideoDecoderFactory())
                    .createPeerConnectionFactory();
        }
        source = factory.createVideoSource(true);
        source.getCapturerObserver().onCapturerStarted(true);
        track = factory.createVideoTrack("presentation", source);
    }

    String offer(String sdp) throws Exception {
        CompletableFuture<String> answer = new CompletableFuture<>();
        main.post(() -> {
            if (closed || peers.size() >= 6) { answer.cancel(false); return; }
            Peer peer = new Peer(answer);
            peers.add(peer);
            try { peer.start(sdp); } catch (RuntimeException bad) { peer.remove(); }
        });
        return answer.get(5, TimeUnit.SECONDS);
    }

    void close() {
        if (closed) return;
        closed = true;
        for (Peer peer : new ArrayList<>(peers)) {
            if (peer.channel != null && peer.channel.state() == DataChannel.State.OPEN) {
                byte[] end = "{\"kind\":\"room-ended\"}".getBytes(StandardCharsets.UTF_8);
                peer.channel.send(new DataChannel.Buffer(ByteBuffer.wrap(end), false));
            }
            peer.remove();
        }
        source.getCapturerObserver().onCapturerStopped();
        track.dispose();
        source.dispose();
    }

    private void capture() {
        if (closed || peers.isEmpty()) { capturing = false; return; }
        capturing = true;
        int w = web.getWidth(), h = web.getHeight();
        if (!web.isShown() || w < 2 || h < 2) { main.postDelayed(this::capture,100); return; }
        float scale = Math.min(1f, 1280f / Math.max(w,h));
        int width = Math.max(2,(int)(w * scale) & ~1), height = Math.max(2,(int)(h * scale) & ~1);
        if (bitmap == null || bitmap.getWidth() != width || bitmap.getHeight() != height) {
            bitmap = Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888);
            rgba = ByteBuffer.allocateDirect(bitmap.getByteCount());
        }
        int[] xy = new int[2];
        web.getLocationInWindow(xy);
        Rect area = new Rect(xy[0],xy[1],xy[0]+w,xy[1]+h);
        try {
            PixelCopy.request(window, area, bitmap, status -> {
                if (closed) return;
                if (status == PixelCopy.SUCCESS && web.getWidth() == w && web.getHeight() == h) {
                    rgba.clear();
                    bitmap.copyPixelsToBuffer(rgba);
                    rgba.rewind();
                    JavaI420Buffer yuv = JavaI420Buffer.allocate(width,height);
                    YuvHelper.ABGRToI420(rgba,bitmap.getRowBytes(),yuv.getDataY(),yuv.getStrideY(),
                            yuv.getDataU(),yuv.getStrideU(),yuv.getDataV(),yuv.getStrideV(),width,height);
                    VideoFrame frame = new VideoFrame(yuv,0,System.nanoTime());
                    source.getCapturerObserver().onFrameCaptured(frame);
                    frame.release();
                }
                main.postDelayed(this::capture,40);
            },main);
        } catch (IllegalArgumentException resizing) { main.postDelayed(this::capture,100); }
    }

    private void touch(Peer owner, int event, float x, float y) {
        if (event == MotionEvent.ACTION_DOWN) {
            if (finger != null) return;
            finger = owner;
            down = SystemClock.uptimeMillis();
        }
        if (finger != owner) return;
        MotionEvent motion = MotionEvent.obtain(down,SystemClock.uptimeMillis(),event,x,y,0);
        motion.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        web.dispatchTouchEvent(motion);
        motion.recycle();
        if (event != MotionEvent.ACTION_MOVE && event != MotionEvent.ACTION_DOWN) finger = null;
    }

    private void input(Peer peer, String message) {
        if (!peers.contains(peer)) return;
        try {
            JSONObject data = new JSONObject(message);
            String kind = data.getString("kind"), event = data.optString("event");
            double x = data.optDouble("x"), y = data.optDouble("y");
            if ("release".equals(kind) || "pointercancel".equals(event)) {
                touch(peer,MotionEvent.ACTION_CANCEL,0,0);
            } else if ("pointer".equals(kind) && data.optInt("button",0) <= 0) {
                if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) {
                    if ("pointerup".equals(event)) touch(peer,MotionEvent.ACTION_CANCEL,0,0);
                    return;
                }
                int action = "pointerdown".equals(event) ? MotionEvent.ACTION_DOWN :
                        "pointermove".equals(event) ? MotionEvent.ACTION_MOVE :
                        "pointerup".equals(event) ? MotionEvent.ACTION_UP : -1;
                if (action >= 0 && (action != MotionEvent.ACTION_MOVE || finger != null)) {
                    touch(peer,action,(float)x * web.getWidth(),(float)y * web.getHeight());
                    return;
                }
                if (finger != null) return;
            }
            // JSON is passed as a quoted string, never interpreted as a command.
            web.evaluateJavascript("(" + inputScript + ")(JSON.parse(" + JSONObject.quote(message) + "))",null);
        } catch (org.json.JSONException ignored) {}
    }

    private abstract static class Description implements SdpObserver {
        public void onCreateSuccess(SessionDescription s) {}
        public void onSetSuccess() {}
        public void onCreateFailure(String error) { failed(); }
        public void onSetFailure(String error) { failed(); }
        abstract void failed();
    }

    private final class Peer implements PeerConnection.Observer, DataChannel.Observer {
        final CompletableFuture<String> answer;
        PeerConnection pc;
        DataChannel channel;
        boolean connected;
        final Runnable expire = () -> { if (!connected) remove(); };
        Peer(CompletableFuture<String> answer) { this.answer = answer; }
        void start(String sdp) {
            PeerConnection.RTCConfiguration cfg = new PeerConnection.RTCConfiguration(Collections.emptyList());
            cfg.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
            pc = factory.createPeerConnection(cfg,this);
            if (pc == null) { remove(); return; }
            main.postDelayed(expire,20000);
            pc.setRemoteDescription(new Description() {
                void failed() { main.post(Peer.this::remove); }
                public void onSetSuccess() { main.post(Peer.this::createAnswer); }
            },new SessionDescription(SessionDescription.Type.OFFER,sdp));
        }
        void createAnswer() {
            if (pc == null) return;
            pc.addTrack(track,Collections.singletonList("display"));
            pc.createAnswer(new Description() {
                void failed() { main.post(Peer.this::remove); }
                public void onCreateSuccess(SessionDescription value) {
                    main.post(() -> {
                        if (pc == null) return;
                        pc.setLocalDescription(new Description() {
                            void failed() { main.post(Peer.this::remove); }
                            public void onSetSuccess() { main.postDelayed(Peer.this::finish,1600); }
                        },value);
                    });
                }
            },new MediaConstraints());
        }
        void finish() {
            if (pc == null || answer.isDone()) return;
            SessionDescription sdp = pc.getLocalDescription();
            if (sdp != null) answer.complete(sdp.description);
        }
        void remove() {
            if (!peers.remove(this)) return;
            main.removeCallbacks(expire);
            touch(this,MotionEvent.ACTION_CANCEL,0,0);
            answer.cancel(false);
            if (channel != null) { channel.unregisterObserver(); channel.dispose(); channel = null; }
            if (pc != null) { pc.dispose(); pc = null; }
        }
        public void onIceGatheringChange(PeerConnection.IceGatheringState state) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) main.post(this::finish);
        }
        public void onConnectionChange(PeerConnection.PeerConnectionState state) {
            main.post(() -> {
                if (pc == null) return;
                switch (state) {
                    case CONNECTED:
                        main.removeCallbacks(expire);
                        connected = true;
                        if (!capturing) capture();
                        break;
                    case DISCONNECTED:
                        connected = false;
                        touch(this, MotionEvent.ACTION_CANCEL, 0, 0);
                        main.removeCallbacks(expire);
                        main.postDelayed(expire, 5000);
                        break;
                    case FAILED: case CLOSED: remove(); break;
                    default: break;
                }
            });
        }
        public void onDataChannel(DataChannel dc) {
            main.post(() -> {
                if (pc == null || channel != null || !"input".equals(dc.label())) { dc.dispose(); return; }
                channel = dc;
                channel.registerObserver(this);
            });
        }
        public void onMessage(DataChannel.Buffer buffer) {
            if (buffer.binary || buffer.data.remaining() > 8192) return;
            String json = StandardCharsets.UTF_8.decode(buffer.data).toString();
            main.post(() -> input(this,json));
        }
        public void onBufferedAmountChange(long size) {}
        public void onStateChange() {
            main.post(() -> {
                if (channel != null && channel.state() == DataChannel.State.CLOSED) remove();
            });
        }
        public void onSignalingChange(PeerConnection.SignalingState state) {}
        public void onIceConnectionChange(PeerConnection.IceConnectionState state) {}
        public void onIceConnectionReceivingChange(boolean receiving) {}
        public void onIceCandidate(IceCandidate candidate) {}
        public void onIceCandidatesRemoved(IceCandidate[] candidates) {}
        public void onAddStream(MediaStream stream) {}
        public void onRemoveStream(MediaStream stream) {}
        public void onRenegotiationNeeded() {}
    }
}
