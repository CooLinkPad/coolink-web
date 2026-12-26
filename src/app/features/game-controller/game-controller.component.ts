import {
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import {
  clampAxis,
  clampTrigger,
  createNeutralGamepadState,
  isNeutralGamepadState,
  type GamepadButtonKey,
  type GamepadState,
} from '../../core/models/gamepad.models';
import { GuestSessionService } from '../../core/services/guest-session.service';
import { WebRtcGuestService } from '../../core/services/webrtc-guest.service';

@Component({
  selector: 'app-game-controller',
  template: `
    <div
      class="relative flex h-dvh w-dvw flex-col overflow-hidden bg-slate-950 select-none"
      style="touch-action: none"
    >
      <!-- Fullscreen Game Video Background -->
      <video
        #videoEl
        autoplay
        playsinline
        [muted]="muted()"
        class="h-full w-full object-contain bg-black"
      ></video>

      <!-- Waiting for Host Stream Placeholder -->
      @if (!webrtc.stats().hasVideo) {
        <div
          class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6 text-center"
        >
          <div
            class="max-w-sm rounded-2xl border border-slate-800/90 bg-slate-900/85 p-5 backdrop-blur-md space-y-2"
          >
            <div class="flex items-center justify-center gap-2">
              <span
                class="h-2 w-2 rounded-full"
                [class]="
                  webrtc.stats().dataChannelState === 'open'
                    ? 'bg-emerald-400'
                    : 'animate-pulse bg-amber-400'
                "
              ></span>
              <span class="text-xs font-bold uppercase tracking-wider text-indigo-300">
                {{
                  webrtc.stats().dataChannelState === 'open'
                    ? 'Controle Conectado • Aguardando Video'
                    : 'Aguardando Host Iniciar Transmissao'
                }}
              </span>
            </div>
            <p class="text-xs text-slate-300">
              No CoLink Desktop, escolha a janela do jogo e clique em
              <strong>Iniciar Streaming</strong>. O controle touchscreen ja esta
              pronto abaixo!
            </p>
          </div>
        </div>
      }

      <!-- Autoplay Unblock Overlay (Mobile browsers require user tap for audio) -->
      @if (needsTapToPlay()) {
        <div
          class="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm"
        >
          <button
            type="button"
            (click)="unlockPlayback()"
            class="rounded-2xl bg-indigo-600 px-6 py-4 text-sm font-bold text-white shadow-xl active:scale-95"
          >
            Toque para Ativar Video e Audio
          </button>
        </div>
      }

      <!-- Compact Top HUD -->
      <header
        class="absolute inset-x-0 top-0 z-20 flex flex-wrap items-center justify-between gap-2 bg-gradient-to-b from-slate-950/90 via-slate-950/55 to-transparent px-3 py-2"
      >
        <div class="flex items-center gap-2">
          <span
            class="flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold"
            [class]="
              webrtc.stats().dataChannelState === 'open'
                ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-200'
                : 'border-amber-500/40 bg-amber-500/20 text-amber-200'
            "
          >
            <span
              class="h-1.5 w-1.5 rounded-full"
              [class]="
                webrtc.stats().dataChannelState === 'open'
                  ? 'bg-emerald-400'
                  : 'animate-pulse bg-amber-400'
              "
            ></span>
            {{
              webrtc.stats().dataChannelState === 'open' ? 'P2 ATIVO' : 'CONECTANDO'
            }}
          </span>

          <span class="rounded-full bg-slate-900/80 px-2 py-0.5 font-mono text-[10px] text-slate-300">
            {{ webrtc.stats().rttMs !== null ? webrtc.stats().rttMs + 'ms' : (guest.lastRttMs() !== null ? guest.lastRttMs() + 'ms' : '--') }}
            • {{ webrtc.stats().fps }}fps • {{ webrtc.stats().bitrateKbps }}kbps
          </span>

          @if (webrtc.stats().transportMode !== 'unknown') {
            <span
              class="rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase"
              [class]="
                webrtc.stats().transportMode === 'turn'
                  ? 'border-amber-400/40 bg-amber-500/20 text-amber-200'
                  : 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
              "
            >
              {{ webrtc.stats().transportMode }}
            </span>
          }

          @if (bluetoothPadDetected()) {
            <span class="rounded-full bg-indigo-500/25 border border-indigo-400/40 px-2 py-0.5 text-[10px] font-bold text-indigo-200">
              CONTROLE FISICO
            </span>
          }
        </div>

        <!-- Center Select / Start -->
        <div class="flex items-center gap-2">
          <button
            type="button"
            (pointerdown)="onBtnDown('Select', $event)"
            (pointerup)="onBtnUp($event)"
            (pointercancel)="onBtnUp($event)"
            class="rounded-full border px-3 py-1 text-[10px] font-bold uppercase tracking-wider"
            [class]="btnStyle('Select', 'slate')"
          >
            Select
          </button>
          <button
            type="button"
            (pointerdown)="onBtnDown('Start', $event)"
            (pointerup)="onBtnUp($event)"
            (pointercancel)="onBtnUp($event)"
            class="rounded-full border px-3 py-1 text-[10px] font-bold uppercase tracking-wider"
            [class]="btnStyle('Start', 'indigo')"
          >
            Start
          </button>
        </div>

        <!-- Right Utility Controls -->
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            (click)="toggleMute()"
            class="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-[11px] font-semibold text-slate-200"
          >
            {{ muted() ? 'Som OFF' : 'Som ON' }}
          </button>

          <button
            type="button"
            (click)="cycleOpacity()"
            class="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-[11px] font-semibold text-slate-200"
          >
            {{ overlayOpacity() === 0 ? 'Pad OFF' : 'Pad ' + Math.round(overlayOpacity() * 100) + '%' }}
          </button>

          <button
            type="button"
            (click)="enterFullscreenLandscape()"
            class="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-[11px] font-semibold text-slate-200"
          >
            Tela Cheia
          </button>

          <button
            type="button"
            (click)="exitSession()"
            class="rounded-lg border border-rose-500/40 bg-rose-500/20 px-2.5 py-1 text-[11px] font-bold text-rose-200"
          >
            Sair
          </button>
        </div>
      </header>

      @if (webrtc.stats().turnWarning; as turnWarn) {
        <div
          class="absolute inset-x-4 top-14 z-30 mx-auto max-w-lg rounded-xl border border-rose-500/50 bg-rose-950/90 px-4 py-2.5 text-center text-xs font-semibold text-rose-100 shadow-lg"
        >
          {{ turnWarn }}
        </div>
      }

      <!-- Multitouch Gamepad Overlay (hidden when Pad OFF / physical Xbox controller) -->
      @if (overlayOpacity() > 0) {
      <div
        class="pointer-events-none absolute inset-0 z-10 flex items-end justify-between px-3 pb-3 pt-14 sm:px-5 sm:pb-5"
        [style.opacity]="overlayOpacity()"
      >
        <!-- LEFT SIDE: LT/LB + Left Stick + D-Pad -->
        <div class="pointer-events-auto flex flex-col items-start gap-2.5">
          <!-- Shoulders Left -->
          <div class="flex items-center gap-2">
            <button
              type="button"
              (pointerdown)="onTriggerDown('left', $event)"
              (pointerup)="onTriggerUp('left', $event)"
              (pointercancel)="onTriggerUp('left', $event)"
              class="h-9 w-16 rounded-xl border text-xs font-black tracking-wider"
              [class]="
                state().triggers.left > 0.5
                  ? 'border-indigo-300 bg-indigo-500 text-white'
                  : 'border-slate-600/80 bg-slate-900/70 text-slate-200'
              "
            >
              LT
            </button>
            <button
              type="button"
              (pointerdown)="onBtnDown('LB', $event)"
              (pointerup)="onBtnUp($event)"
              (pointercancel)="onBtnUp($event)"
              class="h-9 w-16 rounded-xl border text-xs font-black tracking-wider"
              [class]="btnStyle('LB', 'slate')"
            >
              LB
            </button>
          </div>

          <div class="flex items-end gap-3">
            <!-- Left Virtual Analog Stick -->
            <div
              class="relative h-28 w-28 rounded-full border-2 border-slate-500/70 bg-slate-950/60 backdrop-blur-xs sm:h-32 sm:w-32"
              style="touch-action: none"
              (pointerdown)="onStickDown('left', $event)"
              (pointermove)="onStickMove('left', $event)"
              (pointerup)="onStickUp('left', $event)"
              (pointercancel)="onStickUp('left', $event)"
            >
              <div class="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-slate-600/40"></div>
              <div class="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-slate-600/40"></div>
              <div
                class="pointer-events-none absolute h-11 w-11 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-indigo-400 bg-indigo-500/55 shadow-lg"
                [style.left.%]="50 + state().axes.leftX * 35"
                [style.top.%]="50 - state().axes.leftY * 35"
              ></div>
            </div>

            <!-- Compact D-Pad -->
            <div class="grid w-24 grid-cols-3 gap-1">
              <div></div>
              <button
                type="button"
                (pointerdown)="onBtnDown('up', $event)"
                (pointerup)="onBtnUp($event)"
                (pointercancel)="onBtnUp($event)"
                class="h-8 rounded-lg border text-xs font-bold"
                [class]="btnStyle('up', 'slate')"
              >
                ↑
              </button>
              <div></div>
              <button
                type="button"
                (pointerdown)="onBtnDown('left', $event)"
                (pointerup)="onBtnUp($event)"
                (pointercancel)="onBtnUp($event)"
                class="h-8 rounded-lg border text-xs font-bold"
                [class]="btnStyle('left', 'slate')"
              >
                ←
              </button>
              <div></div>
              <button
                type="button"
                (pointerdown)="onBtnDown('right', $event)"
                (pointerup)="onBtnUp($event)"
                (pointercancel)="onBtnUp($event)"
                class="h-8 rounded-lg border text-xs font-bold"
                [class]="btnStyle('right', 'slate')"
              >
                →
              </button>
              <div></div>
              <button
                type="button"
                (pointerdown)="onBtnDown('down', $event)"
                (pointerup)="onBtnUp($event)"
                (pointercancel)="onBtnUp($event)"
                class="h-8 rounded-lg border text-xs font-bold"
                [class]="btnStyle('down', 'slate')"
              >
                ↓
              </button>
              <div></div>
            </div>
          </div>
        </div>

        <!-- RIGHT SIDE: RB/RT + Right Stick + ABXY Diamond -->
        <div class="pointer-events-auto flex flex-col items-end gap-2.5">
          <!-- Shoulders Right -->
          <div class="flex items-center gap-2">
            <button
              type="button"
              (pointerdown)="onBtnDown('RB', $event)"
              (pointerup)="onBtnUp($event)"
              (pointercancel)="onBtnUp($event)"
              class="h-9 w-16 rounded-xl border text-xs font-black tracking-wider"
              [class]="btnStyle('RB', 'slate')"
            >
              RB
            </button>
            <button
              type="button"
              (pointerdown)="onTriggerDown('right', $event)"
              (pointerup)="onTriggerUp('right', $event)"
              (pointercancel)="onTriggerUp('right', $event)"
              class="h-9 w-16 rounded-xl border text-xs font-black tracking-wider"
              [class]="
                state().triggers.right > 0.5
                  ? 'border-indigo-300 bg-indigo-500 text-white'
                  : 'border-slate-600/80 bg-slate-900/70 text-slate-200'
              "
            >
              RT
            </button>
          </div>

          <div class="flex items-end gap-3">
            <!-- Right Virtual Analog Stick -->
            <div
              class="relative h-24 w-24 rounded-full border-2 border-slate-500/70 bg-slate-950/60 backdrop-blur-xs sm:h-28 sm:w-28"
              style="touch-action: none"
              (pointerdown)="onStickDown('right', $event)"
              (pointermove)="onStickMove('right', $event)"
              (pointerup)="onStickUp('right', $event)"
              (pointercancel)="onStickUp('right', $event)"
            >
              <div class="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-slate-600/40"></div>
              <div class="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-slate-600/40"></div>
              <div
                class="pointer-events-none absolute h-9 w-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-cyan-400 bg-cyan-500/55 shadow-lg"
                [style.left.%]="50 + state().axes.rightX * 35"
                [style.top.%]="50 - state().axes.rightY * 35"
              ></div>
            </div>

            <!-- ABXY Face Buttons -->
            <div class="grid w-36 grid-cols-3 gap-1.5">
              <div></div>
              <button
                type="button"
                (pointerdown)="onBtnDown('Y', $event)"
                (pointerup)="onBtnUp($event)"
                (pointercancel)="onBtnUp($event)"
                class="h-11 rounded-full border text-sm font-black"
                [class]="btnStyle('Y', 'amber')"
              >
                Y
              </button>
              <div></div>
              <button
                type="button"
                (pointerdown)="onBtnDown('X', $event)"
                (pointerup)="onBtnUp($event)"
                (pointercancel)="onBtnUp($event)"
                class="h-11 rounded-full border text-sm font-black"
                [class]="btnStyle('X', 'sky')"
              >
                X
              </button>
              <div></div>
              <button
                type="button"
                (pointerdown)="onBtnDown('B', $event)"
                (pointerup)="onBtnUp($event)"
                (pointercancel)="onBtnUp($event)"
                class="h-11 rounded-full border text-sm font-black"
                [class]="btnStyle('B', 'rose')"
              >
                B
              </button>
              <div></div>
              <button
                type="button"
                (pointerdown)="onBtnDown('A', $event)"
                (pointerup)="onBtnUp($event)"
                (pointercancel)="onBtnUp($event)"
                class="h-11 rounded-full border text-sm font-black"
                [class]="btnStyle('A', 'emerald')"
              >
                A
              </button>
              <div></div>
            </div>
          </div>
        </div>
      </div>
      }
    </div>
  `,
})
export class GameControllerComponent implements OnInit, OnDestroy {
  readonly guest = inject(GuestSessionService);
  readonly webrtc = inject(WebRtcGuestService);
  readonly Math = Math;

  private readonly videoEl = viewChild<ElementRef<HTMLVideoElement>>('videoEl');

  readonly state = signal<GamepadState>(createNeutralGamepadState(0));
  readonly muted = signal<boolean>(false);
  readonly needsTapToPlay = signal<boolean>(false);
  readonly overlayOpacity = signal<number>(0.85);
  readonly bluetoothPadDetected = signal<boolean>(false);

  private sequence = 0;
  private autoHidOverlayForPhysicalPad = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private rafId: number | null = null;
  private wakeLockSentinel: { release?: () => Promise<void> } | null = null;

  private readonly pointerButtons = new Map<number, GamepadButtonKey>();
  private readonly pointerTriggers = new Map<number, 'left' | 'right'>();
  private readonly stickPointers: Record<'left' | 'right', number | null> = {
    left: null,
    right: null,
  };
  private touchAxes = { leftX: 0, leftY: 0, rightX: 0, rightY: 0 };
  private touchTriggers = { left: 0, right: 0 };
  private lastSentJson = '';

  constructor() {
    effect(() => {
      const stream = this.webrtc.remoteStream();
      const video = this.videoEl()?.nativeElement;
      if (video && stream) {
        video.srcObject = stream;
        void video.play().catch(() => {
          this.needsTapToPlay.set(true);
        });
      }
    });
  }

  ngOnInit(): void {
    const sessionId = this.guest.session()?.sessionId;
    if (sessionId) {
      this.webrtc.attachToSession(sessionId);
    }

    this.requestWakeLock();

    // Heartbeat every 100ms while input is active (keeps Rust 400ms watchdog happy)
    this.heartbeatTimer = setInterval(() => {
      if (!isNeutralGamepadState(this.state())) {
        this.emitCurrentState(true);
      }
    }, 100);

    // Optional Bluetooth physical gamepad polling (Web Gamepad API)
    if (typeof requestAnimationFrame !== 'undefined') {
      const poll = () => {
        this.pollBluetoothGamepad();
        this.rafId = requestAnimationFrame(poll);
      };
      this.rafId = requestAnimationFrame(poll);
    }
  }

  onBtnDown(button: GamepadButtonKey, event: PointerEvent): void {
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.pointerButtons.set(event.pointerId, button);
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate?.(10);
    }
    this.recomputeAndSend();
  }

  onBtnUp(event: PointerEvent): void {
    event.preventDefault();
    if (this.pointerButtons.delete(event.pointerId)) {
      this.recomputeAndSend();
    }
  }

  onTriggerDown(side: 'left' | 'right', event: PointerEvent): void {
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.pointerTriggers.set(event.pointerId, side);
    this.touchTriggers[side] = 1;
    this.recomputeAndSend();
  }

  onTriggerUp(side: 'left' | 'right', event: PointerEvent): void {
    event.preventDefault();
    this.pointerTriggers.delete(event.pointerId);
    this.touchTriggers[side] = 0;
    this.recomputeAndSend();
  }

  onStickDown(side: 'left' | 'right', event: PointerEvent): void {
    event.preventDefault();
    const el = event.currentTarget as HTMLElement;
    el.setPointerCapture(event.pointerId);
    this.stickPointers[side] = event.pointerId;
    this.updateStick(side, event, el);
  }

  onStickMove(side: 'left' | 'right', event: PointerEvent): void {
    if (this.stickPointers[side] !== event.pointerId) return;
    event.preventDefault();
    this.updateStick(side, event, event.currentTarget as HTMLElement);
  }

  onStickUp(side: 'left' | 'right', event: PointerEvent): void {
    if (this.stickPointers[side] !== event.pointerId) return;
    event.preventDefault();
    this.stickPointers[side] = null;
    if (side === 'left') {
      this.touchAxes.leftX = 0;
      this.touchAxes.leftY = 0;
    } else {
      this.touchAxes.rightX = 0;
      this.touchAxes.rightY = 0;
    }
    this.recomputeAndSend();
  }

  toggleMute(): void {
    this.muted.update((m) => !m);
    const video = this.videoEl()?.nativeElement;
    if (video) {
      video.muted = this.muted();
      void video.play().catch(() => {});
    }
  }

  unlockPlayback(): void {
    this.needsTapToPlay.set(false);
    const video = this.videoEl()?.nativeElement;
    if (video) {
      video.muted = this.muted();
      void video.play().catch(() => {
        this.muted.set(true);
        video.muted = true;
        void video.play().catch(() => {});
      });
    }
  }

  cycleOpacity(): void {
    const cur = this.overlayOpacity();
    this.overlayOpacity.set(
      cur > 0.7 ? 0.55 : cur > 0.35 ? 0.25 : cur > 0.05 ? 0 : 0.85,
    );
  }

  async enterFullscreenLandscape(): Promise<void> {
    try {
      await document.documentElement.requestFullscreen?.();
    } catch {}
    try {
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
      };
      await orientation?.lock?.('landscape');
    } catch {}
    this.requestWakeLock();
  }

  exitSession(): void {
    this.sendNeutralImmediately();
    this.webrtc.detach();
    this.guest.leave();
  }

  btnStyle(
    button: GamepadButtonKey,
    accent: 'emerald' | 'rose' | 'sky' | 'amber' | 'indigo' | 'slate',
  ): string {
    const active = this.state().buttons[button];
    if (active) {
      switch (accent) {
        case 'emerald':
          return 'border-emerald-200 bg-emerald-500 text-slate-950 scale-95';
        case 'rose':
          return 'border-rose-200 bg-rose-500 text-white scale-95';
        case 'sky':
          return 'border-sky-200 bg-sky-500 text-slate-950 scale-95';
        case 'amber':
          return 'border-amber-100 bg-amber-400 text-slate-950 scale-95';
        case 'indigo':
          return 'border-indigo-200 bg-indigo-500 text-white scale-95';
        case 'slate':
          return 'border-indigo-300 bg-indigo-600 text-white scale-95';
      }
    }

    switch (accent) {
      case 'emerald':
        return 'border-emerald-400/60 bg-slate-950/65 text-emerald-300';
      case 'rose':
        return 'border-rose-400/60 bg-slate-950/65 text-rose-300';
      case 'sky':
        return 'border-sky-400/60 bg-slate-950/65 text-sky-300';
      case 'amber':
        return 'border-amber-400/60 bg-slate-950/65 text-amber-300';
      case 'indigo':
        return 'border-indigo-400/60 bg-slate-950/65 text-indigo-200';
      case 'slate':
        return 'border-slate-500/70 bg-slate-950/65 text-slate-100';
    }
  }

  private updateStick(
    side: 'left' | 'right',
    event: PointerEvent,
    el: HTMLElement,
  ): void {
    const rect = el.getBoundingClientRect();
    const radius = rect.width / 2;
    const rawX = (event.clientX - (rect.left + radius)) / (radius * 0.78);
    const rawY = -((event.clientY - (rect.top + radius)) / (radius * 0.78));
    const mag = Math.hypot(rawX, rawY);
    const x = clampAxis(mag > 1 ? rawX / mag : rawX);
    const y = clampAxis(mag > 1 ? rawY / mag : rawY);

    if (side === 'left') {
      this.touchAxes.leftX = x;
      this.touchAxes.leftY = y;
    } else {
      this.touchAxes.rightX = x;
      this.touchAxes.rightY = y;
    }
    this.recomputeAndSend();
  }

  private pollBluetoothGamepad(): void {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) {
      return;
    }
    const pads = navigator.getGamepads();
    const pad = Array.from(pads).find((p) => p && p.connected);
    this.bluetoothPadDetected.set(Boolean(pad));
    if (!pad) {
      return;
    }
    if (!this.autoHidOverlayForPhysicalPad) {
      this.autoHidOverlayForPhysicalPad = true;
      this.overlayOpacity.set(0);
    }

    const next = this.buildTouchState();
    const b = pad.buttons;
    const pressed = (idx: number) => Boolean(b[idx]?.pressed);
    next.buttons.A = next.buttons.A || pressed(0);
    next.buttons.B = next.buttons.B || pressed(1);
    next.buttons.X = next.buttons.X || pressed(2);
    next.buttons.Y = next.buttons.Y || pressed(3);
    next.buttons.LB = next.buttons.LB || pressed(4);
    next.buttons.RB = next.buttons.RB || pressed(5);
    next.buttons.Select = next.buttons.Select || pressed(8);
    next.buttons.Start = next.buttons.Start || pressed(9);
    next.buttons.L3 = next.buttons.L3 || pressed(10);
    next.buttons.R3 = next.buttons.R3 || pressed(11);
    next.buttons.up = next.buttons.up || pressed(12);
    next.buttons.down = next.buttons.down || pressed(13);
    next.buttons.left = next.buttons.left || pressed(14);
    next.buttons.right = next.buttons.right || pressed(15);

    next.triggers.left = clampTrigger(Math.max(next.triggers.left, b[6]?.value ?? 0));
    next.triggers.right = clampTrigger(Math.max(next.triggers.right, b[7]?.value ?? 0));

    if (Math.abs(next.axes.leftX) < 0.02) next.axes.leftX = clampAxis(pad.axes[0] ?? 0);
    if (Math.abs(next.axes.leftY) < 0.02) next.axes.leftY = clampAxis(-(pad.axes[1] ?? 0));
    if (Math.abs(next.axes.rightX) < 0.02) next.axes.rightX = clampAxis(pad.axes[2] ?? 0);
    if (Math.abs(next.axes.rightY) < 0.02) next.axes.rightY = clampAxis(-(pad.axes[3] ?? 0));

    const sig = JSON.stringify({ ...next, sequence: 0 });
    if (sig !== this.lastSentJson) {
      this.lastSentJson = sig;
      this.state.set(next);
      this.emitCurrentState(false);
    }
  }

  private buildTouchState(): GamepadState {
    const next = createNeutralGamepadState(this.sequence);
    for (const btn of this.pointerButtons.values()) {
      next.buttons[btn] = true;
    }
    next.axes = { ...this.touchAxes };
    next.triggers = { ...this.touchTriggers };
    return next;
  }

  private recomputeAndSend(): void {
    const next = this.buildTouchState();
    this.lastSentJson = JSON.stringify({ ...next, sequence: 0 });
    this.state.set(next);
    this.emitCurrentState(false);
  }

  private emitCurrentState(isHeartbeat: boolean): void {
    if (isHeartbeat && this.webrtc.stats().dataChannelState !== 'open') {
      return;
    }
    this.sequence += 1;
    const payload: GamepadState = {
      ...this.state(),
      sequence: this.sequence,
    };
    this.state.set(payload);
    this.webrtc.sendGamepadState(payload);
  }

  private sendNeutralImmediately(): void {
    this.sequence += 1;
    const neutral = createNeutralGamepadState(this.sequence);
    this.state.set(neutral);
    this.webrtc.sendGamepadState(neutral);
  }

  private requestWakeLock(): void {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release?: () => Promise<void> }> };
    };
    void nav.wakeLock?.request('screen').then((sentinel) => {
      this.wakeLockSentinel = sentinel;
    }).catch(() => {});
  }

  ngOnDestroy(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
    }
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
    }
    this.sendNeutralImmediately();
    void this.wakeLockSentinel?.release?.().catch(() => {});
    this.webrtc.detach();
  }
}
