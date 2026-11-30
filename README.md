# Gather

A real-time meeting starter app with video, screen sharing, room chat, small file sharing, and a shared whiteboard.

## Run it

1. Install Node.js 20 or newer.
2. In this folder, run `npm install`.
3. Run `npm run dev`.
4. Open the local Vite address shown in the terminal (usually `http://localhost:5173`).
5. Enter a name and a room name. Open the same address in another browser window and join the same room to test it.

Camera and microphone access require HTTPS when deployed; browsers allow them on `localhost`.

## What's included

- Browser-based multi-person calls using WebRTC and a Socket.IO signaling server.
- Screen sharing, room chat, file sharing (up to 4 MB), and a synchronized drawing canvas.
- WebRTC uses DTLS-SRTP encryption for media in transit.

This is an early development version. It uses guest names rather than user accounts, and its in-memory signaling server is intended for local development. Before public deployment, add persistent account authentication, room access control, HTTPS/WSS, TURN servers for restrictive networks, and private file storage. File transfers currently pass through the signaling server and are not end-to-end encrypted.
