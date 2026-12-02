import { Component, inject } from '@angular/core';
import { HomeStyle, HomeStyleService } from './home-style.service';

// Profile page → Settings → "Home style": Classic (rows, lists, cards) | Bubbles (every song section of the home as a
// bubble cloud). Logic + saving: home-style.service.ts. Styles: src/bubbles.css.
@Component({
  selector: 'div[app-home-style-setting]',
  host: { class: 'pf-row hs-setting', id: 'homeStyleSetting' },
  template: `
    <span class="pf-row-main"><i class="fa-solid fa-circle-dot" aria-hidden="true"></i><span><b>Home style</b><small>Rows and cards, or every song as a bubble</small></span></span>
    <span class="hs-seg" role="radiogroup" aria-label="Home style">
      @for (o of options; track o.id) {
        <button type="button" role="radio" class="hs-opt" [attr.data-home-style]="o.id" [class.is-on]="style.style() === o.id" [attr.aria-checked]="style.style() === o.id" (click)="pick(o.id)">{{ o.label }}</button>
      }
    </span>
  `,
})
export class HomeStyleSettingComponent {
  protected readonly style = inject(HomeStyleService);
  protected readonly options: { id: HomeStyle; label: string }[] = [
    { id: 'classic', label: 'Classic' },
    { id: 'bubbles', label: 'Bubbles' },
  ];
  protected pick(id: HomeStyle): void {
    this.style.set(id);
  }
}
