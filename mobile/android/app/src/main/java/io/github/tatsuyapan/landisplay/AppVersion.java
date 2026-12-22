package io.github.tatsuyapan.landisplay;

final class AppVersion implements Comparable<AppVersion> {
    private final int[] parts = new int[3];

    AppVersion(String value) {
        if (!value.matches("v?[0-9]{1,9}(\\.[0-9]{1,9}){2}"))
            throw new IllegalArgumentException("Invalid release version");
        String[] numbers = value.replaceFirst("^v", "").split("\\.");
        for (int i = 0; i < parts.length; i++) parts[i] = Integer.parseInt(numbers[i]);
    }

    @Override public int compareTo(AppVersion other) {
        for (int i = 0; i < parts.length; i++) {
            int result = Integer.compare(parts[i], other.parts[i]);
            if (result != 0) return result;
        }
        return 0;
    }

    @Override public String toString() {
        return "v" + parts[0] + "." + parts[1] + "." + parts[2];
    }
}
