import React, { useEffect, useRef, useState } from "react";
import { Client } from "@stomp/stompjs";

/**
 * Room-based Screen Share (1:1)
 * - join room (roomId)
 * - start screen share
 * - offer/answer/candidate via /app/room/{roomId}/...
 *
 * 사용법:
 * 1) 두 브라우저 모두 같은 roomId로 Join
 * 2) 한쪽에서 "Start Share" 클릭
 */

type SignalMsg = {
  senderId: string;
  type?: string;
  sdp?: string;
  candidate?: any;
};

export default function RoomScreenShare() {
  const [roomId, setRoomId] = useState<string>("test-room");
  const [joined, setJoined] = useState(false);
  const [isSharing, setIsSharing] = useState(false);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);

  const stompRef = useRef<Client | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const myIdRef = useRef<string>(crypto.randomUUID());
  const joinedRef = useRef<boolean>(false); // 중복 구독 방지
  const pendingCandidatesRef = useRef<RTCIceCandidate[]>([]);

  // STOMP 초기화 (한 번)
  useEffect(() => {
    const client = new Client({
      brokerURL: "ws://localhost:8080/ws",
      reconnectDelay: 5000,
      debug: (msg) => console.log("[STOMP] ", msg),
      // onConnect handled below after activate via client.onConnect
    });

    client.onConnect = () => {
      console.log("[STOMP] connected");
      // 구독은 joinRoom에서 실행 (roomId 필요)
    };

    client.onStompError = (err) => {
      console.error("[STOMP] error", err);
    };

    client.activate();
    stompRef.current = client;

    return () => {
      client.deactivate();
    };
  }, []);

  // join room: subscribe to the room topics (prevent duplicate)
  const joinRoom = () => {
    if (!stompRef.current) {
      console.warn("STOMP client not ready");
      return;
    }
    if (joinedRef.current) {
      console.warn("Already joined");
      setJoined(true);
      return;
    }

    const client = stompRef.current;

    client.subscribe(`/topic/room/${roomId}/offer`, (msg) => {
      try {
        const data: SignalMsg = JSON.parse(msg.body);
        if (data.senderId === myIdRef.current) return;
        console.log("[RECV OFFER]", data.senderId);
        handleOffer(data);
      } catch (e) {
        console.error("offer parse error", e);
      }
    });

    client.subscribe(`/topic/room/${roomId}/answer`, (msg) => {
      try {
        const data: SignalMsg = JSON.parse(msg.body);
        if (data.senderId === myIdRef.current) return;
        console.log("[RECV ANSWER]", data.senderId);
        handleAnswer(data);
      } catch (e) {
        console.error("answer parse error", e);
      }
    });

    client.subscribe(`/topic/room/${roomId}/candidate`, (msg) => {
      try {
        const data: SignalMsg = JSON.parse(msg.body);
        if (data.senderId === myIdRef.current) return;
        // candidate may be an object
        handleCandidate(data);
      } catch (e) {
        console.error("candidate parse error", e);
      }
    });

    joinedRef.current = true;
    setJoined(true);
    console.log("Joined room:", roomId);
  };

  // createPeerConnection if not exists
  const createPeerConnection = () => {
    if (pcRef.current) return pcRef.current;

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    pcRef.current = pc;

    pc.ontrack = (ev) => {
      console.log("[pc] ontrack", ev);
      const stream = ev.streams && ev.streams[0];
      if (remoteVideoRef.current && stream) {
        remoteVideoRef.current.srcObject = stream;
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        // send candidate to room
        sendMessageToRoom({
          senderId: myIdRef.current,
          candidate: ev.candidate,
        });
      }
    };

    pc.onconnectionstatechange = () => {
      console.log("[pc] connectionState", pc.connectionState);
    };

    return pc;
  };

  // SEND helper
  const sendMessageToRoom = (payload: Partial<SignalMsg>) => {
    if (!stompRef.current || !stompRef.current.connected) {
      console.warn("STOMP not connected yet");
      return;
    }
    const msg: SignalMsg = {
      senderId: payload.senderId || myIdRef.current,
      type: payload.type,
      sdp: payload.sdp,
      candidate: payload.candidate,
    } as SignalMsg;

    // publish to specific app mapping
    if (payload.type === "offer") {
      stompRef.current.publish({
        destination: `/app/room/${roomId}/offer`,
        body: JSON.stringify(msg),
      });
    } else if (payload.type === "answer") {
      stompRef.current.publish({
        destination: `/app/room/${roomId}/answer`,
        body: JSON.stringify(msg),
      });
    } else if (payload.candidate) {
      stompRef.current.publish({
        destination: `/app/room/${roomId}/candidate`,
        body: JSON.stringify(msg),
      });
    } else {
      console.warn("unknown message type", payload);
    }
  };

  // Start screen sharing (create offer)
  const startShare = async () => {
    if (!joinedRef.current) {
      console.warn("You must join room first");
      return;
    }
    if (isSharing) {
      console.warn("Already sharing");
      return;
    }

    const stream = await (navigator.mediaDevices as any).getDisplayMedia({
      video: true,
      audio: false,
    });

    if (localVideoRef.current) localVideoRef.current.srcObject = stream;

    const pc = createPeerConnection();

    // add tracks
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));

    // create offer
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    // send to room
    sendMessageToRoom({
      senderId: myIdRef.current,
      type: "offer",
      sdp: offer.sdp,
    });

    setIsSharing(true);
  };

  // handle offer (remote -> create answer)
  const handleOffer = async (data: SignalMsg) => {
    console.log("[handleOffer] from", data.senderId);
    const pc = createPeerConnection();

    // setRemoteDescription using the sdp/type pair
    const remoteDesc = {
      type: "offer" as RTCSdpType,
      sdp: data.sdp || "",
    };
    await pc.setRemoteDescription(new RTCSessionDescription(remoteDesc));

    // create answer
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    // send answer
    sendMessageToRoom({
      senderId: myIdRef.current,
      type: "answer",
      sdp: answer.sdp,
    });

    // process queued candidates after remoteDescription set
    if (pendingCandidatesRef.current.length > 0) {
      for (const c of pendingCandidatesRef.current) {
        try {
          await pc.addIceCandidate(c);
        } catch (e) {
          console.warn("addIceCandidate (queued) error", e);
        }
      }
      pendingCandidatesRef.current = [];
    }
  };

  // handle answer (remote answer to our offer)
  const handleAnswer = async (data: SignalMsg) => {
    console.log("[handleAnswer] from", data.senderId);
    const pc = pcRef.current;
    if (!pc) {
      console.warn("No pc for answer");
      return;
    }

    // only setRemoteDescription when we are in have-local-offer (we created offer)
    if (pc.signalingState === "have-local-offer" || pc.signalingState === "have-remote-offer") {
      const remoteDesc = {
        type: "answer" as RTCSdpType,
        sdp: data.sdp || "",
      };
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(remoteDesc));
      } catch (e) {
        console.error("setRemoteDescription(answer) failed", e);
        return;
      }
      // process queued candidates
      if (pendingCandidatesRef.current.length > 0) {
        for (const c of pendingCandidatesRef.current) {
          try {
            await pc.addIceCandidate(c);
          } catch (e) {
            console.warn("addIceCandidate (queued after answer) error", e);
          }
        }
        pendingCandidatesRef.current = [];
      }
    } else {
      console.warn("Ignoring answer due to signalingState:", pc.signalingState);
    }
  };

  // handle candidate
  const handleCandidate = async (data: SignalMsg) => {
    const pc = pcRef.current;
    if (!pc) {
      console.warn("No pc yet — queue candidate");
      if (data.candidate) {
        const maybe = new RTCIceCandidate(data.candidate);
        pendingCandidatesRef.current.push(maybe);
      }
      return;
    }

    if (!data.candidate) return;

    const cand = new RTCIceCandidate(data.candidate);

    // if remoteDescription not set, queue it
    if (!pc.remoteDescription || pc.remoteDescription.type === null) {
      console.log("Queueing ICE candidate because remoteDescription not set yet");
      pendingCandidatesRef.current.push(cand);
      return;
    }

    try {
      await pc.addIceCandidate(cand);
    } catch (e) {
      console.error("addIceCandidate error", e);
    }
  };

  // UI
  return (
    <div style={{ padding: 16 }}>
      <h3>Room Screen Share</h3>

      <div style={{ marginBottom: 8 }}>
        <label>
          Room ID:{" "}
          <input value={roomId} onChange={(e) => setRoomId(e.target.value)} />
        </label>
        <button
          onClick={() => {
            joinRoom();
          }}
          disabled={joined}
          style={{ marginLeft: 8 }}
        >
          Join
        </button>
      </div>

      <div style={{ marginBottom: 8 }}>
        <button onClick={startShare} disabled={!joined || isSharing}>
          Start Share
        </button>
      </div>

      <div style={{ display: "flex", gap: 16 }}>
        <div>
          <h4>Local</h4>
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            style={{ width: 360, border: "1px solid #ccc" }}
          />
        </div>

        <div>
          <h4>Remote</h4>
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            style={{ width: 360, border: "1px solid #ccc" }}
          />
        </div>
      </div>
    </div>
  );
}
