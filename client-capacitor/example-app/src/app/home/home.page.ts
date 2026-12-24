import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import type { DownloadProgress, RunningBundleUpdateMetadata } from '@codemagic/capacitor-patch';

import { PatchService } from '../services/patch.service';

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  styleUrls: ['home.page.scss'],
  standalone: false,
})
export class HomePage implements OnInit {
  private readonly patch = inject(PatchService);
  private readonly changeDetectorRef = inject(ChangeDetectorRef);

  runningUpdate: RunningBundleUpdateMetadata | null = null;
  lastResult: string | null = null;
  progress: DownloadProgress | null = null;
  busy = false;

  ngOnInit(): void {
    void this.refreshRunningUpdate();
  }

  async onSync(): Promise<void> {
    this.busy = true;
    this.progress = null;
    try {
      const status = await this.patch.sync((progress) => {
        this.progress = progress;
        this.changeDetectorRef.detectChanges();
      });
      this.lastResult = `sync() -> ${status}`;
    } catch (error) {
      this.lastResult = `sync() threw: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.busy = false;
      this.progress = null;
      await this.refreshRunningUpdate();
    }
  }

  async onCheckForUpdate(): Promise<void> {
    this.busy = true;
    try {
      const result = await this.patch.checkForUpdate();
      this.lastResult = `checkForUpdate() -> ${result.action}`;
    } catch (error) {
      this.lastResult = `checkForUpdate() threw: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.busy = false;
      // Unlike onSync(), this path never calls refreshRunningUpdate() (checking for an
      // update doesn't change what's running), so nothing else would flush this
      // method's own busy/lastResult mutations — see refreshRunningUpdate()'s own
      // comment for why this is necessary at all.
      this.changeDetectorRef.detectChanges();
    }
  }

  private async refreshRunningUpdate(): Promise<void> {
    this.runningUpdate = await this.patch.runningUpdate();
    // Android bridge promises can settle outside Angular's zone. Re-enter it for UI updates.
    this.changeDetectorRef.detectChanges();
  }
}
