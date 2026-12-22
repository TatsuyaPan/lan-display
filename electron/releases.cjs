const latestAPI = "https://api.github.com/repos/TatsuyaPan/lan-display/releases/latest";
const releasesPage = "https://github.com/TatsuyaPan/lan-display/releases/latest";

function versionParts(version) {
  if (typeof version !== "string" || !/^v?[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$/.test(version))
    throw new Error("Invalid release version");
  return version.replace(/^v/, "").split(".").map(Number);
}

async function checkRelease(current, request) {
  const response = await request(latestAPI, {
    headers: { Accept: "application/vnd.github+json" },
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("Release lookup failed");
  const release = await response.json();
  if (release.draft !== false || release.prerelease !== false)
    throw new Error("Not a stable release");
  const installed = versionParts(current);
  const latest = versionParts(release.tag_name);
  const difference = latest.findIndex((n, i) => n !== installed[i]);
  return {
    latest: latest.join("."),
    newer: difference >= 0 && latest[difference] > installed[difference],
  };
}

module.exports = { checkRelease, releasesPage };
