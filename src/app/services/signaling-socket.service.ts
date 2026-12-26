import { Injectable, OnDestroy, signal } from '@angular/core';
import {
  BrowserSocketClient,
  type ClientSocketOptions,
  type ConnectionState,
  type SocketUnsubscribe,
} from '@raymondfox/ts-toolbox/socket/browser';

export interface SignalingConnectOptions extends ClientSocketOptions {
  onOpen?: () => void;
  onClose?: (event: CloseEvent) => void;
  onReconnect?: (attempt: number) => void;
  onError?: (event: Event) => void;
}

@Injectable({ providedIn: 'root' })
export class SignalingSocketService implements OnDestroy {
  private client: BrowserSocketClient | null = null;
  private stateUnsubscribe: SocketUnsubscribe | null = null;

  readonly state = signal<ConnectionState>('disconnected');

  connect(options: SignalingConnectOptions): void {
    this.disconnect();

    this.client = new BrowserSocketClient({
      reconnect: true,
      heartbeatTimeout: 60_000,
      ...options,
    });

    this.stateUnsubscribe = this.client.onStateChange((nextState) => {
      this.state.set(nextState);
    });

    this.client.connect();
  }

  connectAndWait(
    options: SignalingConnectOptions,
    timeoutMs = 8000,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Tempo esgotado ao conectar ao Host CoLink.'));
        }
      }, timeoutMs);

      this.connect({
        ...options,
        onOpen: () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
          options.onOpen?.();
        },
        onError: (event) => {
          options.onError?.(event);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error('Nao foi possivel conectar ao WebSocket do Host.'));
          }
        },
      });
    });
  }

  disconnect(): void {
    this.stateUnsubscribe?.();
    this.stateUnsubscribe = null;

    this.client?.disconnect();
    this.client = null;
    this.state.set('disconnected');
  }

  on<T = unknown>(
    event: string,
    handler: (data: T, event: string) => void,
  ): SocketUnsubscribe {
    if (!this.client) {
      throw new Error('Signaling socket is not initialized.');
    }
    return this.client.on(event, handler);
  }

  sendEvent<T = unknown>(event: string, data?: T): boolean {
    return this.client?.sendEvent(event, data) ?? false;
  }

  request<TRes = unknown, TReq = unknown>(
    event: string,
    data?: TReq,
    timeoutMs?: number,
  ): Promise<TRes> {
    if (!this.client) {
      return Promise.reject(new Error('Signaling socket is not initialized.'));
    }
    return this.client.request<TRes, TReq>(event, data, timeoutMs);
  }

  ngOnDestroy(): void {
    this.disconnect();
  }
}
