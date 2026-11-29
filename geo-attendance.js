/* =====================================================================
   NAMSA-PU  geo-attendance.js  - accurate GPS for attendance
   Works with namsa-attendance-geofence.sql. Needs https://.
   Use bestFix() for BOTH the admin (start) and the student (mark).
   Do NOT reuse the portal's cached location here: attendance needs a fresh, precise fix.
   ===================================================================== */
const GeoAtt = (() => {
  const ERR = {
    insecure: "Location only works on a secure (https://) page.",
    unavailable: "This device cannot find its location. Turn on Location / GPS and try again.",
    denied: "Location is blocked for this site. Allow it in your browser settings, then try again.",
    timeout: "We could not get a clear GPS signal. Step outside or near a window and try again.",
  };

  /* Watches the GPS for up to maxWaitMs and keeps the MOST ACCURATE reading.
     It stops early as soon as the accuracy is good enough (goodEnoughM).
     onProgress({accuracy, best}) lets the page show "Improving accuracy… 38 m". */
  function bestFix({ goodEnoughM = 20, maxWaitMs = 25000, onProgress } = {}) {
    return new Promise((resolve) => {
      if (!window.isSecureContext) return resolve({ ok: false, reason: "insecure", message: ERR.insecure });
      if (!navigator.geolocation) return resolve({ ok: false, reason: "unavailable", message: ERR.unavailable });
      let best = null, done = false, watchId, timer;
      const finish = (r) => { if (done) return; done = true; navigator.geolocation.clearWatch(watchId); clearTimeout(timer); resolve(r); };
      const ok = () => finish({ ok: true, lat: best.coords.latitude, lng: best.coords.longitude, accuracy: best.coords.accuracy, ts: best.timestamp });
      watchId = navigator.geolocation.watchPosition(
        (p) => {
          if (!best || p.coords.accuracy < best.coords.accuracy) best = p;
          if (onProgress) onProgress({ accuracy: p.coords.accuracy, best: best.coords.accuracy });
          if (best.coords.accuracy <= goodEnoughM) ok();
        },
        (e) => {
          if (e.code === 1) return finish({ ok: false, reason: "denied", message: ERR.denied });
          if (e.code === 2 && !best) return finish({ ok: false, reason: "unavailable", message: ERR.unavailable });
          /* code 3 (timeout) is handled by the overall timer below */
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }   /* maximumAge 0 = never an old cached position */
      );
      timer = setTimeout(() => (best ? ok() : finish({ ok: false, reason: "timeout", message: ERR.timeout })), maxWaitMs);
    });
  }

  /* ADMIN: start a session where the admin is standing.  sb = your signed-in admin Supabase client. */
  async function adminStart(sb, { title, radius = 100, minutes = 120, committeeId = null, onProgress }) {
    const fix = await bestFix({ goodEnoughM: 15, maxWaitMs: 30000, onProgress });
    if (!fix.ok) return fix;
    const { data, error } = await sb.rpc("namsa_attendance_start", {
      p_title: title, p_lat: fix.lat, p_lng: fix.lng, p_accuracy: fix.accuracy,
      p_radius: radius, p_minutes: minutes, p_committee_id: committeeId });
    if (error) return { ok: false, reason: "server", message: error.message };
    return { ok: true, sessionId: data, accuracy: fix.accuracy };
  }

  /* STUDENT: mark attendance.  cfg = { url: CONFIG.SUPABASE_URL, key: CONFIG.SUPABASE_ANON_KEY, token: stuToken } */
  async function studentMark(cfg, sessionId, { onProgress } = {}) {
    const fix = await bestFix({ goodEnoughM: 25, maxWaitMs: 25000, onProgress });
    if (!fix.ok) return fix;
    let r;
    try {
      const res = await fetch(cfg.url + "/rest/v1/rpc/namsa_attendance_mark", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: cfg.key, Authorization: "Bearer " + cfg.token },
        body: JSON.stringify({ p_session: sessionId, p_lat: fix.lat, p_lng: fix.lng, p_accuracy: fix.accuracy }) });
      r = await res.json();
      if (!res.ok) return { ok: false, reason: "server", message: r.message || "Could not reach the server." };
    } catch { return { ok: false, reason: "network", message: "No internet connection. Try again." }; }
    return { ok: r.status === "present", ...r, message: statusText(r) };
  }

  function statusText(r) {
    switch (r.status) {
      case "present": return r.already ? "You were already marked present." : "✅ Attendance marked. You are " + r.distance_m + " m from the class point.";
      case "too_far": return "You are about " + r.distance_m + " m from the class point (allowed: " + r.radius_m + " m). Move closer and try again.";
      case "low_accuracy": return "Your GPS is only accurate to " + r.accuracy_m + " m (needed: " + r.needed_m + " m). Step outside or near a window, turn on Precise Location, and try again.";
      case "closed": return "Attendance is not open right now.";
      case "no_session": return "This attendance session was not found.";
      default: return "Could not read your location. Try again.";
    }
  }
  return { bestFix, adminStart, studentMark };
})();
