import { Injectable, OnDestroy, inject, signal } from '@angular/core';
import type { SocketUnsubscribe } from '@raymondfox/ts-toolbox/socket/browser';
import { SignalingSocketService } from '../../services/signaling-socket.service';
import type { GamepadState } from '../models/gamepad.models';

export type TransportMode = 'lan' | 'p2p' | 'turn' | 'unknown';

export interface GuestWebRtcStats {
  iceState: string;
  peerState: string;
  dataChannelState: string;
  transportMode: TransportMode;
  turnWarning: string | null;
  rttMs: number | null;
  fps: number;
  bitrateKbps: number;
  resolution: string;
  hasVideo: boolean;
  hasAudio: boolean;
}

const INITIAL_STATS: GuestWebRtcStats = {
  iceState: 'new',
  peerState: 'waiting',
  dataChannelState: 'closed',
  transportMode: 'unknown',
  turnWarning: null,
  rttMs: null,
  fps: 0,
  bitrateKbps: 0,
  resolution: '--',
  hasVideo: false,
  hasAudio: false,
};

const FALLBACK_STUN_SERVERS: RTCIceServer[] = [
  {
    urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'],
  },
];

const TURN_REPORT_INTERVAL_MS = 10_000;

@Injectable({ providedIn: 'root' })
export class WebRtcGuestService implements OnDestroy {
  private readonly signaling = inject(SignalingSocketService);

  private pc: RTCPeerConnection | null = null;
  private videoReceiver:
    | (RTCRtpReceiver & {
        playoutDelayHint?: number;
        jitterBufferTarget?: number;
      })
    | null = null;
  private lastAppliedJitterMs = 0;
  private dataChannel: RTCDataChannel | null = null;
  private signalUnsub: SocketUnsubscribe | null = null;
  private quotaExceededUnsub: SocketUnsubscribe | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private activeSessionId: string | null = null;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private iceServersPromise: Promise<RTCIceServer[]> | null = null;
  private lastBytesReceived = 0;
  private lastStatsTimestamp = 0;
  private lastRelayTotalBytes = 0;
  private pendingRelayBytesToReport = 0;
  private lastRelayReportAt = 0;

  readonly remoteStream = signal<MediaStream | null>(null);
  readonly stats = signal<GuestWebRtcStats>({ ...INITIAL_STATS });

  attachToSession(sessionId: string): void {
    if (this.activeSessionId === sessionId && this.signalUnsub) {
      return;
    }
    this.detach();
    this.activeSessionId = sessionId;
    this.stats.set({ ...INITIAL_STATS, peerState: 'waiting_offer' });
    this.iceServersPromise = this.fetchIceServers(sessionId);

    this.quotaExceededUnsub = this.signaling.on<{ reason?: string }>(
      'turn:quota-exceeded',
      (msg) => {
        this.stats.update((s) => ({
          ...s,
          turnWarning:
            msg?.reason ??
            'Limite mensal do TURN atingido — relay encerrado automaticamente.',
        }));
      },
    );

    this.signalUnsub = this.signaling.on<{
      sessionId: string;
      fromRole: string;
      signalType: 'offer' | 'answer' | 'ice-candidate';
      payload: unknown;
    }>('webrtc:signal', (msg) => {
      if (msg.sessionId !== this.activeSessionId) {
        return;
      }
      if (msg.signalType === 'offer') {
        void this.handleOffer(msg.payload as RTCSessionDescriptionInit);
      } else if (msg.signalType === 'ice-candidate') {
        void this.handleRemoteIceCandidate(msg.payload as RTCIceCandidateInit);
      }
    });
  }

  sendGamepadState(state: GamepadState): boolean {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
      return false;
    }
    try {
      this.dataChannel.send(JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }

  detach(): void {
    this.flushPendingRelayUsage();
    this.stopStatsPolling();
    this.signalUnsub?.();
    this.signalUnsub = null;
    this.quotaExceededUnsub?.();
    this.quotaExceededUnsub = null;
    this.activeSessionId = null;
    this.iceServersPromise = null;
    this.pendingRemoteCandidates = [];

    if (this.dataChannel) {
      try {
        this.dataChannel.close();
      } catch {}
      this.dataChannel = null;
    }

    if (this.pc) {
      try {
        this.pc.close();
      } catch {}
      this.pc = null;
    }

    this.remoteStream.set(null);
    this.stats.set({ ...INITIAL_STATS });
  }

  private async handleOffer(offer: RTCSessionDescriptionInit): Promise<void> {
    this.closePeerOnly();

    const pendingIce = this.iceServersPromise;
    this.iceServersPromise = null;
    const iceServers = pendingIce
      ? await pendingIce
      : this.activeSessionId
        ? await this.fetchIceServers(this.activeSessionId)
        : FALLBACK_STUN_SERVERS;

    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    const stream = new MediaStream();
    this.remoteStream.set(stream);

    pc.ontrack = (event) => {
      // Adaptive jitter buffer starts at 35ms and scales dynamically with measured RTT
      const receiver = event.receiver as RTCRtpReceiver & {
        playoutDelayHint?: number;
        jitterBufferTarget?: number;
      };
      if (event.track.kind === 'video') {
        this.videoReceiver = receiver;
        this.applyAdaptiveJitterBuffer(null);
      }

      if (event.streams && event.streams[0]) {
        for (const track of event.streams[0].getTracks()) {
          if (!stream.getTrackById(track.id)) {
            stream.addTrack(track);
          }
        }
      } else if (!stream.getTrackById(event.track.id)) {
        stream.addTrack(event.track);
      }
      // Trigger Angular signal update with fresh MediaStream wrapper reference
      this.remoteStream.set(new MediaStream(stream.getTracks()));
      this.stats.update((s) => ({
        ...s,
        hasVideo: stream.getVideoTracks().length > 0,
        hasAudio: stream.getAudioTracks().length > 0,
      }));
    };

    pc.ondatachannel = (event) => {
      if (event.channel.label === 'gamepad') {
        this.bindDataChannel(event.channel);
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate && this.activeSessionId) {
        this.signaling.sendEvent('webrtc:signal', {
          sessionId: this.activeSessionId,
          signalType: 'ice-candidate',
          payload: event.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      this.stats.update((s) => ({ ...s, iceState: pc.iceConnectionState }));
    };

    pc.onconnectionstatechange = () => {
      this.stats.update((s) => ({ ...s, peerState: pc.connectionState }));
    };

    try {
      await pc.setRemoteDescription(new RTCSessionDescription(offer));

      for (const candidate of this.pendingRemoteCandidates) {
        await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      }
      this.pendingRemoteCandidates = [];

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      if (this.activeSessionId) {
        this.signaling.sendEvent('webrtc:signal', {
          sessionId: this.activeSessionId,
          signalType: 'answer',
          payload: pc.localDescription?.toJSON() ?? answer,
        });
      }

      this.startStatsPolling();
    } catch {
      this.stats.update((s) => ({ ...s, peerState: 'failed' }));
    }
  }

  private async handleRemoteIceCandidate(
    candidate: RTCIceCandidateInit,
  ): Promise<void> {
    if (!candidate?.candidate) {
      return;
    }
    if (!this.pc || !this.pc.remoteDescription) {
      this.pendingRemoteCandidates.push(candidate);
      return;
    }
    await this.pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
  }

  private bindDataChannel(channel: RTCDataChannel): void {
    this.dataChannel = channel;
    const sync = () => {
      this.stats.update((s) => ({ ...s, dataChannelState: channel.readyState }));
    };
    sync();
    channel.onopen = sync;
    channel.onclose = sync;
    channel.onerror = sync;
  }

  private startStatsPolling(): void {
    this.stopStatsPolling();
    this.lastBytesReceived = 0;
    this.lastStatsTimestamp = 0;
    this.lastRelayTotalBytes = 0;
    this.pendingRelayBytesToReport = 0;
    this.lastRelayReportAt = Date.now();

    this.statsTimer = setInterval(() => {
      void this.collectStats();
    }, 1000);
  }

  private stopStatsPolling(): void {
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  private async fetchIceServers(sessionId: string): Promise<RTCIceServer[]> {
    try {
      const res = await this.signaling.request<{
        iceServers?: RTCIceServer[];
      }>('webrtc:get-ice-servers', { sessionId }, 6000);
      if (res?.iceServers && res.iceServers.length > 0) {
        return res.iceServers;
      }
    } catch {}
    return FALLBACK_STUN_SERVERS;
  }

  private flushPendingRelayUsage(): void {
    if (!this.activeSessionId || this.pendingRelayBytesToReport <= 0) {
      return;
    }
    const deltaBytes = this.pendingRelayBytesToReport;
    this.pendingRelayBytesToReport = 0;
    this.lastRelayReportAt = Date.now();
    this.signaling.sendEvent('webrtc:turn-usage', {
      sessionId: this.activeSessionId,
      deltaBytes,
    });
  }

  private async collectStats(): Promise<void> {
    if (!this.pc) return;
    try {
      const report = await this.pc.getStats();
      let rttMs: number | null = null;
      let fps = 0;
      let bitrateKbps = 0;
      let resolution = this.stats().resolution;
      let transportMode: TransportMode = this.stats().transportMode;

      const candidateTypes = new Map<string, string>();
      let selectedPair: {
        localCandidateId?: string;
        remoteCandidateId?: string;
        bytesReceived?: number;
        bytesSent?: number;
        currentRoundTripTime?: number;
        nominated?: boolean;
        state?: string;
      } | null = null;

      report.forEach((stat) => {
        if (stat.type === 'local-candidate' || stat.type === 'remote-candidate') {
          if (typeof stat.id === 'string' && typeof stat.candidateType === 'string') {
            candidateTypes.set(stat.id, stat.candidateType);
          }
        }
        if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
          if (!selectedPair || stat.nominated) {
            selectedPair = stat;
          }
        }
        if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
          if (typeof stat.framesPerSecond === 'number') {
            fps = Math.round(stat.framesPerSecond);
          }
          if (stat.frameWidth && stat.frameHeight) {
            resolution = `${stat.frameWidth}x${stat.frameHeight}`;
          }
          if (typeof stat.bytesReceived === 'number' && typeof stat.timestamp === 'number') {
            if (this.lastStatsTimestamp > 0 && stat.timestamp > this.lastStatsTimestamp) {
              const dtSec = (stat.timestamp - this.lastStatsTimestamp) / 1000;
              const deltaBytes = Math.max(0, stat.bytesReceived - this.lastBytesReceived);
              bitrateKbps = Math.round(((deltaBytes * 8) / dtSec) / 1000);
            }
            this.lastBytesReceived = stat.bytesReceived;
            this.lastStatsTimestamp = stat.timestamp;
          }
        }
      });

      if (selectedPair) {
        const pair = selectedPair as {
          localCandidateId?: string;
          remoteCandidateId?: string;
          bytesReceived?: number;
          bytesSent?: number;
          currentRoundTripTime?: number;
        };
        if (typeof pair.currentRoundTripTime === 'number') {
          rttMs = Math.round(pair.currentRoundTripTime * 1000);
        }
        const localType = pair.localCandidateId
          ? candidateTypes.get(pair.localCandidateId)
          : undefined;
        const remoteType = pair.remoteCandidateId
          ? candidateTypes.get(pair.remoteCandidateId)
          : undefined;

        if (localType === 'relay' || remoteType === 'relay') {
          transportMode = 'turn';
          const totalRelayBytes =
            (typeof pair.bytesReceived === 'number' ? pair.bytesReceived : 0) +
            (typeof pair.bytesSent === 'number' ? pair.bytesSent : 0);
          if (this.lastRelayTotalBytes > 0 && totalRelayBytes > this.lastRelayTotalBytes) {
            this.pendingRelayBytesToReport += totalRelayBytes - this.lastRelayTotalBytes;
          }
          this.lastRelayTotalBytes = totalRelayBytes;

          if (
            this.pendingRelayBytesToReport > 0 &&
            Date.now() - this.lastRelayReportAt >= TURN_REPORT_INTERVAL_MS
          ) {
            this.flushPendingRelayUsage();
          }
        } else if (
          localType === 'srflx' ||
          remoteType === 'srflx' ||
          localType === 'prflx' ||
          remoteType === 'prflx'
        ) {
          transportMode = 'p2p';
        } else if (localType === 'host' && remoteType === 'host') {
          transportMode = 'lan';
        }
      }

      if (rttMs !== null) {
        this.applyAdaptiveJitterBuffer(rttMs);
      }

      this.stats.update((s) => ({
        ...s,
        transportMode,
        rttMs: rttMs ?? s.rttMs,
        fps,
        bitrateKbps,
        resolution,
      }));
    } catch {}
  }

  private applyAdaptiveJitterBuffer(rttMs: number | null): void {
    const receiver = this.videoReceiver;
    if (!receiver) {
      return;
    }
    // Keep 20ms on LAN, ~45ms on regional fiber, and ~0.85*RTT (up to 130ms) on long-haul
    // internet links so NACK retransmissions recover cleanly instead of dropping frames.
    const targetMs =
      rttMs === null
        ? 35
        : rttMs <= 20
          ? 20
          : rttMs <= 60
            ? 45
            : Math.min(130, Math.max(65, Math.round(rttMs * 0.85)));

    if (Math.abs(targetMs - this.lastAppliedJitterMs) < 10) {
      return;
    }
    this.lastAppliedJitterMs = targetMs;
    try {
      if ('playoutDelayHint' in receiver) {
        receiver.playoutDelayHint = targetMs / 1000;
      }
      if ('jitterBufferTarget' in receiver) {
        receiver.jitterBufferTarget = targetMs;
      }
    } catch {}
  }

  private closePeerOnly(): void {
    this.flushPendingRelayUsage();
    this.stopStatsPolling();
    this.videoReceiver = null;
    this.lastAppliedJitterMs = 0;
    if (this.dataChannel) {
      try {
        this.dataChannel.close();
      } catch {}
      this.dataChannel = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {}
      this.pc = null;
    }
    this.pendingRemoteCandidates = [];
  }

  ngOnDestroy(): void {
    this.detach();
  }
}
