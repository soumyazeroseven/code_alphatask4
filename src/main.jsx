import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { io } from "socket.io-client";
import "./styles.css";

const SIGNALING_URL = import.meta.env.VITE_SIGNALING_URL || "http://localhost:3001";
const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

function App() {
  const [identity, setIdentity] = useState({ name: "", roomId: "" });
  const [joined, setJoined] = useState(false);
  const [participants, setParticipants] = useState([]);
  const [messages, setMessages] = useState([]);
  const [chatText, setChatText] = useState("");
  const [notice, setNotice] = useState("");
  const [micOn, setMicOn] = useState(true);
  const [cameraOn, setCameraOn] = useState(true);
  const [sharingScreen, setSharingScreen] = useState(false);
  const [activeTab, setActiveTab] = useState("chat");
  const socketRef = useRef(null);
  const localStreamRef = useRef(null);
  const screenStreamRef = useRef(null);
  const peersRef = useRef(new Map());
  const videosRef = useRef(new Map());
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef(null);

  const addParticipant = (participant) => {
    setParticipants((current) =>
      current.some((item) => item.id === participant.id)
        ? current
        : [...current, participant],
    );
  };

  const attachStream = (id, stream) => {
    const video = videosRef.current.get(id);
    if (video && video.srcObject !== stream) video.srcObject = stream;
  };

  const createPeer = (participantId) => {
    const existing = peersRef.current.get(participantId);
    if (existing) return existing;
    const peer = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    localStreamRef.current?.getTracks().forEach((track) => {
      peer.addTrack(track, localStreamRef.current);
    });
    peer.ontrack = (event) => attachStream(participantId, event.streams[0]);
    peer.onicecandidate = (event) => {
      if (event.candidate) {
        socketRef.current?.emit("webrtc-ice-candidate", {
          to: participantId,
          candidate: event.candidate,
        });
      }
    };
    peer.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(peer.connectionState)) {
        peer.close();
        peersRef.current.delete(participantId);
      }
    };
    peersRef.current.set(participantId, peer);
    return peer;
  };

  const joinMeeting = async (event) => {
    event.preventDefault();
    const name = identity.name.trim();
    const roomId = identity.roomId.trim();
    if (!name || !roomId) return;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      localStreamRef.current = stream;
      setJoined(true);
      setNotice("");

      const socket = io(SIGNALING_URL);
      socketRef.current = socket;
      socket.emit("join-room", { name, roomId }, async (result) => {
        if (result?.error) {
          setNotice(result.error);
          return;
        }
        for (const participant of result.participants) {
          addParticipant(participant);
          const peer = createPeer(participant.id);
          const offer = await peer.createOffer();
          await peer.setLocalDescription(offer);
          socket.emit("webrtc-offer", { to: participant.id, offer });
        }
      });

      socket.on("participant-joined", addParticipant);
      socket.on("participant-left", (id) => {
        peersRef.current.get(id)?.close();
        peersRef.current.delete(id);
        videosRef.current.delete(id);
        setParticipants((current) => current.filter((participant) => participant.id !== id));
      });
      socket.on("webrtc-offer", async ({ from, offer, name: remoteName }) => {
        addParticipant({ id: from, name: remoteName });
        const peer = createPeer(from);
        await peer.setRemoteDescription(offer);
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        socket.emit("webrtc-answer", { to: from, answer });
      });
      socket.on("webrtc-answer", async ({ from, answer }) => {
        const peer = peersRef.current.get(from);
        if (peer && peer.signalingState === "have-local-offer") {
          await peer.setRemoteDescription(answer);
        }
      });
      socket.on("webrtc-ice-candidate", async ({ from, candidate }) => {
        const peer = peersRef.current.get(from);
        if (peer && candidate) {
          try {
            await peer.addIceCandidate(candidate);
          } catch (error) {
            console.error("Could not add the ICE candidate.", error);
          }
        }
      });
      socket.on("room-chat", (message) => setMessages((current) => [...current, message]));
      socket.on("room-file", (file) => {
        setMessages((current) => [
          ...current,
          { ...file, id: `${file.from}-${file.sentAt}`, type: "file" },
        ]);
      });
      socket.on("room-error", setNotice);
      socket.on("whiteboard-draw", drawRemoteStroke);
      socket.on("whiteboard-clear", clearCanvas);
      socket.on("connect_error", () => setNotice("Could not connect to the meeting server."));
    } catch (error) {
      setNotice(
        error.name === "NotAllowedError"
          ? "Please allow camera and microphone access to join."
          : "Could not access your camera or microphone. Check your device and try again.",
      );
    }
  };

  const sendMessage = (event) => {
    event.preventDefault();
    const text = chatText.trim();
    if (!text) return;
    socketRef.current?.emit("room-chat", text);
    setChatText("");
  };

  const shareFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setNotice("That file is too large to share (maximum 4 MB).");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      socketRef.current?.emit("room-file", { name: file.name, dataUrl: reader.result });
    };
    reader.onerror = () => setNotice("Could not read that file.");
    reader.readAsDataURL(file);
  };

  const toggleScreenShare = async () => {
    if (!sharingScreen) {
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        screenStreamRef.current = screenStream;
        const screenTrack = screenStream.getVideoTracks()[0];
        for (const peer of peersRef.current.values()) {
          const sender = peer.getSenders().find((item) => item.track?.kind === "video");
          if (sender) await sender.replaceTrack(screenTrack);
        }
        screenTrack.onended = stopScreenShare;
        setSharingScreen(true);
      } catch (error) {
        if (error.name !== "NotAllowedError") setNotice("Could not start screen sharing.");
      }
    } else {
      await stopScreenShare();
    }
  };

  const stopScreenShare = async () => {
    const cameraTrack = localStreamRef.current?.getVideoTracks()[0];
    if (cameraTrack) {
      for (const peer of peersRef.current.values()) {
        const sender = peer.getSenders().find((item) => item.track?.kind === "video");
        if (sender) await sender.replaceTrack(cameraTrack);
      }
    }
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current = null;
    setSharingScreen(false);
  };

  const toggleTrack = (kind) => {
    const next = kind === "audio" ? !micOn : !cameraOn;
    localStreamRef.current?.getTracks()
      .filter((track) => track.kind === kind)
      .forEach((track) => {
        track.enabled = next;
      });
    if (kind === "audio") setMicOn(next);
    else setCameraOn(next);
  };

  const getCanvasContext = () => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(rect.width * ratio) || canvas.height !== Math.round(rect.height * ratio)) {
      canvas.width = Math.round(rect.width * ratio);
      canvas.height = Math.round(rect.height * ratio);
      const context = canvas.getContext("2d");
      context.scale(ratio, ratio);
      context.lineCap = "round";
      context.lineJoin = "round";
    }
    return canvas.getContext("2d");
  };

  const drawStroke = (stroke) => {
    const context = getCanvasContext();
    if (!context || stroke.points.length < 2) return;
    context.strokeStyle = stroke.color || "#7357ff";
    context.lineWidth = stroke.width || 3;
    context.beginPath();
    context.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (const point of stroke.points.slice(1)) context.lineTo(point.x, point.y);
    context.stroke();
  };

  function drawRemoteStroke(stroke) {
    drawStroke(stroke);
  }

  function clearCanvas() {
    const canvas = canvasRef.current;
    const context = getCanvasContext();
    if (canvas && context) context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  }

  const canvasPoint = (event) => {
    const bounds = canvasRef.current.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  };

  const startDrawing = (event) => {
    drawingRef.current = true;
    lastPointRef.current = canvasPoint(event);
    canvasRef.current.setPointerCapture(event.pointerId);
  };

  const continueDrawing = (event) => {
    if (!drawingRef.current) return;
    const point = canvasPoint(event);
    const stroke = {
      color: "#7357ff",
      width: 3,
      points: [lastPointRef.current, point],
    };
    drawStroke(stroke);
    socketRef.current?.emit("whiteboard-draw", stroke);
    lastPointRef.current = point;
  };

  const leaveMeeting = () => {
    peersRef.current.forEach((peer) => peer.close());
    peersRef.current.clear();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    socketRef.current?.disconnect();
    socketRef.current = null;
    localStreamRef.current = null;
    setParticipants([]);
    setMessages([]);
    setJoined(false);
    setSharingScreen(false);
  };

  useEffect(() => () => {
    peersRef.current.forEach((peer) => peer.close());
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    socketRef.current?.disconnect();
  }, []);

  if (!joined) {
    return (
      <main className="welcome-page">
        <div className="welcome-card">
          <div className="brand"><span className="brand-mark">g</span> gather</div>
          <p className="eyebrow">A LITTLE CLOSER, EVEN FROM FAR AWAY</p>
          <h1>Good ideas happen<br />when we meet.</h1>
          <p className="welcome-copy">Start a room and bring your people together to talk, share, and create.</p>
          <form onSubmit={joinMeeting} className="join-form">
            <label>
              Your name
              <input
                autoComplete="name"
                maxLength={40}
                placeholder="e.g. Alex"
                value={identity.name}
                onChange={(event) => setIdentity({ ...identity, name: event.target.value })}
                required
              />
            </label>
            <label>
              Room name
              <input
                maxLength={64}
                placeholder="e.g. design-team"
                value={identity.roomId}
                onChange={(event) => setIdentity({ ...identity, roomId: event.target.value })}
                required
              />
            </label>
            {notice && <p className="notice" role="alert">{notice}</p>}
            <button className="primary-button" type="submit">Join the room <span aria-hidden="true">→</span></button>
          </form>
          <p className="privacy-note">Your browser will ask for camera and microphone access.</p>
        </div>
        <div className="welcome-decoration decoration-one" />
        <div className="welcome-decoration decoration-two" />
      </main>
    );
  }

  return (
    <main className="meeting-page">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">g</span> gather</div>
        <div className="room-heading">
          <strong>{identity.roomId}</strong>
          <span className="live-dot" /> {participants.length + 1} here
        </div>
        <button className="leave-button" onClick={leaveMeeting}>Leave room</button>
      </header>
      <div className="meeting-layout">
        <section className="stage">
          <div className="video-grid">
            <div className="video-tile local-tile">
              <video
                autoPlay
                muted
                playsInline
                ref={(video) => {
                  if (video && localStreamRef.current && video.srcObject !== localStreamRef.current) {
                    video.srcObject = localStreamRef.current;
                  }
                }}
              />
              <span className="participant-label">{identity.name} (you)</span>
              {!cameraOn && <span className="camera-off">Camera off</span>}
            </div>
            {participants.map((participant) => (
              <div className="video-tile" key={participant.id}>
                <video
                  autoPlay
                  playsInline
                  ref={(video) => {
                    if (video) {
                      videosRef.current.set(participant.id, video);
                      const stream = peersRef.current.get(participant.id)?.getReceivers()
                        .map((receiver) => receiver.track).filter(Boolean);
                      if (stream?.length && !video.srcObject) video.srcObject = new MediaStream(stream);
                    }
                  }}
                />
                <span className="participant-label">{participant.name}</span>
              </div>
            ))}
            {participants.length === 0 && (
              <div className="invite-card">
                <div className="invite-icon">✳</div>
                <h2>Your room is ready</h2>
                <p>Share the room name <strong>{identity.roomId}</strong> with someone to meet here.</p>
              </div>
            )}
          </div>
          <div className="call-controls">
            <button className={micOn ? "control-button" : "control-button off"} onClick={() => toggleTrack("audio")}>
              <span>{micOn ? "♩" : "×"}</span>{micOn ? "Mute" : "Unmute"}
            </button>
            <button className={cameraOn ? "control-button" : "control-button off"} onClick={() => toggleTrack("video")}>
              <span>{cameraOn ? "▣" : "×"}</span>{cameraOn ? "Stop video" : "Start video"}
            </button>
            <button className={sharingScreen ? "control-button selected" : "control-button"} onClick={toggleScreenShare}>
              <span>▱</span>{sharingScreen ? "Stop sharing" : "Share screen"}
            </button>
          </div>
        </section>
        <aside className="side-panel">
          <div className="tab-bar">
            <button className={activeTab === "chat" ? "tab active" : "tab"} onClick={() => setActiveTab("chat")}>Chat</button>
            <button className={activeTab === "whiteboard" ? "tab active" : "tab"} onClick={() => setActiveTab("whiteboard")}>Whiteboard</button>
          </div>
          {activeTab === "chat" ? (
            <div className="chat-panel">
              <div className="chat-title"><h2>Room chat</h2><span>{participants.length + 1} people</span></div>
              <div className="messages">
                {messages.map((message) => (
                  <div className="message" key={message.id}>
                    <strong>{message.name || message.from}</strong>
                    {message.type === "file" ? (
                      <a className="shared-file" href={message.dataUrl} download={message.name}>
                        <span>↧</span>{message.name}
                      </a>
                    ) : <p>{message.text}</p>}
                  </div>
                ))}
                {messages.length === 0 && <p className="empty-chat">Say hello to get the conversation started.</p>}
              </div>
              {notice && <p className="notice panel-notice" role="alert">{notice}</p>}
              <form className="chat-composer" onSubmit={sendMessage}>
                <label className="file-button" title="Share a file">
                  <span aria-hidden="true">＋</span>
                  <input type="file" onChange={shareFile} />
                </label>
                <input
                  aria-label="Message"
                  placeholder="Write a message..."
                  value={chatText}
                  onChange={(event) => setChatText(event.target.value)}
                />
                <button aria-label="Send message" type="submit">↑</button>
              </form>
              <p className="file-hint">Share files up to 4 MB</p>
            </div>
          ) : (
            <div className="whiteboard-panel">
              <div className="chat-title"><h2>Whiteboard</h2><button className="clear-button" onClick={() => { clearCanvas(); socketRef.current?.emit("whiteboard-clear"); }}>Clear</button></div>
              <p className="whiteboard-hint">Draw here — everyone in the room can see.</p>
              <canvas
                ref={canvasRef}
                className="whiteboard"
                onPointerDown={startDrawing}
                onPointerMove={continueDrawing}
                onPointerUp={() => { drawingRef.current = false; }}
                onPointerCancel={() => { drawingRef.current = false; }}
              />
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode><App /></React.StrictMode>,
);
