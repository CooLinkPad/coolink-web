import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterOutlet } from '@angular/router';
import { GuestSessionService } from './core/services/guest-session.service';
import { GameControllerComponent } from './features/game-controller/game-controller.component';
import { SignalingSocketService } from './services/signaling-socket.service';

@Component({
  imports: [RouterOutlet, FormsModule, GameControllerComponent],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App implements OnInit {
  protected readonly signaling = inject(SignalingSocketService);
  protected readonly guest = inject(GuestSessionService);
  protected readonly showAdvanced = signal(false);

  ngOnInit(): void {
    this.guest.prefillFromLocation();
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    void this.guest.requestJoin();
  }
}
