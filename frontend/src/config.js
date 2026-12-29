// Central build-time configuration for the Vite frontend.
// TURN credentials are visible to browsers; use provider-issued, time-limited
// credentials where possible. Never put a permanent private API key here.

const env =
  (typeof import.meta !== "undefined" && import.meta.env)
    ? import.meta.env
    : {};

export const BACKEND_URL = env.VITE_BACKEND_URL || "";

const DEFAULT_STUN_URLS =
  "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302";

export const STUN_URLS =
  env.VITE_STUN_URLS || DEFAULT_STUN_URLS;

export const TURN_URL =
  env.VITE_TURN_URL || "";

export const TURN_USERNAME =
  env.VITE_TURN_USERNAME || "";

export const TURN_CREDENTIAL =
  env.VITE_TURN_CREDENTIAL || "";

export function buildIceServers() {
  const servers = [];

  // STUN servers
  const stunUrls = STUN_URLS
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean);

  if (stunUrls.length) {
    servers.push({
      urls: stunUrls,
    });
  }

  // Optional TURN servers
  const turnUrls = TURN_URL
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean);

  if (turnUrls.length) {
    servers.push({
      urls: turnUrls,
      ...(TURN_USERNAME ? { username: TURN_USERNAME } : {}),
      ...(TURN_CREDENTIAL ? { credential: TURN_CREDENTIAL } : {}),
    });
  }

  console.info("HYDRA: ICE servers configured:", {
    stunCount: stunUrls.length,
    turnConfigured: turnUrls.length > 0,
    turnUrlCount: turnUrls.length,
  });

  return servers;
}