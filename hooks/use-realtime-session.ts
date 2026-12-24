import { useState, useEffect, useCallback, useRef } from "react";
import {
  RealtimeSession,
  RealtimeSessionParticipant,
  LiveMediaMode,
  LiveChatMessage,
} from "../lib/extension-types";
import { idb } from "../lib/db";
import { trackEvent } from "../lib/analytics";
import { useAuth } from "@/components/auth/AuthContext";
import { isStoredRealtimeSession } from "@/lib/local-record-policy";

// Simple in-memory chat rate limit: max 5 messages per 10 seconds per user.
// Prevents chat spam in the local-only demo. Real deployment would do this
// server-side.
const CHAT_RATE_LIMIT = { max: 5, windowMs: 10_000 };
const chatTimestamps = new Map<string, number[]>();

export function useRealtimeSession(sessionId: string | null) {
  const [session, setSession] = useState<RealtimeSession | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  // Each hook instance owns its request sequence; one component must not
  // cancel another component's session read.
  const requestIdRef = useRef(0);
  // Phase 2: real user ID for session ownership. Never use the shared "me"
  // fallback to expose another guest's device-local records.
  const { user } = useAuth();
  const currentUserId = user?.uid ?? null;
  const currentUserIdRef = useRef(currentUserId);
  const sessionIdRef = useRef(sessionId);
  const sessionRef = useRef(session);

  // Keep the latest committed identity available to callbacks that were
  // captured before an account or session change. The session ref itself is
  // updated by each read/write below, avoiding a stale render overwriting a
  // newer durable update.
  useEffect(() => {
    currentUserIdRef.current = currentUserId;
    sessionIdRef.current = sessionId;
  }, [currentUserId, sessionId]);

  const fetchSession = useCallback(async () => {
    // Invalidate the previous read even when the new session ID is null.
    const requestId = ++requestIdRef.current;
    if (!sessionId || !currentUserId) {
      sessionRef.current = null;
      setSession(null);
      setIsLoading(false);
      setError(sessionId ? "Sign in or start a local session to view this session." : null);
      return;
    }
    try {
      setIsLoading(true);
      setError(null);
      const stored = await idb.getStrict<RealtimeSession>("realtime_sessions", sessionId);
      if (requestId !== requestIdRef.current) return; // superseded
      if (currentUserIdRef.current !== currentUserId || sessionIdRef.current !== sessionId) return;
      if (!stored) {
        sessionRef.current = null;
        setSession(null);
        setError("Session not found on this device.");
        return;
      }
      if (!isStoredRealtimeSession(stored) || stored.id !== sessionId) {
        sessionRef.current = null;
        setSession(null);
        setError("This cached session is malformed or does not match the requested session.");
        return;
      }
      if (stored.hostUserId !== currentUserId) {
        sessionRef.current = null;
        setSession(null);
        setError("You do not have access to this session on this device.");
        return;
      }
      sessionRef.current = stored;
      setSession(stored);
    } catch (err: unknown) {
      if (requestId !== requestIdRef.current) return; // superseded
      sessionRef.current = null;
      setSession(null);
      const message = err instanceof Error ? err.message : String(err);
      setError(message || "Failed to load real-time session");
    } finally {
      if (requestId === requestIdRef.current) setIsLoading(false);
    }
  }, [sessionId, currentUserId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- legitimate session lifecycle: load the real-time session from IDB on mount / sessionId change; refactoring to derived state would change behavior (fetchSession drives async IDB reads + error/loading state).
    fetchSession();
    return () => {
      // A late IndexedDB result must not update an unmounted or replaced hook.
      requestIdRef.current += 1;
    };
  }, [fetchSession]);

  const assertSessionAccess = () => {
    const activeSession = sessionRef.current;
    if (
      !currentUserIdRef.current ||
      !activeSession ||
      activeSession.hostUserId !== currentUserIdRef.current ||
      sessionIdRef.current !== activeSession.id
    ) {
      throw new Error("You do not have access to this session on this device.");
    }
  };

  const persist = async (updated: RealtimeSession) => {
    if (!session) throw new Error("You do not have access to this session on this device.");
    assertSessionAccess();
    if (
      updated.id !== sessionRef.current?.id ||
      updated.hostUserId !== currentUserIdRef.current
    ) {
      throw new Error("The session changed before this update could be saved.");
    }
    await idb.putStrict("realtime_sessions", updated);
    // Do not render a stale write if the account or session changed while
    // the durable transaction was in flight.
    if (
      sessionRef.current?.id === updated.id &&
      currentUserIdRef.current === updated.hostUserId &&
      sessionIdRef.current === updated.id
    ) {
      sessionRef.current = updated;
      setSession(updated);
    }
  };

  const joinSession = async (participant: RealtimeSessionParticipant) => {
    if (!session) throw new Error("You do not have access to this session on this device.");
    assertSessionAccess();
    const updated: RealtimeSession = {
      ...session,
      participants: {
        ...session.participants,
        [participant.userId]: participant,
      },
      chatMessages: [
        ...(session.chatMessages ?? []),
        {
          id: `sys-${crypto.randomUUID()}`,
          senderId: "system",
          senderName: "System",
          content: `${participant.displayName} joined the session.`,
          createdAt: Date.now(),
          isSystem: true,
        },
      ],
      updatedAt: Date.now(),
    };
    await persist(updated);
    void trackEvent("live_session_joined", { sessionId: session.id, userId: participant.userId });
  };

  const navigateNode = async (nodeId: string) => {
    if (!session) throw new Error("You do not have access to this session on this device.");
    assertSessionAccess();
    const updated: RealtimeSession = {
      ...session,
      activeNodeId: nodeId,
      updatedAt: Date.now(),
    };
    await persist(updated);
  };

  /**
   * Switches the host's active media source. Only ONE mode can be active
   * at a time (browser limitation: getDisplayMedia and getUserMedia can't
   * both run cleanly). Switching stops the previous stream and starts the
   * new one.
   *
   * The actual MediaStream capture happens in the RealtimeSessionView
   * component (it owns the <video> / <audio> refs). This hook records the
   * intent in the device-local session; it does not establish a network stream.
   */
  const setMediaMode = async (mode: LiveMediaMode, peerScreenSharerId?: string) => {
    if (!session) throw new Error("You do not have access to this session on this device.");
    assertSessionAccess();
    const updated: RealtimeSession = {
      ...session,
      mediaMode: mode,
      peerScreenSharerId: mode === "peer-screen" ? peerScreenSharerId : undefined,
      updatedAt: Date.now(),
    };
    await persist(updated);
  };

  /**
   * Grants microphone permission to a participant. Host only.
   * The participant can then unmute themselves and speak.
   */
  const grantMic = async (participantId: string, granted: boolean) => {
    if (!session) throw new Error("You do not have access to this session on this device.");
    assertSessionAccess();
    const participant = session.participants[participantId];
    if (!participant) return;
    const updated: RealtimeSession = {
      ...session,
      participants: {
        ...session.participants,
        [participantId]: {
          ...participant,
          canSpeak: granted,
          // Revoking permission also forces mute.
          isMuted: granted ? participant.isMuted : true,
        },
      },
      chatMessages: [
        ...(session.chatMessages ?? []),
        {
          id: `sys-${crypto.randomUUID()}`,
          senderId: "system",
          senderName: "System",
          content: granted
            ? `${participant.displayName} was granted microphone access.`
            : `${participant.displayName}'s microphone access was revoked.`,
          createdAt: Date.now(),
          isSystem: true,
        },
      ],
      updatedAt: Date.now(),
    };
    await persist(updated);
    if (granted) {
      void trackEvent("live_session_mic_granted", { sessionId: session.id, participantId });
    }
  };

  /**
   * Self-mute toggle. A participant with canSpeak=true can mute/unmute
   * themselves. A participant without canSpeak cannot unmute.
   */
  const setMuted = async (participantId: string, muted: boolean) => {
    if (!session) throw new Error("You do not have access to this session on this device.");
    assertSessionAccess();
    const participant = session.participants[participantId];
    if (!participant) return;
    if (!participant.canSpeak && !muted) {
      throw new Error("You don't have microphone permission. Ask the host to grant it.");
    }
    const updated: RealtimeSession = {
      ...session,
      participants: {
        ...session.participants,
        [participantId]: { ...participant, isMuted: muted },
      },
      updatedAt: Date.now(),
    };
    await persist(updated);
  };

  /**
   * Sends a chat message. Rate-limited per user (5 msgs / 10s) to prevent
   * spam in the local-only demo. System messages bypass the limit.
   */
  const sendChat = async (senderId: string, senderName: string, content: string) => {
    if (!session) throw new Error("You do not have access to this session on this device.");
    assertSessionAccess();
    const trimmed = content.trim();
    if (!trimmed) return;
    if (trimmed.length > 500) {
      throw new Error("Message too long (max 500 chars).");
    }
    // Rate limit check.
    const now = Date.now();
    const recent = (chatTimestamps.get(senderId) ?? []).filter(
      (t) => now - t < CHAT_RATE_LIMIT.windowMs,
    );
    if (recent.length >= CHAT_RATE_LIMIT.max) {
      throw new Error("You're sending messages too fast. Wait a moment.");
    }
    recent.push(now);
    chatTimestamps.set(senderId, recent);

    const msg: LiveChatMessage = {
      id: `msg-${crypto.randomUUID()}`,
      senderId,
      senderName,
      content: trimmed,
      createdAt: now,
    };
    const updated: RealtimeSession = {
      ...session,
      chatMessages: [...(session.chatMessages ?? []), msg],
      updatedAt: now,
    };
    await persist(updated);
  };

  return {
    // Hide the previous account's session while a new account load is pending.
    session:
      session &&
      currentUserId &&
      session.id === sessionId &&
      session.hostUserId === currentUserId
        ? session
        : null,
    isLoading,
    error,
    joinSession,
    navigateNode,
    setMediaMode,
    grantMic,
    setMuted,
    sendChat,
    refresh: fetchSession,
  };
}
