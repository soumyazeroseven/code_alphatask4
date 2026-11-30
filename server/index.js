import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  maxHttpBufferSize: 8e6,
  cors: { origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" },
});

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok" });
});

io.on("connection", (socket) => {
  socket.on("join-room", ({ roomId, name }, acknowledge) => {
    const room = String(roomId || "").trim().slice(0, 64);
    const displayName = String(name || "").trim().slice(0, 40);
    if (!room || !displayName) {
      acknowledge?.({ error: "Enter your name and a room name." });
      return;
    }

    const participants = [...(io.sockets.adapter.rooms.get(room) || [])];
    socket.data.roomId = room;
    socket.data.name = displayName;
    socket.join(room);
    acknowledge?.({
      participants: participants.map((id) => ({
        id,
        name: io.sockets.sockets.get(id)?.data.name || "Guest",
      })),
    });
    socket.to(room).emit("participant-joined", {
      id: socket.id,
      name: displayName,
    });
  });

  socket.on("webrtc-offer", ({ to, offer }) => {
    io.to(to).emit("webrtc-offer", {
      from: socket.id,
      name: socket.data.name,
      offer,
    });
  });

  socket.on("webrtc-answer", ({ to, answer }) => {
    io.to(to).emit("webrtc-answer", { from: socket.id, answer });
  });

  socket.on("webrtc-ice-candidate", ({ to, candidate }) => {
    io.to(to).emit("webrtc-ice-candidate", { from: socket.id, candidate });
  });

  socket.on("room-chat", (text) => {
    const message = String(text || "").trim().slice(0, 2000);
    if (message && socket.data.roomId) {
      io.to(socket.data.roomId).emit("room-chat", {
        id: `${socket.id}-${Date.now()}`,
        name: socket.data.name,
        text: message,
        sentAt: Date.now(),
      });
    }
  });

  socket.on("room-file", (file) => {
    if (!socket.data.roomId || !file || typeof file.dataUrl !== "string") return;
    if (file.dataUrl.length > 6e6) {
      socket.emit("room-error", "That file is too large to share (maximum 4 MB).");
      return;
    }
    io.to(socket.data.roomId).emit("room-file", {
      name: String(file.name || "shared-file").slice(0, 160),
      dataUrl: file.dataUrl,
      from: socket.data.name,
      sentAt: Date.now(),
    });
  });

  socket.on("whiteboard-draw", (stroke) => {
    if (!socket.data.roomId || !stroke || !Array.isArray(stroke.points)) return;
    if (stroke.points.length > 500) return;
    socket.to(socket.data.roomId).emit("whiteboard-draw", stroke);
  });

  socket.on("whiteboard-clear", () => {
    if (socket.data.roomId) socket.to(socket.data.roomId).emit("whiteboard-clear");
  });

  socket.on("disconnect", () => {
    if (socket.data.roomId) {
      socket.to(socket.data.roomId).emit("participant-left", socket.id);
    }
  });
});

const port = Number(process.env.PORT || 3001);
httpServer.listen(port, () => {
  console.log(`Signaling server ready at http://localhost:${port}`);
});
