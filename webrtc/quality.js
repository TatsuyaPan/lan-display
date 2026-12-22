const HEIGHTS = { source: null, 1080: 1080, 720: 720, 540: 540 };
const BITRATES_720 = { low: 2500000, medium: 4000000, high: 8000000 };
export const TARGET_FPS = 60;

export function preferCodec(transceiver, mimeType) {
  if (!transceiver?.setCodecPreferences) return false;
  if (mimeType === 'auto') { transceiver.setCodecPreferences([]); return true; }
  const codecs = RTCRtpSender.getCapabilities('video')?.codecs || [];
  const chosen = codecs.filter(codec => codec.mimeType.toLowerCase() === mimeType.toLowerCase());
  if (!chosen.length) return false;
  transceiver.setCodecPreferences([...chosen,
    ...codecs.filter(codec => codec.mimeType.toLowerCase() !== mimeType.toLowerCase())]);
  return true;
}

export function qualitySetting(input) {
  if (!input || !Object.hasOwn(HEIGHTS, input.resolution) || !Object.hasOwn(BITRATES_720, input.quality)) return null;
  return { resolution: input.resolution, quality: input.quality };
}

export async function applyQuality(sender, setting) {
  const height = sender.track.getSettings().height;
  const target = HEIGHTS[setting.resolution];
  const parameters = sender.getParameters();
  parameters.encodings ??= [{}];
  if (!parameters.encodings.length) parameters.encodings.push({});
  parameters.encodings[0].scaleResolutionDownBy = target && height ? Math.max(1, height / target) : 1;
  const outputHeight = target && height ? Math.min(target, height) : height || 720;
  parameters.encodings[0].maxBitrate = Math.round(BITRATES_720[setting.quality] * (outputHeight / 720) ** 2);
  parameters.encodings[0].maxFramerate = TARGET_FPS;
  parameters.degradationPreference = 'maintain-resolution';
  await sender.setParameters(parameters);
}

export async function sampleVideo(pc, direction, previous) {
  const report = await pc.getStats();
  const type = direction === 'out' ? 'outbound-rtp' : 'inbound-rtp';
  const field = direction === 'out' ? 'bytesSent' : 'bytesReceived';
  let bytes = 0;
  let timestamp = 0;
  let width = 0;
  let height = 0;
  let fps = 0;
  let codec = '';
  let framesDropped = 0;
  let frames = 0;
  let packetsLost = 0;
  let jitter = null;
  let limitation = '';
  let found = false;
  for (const stat of report.values()) {
    if (stat.type !== type || stat.isRemote || (stat.kind || stat.mediaType) !== 'video') continue;
    found = true;
    bytes += stat[field] || 0;
    timestamp = Math.max(timestamp, stat.timestamp);
    width = stat.frameWidth || width;
    height = stat.frameHeight || height;
    fps = stat.framesPerSecond || fps;
    codec = report.get(stat.codecId)?.mimeType || codec;
    framesDropped += stat.framesDropped || 0;
    frames +=
      stat.framesEncoded ||
      stat.framesDecoded ||
      stat.framesSent ||
      stat.framesReceived ||
      0;
    packetsLost += stat.packetsLost || 0;
    if (Number.isFinite(stat.jitter)) jitter = stat.jitter * 1000;
    limitation = stat.qualityLimitationReason || limitation;
  }
  if (!found) return null;
  const source = [...report.values()].find(stat => stat.type === 'media-source'
    && (stat.kind || stat.mediaType) === 'video');
  const sourceFps = Number.isFinite(source?.framesPerSecond) ? source.framesPerSecond : null;
  const pair = [...report.values()].find(stat => stat.type === 'candidate-pair'
    && stat.state === 'succeeded' && stat.nominated);
  const rtt = Number.isFinite(pair?.currentRoundTripTime) ? pair.currentRoundTripTime * 1000 : null;
  const elapsed = timestamp - (previous?.timestamp || 0);
  const mbps = previous && elapsed > 0 && bytes >= previous.bytes
    ? (bytes - previous.bytes) * 8 / elapsed / 1000 : null;
  const measuredFps = previous && Number.isFinite(previous.frames) && elapsed > 0 && frames >= previous.frames
    ? (frames - previous.frames) * 1000 / elapsed : null;
  return { bytes, timestamp, mbps, width, height, fps: fps || measuredFps || 0, sourceFps, codec, frames, framesDropped, packetsLost, jitter, rtt, limitation };
}
