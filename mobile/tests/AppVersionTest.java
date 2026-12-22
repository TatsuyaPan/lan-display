package io.github.tatsuyapan.landisplay;

public class AppVersionTest {
    public static void main(String[] args) {
        AppVersion installed = new AppVersion("1.9.5");
        assert installed.compareTo(new AppVersion("v1.9.5")) == 0;
        assert installed.compareTo(new AppVersion("v1.10.0")) < 0;
        assert installed.compareTo(new AppVersion("1.9.6")) < 0;
        assert installed.compareTo(new AppVersion("v1.8.99")) > 0;
        assert installed.compareTo(new AppVersion("2.0.0")) < 0;
        assert installed.toString().equals("v1.9.5");
        for (String invalid : new String[]{"1.2", "v1.2.3-alpha", "test", "1..3", "https://example.com"}) {
            try { new AppVersion(invalid); throw new AssertionError(invalid); }
            catch (IllegalArgumentException expected) { }
        }
    }
}
