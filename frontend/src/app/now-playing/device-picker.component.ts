import { Component, ElementRef, ViewEncapsulation, inject, output, signal } from '@angular/core';
import { PlayerService } from '../playback/player.service';

// "Connect to a device" pop-over (player bar): pick the speaker / headphones the <audio> songs play on
// (HTMLMediaElement.setSinkId + mediaDevices.enumerateDevices). Where that isn't possible it says why:
// Safari / iOS have no setSinkId, and the website's video player (an iframe) always uses the system output.
@Component({
  selector: 'div[app-device-picker]',
  encapsulation: ViewEncapsulation.None,
  host: {
    class: 'App__devices',
    role: 'dialog',
    'aria-label': 'Play on a device',
    '(document:pointerdown)': 'outside($event)',
    '(document:keydown.escape)': 'closed.emit()',
  },
  template: `<div class="App__devices-head">
    <img src="/theme/pins/real-headphones.webp" alt="" aria-hidden="true" />
    <div><b>Play on</b><small>Where the bones rattle</small></div>
  </div>
  @if (!supported) {
    <p class="App__devices-note"><i class="fa-solid fa-circle-info" aria-hidden="true"></i>
      This browser can't switch speakers from a web page. Pick the speaker in your device's sound settings (Control Center on iPhone / Mac).</p>
  } @else {
    @if (videoSong()) {
      <p class="App__devices-note"><i class="fa-solid fa-film" aria-hidden="true"></i>
        This song plays in the video player, which always uses your system's sound output. Other songs follow the choice below.</p>
    }
    <ul class="App__devices-list">
      @for (d of devices(); track d.deviceId; let i = $index) {
        <li><button type="button" class="App__devices-item" [class.is-active]="d.deviceId === active()" (click)="choose(d.deviceId)" [attr.aria-pressed]="d.deviceId === active()">
          <i [class]="iconFor(d.label, d.deviceId)" aria-hidden="true"></i>
          <span>{{ nameFor(d, i) }}</span>
          @if (d.deviceId === active()) {<i class="fa-solid fa-check App__devices-check" aria-hidden="true"></i>}
        </button></li>
      }
    </ul>
    @if (!named()) {
      <button type="button" class="App__devices-unlock" (click)="unlock()"><i class="fa-solid fa-unlock" aria-hidden="true"></i> Show all devices</button>
      <p class="App__devices-small">Your browser only names speakers after you allow audio access once. Nothing is recorded.</p>
    }
  }
  @if (error()) {<p class="App__devices-error">{{ error() }}</p>}`,
})
export class DevicePickerComponent {
  readonly closed = output<void>();
  private readonly player = inject(PlayerService);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;

  protected readonly supported = this.player.canPickOutput();
  protected readonly devices = signal<MediaDeviceInfo[]>([]);
  protected readonly active = signal('');
  protected readonly named = signal(true);
  protected readonly error = signal('');
  protected readonly videoSong = signal(this.player.currentEngine() === 'youtube');

  constructor() {
    this.refresh();
  }

  private async refresh(): Promise<void> {
    if (!this.supported) return;
    try {
      const list = await this.player.outputDevices();
      // Chrome lists "default" plus the real device it points to: keep them all, the default first
      this.devices.set(list.length ? list : ([{ deviceId: '', label: '', kind: 'audiooutput', groupId: '' }] as any));
      this.named.set(list.some((d) => d.label));
      const current = this.player.currentOutputDevice();
      this.active.set(current || (list.find((d) => d.deviceId === 'default')?.deviceId ?? list[0]?.deviceId ?? ''));
    } catch (e) {
      this.error.set(`Couldn't list devices: ${e?.message || e}`);
    }
  }

  protected nameFor(d: MediaDeviceInfo, i: number): string {
    if (d.label) return d.label.replace(/^Default - /, 'System default · ');
    return d.deviceId === 'default' || d.deviceId === '' ? 'This device' : `Speaker ${i + 1}`;
  }

  protected iconFor(label: string, id: string): string {
    const l = (label || '').toLowerCase();
    if (/airpods|headphone|headset|buds|earphone/.test(l)) return 'fa-solid fa-headphones';
    if (/bluetooth|speaker|boom|sonos|jbl/.test(l)) return 'fa-solid fa-volume-high';
    if (/hdmi|display|tv|monitor/.test(l)) return 'fa-solid fa-tv';
    return id === 'default' || !id ? 'fa-solid fa-laptop' : 'fa-solid fa-volume-low';
  }

  protected async choose(deviceId: string): Promise<void> {
    this.error.set('');
    try {
      await this.player.setOutputDevice(deviceId);
      this.active.set(deviceId);
    } catch (e) {
      this.error.set(e?.name === 'NotAllowedError' ? 'The browser did not allow that device. Try "Show all devices" first.' : `Couldn't switch: ${e?.message || e}`);
    }
  }

  protected async unlock(): Promise<void> {
    this.error.set('');
    try {
      const picked = await this.player.unlockOutputNames();
      if (picked) this.active.set(picked);
      await this.refresh();
    } catch {
      this.error.set('No access to devices was given, so only this device is listed.');
    }
  }

  protected outside(event: PointerEvent): void {
    const t = event.target as Element;
    if (!this.host.contains(t) && !t.closest('.App__device-button')) this.closed.emit();
  }
}
