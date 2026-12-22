package io.github.tatsuyapan.landisplay;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONException;
import org.json.JSONObject;

final class ReleaseCheck {
    static final String PAGE = "https://github.com/TatsuyaPan/lan-display/releases/latest";
    private static final String API = "https://api.github.com/repos/TatsuyaPan/lan-display/releases/latest";

    static AppVersion latest() throws IOException, JSONException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(API).openConnection();
        try {
            connection.setRequestProperty("Accept", "application/vnd.github+json");
            connection.setRequestProperty("User-Agent", "LAN-Display-Android");
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            connection.setUseCaches(false);
            connection.setInstanceFollowRedirects(false);
            if (connection.getResponseCode() != 200) throw new IOException("Release lookup failed");
            StringBuilder json = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                    connection.getInputStream(), StandardCharsets.UTF_8))) {
                for (String line; (line = reader.readLine()) != null; ) json.append(line);
            }
            JSONObject release = new JSONObject(json.toString());
            if (release.getBoolean("draft") || release.getBoolean("prerelease"))
                throw new IOException("Not a stable release");
            return new AppVersion(release.getString("tag_name"));
        } finally {
            connection.disconnect();
        }
    }
}
