package io.github.tatsuyapan.landisplay;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.io.*;
import java.util.*;

public class RemoteTest {
    public static void main(String[] args) throws Exception {
        List<String> actions = Collections.synchronizedList(new ArrayList<>());
        RemoteServer host = new RemoteServer("<title>test</title>".getBytes(StandardCharsets.UTF_8), new byte[0], false,
            Collections.emptyMap(), new RemoteServer.Access(true, command -> { actions.add(command); return "ok"; }, null));
        try {
            assert host.access.code.matches("[0-9]{8}");
            assert call(host, "GET", "/", "") == 200;
            assert call(host, "GET", "/remote", "") == 200;
            assert call(host, "GET", "/player.svg", "") == 200;
            assert call(host, "POST", "/remote/play", "wrong") == 403;
            assert call(host, "POST", "/remote/script", host.access.code) == 404;
            assert call(host, "POST", "/remote/pair", host.access.code) == 200;
            assert call(host, "POST", "/remote/play", host.access.code) == 200;
            assert actions.equals(Arrays.asList("play"));
            assert directJoin(host,403) == null;
            String old = host.access.code;
            host.access = new RemoteServer.Access(false, command -> "ok", sdp -> "answer");
            String grant = directJoin(host,200);
            assert grant != null && grant.equals(host.access.code);
            assert call(host,"POST","/remote/fullscreen",old) == 403;
            assert call(host,"POST","/remote/fullscreen",grant) == 200;
            assert call(host,"POST","/remote/offer",old) == 403;
            assert call(host,"POST","/remote/offer",grant) == 200;
            host.access = new RemoteServer.Access(true, command -> "ok", sdp -> "answer");
            assert directJoin(host,403) == null;
            assert call(host,"POST","/remote/offer",grant) == 403;
        } finally { host.close(); }
    }

    static String directJoin(RemoteServer host, int expected) throws Exception {
        HttpURLConnection req = (HttpURLConnection)new URL("http://127.0.0.1:" + host.port() + "/remote/pair").openConnection();
        req.setRequestMethod("POST");
        req.setRequestProperty("X-Display-Join","direct");
        try {
            assert req.getResponseCode() == expected;
            return req.getHeaderField("X-Display-Session");
        } finally { req.disconnect(); }
    }

    static int call(RemoteServer host, String method, String path, String code) throws Exception {
        HttpURLConnection req = (HttpURLConnection)new URL("http://127.0.0.1:" + host.port() + path).openConnection();
        req.setRequestMethod(method);
        req.setRequestProperty("X-Display-Code", code);
        req.setReadTimeout(3000);
        if (path.equals("/remote/offer")) {
            req.setDoOutput(true);
            try (OutputStream out = req.getOutputStream()) { out.write(42); }
        }
        try { return req.getResponseCode(); } finally { req.disconnect(); }
    }
}
