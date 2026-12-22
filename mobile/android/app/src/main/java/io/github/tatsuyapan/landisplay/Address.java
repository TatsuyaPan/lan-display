package io.github.tatsuyapan.landisplay;

import java.net.URI;

final class Address {
    static URI parse(String value) {
        if (value == null) return null;
        try {
            URI uri = URI.create(value.trim());
            if (!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme()))
                return null;
            if (uri.getHost() == null || uri.getUserInfo() != null ||
                    uri.getPort() == 0 || uri.getPort() > 65535) return null;
            return uri;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    static URI invitation(String value) {
        URI uri = parse(value);
        if (uri == null || !"/remote".equals(uri.getRawPath()) || uri.getRawQuery() != null) return null;
        String fragment = uri.getRawFragment();
        return fragment == null || fragment.matches("code=[0-9]{8}") ? uri : null;
    }

    static boolean allowsNavigation(URI target, String value, boolean online) {
        URI next = parse(value);
        return next != null && (online || (target.getScheme().equalsIgnoreCase(next.getScheme())
                && target.getAuthority().equalsIgnoreCase(next.getAuthority())));
    }
}
