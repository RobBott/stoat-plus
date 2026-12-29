// Copy this file to web/stoat-plus.config.js (served at /stoat-plus.config.js)
// and customize for your self-hosted Stoat instance.
window.STOAT_PLUS_CONFIG = {
  // Optional: auto-open a default server & channel on initial boot
  defaultServerId: "",
  defaultChannelId: "",

  // Optional: VAPID public key for automatic WebPush sync helper
  vapidPublicKey: "",

  // Generic Watch Party synced room player (direct MP4/WebM, HLS .m3u8, YouTube)
  watchPartyEnabled: true,
  watchPartyApiBase: "/watch-party/api",
  watchPartyChannelNames: ["watch-party", "watch party", "movie-night", "theater"],

  // Optional customization channel name referenced by the Theme Studio header
  customizationChannelName: "customization",

  // hls.js CDN URL (loaded lazily only when playing an .m3u8 stream on non-Safari browsers)
  hlsJsUrl: "https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js",

  // Toggle built-in enhancements
  enableAutoPushSync: true,
  enableMinimalTheme: true
};
