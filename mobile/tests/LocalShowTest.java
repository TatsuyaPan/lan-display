package io.github.tatsuyapan.landisplay;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;

public class LocalShowTest {
    static InputStream archive(String... paths) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream out = new ZipOutputStream(bytes)) {
            for (String path : paths) {
                out.putNextEntry(new ZipEntry(path));
                out.write("example".getBytes("UTF-8"));
                out.closeEntry();
            }
        }
        return new ByteArrayInputStream(bytes.toByteArray());
    }

    public static void main(String[] args) throws IOException {
        File base = new File(args[0]);
        LocalShow single = LocalShow.read(base, "独立 页面.HTM", new ByteArrayInputStream(new byte[]{42}));
        assert single.pages.equals(Arrays.asList("独立 页面.HTM"));
        LocalShow bundle = LocalShow.read(base, "网页.ZIP", archive("__MACOSX/._index.html",
                "展厅/2.html", "展厅/index.html", "展厅/资料/1.js"));
        assert bundle.pages.equals(Arrays.asList("展厅/index.html", "展厅/2.html"));
        assert bundle.file("展厅/资料/1.js").length() == 7;
        assert bundle.file("../index.html") == null;
        assert bundle.file("/etc/passwd") == null;
        for (String path : Arrays.asList("../outside", "foo/../../outside", "/absolute", "..\\outside")) {
            try {
                LocalShow.read(base,"bad.zip",archive("index.html",path));
                throw new AssertionError(path);
            } catch (IOException expected) {}
        }
        try {
            LocalShow.read(base,"missing.zip",archive("only.js"));
            throw new AssertionError("missing entry");
        } catch (IOException expected) {}
        assert base.list().length == 2;
        if (args.length > 1) try (InputStream in = new FileInputStream(args[1])) {
            LocalShow actual = LocalShow.read(base,"local-show.zip",in);
            assert actual.pages.get(0).equals("展示/index.html");
            assert actual.file("展示/控制.js").isFile();
            System.out.println("local-show.zip OK");
        }
    }
}
