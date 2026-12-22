package io.github.tatsuyapan.landisplay;

public class AddressTest {
    public static void main(String[] args) {
        for (String room : new String[]{"http://192.168.1.8:12316/remote", "https://display.local/remote#code=01234567"})
            assert Address.invitation(" " + room + "\n").toString().equals(room);
        for (String bad : new String[]{"text", "javascript:alert(1)", "https://example.com/",
                "https://example.com/view", "http://a@host/remote", "http://host:0/remote",
                "http://host/remote?code=01234567", "http://host/remote#code=1234",
                "http://host/remote#code=12345678&other", "http://host/%72emote"})
            assert Address.invitation(bad) == null : bad;
        assert Address.parse("http://192.168.0.8:12316").getPort() == 12316;
        assert Address.parse(" https://display.local/view?room=abc ").getPath().equals("/view");
        var site = Address.parse("https://example.org/remote?theme=dark#page1");
        String next = "https://www.example.org/landing";
        assert Address.allowsNavigation(site, next, true);
        assert !Address.allowsNavigation(site, next, false);
        assert !Address.allowsNavigation(site, "file:///tmp/test", true);
        assert !Address.allowsNavigation(site, "https://user:pass@example.org/", true);
        for (String bad : new String[]{"javascript:alert(1)", "file:///x", "http://a@evil.com",
                "http://a:0", "https://a:65536", "invalid", "http://127.0.0.1\\@example.com"})
            assert Address.parse(bad) == null : bad;
    }
}
