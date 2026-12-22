const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  qualitySetting,
  applyQuality,
  preferCodec,
  sampleVideo,
  TARGET_FPS,
} = require("../webrtc/quality.js");

test("quality selection validates supported presets", () => {
  assert.deepEqual(qualitySetting({ resolution: "1080", quality: "high" }), {
    resolution: "1080",
    quality: "high",
  });
  assert.deepEqual(qualitySetting({ resolution: "source", quality: "low" }), {
    resolution: "source",
    quality: "low",
  });
  assert.equal(qualitySetting({ resolution: "2160", quality: "high" }), null);
  assert.equal(
    qualitySetting({ resolution: "720", quality: "automatic" }),
    null,
  );
});

test("sender quality applies resolution scale, bitrate, 60 fps and stable degradation preference", async () => {
  const state = {
    track: { getSettings: () => ({ height: 2160 }) },
    parameters: { encodings: [{}] },
  };
  state.getParameters = () => structuredClone(state.parameters);
  state.setParameters = async (value) => {
    state.parameters = value;
  };
  await applyQuality(state, { resolution: "1080", quality: "high" });
  assert.equal(state.parameters.encodings[0].scaleResolutionDownBy, 2);
  assert.equal(state.parameters.encodings[0].maxBitrate, 18000000);
  assert.equal(state.parameters.encodings[0].maxFramerate, TARGET_FPS);
  assert.equal(state.parameters.degradationPreference, "maintain-resolution");
});

test("codec preference keeps the selected codec first and auto restores browser order", () => {
  const old = global.RTCRtpSender;
  const codecs = [
    { mimeType: "video/VP8" },
    { mimeType: "video/H264" },
    { mimeType: "video/VP9" },
  ];
  global.RTCRtpSender = { getCapabilities: () => ({ codecs }) };
  try {
    const values = [];
    const transceiver = {
      setCodecPreferences: (entries) => values.push(entries),
    };
    assert.equal(preferCodec(transceiver, "video/h264"), true);
    assert.equal(values[0][0].mimeType, "video/H264");
    assert.equal(preferCodec(transceiver, "auto"), true);
    assert.deepEqual(values[1], []);
    assert.equal(preferCodec(transceiver, "video/AV1"), false);
  } finally {
    if (old) global.RTCRtpSender = old;
    else delete global.RTCRtpSender;
  }
});

test("video stats aggregate multiple tracks and calculate transfer rate", async () => {
  const rows = [
    {
      id: "v1",
      type: "inbound-rtp",
      kind: "video",
      bytesReceived: 9000,
      timestamp: 2000,
      frameWidth: 1280,
      frameHeight: 720,
      framesPerSecond: 30,
      codecId: "c1",
      framesDropped: 2,
      packetsLost: 1,
      jitter: 0.004,
    },
    {
      id: "v2",
      type: "inbound-rtp",
      kind: "video",
      bytesReceived: 3000,
      timestamp: 1900,
      codecId: "c1",
    },
    { id: "c1", type: "codec", mimeType: "video/VP8" },
    {
      type: "candidate-pair",
      state: "succeeded",
      nominated: true,
      currentRoundTripTime: 0.025,
    },
    { type: "media-source", kind: "video", framesPerSecond: 29 },
  ];
  const report = {
    values: () => rows.values(),
    get: (id) => rows.find((row) => row.id === id),
  };
  const result = await sampleVideo({ getStats: async () => report }, "in", {
    bytes: 6000,
    timestamp: 1000,
  });
  assert.equal(result.bytes, 12000);
  assert.equal(result.mbps, 0.048);
  assert.equal(result.width, 1280);
  assert.equal(result.height, 720);
  assert.equal(result.codec, "video/VP8");
  assert.equal(result.rtt, 25);
  assert.equal(result.sourceFps, 29);
  assert.equal(result.framesDropped, 2);
  assert.equal(
    await sampleVideo(
      { getStats: async () => ({ values: () => [].values() }) },
      "in",
      null,
    ),
    null,
  );
});

test("outbound video stats report sender throughput and framing", async () => {
  const rows = [
    {
      id: "v1",
      type: "outbound-rtp",
      kind: "video",
      bytesSent: 7500,
      timestamp: 2000,
      frameWidth: 1920,
      frameHeight: 1080,
      framesEncoded: 100,
      codecId: "c1",
      framesDropped: 3,
      qualityLimitationReason: "bandwidth",
    },
    { id: "c1", type: "codec", mimeType: "video/VP8" },
    {
      type: "candidate-pair",
      state: "succeeded",
      nominated: true,
      currentRoundTripTime: 0.018,
    },
  ];
  const report = {
    values: () => rows.values(),
    get: (id) => rows.find((row) => row.id === id),
  };
  const result = await sampleVideo({ getStats: async () => report }, "out", {
    bytes: 5000,
    timestamp: 1000,
    frames: 40,
  });
  assert.equal(result.bytes, 7500);
  assert.equal(result.mbps, 0.02);
  assert.equal(result.width, 1920);
  assert.equal(result.height, 1080);
  assert.equal(result.fps, 60);
  assert.equal(result.codec, "video/VP8");
  assert.equal(result.framesDropped, 3);
  assert.equal(result.limitation, "bandwidth");
  assert.equal(result.rtt, 18);
});
