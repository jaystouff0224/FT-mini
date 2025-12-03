/* client.js — WebRTC signaling using Firebase Realtime Database (no backend)
   I added your firebaseConfig.databaseURL below (paste if different).
*/
const firebaseConfig = {
  apiKey: "AIzaSyCBFbrJ8IAJULF35UD0fY8_HT6Xjs4XBLI",
  authDomain: "mini-ft.firebaseapp.com",
  databaseURL: "https://mini-ft-default-rtdb.firebaseio.com",
  projectId: "mini-ft",
  storageBucket: "mini-ft.firebasestorage.app",
  messagingSenderId: "986722073838",
  appId: "1:986722073838:web:1237212a05a48c4e1247ff",
  measurementId: "G-R5YG4RLKJZ"
};

if (!firebaseConfig || !firebaseConfig.apiKey) {
  alert("Please paste your Firebase config into client.js (see README steps).");
  throw new Error("Missing Firebase config");
}

firebase.initializeApp(firebaseConfig);
const db = firebase.database();

let localStream = null;
let pc = null;
let roomId = null;
const myId = Math.random().toString(36).slice(2,9);
let isCaller = false;

const configuration = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

// UI element references
const localVideo = document.getElementById("localVideo");
const remoteVideo = document.getElementById("remoteVideo");
const joinBtn = document.getElementById("joinBtn");
const leaveBtn = document.getElementById("leaveBtn");
const roomInput = document.getElementById("roomId");
const toggleAudio = document.getElementById("toggleAudio");
const toggleVideo = document.getElementById("toggleVideo");
const shareBtn = document.getElementById("shareBtn");
const statusEl = document.getElementById("status");

function setStatus(s) { statusEl.textContent = "Status: " + s; }

const urlParams = new URLSearchParams(window.location.search);
const paramRoom = urlParams.get("room");
if (paramRoom) roomInput.value = paramRoom;

joinBtn.addEventListener("click", async () => {
  roomId = (roomInput.value || "").trim();
  if (!roomId) { alert("Enter a room id"); return; }
  joinBtn.disabled = true;
  setStatus("starting camera...");
  try {
    await startLocalStream();
  } catch (e) {
    setStatus("camera error");
    joinBtn.disabled = false;
    return;
  }
  setStatus("checking room...");
  await joinRoom(roomId);
});

leaveBtn.addEventListener("click", async () => {
  await leaveRoom();
  cleanup();
  joinBtn.disabled = false;
  leaveBtn.disabled = true;
  setStatus("left");
});

shareBtn.addEventListener("click", () => {
  const base = window.location.origin + window.location.pathname;
  const link = `${base}?room=${encodeURIComponent(roomInput.value || "")}`;
  navigator.clipboard?.writeText(link).then(() => {
    shareBtn.textContent = "Copied";
    setTimeout(()=> shareBtn.textContent = "Share link", 1500);
  }).catch(()=> prompt("Copy invite link:", link));
});

toggleAudio.addEventListener("click", () => {
  if (!localStream) return;
  const t = localStream.getAudioTracks()[0];
  if (!t) return;
  t.enabled = !t.enabled;
  toggleAudio.textContent = t.enabled ? "Mute" : "Unmute";
});

toggleVideo.addEventListener("click", () => {
  if (!localStream) return;
  const t = localStream.getVideoTracks()[0];
  if (!t) return;
  t.enabled = !t.enabled;
  toggleVideo.textContent = t.enabled ? "Stop Video" : "Start Video";
});

async function startLocalStream() {
  localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  localVideo.srcObject = localStream;
  toggleAudio.disabled = false;
  toggleVideo.disabled = false;
  setStatus("local stream active");
}

function createPeerConnection() {
  pc = new RTCPeerConnection(configuration);

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      const c = event.candidate.toJSON();
      db.ref(`rooms/${roomId}/candidates/${myId}`).push(c);
    }
  };

  pc.ontrack = (event) => {
    if (event.streams && event.streams[0]) remoteVideo.srcObject = event.streams[0];
    else {
      const ms = new MediaStream();
      if (event.track) ms.addTrack(event.track);
      remoteVideo.srcObject = ms;
    }
    setStatus("connected");
  };

  if (localStream) localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
  return pc;
}

async function joinRoom(r) {
  const roomRef = db.ref(`rooms/${r}`);
  const snapshot = await roomRef.child('meta').once('value');
  const meta = snapshot.val();

  if (!meta) {
    // first in room = caller
    isCaller = true;
    await roomRef.child('meta').set({ created: Date.now() });
    await startCallerFlow(roomRef);
  } else {
    // second in room = callee
    isCaller = false;
    await startCalleeFlow(roomRef);
  }

  // listen for remote candidates
  roomRef.child('candidates').on('child_added', (peerSnap) => {
    const pid = peerSnap.key;
    roomRef.child(`candidates/${pid}`).on('child_added', async (cSnap) => {
      const c = cSnap.val();
      if (pid === myId) return;
      try { await pc.addIceCandidate(new RTCIceCandidate(c)); }
      catch (e) { console.warn('candidate add failed', e); }
    });
  });

  // listen for peer leaving
  roomRef.child('left').on('value', (s) => {
    if (s.val()) { setStatus("peer left"); cleanupRemote(); }
  });

  leaveBtn.disabled = false;
  setStatus("in room");
}

async function startCallerFlow(roomRef) {
  createPeerConnection();
  setStatus("creating offer...");
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await roomRef.child('offer').set(offer.toJSON());

  // wait for answer
  roomRef.child('answer').on('value', async (snap) => {
    const answer = snap.val();
    if (!answer) return;
    await pc.setRemoteDescription(new RTCSessionDescription(answer));
    setStatus("call connected");
  });
}

async function startCalleeFlow(roomRef) {
  createPeerConnection();
  setStatus("fetching offer...");
  const offerSnap = await roomRef.child('offer').once('value');
  const offer = offerSnap.val();
  if (!offer) { alert("Offer missing — try again"); return; }
  await pc.setRemoteDescription(new RTCSessionDescription(offer));

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  await roomRef.child('answer').set(answer.toJSON());
  setStatus("answered offer");
}

async function leaveRoom() {
  if (!roomId) return;
  const roomRef = db.ref(`rooms/${roomId}`);
  await roomRef.child('left').set({ by: myId, at: Date.now() });
  await db.ref(`rooms/${roomId}/candidates/${myId}`).remove();
}

function cleanupRemote() {
  if (remoteVideo && remoteVideo.srcObject) {
    const s = remoteVideo.srcObject;
    if (s.getTracks) s.getTracks().forEach(t => t.stop());
    remoteVideo.srcObject = null;
  }
}

function cleanup() {
  if (pc) {
    pc.ontrack = null; pc.onicecandidate = null;
    try { pc.getSenders().forEach(s => s.track && s.track.stop()); } catch {}
    try { pc.close(); } catch {}
    pc = null;
  }
  if (localStream) {
    localStream.getTracks().forEach(t => t.stop());
    localStream = null;
    localVideo.srcObject = null;
  }
  remoteVideo.srcObject = null;
  toggleAudio.disabled = true;
  toggleVideo.disabled = true;
}

/* Auto-join if ?room=NAME is present */
if (paramRoom) setTimeout(() => joinBtn.click(), 300);
