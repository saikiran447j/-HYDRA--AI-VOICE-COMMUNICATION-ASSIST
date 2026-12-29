
import { useCallback, useEffect, useRef, useState } from "react";
import Peer from "peerjs";
import { AudioMixer } from "./AudioMixer";
import { buildIceServers } from "../config";

export function useCall() {
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState(null);
  const [myPeerId, setMyPeerId] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [localStreamVersion, setLocalStreamVersion] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const [usingMixedTrack, setUsingMixedTrack] = useState(false);
  const [dataMessage, setDataMessage] = useState(null);
  const [localParticipantRole, setLocalParticipantRole] = useState(null);

  const peerRef = useRef(null);
  const callRef = useRef(null);
  const localStreamRef = useRef(null);
  const mixerRef = useRef(null);
  const dataConnectionRef = useRef(null);

  const PEER_RECOVERY_KEY = "hydra.peerRecovery";
  const PEER_RECOVERY_MS = 30000;
  const recoveryInitRef = useRef(false);
  const manualReloadRef = useRef(false);

  // Create the stream sent to the remote participant.
  // Video comes from the camera; audio comes from AudioMixer.
  const getOutgoingStream = useCallback((fallbackStream) => {
    const mixedTrack = mixerRef.current?.getOutputAudioTrack();

    if (!mixedTrack) {
      console.warn("HYDRA: Mixed audio track unavailable. Using original stream.");
      setUsingMixedTrack(false);
      return fallbackStream;
    }

    const outgoingTracks = [
      ...fallbackStream.getVideoTracks(),
      mixedTrack,
    ];

    const outgoingStream = new MediaStream(outgoingTracks);

    console.log("HYDRA: Outgoing mixed stream created:", {
      audioTracks: outgoingStream.getAudioTracks().length,
      videoTracks: outgoingStream.getVideoTracks().length,
      audioTrackState: mixedTrack.readyState,
    });

    setUsingMixedTrack(true);

    return outgoingStream;
  }, []);

  // Attach media-call listeners.
  const wireCall = useCallback((call) => {
    if (!call) {
      console.error("HYDRA: Empty media call.");
      return;
    }

    callRef.current = call;

    console.log("HYDRA: Media call created with peer:", call.peer);

    call.on("stream", (stream) => {
      console.log("HYDRA: REMOTE STREAM RECEIVED", {
        audioTracks: stream.getAudioTracks().map((track) => ({
          enabled: track.enabled,
          muted: track.muted,
          readyState: track.readyState,
        })),
        videoTracks: stream.getVideoTracks().map((track) => ({
          enabled: track.enabled,
          muted: track.muted,
          readyState: track.readyState,
        })),
      });

      setRemoteStream(stream);
      setStatus("in-call");
    });

    call.on("close", () => {
      console.warn("HYDRA: Media call closed.");

      if (callRef.current === call) {
        callRef.current = null;
      }

      setStatus("ready");
      setRemoteStream(null);
      setUsingMixedTrack(false);
    });

    call.on("error", (err) => {
      console.error("HYDRA: MEDIA CALL ERROR:", err);
      setError(err?.message || String(err));
    });

    const pc = call.peerConnection;

    if (!pc) {
      console.warn("HYDRA: PeerConnection not available yet.");
      return;
    }

    const logPeerConnection = () => {
      console.log("HYDRA: WebRTC states", {
        peer: call.peer,
        connectionState: pc.connectionState,
        iceConnectionState: pc.iceConnectionState,
        iceGatheringState: pc.iceGatheringState,
        signalingState: pc.signalingState,
      });
    };

    logPeerConnection();

    pc.addEventListener("connectionstatechange", () => {
      logPeerConnection();

      if (pc.connectionState === "failed") {
        setError(
          "WebRTC media connection failed. A TURN server may be required for this network."
        );
      }
    });

    pc.addEventListener("iceconnectionstatechange", logPeerConnection);
    pc.addEventListener("icegatheringstatechange", logPeerConnection);
    pc.addEventListener("signalingstatechange", logPeerConnection);

    pc.addEventListener("track", (event) => {
      console.log("HYDRA: WebRTC remote track event:", {
        kind: event.track.kind,
        enabled: event.track.enabled,
        muted: event.track.muted,
        readyState: event.track.readyState,
      });
    });
  }, []);

  // PeerJS data connection listeners.
  const wireDataConnection = useCallback((connection) => {
    dataConnectionRef.current = connection;

    connection.on("open", () => {
      console.log("HYDRA: PeerJS data connection opened.");
    });

    connection.on("data", (data) => {
      console.log("HYDRA: PeerJS data received:", data);
      setDataMessage(data);
    });

    connection.on("close", () => {
      if (dataConnectionRef.current === connection) {
        dataConnectionRef.current = null;
      }
    });

    connection.on("error", (err) => {
      console.error("HYDRA: PeerJS data connection error:", err);
    });
  }, []);

  // Initialize camera, microphone, AudioMixer and PeerJS.
  const init = useCallback(async (preferredPeerId = null) => {
    if (
      peerRef.current &&
      !peerRef.current.destroyed &&
      localStreamRef.current
    ) {
      console.log("HYDRA: Already initialized.");
      return;
    }

    setStatus("initializing");
    setError(null);

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(
          "Camera and microphone require HTTPS. Open the HTTPS website."
        );
      }

      const localStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });

      localStreamRef.current = localStream;
      setLocalStreamVersion((v) => v + 1);

      console.log("HYDRA: Local media tracks:", {
        audio: localStream.getAudioTracks().length,
        video: localStream.getVideoTracks().length,
      });

      const mixer = new AudioMixer();

      await mixer.resume();
      mixer.connectMicrophone(localStream);
      mixerRef.current = mixer;

      const peerId =
        typeof preferredPeerId === "string" && preferredPeerId.trim()
          ? preferredPeerId.trim()
          : undefined;

      const peer = new Peer(peerId, {
        config: {
          iceServers: buildIceServers(),
        },
      });

      peerRef.current = peer;

      peer.on("open", (id) => {
        console.log("HYDRA: Peer opened:", id);

        setMyPeerId(id);
        setStatus("ready");

        try {
          sessionStorage.setItem(
            PEER_RECOVERY_KEY,
            JSON.stringify({
              peerId: id,
              savedAt: Date.now(),
            })
          );

          console.log("HYDRA: Peer recovery state saved.");
        } catch (storageError) {
          console.warn("HYDRA: Peer recovery save failed:", storageError);
        }
      });

      peer.on("error", (err) => {
        console.error("HYDRA: Peer error:", err);
        setError(err.message || String(err));
        setStatus("error");
      });

      peer.on("disconnected", () => {
        console.warn("HYDRA: PeerJS signalling server disconnected.");
      });

      peer.on("close", () => {
        console.warn("HYDRA: PeerJS instance closed.");
      });

      // Receive incoming media call.
      peer.on("call", (incomingCall) => {
        setLocalParticipantRole("B");

        console.log(
          "HYDRA: Incoming media call from:",
          incomingCall.peer
        );

        wireCall(incomingCall);

        const stream = localStreamRef.current;

        if (!stream || stream.getTracks().length === 0) {
          console.error("HYDRA: Cannot answer: local stream is missing.");

          setError(
            "Camera/microphone stream is unavailable. Re-enable permissions and initialize again."
          );

          return;
        }

        const outgoingStream = getOutgoingStream(stream);

        incomingCall.answer(outgoingStream);

        console.log("HYDRA: Incoming media call answered:", {
          audio: outgoingStream.getAudioTracks().length,
          video: outgoingStream.getVideoTracks().length,
          usingMixedTrack: true,
        });
      });

      peer.on("connection", (connection) => {
        wireDataConnection(connection);
      });

    } catch (err) {
      console.error("HYDRA: init failed:", err);

      setError(err.message || String(err));
      setStatus("error");
    }
  }, [wireCall, wireDataConnection, getOutgoingStream]);

  // Handle normal refresh and tab recovery.
  useEffect(() => {
    try {
      const navigation = performance.getEntriesByType("navigation")[0];
      const navigationType = navigation?.type;
      const wasDiscarded = document.wasDiscarded === true;

      const isNormalBrowserReload =
        navigationType === "reload" && !wasDiscarded;

      console.log(
        "HYDRA navigation:",
        navigationType,
        "wasDiscarded:",
        wasDiscarded
      );

      if (isNormalBrowserReload) {
        console.log("HYDRA: Normal browser refresh detected. Clearing session.");

        sessionStorage.removeItem(PEER_RECOVERY_KEY);

        recoveryInitRef.current = false;

        setMyPeerId(null);
        setRemoteStream(null);
        setUsingMixedTrack(false);
        setStatus("idle");

        return;
      }

      const saved = sessionStorage.getItem(PEER_RECOVERY_KEY);

      if (!saved) return;

      const snapshot = JSON.parse(saved);

      const validRecovery =
        typeof snapshot?.peerId === "string" &&
        snapshot.peerId.trim().length > 0 &&
        Number.isFinite(snapshot.savedAt) &&
        Date.now() - snapshot.savedAt <= PEER_RECOVERY_MS;

      if (!validRecovery) {
        console.log("HYDRA: Saved recovery expired or invalid.");
        sessionStorage.removeItem(PEER_RECOVERY_KEY);
        return;
      }

      console.log("HYDRA: Valid recovery found:", snapshot.peerId);

      setMyPeerId(snapshot.peerId);

      if (!recoveryInitRef.current) {
        recoveryInitRef.current = true;

        console.log("HYDRA: Restoring camera, microphone and PeerJS...");
        init(snapshot.peerId);
      }
    } catch (err) {
      console.warn("HYDRA: Recovery handling failed:", err);
    }
  }, [init]);

  // Save peer state when the tab becomes hidden.
  useEffect(() => {
    const savePeerRecovery = () => {
      try {
        if (manualReloadRef.current || !myPeerId) return;

        sessionStorage.setItem(
          PEER_RECOVERY_KEY,
          JSON.stringify({
            peerId: myPeerId,
            savedAt: Date.now(),
          })
        );

        console.log("HYDRA: Peer recovery state refreshed.");
      } catch (err) {
        console.warn("HYDRA: Peer recovery save failed:", err);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        savePeerRecovery();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", savePeerRecovery);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", savePeerRecovery);
    };
  }, [myPeerId]);

  // Start an outgoing media call.
  const callPeer = useCallback((remotePeerId) => {
    if (!peerRef.current || !localStreamRef.current) {
      setError("Initialize your camera and microphone before calling.");
      return;
    }

    if (!remotePeerId || !remotePeerId.trim()) {
      setError("Enter a valid remote Peer ID.");
      return;
    }

    const localStream = localStreamRef.current;

    if (localStream.getTracks().length === 0) {
      setError("Camera/microphone stream is unavailable.");
      return;
    }

    setLocalParticipantRole("A");
    setStatus("calling");
    setError(null);

    const outgoingStream = getOutgoingStream(localStream);

    console.log("HYDRA: Starting outgoing media call:", remotePeerId, {
      audio: outgoingStream.getAudioTracks().length,
      video: outgoingStream.getVideoTracks().length,
      usingMixedTrack: true,
    });

    const call = peerRef.current.call(remotePeerId, outgoingStream);

    if (!call) {
      setError("PeerJS could not create the media call. Check the Peer ID.");
      return;
    }

    wireCall(call);

    const connection = peerRef.current.connect(remotePeerId);
    wireDataConnection(connection);

  }, [wireCall, wireDataConnection, getOutgoingStream]);

  // Send data over PeerJS data connection.
  const sendData = useCallback((data) => {
    const connection = dataConnectionRef.current;

    if (!connection) {
      console.warn("HYDRA: No data connection available.");
      return false;
    }

    if (connection.open) {
      try {
        connection.send(data);
        return true;
      } catch (err) {
        console.error("HYDRA: Data send failed:", err);
        return false;
      }
    }

    connection.once("open", () => {
      if (
        dataConnectionRef.current === connection &&
        connection.open
      ) {
        connection.send(data);
      }
    });

    return false;
  }, []);

  // Hang up.
  const hangUp = useCallback(() => {
    callRef.current?.close();
    callRef.current = null;

    dataConnectionRef.current?.close();
    dataConnectionRef.current = null;

    setDataMessage(null);
    setLocalParticipantRole(null);
    setStatus("ready");
    setRemoteStream(null);
    setUsingMixedTrack(false);
  }, []);

  // Mute/unmute microphone.
  const toggleMic = useCallback(() => {
    setMicMuted((prev) => {
      const next = !prev;
      mixerRef.current?.setMicMuted(next);
      return next;
    });
  }, []);

  // Play TTS through AudioMixer.
  const speak = useCallback(async (arrayBuffer) => {
    if (!mixerRef.current) {
      throw new Error(
        "Initialize camera/microphone before speaking. AudioMixer is not ready."
      );
    }

    await mixerRef.current.resume();

    console.log("HYDRA: Sending TTS through AudioMixer:", {
      bytes: arrayBuffer?.byteLength || 0,
      audioContextState: mixerRef.current.audioContext.state,
    });

    return mixerRef.current.enqueueTTS(arrayBuffer);
  }, []);

  // Cleanup.
  useEffect(() => {
    return () => {
      callRef.current?.close();
      dataConnectionRef.current?.close();
      peerRef.current?.destroy();
      mixerRef.current?.close();

      localStreamRef.current
        ?.getTracks()
        .forEach((track) => track.stop());
    };
  }, []);

  return {
    status,
    error,
    myPeerId,
    remoteStream,
    micMuted,
    usingMixedTrack,
    localStream: localStreamRef.current,
    localStreamVersion,
    init,
    callPeer,
    hangUp,
    toggleMic,
    speak,
    sendData,
    dataMessage,
    localParticipantRole,
  };
}
