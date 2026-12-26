import { Injectable, OnDestroy, computed, inject, signal } from '@angular/core';
import type { SocketUnsubscribe } from '@raymondfox/ts-toolbox/socket/browser';
import { SignalingSocketService } from '../../services/signaling-socket.service';
import { WebRtcGuestService } from './webrtc-guest.service';

export type GuestPhase =
  | 'idle'
  | 'connecting'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'closed'
  | 'error';

export interface GuestSessionView {
  sessionId: string;
  inviteCode: string;
  hostName: string;
  gameTitle: string;
  hostOnline: boolean;
  status: string;
}

function resolveDefaultApiOrigin(): string {
  if (typeof window === 'undefined') {
    return 'http://127.0.0.1:3840';
  }
  const { origin, protocol, hostname, port } = window.location;
  if (port === '4200') {
    return `${protocol}//${hostname}:3840`;
  }
  return origin;
}

function toWebSocketUrl(origin: string, wsPath = '/ws'): string {
  const clean = origin.replace(/\/+$/, '');
  if (clean.startsWith('https://')) {
    return `${clean.replace('https://', 'wss://')}${wsPath}`;
  }
  return `${clean.replace('http://', 'ws://')}${wsPath}`;
}

@Injectable({ providedIn: 'root' })
export class GuestSessionService implements OnDestroy {
  private readonly signaling = inject(SignalingSocketService);
  private readonly webrtc = inject(WebRtcGuestService);
  private unsubs: SocketUnsubscribe[] = [];

  readonly apiOrigin = signal<string>(resolveDefaultApiOrigin());
  readonly inviteCode = signal<string>('');
  readonly guestName = signal<string>('Convidado');
  readonly phase = signal<GuestPhase>('idle');
  readonly session = signal<GuestSessionView | null>(null);
  readonly guestToken = signal<string | null>(null);
  readonly statusMessage = signal<string | null>(null);
  readonly lastRttMs = signal<number | null>(null);
  readonly hostOnline = signal<boolean>(true);

  readonly socketState = this.signaling.state;
  readonly isReconnecting = computed(() => this.socketState() === 'reconnecting');

  prefillFromLocation(): void {
    if (typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const invite = params.get('invite');
    if (invite) {
      this.inviteCode.set(invite.toUpperCase().replace(/[^A-Z0-9-]/g, ''));
    }
  }

  async requestJoin(): Promise<void> {
    const cleanCode = this.inviteCode()
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    const cleanName = this.guestName().trim() || 'Convidado';

    if (cleanCode.length < 4) {
      this.phase.set('error');
      this.statusMessage.set('Informe um codigo de convite valido.');
      return;
    }

    this.cleanupSocket();
    this.phase.set('connecting');
    this.statusMessage.set('Conectando ao servidor do Host...');
    this.lastRttMs.set(null);

    try {
      const wsUrl = toWebSocketUrl(this.apiOrigin(), '/ws');
      await this.signaling.connectAndWait({
        url: wsUrl,
        reconnect: true,
        onOpen: () => {
          const current = this.session();
          const token = this.guestToken();
          if (this.phase() === 'approved' && current && token) {
            void this.resumeApprovedGuest(current.sessionId, token);
          }
        },
      });

      this.bindListeners();

      const res = await this.signaling.request<{
        ok: boolean;
        status: string;
        session: GuestSessionView;
      }>('guest:join-request', {
        inviteCode: cleanCode,
        guestName: cleanName,
      });

      this.session.set(res.session);
      this.hostOnline.set(res.session.hostOnline);
      this.phase.set('pending_approval');
      this.statusMessage.set('Pedido enviado! Aguardando aprovacao do Host.');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.phase.set('error');
      this.statusMessage.set(msg);
      this.cleanupSocket();
    }
  }

  async measurePing(): Promise<number | null> {
    if (this.socketState() !== 'connected') {
      return null;
    }
    try {
      const started = performance.now();
      await this.signaling.request<{ pong: boolean }>('ping', {}, 4000);
      const rtt = Math.max(1, Math.round(performance.now() - started));
      this.lastRttMs.set(rtt);
      return rtt;
    } catch {
      return null;
    }
  }

  leave(): void {
    const sessionId = this.session()?.sessionId;
    if (sessionId && this.socketState() === 'connected') {
      this.signaling.sendEvent('guest:leave', { sessionId });
    }
    this.webrtc.detach();
    this.cleanupSocket();
    this.session.set(null);
    this.guestToken.set(null);
    this.lastRttMs.set(null);
    this.phase.set('idle');
    this.statusMessage.set(null);
  }

  private async resumeApprovedGuest(
    sessionId: string,
    guestToken: string,
  ): Promise<void> {
    try {
      const res = await this.signaling.request<{
        ok: boolean;
        session: GuestSessionView;
      }>('guest:resume', { sessionId, guestToken });
      if (res?.session) {
        this.session.set(res.session);
        this.hostOnline.set(res.session.hostOnline);
      }
    } catch {
      this.webrtc.detach();
      this.phase.set('closed');
      this.statusMessage.set('A conexao com a sessao expirou. Entre novamente.');
      this.cleanupSocket();
    }
  }

  private bindListeners(): void {
    this.clearListeners();

    this.unsubs.push(
      this.signaling.on<{ session: GuestSessionView; guestToken: string }>(
        'session:approved',
        (payload) => {
          this.session.set(payload.session);
          this.hostOnline.set(payload.session.hostOnline);
          this.guestToken.set(payload.guestToken);
          this.webrtc.attachToSession(payload.session.sessionId);
          this.phase.set('approved');
          this.statusMessage.set('Aprovado pelo Host! Conectado como Jogador 2.');
          void this.measurePing();
        },
      ),
    );

    this.unsubs.push(
      this.signaling.on<{ reason?: string }>('session:rejected', (payload) => {
        this.phase.set('rejected');
        this.statusMessage.set(
          payload.reason ?? 'Seu pedido de entrada foi recusado pelo Host.',
        );
        this.cleanupSocket();
      }),
    );

    this.unsubs.push(
      this.signaling.on<{ reason?: string }>('session:closed', (payload) => {
        this.webrtc.detach();
        this.phase.set('closed');
        this.statusMessage.set(
          payload.reason ?? 'A sessao foi encerrada pelo Host.',
        );
        this.cleanupSocket();
      }),
    );

    this.unsubs.push(
      this.signaling.on<{ role: string; session: GuestSessionView }>(
        'session:peer-disconnected',
        (payload) => {
          this.session.set(payload.session);
          if (payload.role === 'host') {
            this.hostOnline.set(false);
            this.statusMessage.set('O Host perdeu conexao momentaneamente...');
          }
        },
      ),
    );

    this.unsubs.push(
      this.signaling.on<{ session: GuestSessionView }>(
        'session:updated',
        (payload) => {
          this.session.set(payload.session);
          this.hostOnline.set(payload.session.hostOnline);
        },
      ),
    );
  }

  private clearListeners(): void {
    for (const unsub of this.unsubs) {
      unsub();
    }
    this.unsubs = [];
  }

  private cleanupSocket(): void {
    this.clearListeners();
    this.signaling.disconnect();
  }

  ngOnDestroy(): void {
    this.cleanupSocket();
  }
}
