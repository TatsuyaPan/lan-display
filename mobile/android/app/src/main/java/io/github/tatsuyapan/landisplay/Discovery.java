package io.github.tatsuyapan.landisplay;

import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Handler;
import android.os.Looper;
import java.net.Inet4Address;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Map;
import java.util.HashMap;
import java.util.TreeMap;

// Serialize lookups for Android versions that only support one outstanding resolveService.
@SuppressWarnings("deprecation")
final class Discovery implements NsdManager.DiscoveryListener {
    private final NsdManager nsd;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, NsdServiceInfo> seen = new HashMap<>();
    private final Map<String, String> displays = new TreeMap<>();
    private final ArrayDeque<NsdServiceInfo> pending = new ArrayDeque<>();
    private boolean active, resolving;
    private final Listener listener;

    interface Listener { void update(Map<String, String> displays, String message); }

    Discovery(NsdManager nsd, Listener listener) {
        this.nsd = nsd;
        this.listener = listener;
    }

    void start() {
        active = true;
        listener.update(displays, "");
        try {
            nsd.discoverServices("_unidt-display._tcp.", NsdManager.PROTOCOL_DNS_SD, this);
        } catch (RuntimeException error) {
            onStartDiscoveryFailed("", 0);
        }
    }

    void stop() {
        active = false;
        try { nsd.stopServiceDiscovery(this); }
        catch (IllegalArgumentException ignored) { /* Listener was already removed. */ }
    }

    public void onStartDiscoveryFailed(String type, int code) {
        main.post(() -> {
            if (active) listener.update(displays, "搜索失败，请检查网络权限后重试。");
        });
    }
    public void onStopDiscoveryFailed(String type, int code) {}
    public void onDiscoveryStarted(String type) {}
    public void onDiscoveryStopped(String type) {}

    public void onServiceFound(NsdServiceInfo service) {
        main.post(() -> {
            if (!active) return;
            seen.put(service.getServiceName(), service);
            pending.add(service);
            resolveNext();
        });
    }

    public void onServiceLost(NsdServiceInfo service) {
        main.post(() -> {
            if (!active) return;
            seen.remove(service.getServiceName());
            displays.remove(service.getServiceName());
            listener.update(displays, "");
        });
    }

    private void resolveNext() {
        if (!active || resolving) return;
        NsdServiceInfo candidate = pending.poll();
        if (candidate == null) return;
        resolving = true;
        String name = candidate.getServiceName();
        nsd.resolveService(candidate, new NsdManager.ResolveListener() {
            public void onResolveFailed(NsdServiceInfo info, int code) {
                main.post(() -> {
                    resolving = false;
                    resolveNext();
                });
            }
            public void onServiceResolved(NsdServiceInfo info) {
                main.post(() -> {
                    resolving = false;
                    byte[] version = info.getAttributes().get("v");
                    if (active && seen.get(name) == candidate && version != null &&
                            "1".equals(new String(version, StandardCharsets.US_ASCII)) &&
                            info.getHost() instanceof Inet4Address && info.getPort() > 0) {
                        displays.put(name, "http://" + info.getHost().getHostAddress() + ":" + info.getPort() +
                                (java.util.Arrays.equals(info.getAttributes().get("room"), new byte[]{'1'}) ? "/remote" : "/"));
                        listener.update(displays, "");
                    }
                    resolveNext();
                });
            }
        });
    }
}
