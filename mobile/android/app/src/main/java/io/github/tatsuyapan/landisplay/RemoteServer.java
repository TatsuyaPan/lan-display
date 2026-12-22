package io.github.tatsuyapan.landisplay;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.*;
import java.util.regex.Pattern;

/** Single-request HTTP connections. No cookies, request body, file serving or CORS. */
final class RemoteServer implements Closeable {
    interface Offer { String answer(String sdp) throws Exception; }
    private final java.util.Map<String,byte[]> assets;
    interface Handler { String run(String action) throws Exception; }
    private static final Pattern COMMAND = Pattern.compile(
        "pair|play|pause|fullscreen|exit|previous|next|watch|home|left|right|full");
    // Keep credentials and callbacks together so in-flight requests cannot use a new cast.
    static final class Access {
        final boolean required;
        final String code;
        final Handler handler;
        final Offer offer;
        Access(boolean required, Handler handler, Offer offer) {
            this.required = required;
            this.handler = handler;
            this.offer = offer;
            code = required ? String.valueOf(10000000 + new SecureRandom().nextInt(90000000))
                            : java.util.UUID.randomUUID().toString();
        }
    }
    volatile Access access;
    private final ServerSocket listener;
    private final byte[] page, icon;
    private final boolean local;
    private final ExecutorService workers = new ThreadPoolExecutor(4, 4, 0, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(12));

    RemoteServer(byte[] page, byte[] icon, boolean local, java.util.Map<String,byte[]> assets, Access access) throws IOException {
        this.access = access;
        this.assets = assets;
        this.page = page;
        this.icon = icon;
        this.local = local;
        listener = new ServerSocket(0);
        new Thread(this::accept, "DisplayRemote").start();
    }

    int port() { return listener.getLocalPort(); }

    private void accept() {
        try {
            while (!listener.isClosed()) {
                Socket socket = listener.accept();
                try { workers.execute(() -> serve(socket)); }
                catch (RejectedExecutionException busy) { socket.close(); }
            }
        } catch (IOException ignored) { close(); }
    }

    private void serve(Socket socket) {
        try (Socket connection = socket) {
            connection.setSoTimeout(2500);
            InputStream input = new BufferedInputStream(connection.getInputStream());
            StringBuilder header = new StringBuilder();
            while (header.length() < 8192) {
                int c = input.read();
                if (c < 0) return;
                header.append((char)c);
                if (c == '\n' && header.length() >= 4 &&
                        header.substring(header.length()-4).equals("\r\n\r\n")) break;
            }
            if (header.length() >= 8192) return;
            String[] lines = header.toString().split("\r\n");
            if (lines.length == 0) return;
            String[] request = lines[0].split(" ");
            if (request.length != 3) return;
            OutputStream out = connection.getOutputStream();
            if ("GET".equals(request[0]) && "/player.svg".equals(request[1])) {
                reply(out, "200 OK", "image/svg+xml", icon);
                return;
            }
            if ("GET".equals(request[0]) && ("/".equals(request[1]) || "/remote".equals(request[1]))) {
                reply(out, "200 OK", "text/html", page);
                return;
            }
            if ("GET".equals(request[0]) && assets.containsKey(request[1])) {
                reply(out,"200 OK",request[1].endsWith(".css") ? "text/css" : "text/javascript", assets.get(request[1]));
                return;
            }
            Access current = access;
            boolean direct = false;
            int length = 0;
            String supplied = "";
            for (String line : lines) {
                int colon = line.indexOf(':');
                if (colon > 0 && line.substring(0,colon).equalsIgnoreCase("X-Display-Join"))
                    direct = line.substring(colon+1).trim().equals("direct");
                if (colon > 0 && line.substring(0,colon).equalsIgnoreCase("Content-Length"))
                    length = Integer.parseInt(line.substring(colon+1).trim());
                if (colon > 0 && line.substring(0,colon).equalsIgnoreCase("X-Display-Code"))
                    supplied = line.substring(colon+1).trim();
            }
            if ("POST".equals(request[0]) && "/remote/pair".equals(request[1]) &&
                    direct && !current.required && !listener.isClosed()) {
                reply(out, "200 OK", "text/plain", (local ? "content" : "viewer").getBytes(StandardCharsets.UTF_8), current.code);
                return;
            }
            if (current.offer != null && "POST".equals(request[0]) && "/remote/offer".equals(request[1])) {
                if (!current.code.equals(supplied) || listener.isClosed()) { reply(out,"403 Forbidden","text/plain",new byte[0]); return; }
                if (length <= 0 || length > 65536) { reply(out,"400 Bad Request","text/plain",new byte[0]); return; }
                byte[] body = new byte[length];
                new DataInputStream(input).readFully(body);
                try {
                    String answer = current.offer.answer(new String(body,StandardCharsets.UTF_8));
                    reply(out,"200 OK","application/sdp",answer.getBytes(StandardCharsets.UTF_8));
                } catch (Exception error) { reply(out,"503 Service Unavailable","text/plain",new byte[0]); }
                return;
            }
            if (!"POST".equals(request[0]) || !request[1].startsWith("/remote/") ||
                    !COMMAND.matcher(request[1].substring(8)).matches()) {
                reply(out, "404 Not Found", "text/plain", new byte[0]);
            } else if (!current.code.equals(supplied) || listener.isClosed()) {
                reply(out, "403 Forbidden", "text/plain", new byte[0]);
            } else {
                String action = request[1].substring(8);
                String result = action.equals("pair") ? (local ? "content" : "viewer") : current.handler.run(action);
                reply(out, "200 OK", "text/plain", result.getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) { /* A client disconnected or the session ended. */ }
    }

    private static void reply(OutputStream out, String status, String type, byte[] data) throws IOException {
        reply(out, status, type, data, null);
    }

    private static void reply(OutputStream out, String status, String type, byte[] data, String session) throws IOException {
        String grant = session == null ? "" : "X-Display-Session: " + session + "\r\n";
        String headers = "HTTP/1.1 " + status + "\r\nContent-Type: " + type +
            "; charset=utf-8\r\nContent-Length: " + data.length +
            "\r\n" + grant + "Connection: close\r\nCache-Control: no-store\r\nX-Frame-Options: DENY\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        out.write(data);
        out.flush();
    }

    public void close() {
        try { listener.close(); } catch (IOException ignored) {}
        workers.shutdownNow();
    }
}
