// Run with node scripts/player-icons.cjs after changing the shared SVG.
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const os = require("node:os");
process.chdir(path.resolve(__dirname, ".."));
const svg = fs.readFileSync("electron/remote/player.svg", "utf8");
const android = "mobile/android/app/src/main/res";
const ios = "mobile/ios/DisplayControl/Assets.xcassets";

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "player-"));
  try {
    async function render(dest, size, variant) {
      const data = await page.evaluate(async ({ svg, size, variant }) => {
        const mark = new DOMParser().parseFromString(svg, "image/svg+xml");
        const player = mark.getElementById("player");
        const background = mark.querySelector("svg > rect");
        if (variant === "launcher" || variant === "mono") {
          background.remove();
          player.setAttribute("transform", "translate(128 128) scale(.75)");
          if (variant === "mono") player.lastElementChild.setAttribute("fill", "white");
        }
        if (variant === "background") player.remove();
        if (variant === "desktop") background.setAttribute("rx", "220");
        const image = new Image();
        image.src = "data:image/svg+xml," + encodeURIComponent(new XMLSerializer().serializeToString(mark));
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d", {alpha:variant !== "ios"});
        const margin = variant === "desktop" ? Math.round(size * .075) : 0;
        context.drawImage(image, margin, margin, size - margin * 2, size - margin * 2);
        return canvas.toDataURL().split(",")[1];
      }, {svg,size,variant});
      fs.mkdirSync(path.dirname(dest), {recursive:true});
      fs.writeFileSync(dest, Buffer.from(data, "base64"));
    }
    // Write a multi-resolution ICO so Windows builds can also run offline.
    const sizes = [16, 24, 32, 48, 64, 128, 256];
    const directory = Buffer.alloc(6 + sizes.length * 16);
    directory.writeUInt16LE(1, 2);
    directory.writeUInt16LE(sizes.length, 4);
    const images = [];
    let offset = directory.length;
    for (const [i, size] of sizes.entries()) {
      const file = path.join(tmp, size + ".png");
      await render(file, size, "desktop");
      const image = fs.readFileSync(file);
      const entry = 6 + i * 16;
      directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
      directory.writeUInt16LE(1, entry + 4);
      directory.writeUInt16LE(32, entry + 6);
      directory.writeUInt32LE(image.length, entry + 8);
      directory.writeUInt32LE(offset, entry + 12);
      offset += image.length;
      images.push(image);
    }
    fs.mkdirSync("build", {recursive:true});
    fs.writeFileSync("build/player.ico", Buffer.concat([directory, ...images]));
    await render("electron/player.png", 512, "desktop");
    await render(android+"/drawable-nodpi/player.png", 192);
    for (const variant of ["launcher", "background", "mono"])
      await render(android+"/drawable-nodpi/player_"+variant+".png",432,variant);
    const catalog = (folder, fields) => {
      fs.mkdirSync(folder, {recursive:true});
      fs.writeFileSync(folder+"/Contents.json", JSON.stringify({...fields,info:{author:"xcode",version:1}},null,2)+"\n");
    };
    catalog(ios, {});
    catalog(ios+"/AppIcon.appiconset", {images:[{filename:"player.png",idiom:"universal",platform:"ios",size:"1024x1024"}]});
    await render(ios+"/AppIcon.appiconset/player.png",1024,"ios");
    catalog(ios+"/Player.imageset", {images:[{filename:"player.png",idiom:"universal",scale:"1x"}]});
    await render(ios+"/Player.imageset/player.png",192);
    if (process.platform === "darwin") {
      // App Store icons must have no alpha channel, even for opaque pixels.
      const icon = ios+"/AppIcon.appiconset/player.png";
      execFileSync("swift", ["-e", `
        import Foundation
        import CoreGraphics
        import ImageIO
        let url = URL(fileURLWithPath: "${icon}") as CFURL
        let input = CGImageSourceCreateWithURL(url, nil)!
        let image = CGImageSourceCreateImageAtIndex(input, 0, nil)!
        let rgb = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8,
          bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        rgb.draw(image, in: CGRect(x:0,y:0,width:1024,height:1024))
        let dest = CGImageDestinationCreateWithURL(url, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, rgb.makeImage()!, nil)
        precondition(CGImageDestinationFinalize(dest))
      `]);
      const folder = tmp+"/player.iconset";
      for (const size of [16,32,128,256,512])
        for (const scale of [1,2])
          await render(folder+"/icon_"+size+"x"+size+(scale===2?"@2x":"")+".png",size*scale,"desktop");
      execFileSync("iconutil", ["-c","icns",folder,"-o","build/player.icns"]);
    }
  } finally {
    fs.rmSync(tmp, {recursive:true,force:true});
    await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
