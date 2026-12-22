const fs = require("node:fs");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const { crc32 } = require("node:zlib");
const { Open } = require("unzipper");

function rank(name) {
  const leaf = path.posix.basename(name).toLowerCase();
  return (leaf === "index.html" ? 0 : leaf === "index.htm" ? 100 : 200) + name.split("/").length;
}

async function extract(source, directory) {
  const archive = await Open.file(source);
  if (archive.files.length > 10000) throw Error("ZIP 文件数超过 10000");
  let left = 1024 ** 3;
  const entries = [];
  for (const file of archive.files) {
    const name = file.path.replace(/^(\.\/)+/, "");
    if (file.type === "Directory" || name.startsWith("__MACOSX/") ||
        path.posix.basename(name).startsWith("._")) continue;
    const parts = name.split("/");
    if (parts.length > 40 || /[:\\\0]/.test(name) ||
        parts.some(part => !part || part === ".." || part === "." || /[. ]$/.test(part)) ||
        ((file.externalFileAttributes >>> 16) & 0xf000) === 0xa000)
      throw Error("ZIP 包含不安全的路径或链接");
    if (file.flags & 1) throw Error("请选择未加密的 ZIP");
    if (file.uncompressedSize > left) throw Error("解压内容超过 1 GB");
    const dest = path.join(directory, ...parts);
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    let size = 0, sum = 0;
    await pipeline(file.stream(), async function* (chunks) {
      for await (const chunk of chunks) {
        left -= chunk.length;
        if (left < 0) throw Error("解压内容超过 1 GB");
        size += chunk.length;
        sum = crc32(chunk, sum);
        yield chunk;
      }
    }, fs.createWriteStream(dest, {flags:"wx"}));
    if (sum !== file.crc32 || size !== file.uncompressedSize) throw Error("ZIP 文件校验失败");
    if (/\.html?$/i.test(name)) entries.push(name);
  }
  if (!entries.length) throw Error("没有找到 HTML 入口");
  return entries.sort((a,b) => rank(a) - rank(b) || a.localeCompare(b));
}

// Copy a single HTML into its own folder so loopback cannot serve sibling files.
async function importShow(source, base) {
  const name = path.basename(source);
  const stat = await fs.promises.stat(source);
  if (!stat.isFile() || !/\.(zip|html?)$/i.test(name) || !stat.size || stat.size > 512 * 1024 ** 2)
    throw Error("请选择不超过 512 MB 的 ZIP 或 HTML 文件");
  await fs.promises.mkdir(base, { recursive: true });
  const directory = await fs.promises.mkdtemp(path.join(base, "show-"));
  try {
    let entries;
    if (/\.zip$/i.test(name)) entries = await extract(source, directory);
    else {
      await fs.promises.copyFile(source, path.join(directory, name));
      entries = [name];
    }
    return { directory, entries, entry: entries[0], importedName: name };
  } catch (error) {
    await fs.promises.rm(directory, {recursive:true,force:true});
    throw error;
  }
}
module.exports = { importShow };
