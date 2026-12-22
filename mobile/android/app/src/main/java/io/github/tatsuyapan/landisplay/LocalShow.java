package io.github.tatsuyapan.landisplay;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;

/** Each import has a fresh private directory. Only publish it after validation. */
final class LocalShow {
    final File root;
    final List<String> pages = new ArrayList<>();
    private static final long LIMIT = 512L << 20;

    LocalShow(File root) throws IOException {
        this.root = root;
        scan(root, "");
        pages.sort(Comparator.comparingInt(LocalShow::rank).thenComparing(String::compareTo));
        if (pages.isEmpty()) throw new IOException("没有找到 HTML 入口");
    }

    private static int rank(String path) {
        String name = new File(path).getName().toLowerCase(Locale.ROOT);
        return (name.equals("index.html") ? 0 : name.equals("index.htm") ? 100 : 200)
                + path.split("/").length;
    }

    private void scan(File dir, String prefix) throws IOException {
        File[] files = dir.listFiles();
        if (files == null) throw new IOException("内容不存在，请重新选择");
        for (File file : files) {
            String path = prefix + file.getName();
            if (file.isDirectory()) scan(file, path + "/");
            else if (html(path)) pages.add(path);
        }
    }

    static boolean html(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        return lower.endsWith(".htm") || lower.endsWith(".html");
    }

    private static boolean safe(String path) {
        if (path.contains("\\") || path.contains("\0") || path.startsWith("/") || path.contains(":")) return false;
        String[] parts = path.split("/", -1);
        if (parts.length > 40) return false;
        for (String part : parts)
            if (part.isEmpty() || part.equals(".") || part.equals("..")) return false;
        return true;
    }

    File file(String path) {
        if (!safe(path)) return null;
        File file = new File(root, path);
        return file.isFile() ? file : null;
    }

    static LocalShow read(File base, String name, InputStream input) throws IOException {
        if (input == null || name == null || !safe(name) || name.contains("/"))
            throw new IOException("无法读取文件名");
        File root = new File(base, UUID.randomUUID().toString());
        if (!root.mkdirs()) throw new IOException("无法创建展示目录");
        try {
            if (html(name)) {
                if (copy(input, new File(root, name), LIMIT, new CRC32()) == 0)
                    throw new IOException("所选 HTML 是空文件");
            } else if (name.toLowerCase(Locale.ROOT).endsWith(".zip")) {
                File archive = File.createTempFile("source", ".zip", base);
                try {
                    copy(input, archive, LIMIT, new CRC32());
                    unpack(archive, root);
                } finally { archive.delete(); }
            } else throw new IOException("请选择 ZIP、HTML 或 HTM 文件");
            return new LocalShow(root);
        } catch (IOException | RuntimeException error) {
            remove(root);
            if (error instanceof ZipException || error instanceof IllegalArgumentException)
                throw new IOException("无法读取 ZIP，请使用未加密的 UTF-8 压缩包", error);
            throw error;
        }
    }

    private static void unpack(File source, File root) throws IOException {
        long remaining = 2 * LIMIT;
        try (ZipFile zip = new ZipFile(source)) {
            if (zip.size() > 10000) throw new IOException("ZIP 文件数超过 10000");
            for (Enumeration<? extends ZipEntry> entries = zip.entries(); entries.hasMoreElements();) {
                ZipEntry entry = entries.nextElement();
                String path = entry.getName();
                while (path.startsWith("./")) path = path.substring(2);
                if (entry.isDirectory() || path.startsWith("__MACOSX/") || new File(path).getName().startsWith("._")) continue;
                if (!safe(path)) throw new IOException("ZIP 包含不安全的文件路径");
                if (entry.getSize() > remaining) throw new IOException("解压内容超过 1 GB");
                File output = new File(root, path);
                if (output.exists()) throw new IOException("ZIP 存在重复的文件路径");
                Files.createDirectories(output.getParentFile().toPath());
                CRC32 crc = new CRC32();
                try (InputStream in = zip.getInputStream(entry)) {
                    long size = copy(in, output, remaining, crc);
                    if (size != entry.getSize() || crc.getValue() != entry.getCrc())
                        throw new IOException("ZIP 文件校验失败");
                    remaining -= size;
                }
            }
        }
    }

    private static long copy(InputStream input, File output, long limit, CRC32 crc) throws IOException {
        long size = 0;
        try (OutputStream out = new BufferedOutputStream(new FileOutputStream(output))) {
            byte[] buffer = new byte[65536];
            int n;
            while ((n = input.read(buffer)) != -1) {
                size += n;
                if (size > limit) throw new IOException("最多导入 512 MB，解压后最多 1 GB");
                crc.update(buffer, 0, n);
                out.write(buffer, 0, n);
            }
        }
        return size;
    }

    static void remove(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) remove(child);
        file.delete();
    }
}
