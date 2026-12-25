import { Injectable, OnDestroy, inject, signal } from '@angular/core';
import type { SocketUnsubscribe } from '@raymondfox/ts-toolbox/socket/browser';
import { SignalingSocketService } from '../../services/signaling-socket.service';
import type { GamepadState } from '../models/gamepad.models';

export interface GuestWebRtcStats {
  iceState: string;
  peerState: string;
  dataChannelState: string;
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
  rttMs: null,
  fps: 0,
  bitrateKbps: 0,
  resolution: '--',
  hasVideo: false,
  hasAudio: false,
};

@Injectable({ providedIn: 'root' })
export class WebRtcGuestService implements OnDestroy {
  private readonly signaling = inject(SignalingSocketService);

  private pc: RTCPeerConnection | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private signalUnsub: SocketUnsubscribe | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private activeSessionId: string | null = null;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private lastBytesReceived = 0;
  private lastStatsTimestamp = 0;

  readonly remoteStream = signal<MediaStream | null>(null);
  readonly stats = signal<GuestWebRtcStats>({ ...INITIAL_STATS });

  attachToSession(sessionId: string): void {
    if (this.activeSessionId === sessionId && this.signalUnsub) {
      return;
    }
    this.detach();
    this.activeSessionId = sessionId;
    this.stats.set({ ...INITIAL_STATS, peerState: 'waiting_offer' });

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
    this.stopStatsPolling();
    this.signalUnsub?.();
    this.signalUnsub = null;
    this.activeSessionId = null;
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

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    const stream = new MediaStream();
    this.remoteStream.set(stream);

    pc.ontrack = (event) => {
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

  private async collectStats(): Promise<void> {
    if (!this.pc) return;
    try {
      const report = await this.pc.getStats();
      let rttMs: number | null = null;
      let fps = 0;
      let bitrateKbps = 0;
      let resolution = this.stats().resolution;

      report.forEach((stat) => {
        if (
          stat.type === 'candidate-pair' &&
          stat.state === 'succeeded' &&
          typeof stat.currentRoundTripTime === 'number'
        ) {
          rttMs = Math.round(stat.currentRoundTripTime * 1000);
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

      this.stats.update((s) => ({
        ...s,
        rttMs: rttMs ?? s.rttMs,
        fps,
        bitrateKbps,
        resolution,
      }));
    } catch {}
  }

  private closePeerOnly(): void {
    this.stopStatsPolling();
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
