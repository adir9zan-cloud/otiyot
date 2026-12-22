// Otiyot online rooms ("play with friends" and teacher tests) for the web build.
// Every message goes through the Otiyot room server over HTTPS/WSS - players never connect to
// each other, so no one learns another player's IP address. Unity talks to this file through
// Plugins/WebGL/OtiyotNet.jslib and gets events back as JSON via SendMessage("OtiyotNet", "OnNetEvent", json).
// Same events as the phone/desktop client (NativeRoomClient.cs): hosted, guest, joined, msg, left, hostLeft, error.
(function () {
  "use strict";
  let base = null;                 // https://... room server, set by Unity from Resources/Config/room-server.txt
  let ws = null, session = 0, isHost = false, exam = false, room = null, token = null, resumed = false;
  const pending = [];
  let unity = null;

  function emit(obj) {
    const json = JSON.stringify(obj);
    if (unity) unity.SendMessage("OtiyotNet", "OnNetEvent", json); else pending.push(json);
  }
  function error(code) { emit({ t: "error", code, online: navigator.onLine }); }
  function roomLink(r, isExam) { return location.origin + location.pathname + "?room=" + r + (isExam ? "&exam=1" : ""); }
  function socketUrl(r) { return base.replace(/^https:/, "wss:").replace(/^http:/, "ws:") + "/v1/rooms/" + r + "/ws"; }

  async function reachable() {
    if (!base) return false;
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
      const r = await fetch(base + "/v1/health", { cache: "no-store", signal: ctl.signal });
      clearTimeout(t);
      return r.ok;
    } catch (e) { return false; }
  }
  async function precheck() {
    if (!base) { error("not-configured"); return false; }
    if (!navigator.onLine || !(await reachable())) { error("offline"); return false; }
    return true;
  }

  function closeSocket() {
    session++;
    const old = ws; ws = null;
    if (old) {
      try { if (old.readyState === 1) old.send(JSON.stringify({ t: "leave" })); } catch (e) {}
      try { old.close(1000, "bye"); } catch (e) {}
    }
  }

  function connect(s, first) {
    let sock;
    try { sock = new WebSocket(socketUrl(room)); } catch (e) { return error("offline"); }
    ws = sock;
    sock.onopen = () => { if (s === session) sock.send(JSON.stringify(first)); };
    sock.onmessage = ev => {
      if (s !== session || typeof ev.data !== "string" || ev.data.length > 65536) return;
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m || typeof m.t !== "string") return;
      if (m.t === "hosted") return emit({ t: "hosted", room, link: roomLink(room, exam) });
      if (m.t === "joined") {
        token = m.token;
        emit(m.resumed ? { t: "resumed" } : { t: "joined", id: m.id, room, link: roomLink(room, exam) });
        return;
      }
      emit(m); // guest, msg, left, hostLeft, error
    };
    sock.onclose = ev => {
      if (s !== session) return;   // we left on purpose
      ws = null;
      // a friends race lets a dropped phone come back once; a test never does
      if (!isHost && !exam && token && !resumed && (ev.code === 1006 || ev.code === 1001)) {
        resumed = true;
        return setTimeout(() => { if (s === session) connect(s, { t: "resume", token }); }, 1000);
      }
      if (ev.code === 4004 || ev.code === 4005) return error("no-room");
      if (ev.code === 1000 || ev.code === 4006 || ev.code === 4007) return; // reason already sent
      error("lost");
    };
    sock.onerror = () => {};
  }

  window.OtiyotNet = {
    attach(instance) {
      unity = instance;
      pending.splice(0).forEach(json => unity.SendMessage("OtiyotNet", "OnNetEvent", json));
    },
    configure(url) {
      url = String(url || "").trim().replace(/\/+$/, "");
      base = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url) ? url : null;
    },
    available() { return !!base && navigator.onLine; },
    roomFromUrl() { return (new URLSearchParams(location.search).get("room") || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5); },
    examFromUrl() { return new URLSearchParams(location.search).get("exam") === "1"; },
    clearRoomFromUrl() { try { history.replaceState(null, "", location.pathname); } catch (e) {} },

    async host(isExam) {
      closeSocket(); const s = session;
      isHost = true; exam = !!isExam; token = null; resumed = false;
      if (!(await precheck()) || s !== session) return;
      let made;
      try {
        const r = await fetch(base + "/v1/rooms", { method: "POST", cache: "no-store",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: exam ? "exam" : "race" }) });
        if (r.status === 429) return error("busy");
        if (!r.ok) return error("server");
        made = await r.json();
      } catch (e) { return error("server"); }
      if (s !== session || !made || !made.room || !made.hostToken) return;
      room = made.room;
      connect(s, { t: "auth", hostToken: made.hostToken });
    },

    async join(code, isExam) {
      closeSocket(); const s = session;
      isHost = false; exam = !!isExam; room = code; token = null; resumed = false;
      if (!(await precheck()) || s !== session) return;
      connect(s, { t: "join", kind: exam ? "exam" : "race" });
    },

    // Which kind of room a typed code is ("race" / "exam"), for "join with a code".
    async lookUp(code) {
      let kind = null;
      try {
        if (base) {
          const r = await fetch(base + "/v1/rooms/" + code, { cache: "no-store" });
          if (r.ok) { const i = await r.json(); if (i.open && (i.kind === "race" || i.kind === "exam")) kind = i.kind; }
        }
      } catch (e) {}
      emit({ t: "lookup", room: code, code: kind || "", online: navigator.onLine });
    },

    // Host: to everyone (or one player). Player: to the host. The server checks who may send what.
    send(json, to) {
      if (!ws || ws.readyState !== 1) return;
      const msg = { t: "send", data: json };
      if (to) msg.to = to;
      ws.send(JSON.stringify(msg));
    },

    leave() { closeSocket(); token = null; },

    share(text, url) {
      const done = ok => emit({ t: "shared", ok });
      if (navigator.share) {
        navigator.share({ title: "אותיות", text, url }).then(() => done(true), () => done(false));
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(() => emit({ t: "copied" }), () => done(false));
      } else done(false);
    },
  };

  // A student switching to another tab or app during a test (the teacher sees it live).
  document.addEventListener("visibilitychange", () => emit({ t: "visible", ok: !document.hidden }));
  window.addEventListener("online", () => emit({ t: "online", online: true }));
  window.addEventListener("offline", () => emit({ t: "online", online: false }));
})();
