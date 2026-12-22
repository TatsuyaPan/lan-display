package io.github.tatsuyapan.landisplay;

import android.net.Uri;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.*;
import java.util.*;

/** WebView-only origin per import. Never expose the files on a LAN listener. */
final class LocalPages {
    final LocalShow show;
    private final String host;

    LocalPages(File root) throws IOException {
        show = new LocalShow(root);
        host = root.getName() + ".invalid";
    }

    String url(String page) {
        return "https://" + host + "/" + Uri.encode(page, "/");
    }

    private static String mime(String name) {
        String extension = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        if (LocalShow.html(name)) return "text/html";
        if (extension.equals("js") || extension.equals("mjs")) return "text/javascript";
        if (extension.equals("wasm")) return "application/wasm";
        if (extension.equals("css")) return "text/css";
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
        return type != null ? type : "application/octet-stream";
    }

    WebResourceResponse serve(WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (!host.equals(uri.getHost())) return null;
        String path = uri.getPath();
        if (path == null || !path.startsWith("/") || !"https".equals(uri.getScheme())) return missing();
        if (path.endsWith("/")) path += "index.html";
        File file = show.file(path.substring(1));
        if (file == null) return missing();
        try {
            long size = file.length(), first = 0, last = size - 1;
            Map<String,String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("Accept-Ranges", "bytes");
            String range = request.getRequestHeaders().get("Range");
            if (range != null) {
                if (!range.matches("bytes=[0-9]*-[0-9]*")) return missing();
                String[] pieces = range.substring(6).split("-", -1);
                if (pieces[0].isEmpty()) first = Math.max(0, size - Long.parseLong(pieces[1]));
                else {
                    first = Long.parseLong(pieces[0]);
                    if (!pieces[1].isEmpty()) last = Math.min(last, Long.parseLong(pieces[1]));
                }
                if (first > last) return new WebResourceResponse("text/plain", null, 416,
                    "Range Not Satisfiable", Collections.singletonMap("Content-Range", "bytes */" + size), null);
                headers.put("Content-Range", "bytes " + first + "-" + last + "/" + size);
            }
            final long length = last - first + 1;
            headers.put("Content-Length", Long.toString(length));
            FileInputStream stream = new FileInputStream(file);
            stream.getChannel().position(first);
            InputStream part = new FilterInputStream(stream) {
                long left = length;
                @Override public int read() throws IOException {
                    if (left <= 0) return -1;
                    left--;
                    return super.read();
                }
                @Override public int read(byte[] b, int off, int count) throws IOException {
                    if (left <= 0) return -1;
                    int n = super.read(b, off, (int)Math.min(count, left));
                    if (n > 0) left -= n;
                    return n;
                }
            };
            return new WebResourceResponse(mime(path), null, range == null ? 200 : 206,
                range == null ? "OK" : "Partial Content", headers, part);
        } catch (IOException | NumberFormatException error) { return missing(); }
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", null, 404, "Not Found", null, null);
    }
}
