// Otiyot "play with friends" networking.
// Peer-to-peer rooms with PeerJS (free public broker, no accounts): the host's browser is the room,
// friends connect to it directly. Unity talks to this file through Plugins/WebGL/OtiyotNet.jslib,
// and gets events back as JSON via SendMessage("OtiyotNet", "OnNetEvent", json).
(function () {
  "use strict";
  const PREFIX = "otiyot-room-v1-";
  const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes (l/1, o/0)

  let peer = null, isHost = false, hostConn = null;
  const guests = new Map(); // peerId -> DataConnection
  const pending = [];
  let unity = null;

  function emit(obj) {
    const json = JSON.stringify(obj);
    if (unity) unity.SendMessage("OtiyotNet", "OnNetEvent", json); else pending.push(json);
  }
  function code() {
    let c = "";
    for (let i = 0; i < 5; i++) c += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    return c;
  }
  function roomLink(room) {
    return location.origin + location.pathname + "?room=" + room;
  }
  function reset() {
    try { if (peer) peer.destroy(); } catch (e) {}
    peer = null; isHost = false; hostConn = null; guests.clear();
  }
  function wire(conn, from) {
    conn.on("data", d => emit({ t: "msg", from, data: String(d) }));
    conn.on("close", () => {
      if (isHost) { guests.delete(conn.peer); emit({ t: "left", id: conn.peer }); }
      else emit({ t: "hostLeft" });
    });
    conn.on("error", () => {});
  }
  function failed(e) {
    const type = (e && e.type) || "unknown";
    emit({ t: "error", code: type, online: navigator.onLine });
  }

  window.OtiyotNet = {
    attach(instance) {
      unity = instance;
      pending.splice(0).forEach(json => unity.SendMessage("OtiyotNet", "OnNetEvent", json));
    },
    available() { return typeof Peer !== "undefined" && navigator.onLine; },
    roomFromUrl() { return (new URLSearchParams(location.search).get("room") || "").toLowerCase().replace(/[^a-z0-9]/g, ""); },
    clearRoomFromUrl() { try { history.replaceState(null, "", location.pathname); } catch (e) {} },

    host(attempt) {
      reset();
      if (typeof Peer === "undefined") return failed({ type: "no-peerjs" });
      isHost = true;
      const room = code();
      peer = new Peer(PREFIX + room, { debug: 0 });
      peer.on("open", () => emit({ t: "hosted", room, link: roomLink(room) }));
      peer.on("connection", conn => {
        conn.on("open", () => { guests.set(conn.peer, conn); emit({ t: "guest", id: conn.peer }); });
        wire(conn, conn.peer);
      });
      peer.on("error", e => {
        if (e.type === "unavailable-id" && (attempt || 0) < 5) return this.host((attempt || 0) + 1);
        failed(e);
      });
      peer.on("disconnected", () => { try { peer.reconnect(); } catch (e) {} });
    },

    join(room) {
      reset();
      if (typeof Peer === "undefined") return failed({ type: "no-peerjs" });
      peer = new Peer({ debug: 0 });
      peer.on("open", id => {
        hostConn = peer.connect(PREFIX + room, { reliable: true });
        hostConn.on("open", () => emit({ t: "joined", id, room, link: roomLink(room) }));
        wire(hostConn, "host");
      });
      peer.on("error", failed);
    },

    // Host: to everyone (or one guest). Guest: to the host.
    send(json, to) {
      if (isHost) {
        if (to) { const c = guests.get(to); if (c && c.open) c.send(json); }
        else guests.forEach(c => { if (c.open) c.send(json); });
      } else if (hostConn && hostConn.open) hostConn.send(json);
    },

    leave() { reset(); },

    share(text, url) {
      const done = ok => emit({ t: "shared", ok });
      if (navigator.share) {
        navigator.share({ title: "אותיות", text, url }).then(() => done(true), () => done(false));
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(() => emit({ t: "copied" }), () => done(false));
      } else done(false);
    },
  };

  window.addEventListener("online", () => emit({ t: "online", online: true }));
  window.addEventListener("offline", () => emit({ t: "online", online: false }));
})();
