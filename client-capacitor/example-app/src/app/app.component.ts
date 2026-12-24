import { Component, inject } from '@angular/core';

import { PatchService } from './services/patch.service';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  styleUrls: ['app.component.scss'],
  standalone: false,
})
export class AppComponent {
  constructor() {
    const patch = inject(PatchService);
    void patch.notifyAppReady();
  }
}
